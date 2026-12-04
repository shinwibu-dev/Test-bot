import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type EmbedBuilder,
} from 'discord.js';
import {
  NotFoundError,
  PermissionDeniedError,
  StateError,
  ValidationError,
} from '../config/errors.js';
import {
  COLORS,
  buildInfoEmbed,
  createBaseEmbed,
  truncateMentionList,
} from '../core/embeds.js';
import type { GatewayClient, TextChannelLike } from '../discord/types.js';
import type {
  EventRecord,
  EventRepo,
  RsvpStatus,
} from '../storage/repositories/eventRepo.js';
import type { GuildConfigRepo } from '../storage/repositories/guildConfigRepo.js';
import type { Logger } from '../utils/logger.js';
import {
  formatDiscordTimestamp,
  parseDateTimeInput,
  parseDurationMs,
} from '../utils/time.js';

const DEFAULT_REMIND_BEFORE_MS = 15 * 60_000;
const MAX_EMBED_FIELD_LENGTH = 1024;

export class EventService {
  private readonly now: () => Date;

  constructor(
    private readonly eventRepo: EventRepo,
    private readonly guildConfigRepo: GuildConfigRepo,
    private readonly logger: Logger,
    options: { now?: () => Date } = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  createEvent(input: {
    guildId: string;
    channelId: string;
    creatorId: string;
    title: string;
    when: string;
    description?: string | null;
    location?: string | null;
    maxAttendees?: number | null;
    remindBefore?: string | null;
  }): {
    event: EventRecord;
    payload: {
      embeds: [EmbedBuilder];
      components: [ActionRowBuilder<ButtonBuilder>];
    };
  } {
    const title = input.title.trim();
    if (title.length === 0 || title.length > 100) {
      throw new ValidationError(
        'Event title must be between 1 and 100 characters.',
      );
    }

    const description = input.description?.trim() || null;
    if (description && description.length > 1000) {
      throw new ValidationError(
        'Event description cannot exceed 1000 characters.',
      );
    }

    if (
      input.maxAttendees !== undefined &&
      input.maxAttendees !== null &&
      (!Number.isInteger(input.maxAttendees) ||
        input.maxAttendees < 1 ||
        input.maxAttendees > 500)
    ) {
      throw new ValidationError(
        'max_attendees must be an integer between 1 and 500.',
      );
    }

    const cfg = this.guildConfigRepo.ensure(input.guildId);
    const now = this.now();
    const nowMs = now.getTime();
    const startsAtDate = parseDateTimeInput(input.when, cfg.timezone, {
      now,
      requireFuture: true,
    });
    const startsAt = startsAtDate.getTime();

    let remindAt: number;
    if (input.remindBefore && input.remindBefore.trim().length > 0) {
      const leadMs = parseDurationMs(input.remindBefore);
      if (leadMs <= 0 || leadMs >= startsAt - nowMs) {
        throw new ValidationError(
          'remind_before must be positive and shorter than the time until the event starts.',
        );
      }
      remindAt = startsAt - leadMs;
    } else {
      remindAt = Math.max(nowMs, startsAt - DEFAULT_REMIND_BEFORE_MS);
    }

    const event = this.eventRepo.createEvent({
      guildId: input.guildId,
      channelId: input.channelId,
      creatorId: input.creatorId,
      title,
      description,
      location: input.location?.trim() || null,
      startsAt,
      remindAt,
      capacity: input.maxAttendees ?? null,
    });

    return {
      event,
      payload: this.buildEventPayload(event),
    };
  }

  setMessageId(eventId: string, messageId: string): void {
    this.eventRepo.setMessageId(eventId, messageId);
  }

  buildEventPayload(event: EventRecord): {
    embeds: [EmbedBuilder];
    components: [ActionRowBuilder<ButtonBuilder>];
  } {
    const rsvps = this.eventRepo.getRsvps(event.id);
    const goingUsers = rsvps
      .filter((r) => r.status === 'going')
      .map((r) => r.userId);
    const maybeUsers = rsvps
      .filter((r) => r.status === 'maybe')
      .map((r) => r.userId);
    const declinedUsers = rsvps
      .filter((r) => r.status === 'declined')
      .map((r) => r.userId);

    const formatUsers = (ids: readonly string[]) =>
      truncateMentionList(ids, MAX_EMBED_FIELD_LENGTH);

    const capLabel =
      event.capacity !== null
        ? `${goingUsers.length} / ${event.capacity}`
        : `${goingUsers.length} (Unlimited)`;

    const titlePrefix = event.cancelled ? '[CANCELLED] ' : '📅 ';
    const embed = createBaseEmbed({
      title: `${titlePrefix}${event.title}`,
      description: event.description ?? undefined,
      color: event.cancelled ? COLORS.neutral : COLORS.primary,
      footer: `Event ID: ${event.id} • Host: ${event.creatorId}`,
    }).addFields(
      {
        name: 'Starts',
        value: `${formatDiscordTimestamp(event.startsAt, 'F')} (${formatDiscordTimestamp(event.startsAt, 'R')})`,
        inline: false,
      },
      { name: 'Capacity', value: capLabel, inline: true },
      {
        name: `Going (${goingUsers.length})`,
        value: formatUsers(goingUsers),
        inline: true,
      },
      {
        name: `Maybe (${maybeUsers.length})`,
        value: formatUsers(maybeUsers),
        inline: true,
      },
      {
        name: `Declined (${declinedUsers.length})`,
        value: formatUsers(declinedUsers),
        inline: true,
      },
    );

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`gp:evt:rsvp:${event.id}:going`)
        .setLabel('Going')
        .setStyle(ButtonStyle.Success)
        .setDisabled(event.cancelled),
      new ButtonBuilder()
        .setCustomId(`gp:evt:rsvp:${event.id}:maybe`)
        .setLabel('Maybe')
        .setStyle(ButtonStyle.Primary)
        .setDisabled(event.cancelled),
      new ButtonBuilder()
        .setCustomId(`gp:evt:rsvp:${event.id}:declined`)
        .setLabel('Declined')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(event.cancelled),
      new ButtonBuilder()
        .setCustomId(`gp:evt:cancel:${event.id}`)
        .setLabel('Cancel Event')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(event.cancelled),
    );

    return { embeds: [embed], components: [row] };
  }

  handleRsvp(
    eventId: string,
    userId: string,
    status: RsvpStatus,
    guildId?: string,
  ): {
    newStatus: RsvpStatus | null;
    payload: ReturnType<EventService['buildEventPayload']>;
  } {
    const event = this.eventRepo.getById(eventId);
    if (!event || (guildId && event.guildId !== guildId)) {
      throw new NotFoundError(
        `Event "${eventId}" was not found.`,
        'EVENT_NOT_FOUND',
      );
    }
    if (event.cancelled) {
      throw new StateError(
        'This event has been cancelled.',
        'EVENT_CANCELLED',
      );
    }
    if (event.startsAt <= this.now().getTime()) {
      throw new StateError(
        'RSVPs are closed because this event has already started.',
        'EVENT_STARTED',
      );
    }

    const res = this.eventRepo.toggleOrSetRsvp(
      event.id,
      userId,
      status,
      event.capacity,
    );

    return {
      newStatus: res.status,
      payload: this.buildEventPayload(event),
    };
  }

  listEvents(guildId: string, includePast = false): EventRecord[] {
    return this.eventRepo.listByGuild(guildId, {
      includePast,
      nowMs: this.now().getTime(),
    });
  }

  cancelEvent(
    eventId: string,
    actorId: string,
    hasManageGuild: boolean,
    guildId?: string,
  ): {
    event: EventRecord;
    payload: ReturnType<EventService['buildEventPayload']>;
  } {
    const event = this.eventRepo.getById(eventId);
    if (!event || (guildId && event.guildId !== guildId)) {
      throw new NotFoundError(
        `Event "${eventId}" was not found.`,
        'EVENT_NOT_FOUND',
      );
    }
    if (event.creatorId !== actorId && !hasManageGuild) {
      throw new PermissionDeniedError(
        'Only the event creator or a member with Manage Server can cancel this event.',
      );
    }
    if (event.cancelled) {
      throw new StateError(
        'This event is already cancelled.',
        'EVENT_CANCELLED',
      );
    }

    const cancelled = this.eventRepo.cancelEvent(event.id) ?? {
      ...event,
      cancelled: true,
    };
    return {
      event: cancelled,
      payload: this.buildEventPayload(cancelled),
    };
  }

  private async resolveChannel(
    client: GatewayClient,
    guildId: string,
    channelId: string,
  ): Promise<TextChannelLike | null> {
    const direct =
      client.channels.cache.get(channelId) ??
      (await client.channels.fetch(channelId));
    if (direct) return direct;

    const guild =
      client.guilds.cache.get(guildId) ??
      (client.guilds.fetch ? await client.guilds.fetch(guildId) : null);
    if (!guild) return null;

    return (
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId))
    );
  }

  async sendDueReminders(
    now: Date,
    client: GatewayClient,
  ): Promise<{ events_reminded: number }> {
    const dueEvents = this.eventRepo.findDueReminders(now.getTime());
    let reminded = 0;

    for (const event of dueEvents) {
      if (!this.eventRepo.markReminderSent(event.id)) {
        continue;
      }

      const attendees = this.eventRepo
        .getRsvps(event.id)
        .filter((r) => r.status === 'going' || r.status === 'maybe')
        .map((r) => r.userId);

      const mentions =
        attendees.length > 0
          ? attendees.map((id) => `<@${id}>`).join(' ')
          : undefined;

      const embed = buildInfoEmbed(
        `Upcoming Event: ${event.title}`,
        `${event.description ? `${event.description}\n\n` : ''}Starts ${formatDiscordTimestamp(event.startsAt, 'R')} (${formatDiscordTimestamp(event.startsAt, 'f')}).`,
        `Event ID: ${event.id}`,
      );

      try {
        const channel = await this.resolveChannel(
          client,
          event.guildId,
          event.channelId,
        );
        if (!channel) {
          this.logger.warn('Event reminder channel not found', {
            eventId: event.id,
            channelId: event.channelId,
          });
          continue;
        }
        await channel.send({
          ...(mentions ? { content: mentions, allowedMentions: { users: attendees } } : {}),
          embeds: [embed],
        });
        reminded += 1;
      } catch (err) {
        this.logger.warn('Failed to send event reminder', {
          eventId: event.id,
          channelId: event.channelId,
          err,
        });
      }
    }

    return { events_reminded: reminded };
  }
}
