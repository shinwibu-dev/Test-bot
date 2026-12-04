import { randomUUID } from 'node:crypto';
import type { RepeatInterval } from '../../utils/time.js';
import { normalizeRow, normalizeRows, type AppDatabase } from '../database.js';
import type { GuildConfigRepo } from './guildConfigRepo.js';

export type ReminderStatus = 'pending' | 'sent' | 'cancelled' | 'failed';
export type AnnouncementStatus =
  | 'scheduled'
  | 'pending'
  | 'sent'
  | 'cancelled'
  | 'failed';

export interface ReminderRecord {
  id: string;
  userId: string;
  guildId: string | null;
  channelId: string | null;
  isDm: boolean;
  message: string;
  timezone: string;
  remindAt: number;
  repeatInterval: RepeatInterval | null;
  status: ReminderStatus;
  failureReason: string | null;
  createdAt: string;
}

export interface AnnouncementRecord {
  id: string;
  guildId: string;
  channelId: string;
  creatorId: string;
  title: string | null;
  content: string;
  mentionRoleId: string | null;
  timezone: string;
  publishAt: number;
  repeatInterval: RepeatInterval | null;
  status: AnnouncementStatus;
  failureReason: string | null;
  createdAt: string;
}

interface RawReminderRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  guild_id: string | null;
  channel_id: string | null;
  is_dm: number;
  message: string;
  timezone: string;
  remind_at: number;
  repeat_interval: RepeatInterval | null;
  status: ReminderStatus;
  failure_reason: string | null;
  created_at: string;
}

interface RawAnnouncementRow extends Record<string, unknown> {
  id: string;
  guild_id: string;
  channel_id: string;
  creator_id: string;
  title: string | null;
  content: string;
  mention_role_id: string | null;
  timezone: string;
  publish_at: number;
  repeat_interval: RepeatInterval | null;
  status: AnnouncementStatus;
  failure_reason: string | null;
  created_at: string;
}

function mapReminder(row: RawReminderRow): ReminderRecord {
  return {
    id: row.id,
    userId: row.user_id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    isDm: Boolean(row.is_dm),
    message: row.message,
    timezone: row.timezone,
    remindAt: Number(row.remind_at),
    repeatInterval: row.repeat_interval,
    status: row.status,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
  };
}

function mapAnnouncement(row: RawAnnouncementRow): AnnouncementRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    creatorId: row.creator_id,
    title: row.title,
    content: row.content,
    mentionRoleId: row.mention_role_id,
    timezone: row.timezone ?? 'UTC',
    publishAt: Number(row.publish_at),
    repeatInterval: row.repeat_interval ?? null,
    status: row.status,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
  };
}

export class ReminderRepo {
  constructor(
    private readonly db: AppDatabase,
    private readonly guildConfigRepo: GuildConfigRepo,
  ) {}

  createReminder(input: {
    id?: string;
    userId: string;
    guildId?: string | null;
    channelId?: string | null;
    isDm: boolean;
    message: string;
    timezone: string;
    remindAt: number;
    repeatInterval?: RepeatInterval | null;
  }): ReminderRecord {
    if (input.guildId) {
      this.guildConfigRepo.ensure(input.guildId);
    }
    const id = input.id ?? `rem-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO reminders (
          id, user_id, guild_id, channel_id, is_dm, message,
          timezone, remind_at, repeat_interval, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        id,
        input.userId,
        input.guildId ?? null,
        input.channelId ?? null,
        input.isDm ? 1 : 0,
        input.message,
        input.timezone,
        input.remindAt,
        input.repeatInterval ?? null,
        nowIso,
      );

    const created = this.getReminderById(id);
    if (!created) {
      throw new Error(`Failed to create reminder ${id}`);
    }
    return created;
  }

  getReminderById(id: string): ReminderRecord | undefined {
    const raw = normalizeRow<RawReminderRow>(
      this.db.prepare('SELECT * FROM reminders WHERE id = ?').get(id),
    );
    return raw ? mapReminder(raw) : undefined;
  }

  countActiveByUser(userId: string): number {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM reminders WHERE user_id = ? AND status = 'pending'",
      )
      .get(userId) as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  listActiveByUser(userId: string): ReminderRecord[] {
    const rows = normalizeRows<RawReminderRow>(
      this.db
        .prepare(
          "SELECT * FROM reminders WHERE user_id = ? AND status = 'pending' ORDER BY remind_at ASC",
        )
        .all(userId),
    );
    return rows.map(mapReminder);
  }

  cancelReminder(id: string): boolean {
    const res = this.db
      .prepare(
        "UPDATE reminders SET status = 'cancelled' WHERE id = ? AND status = 'pending'",
      )
      .run(id);
    return Number(res.changes ?? 0) > 0;
  }

  findDueReminders(nowMs: number): ReminderRecord[] {
    const rows = normalizeRows<RawReminderRow>(
      this.db
        .prepare(
          "SELECT * FROM reminders WHERE status = 'pending' AND remind_at <= ? ORDER BY remind_at ASC",
        )
        .all(nowMs),
    );
    return rows.map(mapReminder);
  }

  markReminderSent(id: string): void {
    this.db
      .prepare("UPDATE reminders SET status = 'sent' WHERE id = ?")
      .run(id);
  }

  rescheduleReminder(id: string, nextRemindAtMs: number): void {
    this.db
      .prepare(
        "UPDATE reminders SET remind_at = ?, status = 'pending' WHERE id = ?",
      )
      .run(nextRemindAtMs, id);
  }

  markReminderFailed(id: string, reason: string): void {
    this.db
      .prepare(
        "UPDATE reminders SET status = 'failed', failure_reason = ? WHERE id = ?",
      )
      .run(reason, id);
  }
}

export class AnnouncementRepo {
  constructor(
    private readonly db: AppDatabase,
    private readonly guildConfigRepo: GuildConfigRepo,
  ) {}

  createAnnouncement(input: {
    id?: string;
    guildId: string;
    channelId: string;
    creatorId: string;
    title?: string | null;
    content: string;
    mentionRoleId?: string | null;
    timezone: string;
    publishAt: number;
    repeatInterval?: RepeatInterval | null;
  }): AnnouncementRecord {
    this.guildConfigRepo.ensure(input.guildId);
    const id = input.id ?? `ann-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO announcements (
          id, guild_id, channel_id, creator_id, title, content,
          mention_role_id, timezone, publish_at, repeat_interval, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?)`,
      )
      .run(
        id,
        input.guildId,
        input.channelId,
        input.creatorId,
        input.title ?? null,
        input.content,
        input.mentionRoleId ?? null,
        input.timezone,
        input.publishAt,
        input.repeatInterval ?? null,
        nowIso,
      );

    const created = this.getAnnouncementById(id);
    if (!created) {
      throw new Error(`Failed to create announcement ${id}`);
    }
    return created;
  }

  getAnnouncementById(id: string): AnnouncementRecord | undefined {
    const raw = normalizeRow<RawAnnouncementRow>(
      this.db.prepare('SELECT * FROM announcements WHERE id = ?').get(id),
    );
    return raw ? mapAnnouncement(raw) : undefined;
  }

  listScheduledByGuild(guildId: string): AnnouncementRecord[] {
    const rows = normalizeRows<RawAnnouncementRow>(
      this.db
        .prepare(
          `SELECT * FROM announcements
           WHERE guild_id = ? AND status IN ('scheduled', 'pending')
           ORDER BY publish_at ASC`,
        )
        .all(guildId),
    );
    return rows.map(mapAnnouncement);
  }

  cancelAnnouncement(id: string): boolean {
    const res = this.db
      .prepare(
        `UPDATE announcements SET status = 'cancelled'
         WHERE id = ? AND status IN ('scheduled', 'pending')`,
      )
      .run(id);
    return Number(res.changes ?? 0) > 0;
  }

  findDueAnnouncements(nowMs: number): AnnouncementRecord[] {
    const rows = normalizeRows<RawAnnouncementRow>(
      this.db
        .prepare(
          `SELECT * FROM announcements
           WHERE status IN ('scheduled', 'pending') AND publish_at <= ?
           ORDER BY publish_at ASC`,
        )
        .all(nowMs),
    );
    return rows.map(mapAnnouncement);
  }

  markAnnouncementSent(id: string): void {
    this.db
      .prepare("UPDATE announcements SET status = 'sent' WHERE id = ?")
      .run(id);
  }

  rescheduleAnnouncement(id: string, nextPublishAtMs: number): void {
    this.db
      .prepare(
        "UPDATE announcements SET publish_at = ?, status = 'scheduled' WHERE id = ?",
      )
      .run(nextPublishAtMs, id);
  }

  markAnnouncementFailed(id: string, reason: string): void {
    this.db
      .prepare(
        "UPDATE announcements SET status = 'failed', failure_reason = ? WHERE id = ?",
      )
      .run(reason, id);
  }
}
