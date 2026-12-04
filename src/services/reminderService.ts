import {
  LimitError,
  NotFoundError,
  PermissionDeniedError,
  ValidationError,
} from '../config/errors.js';
import { buildInfoEmbed } from '../core/embeds.js';
import type {
  GatewayClient,
  TextChannelLike,
  UserLike,
} from '../discord/types.js';
import type { GuildConfigRepo } from '../storage/repositories/guildConfigRepo.js';
import type {
  AnnouncementRecord,
  AnnouncementRepo,
  ReminderRecord,
  ReminderRepo,
} from '../storage/repositories/reminderRepo.js';
import type { Logger } from '../utils/logger.js';
import {
  computeNextOccurrence,
  parseDateTimeInput,
  type RepeatInterval,
} from '../utils/time.js';

const MIN_REMINDER_DELAY_MS = 10_000;
const MAX_REMINDER_DELAY_MS = 365 * 86_400_000;
const MAX_ACTIVE_REMINDERS_PER_USER = 25;

function classifyDeliveryError(err: unknown): string {
  const errObj = err as {
    status?: number;
    code?: number | string;
    message?: string;
  };
  const status = errObj?.status;
  const code = errObj?.code;
  const msg =
    err instanceof Error ? err.message : String(errObj?.message ?? err);

  if (
    status === 403 ||
    code === 50007 ||
    code === 50013 ||
    /forbidden|cannot send messages to this user|missing permissions/i.test(msg)
  ) {
    return `Forbidden: ${msg}`;
  }
  if (
    status === 404 ||
    code === 10003 ||
    code === 10008 ||
    code === 10013 ||
    /not found|unknown channel|unknown user/i.test(msg)
  ) {
    return `NotFound: ${msg}`;
  }
  return msg || 'Unknown delivery error';
}

export class ReminderService {
  private readonly now: () => Date;

  constructor(
    private readonly reminderRepo: ReminderRepo,
    private readonly announcementRepo: AnnouncementRepo,
    private readonly guildConfigRepo: GuildConfigRepo,
    private readonly defaultTimezone: string,
    private readonly logger: Logger,
    options: { now?: () => Date } = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  createReminder(input: {
    userId: string;
    guildId: string | null;
    channelId: string | null;
    isDm: boolean;
    when: string;
    message: string;
    repeat?: RepeatInterval | null;
  }): ReminderRecord {
    const message = input.message.trim();
    if (message.length === 0 || message.length > 1800) {
      throw new ValidationError(
        'Reminder message must be between 1 and 1800 characters.',
      );
    }

    const activeCount = this.reminderRepo.countActiveByUser(input.userId);
    if (activeCount >= MAX_ACTIVE_REMINDERS_PER_USER) {
      throw new LimitError(
        `You have reached the maximum of ${MAX_ACTIVE_REMINDERS_PER_USER} active reminders.`,
        'REMINDER_LIMIT_REACHED',
      );
    }

    const timezone = input.guildId
      ? this.guildConfigRepo.ensure(input.guildId).timezone
      : this.defaultTimezone;

    const now = this.now();
    const dueDate = parseDateTimeInput(input.when, timezone, {
      now,
      requireFuture: true,
    });
    const deltaMs = dueDate.getTime() - now.getTime();
    if (deltaMs < MIN_REMINDER_DELAY_MS || deltaMs > MAX_REMINDER_DELAY_MS) {
      throw new ValidationError(
        'Reminders must be scheduled between 10 seconds and 365 days in the future.',
      );
    }

    return this.reminderRepo.createReminder({
      userId: input.userId,
      guildId: input.guildId,
      channelId: input.isDm ? null : input.channelId,
      isDm: input.isDm,
      message,
      timezone,
      remindAt: dueDate.getTime(),
      repeatInterval: input.repeat ?? null,
    });
  }

  listUserReminders(userId: string): ReminderRecord[] {
    return this.reminderRepo.listActiveByUser(userId);
  }

  cancelReminder(
    reminderId: string,
    actorId: string,
    guildId: string | null,
    hasManageGuild: boolean,
  ): void {
    const reminder = this.reminderRepo.getReminderById(reminderId);
    if (!reminder || reminder.status !== 'pending') {
      throw new NotFoundError(
        `Reminder "${reminderId}" was not found.`,
        'REMINDER_NOT_FOUND',
      );
    }

    if (reminder.userId !== actorId) {
      if (reminder.isDm || !guildId || reminder.guildId !== guildId) {
        // Privacy-preserving: do not reveal private DM or other-guild reminders
        throw new NotFoundError(
          `Reminder "${reminderId}" was not found.`,
          'REMINDER_NOT_FOUND',
        );
      }
      if (!hasManageGuild) {
        throw new PermissionDeniedError(
          'Only the reminder owner or a member with Manage Server can cancel this channel reminder.',
        );
      }
    }

    this.reminderRepo.cancelReminder(reminder.id);
  }

  scheduleAnnouncement(input: {
    guildId: string;
    channelId: string;
    creatorId: string;
    when: string;
    message: string;
    title?: string | null;
    mentionRoleId?: string | null;
    repeat?: 'daily' | 'weekly' | null;
  }): AnnouncementRecord {
    const content = input.message.trim();
    if (content.length === 0 || content.length > 1800) {
      throw new ValidationError(
        'Announcement message must be between 1 and 1800 characters.',
      );
    }
    const title = input.title?.trim() || null;
    if (title && title.length > 256) {
      throw new ValidationError(
        'Announcement title cannot exceed 256 characters.',
      );
    }

    const cfg = this.guildConfigRepo.ensure(input.guildId);
    const now = this.now();
    const publishDate = parseDateTimeInput(input.when, cfg.timezone, {
      now,
      requireFuture: true,
    });

    return this.announcementRepo.createAnnouncement({
      guildId: input.guildId,
      channelId: input.channelId,
      creatorId: input.creatorId,
      title,
      content,
      mentionRoleId: input.mentionRoleId ?? null,
      timezone: cfg.timezone,
      publishAt: publishDate.getTime(),
      repeatInterval: input.repeat ?? null,
    });
  }

  listAnnouncements(guildId: string): AnnouncementRecord[] {
    return this.announcementRepo.listScheduledByGuild(guildId);
  }

  cancelAnnouncement(announcementId: string, guildId: string): void {
    const ann = this.announcementRepo.getAnnouncementById(announcementId);
    if (
      !ann ||
      ann.guildId !== guildId ||
      (ann.status !== 'scheduled' && ann.status !== 'pending')
    ) {
      throw new NotFoundError(
        `Scheduled announcement "${announcementId}" was not found.`,
        'ANNOUNCEMENT_NOT_FOUND',
      );
    }
    this.announcementRepo.cancelAnnouncement(ann.id);
  }

  private async resolveChannel(
    client: GatewayClient,
    guildId: string | null,
    channelId: string,
  ): Promise<TextChannelLike | null> {
    const direct =
      client.channels.cache.get(channelId) ??
      (await client.channels.fetch(channelId));
    if (direct) return direct;

    if (!guildId) return null;
    const guild =
      client.guilds.cache.get(guildId) ??
      (client.guilds.fetch ? await client.guilds.fetch(guildId) : null);
    if (!guild) return null;

    return (
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId))
    );
  }

  private async resolveUser(
    client: GatewayClient,
    userId: string,
  ): Promise<UserLike | null> {
    const direct =
      client.users.cache.get(userId) ?? (await client.users.fetch(userId));
    if (direct) return direct;

    for (const guild of client.guilds.cache.values()) {
      const member =
        guild.members.cache.get(userId) ??
        (await guild.members.fetch(userId));
      if (member) return member.user;
    }
    return null;
  }

  async processDueReminders(
    now: Date,
    client: GatewayClient,
  ): Promise<{ reminders_sent: number }> {
    const due = this.reminderRepo.findDueReminders(now.getTime());
    let sentCount = 0;

    for (const rem of due) {
      try {
        const embed = buildInfoEmbed(
          'Reminder',
          rem.message,
          `Reminder ID: ${rem.id}${rem.repeatInterval ? ` • Repeats: ${rem.repeatInterval}` : ''}`,
        );

        if (rem.isDm) {
          const user = await this.resolveUser(client, rem.userId);
          if (!user || !user.send) {
            const reason = 'NotFound: User unavailable for DM delivery';
            this.reminderRepo.markReminderFailed(rem.id, reason);
            this.logger.warn('Reminder delivery failed: user unavailable', {
              reminderId: rem.id,
              userId: rem.userId,
            });
            continue;
          }
          await user.send({ embeds: [embed] });
        } else {
          const channel = rem.channelId
            ? await this.resolveChannel(client, rem.guildId, rem.channelId)
            : null;
          if (!channel) {
            const reason = 'NotFound: Target channel not found';
            this.reminderRepo.markReminderFailed(rem.id, reason);
            this.logger.warn('Reminder delivery failed: channel missing', {
              reminderId: rem.id,
              channelId: rem.channelId,
            });
            continue;
          }
          await channel.send({
            content: `<@${rem.userId}>`,
            embeds: [embed],
            allowedMentions: { users: [rem.userId] },
          });
        }

        sentCount += 1;
        if (rem.repeatInterval) {
          let nextDue = computeNextOccurrence(
            new Date(rem.remindAt),
            rem.repeatInterval,
            rem.timezone,
          );
          while (nextDue.getTime() <= now.getTime()) {
            nextDue = computeNextOccurrence(
              nextDue,
              rem.repeatInterval,
              rem.timezone,
            );
          }
          this.reminderRepo.rescheduleReminder(rem.id, nextDue.getTime());
        } else {
          this.reminderRepo.markReminderSent(rem.id);
        }
      } catch (err) {
        const reason = classifyDeliveryError(err);
        this.reminderRepo.markReminderFailed(rem.id, reason);
        this.logger.warn('Reminder delivery failed', {
          reminderId: rem.id,
          userId: rem.userId,
          reason,
        });
      }
    }

    return { reminders_sent: sentCount };
  }

  async processDueAnnouncements(
    now: Date,
    client: GatewayClient,
  ): Promise<{ announcements_sent: number }> {
    const due = this.announcementRepo.findDueAnnouncements(now.getTime());
    let sentCount = 0;

    for (const ann of due) {
      try {
        const channel = await this.resolveChannel(
          client,
          ann.guildId,
          ann.channelId,
        );
        if (!channel) {
          const reason = 'NotFound: Target announcement channel not found';
          this.announcementRepo.markAnnouncementFailed(ann.id, reason);
          this.logger.warn('Announcement delivery failed: channel missing', {
            announcementId: ann.id,
            channelId: ann.channelId,
          });
          continue;
        }

        const embed = buildInfoEmbed(
          ann.title ?? 'Server Announcement',
          ann.content,
          `Announcement ID: ${ann.id}`,
        );

        await channel.send({
          ...(ann.mentionRoleId
            ? {
                content: `<@&${ann.mentionRoleId}>`,
                allowedMentions: { roles: [ann.mentionRoleId] },
              }
            : {}),
          embeds: [embed],
        });

        sentCount += 1;
        if (ann.repeatInterval) {
          let nextDue = computeNextOccurrence(
            new Date(ann.publishAt),
            ann.repeatInterval,
            ann.timezone,
          );
          while (nextDue.getTime() <= now.getTime()) {
            nextDue = computeNextOccurrence(
              nextDue,
              ann.repeatInterval,
              ann.timezone,
            );
          }
          this.announcementRepo.rescheduleAnnouncement(
            ann.id,
            nextDue.getTime(),
          );
        } else {
          this.announcementRepo.markAnnouncementSent(ann.id);
        }
      } catch (err) {
        const reason = classifyDeliveryError(err);
        this.announcementRepo.markAnnouncementFailed(ann.id, reason);
        this.logger.warn('Announcement delivery failed', {
          announcementId: ann.id,
          channelId: ann.channelId,
          reason,
        });
      }
    }

    return { announcements_sent: sentCount };
  }
}
