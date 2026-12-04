import { randomUUID } from 'node:crypto';
import { StateError } from '../../config/errors.js';
import { normalizeRow, normalizeRows, type AppDatabase } from '../database.js';
import type { GuildConfigRepo } from './guildConfigRepo.js';

export type RsvpStatus = 'going' | 'maybe' | 'declined';

export interface EventRecord {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string | null;
  creatorId: string;
  title: string;
  description: string | null;
  location: string | null;
  startsAt: number;
  remindAt: number | null;
  capacity: number | null;
  reminderSent: boolean;
  cancelled: boolean;
  createdAt: string;
}

export interface EventRsvpRecord {
  eventId: string;
  userId: string;
  status: RsvpStatus;
  updatedAt: string;
}

export interface RsvpCounts {
  going: number;
  maybe: number;
  declined: number;
}

interface RawEventRow extends Record<string, unknown> {
  id: string;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  creator_id: string;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: number;
  remind_at: number | null;
  capacity: number | null;
  reminder_sent: number;
  cancelled: number;
  created_at: string;
}

interface RawEventRsvpRow extends Record<string, unknown> {
  event_id: string;
  user_id: string;
  status: RsvpStatus;
  updated_at: string;
}

function mapEvent(row: RawEventRow): EventRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    creatorId: row.creator_id,
    title: row.title,
    description: row.description,
    location: row.location,
    startsAt: Number(row.starts_at),
    remindAt: row.remind_at !== null && row.remind_at !== undefined ? Number(row.remind_at) : null,
    capacity: row.capacity !== null && row.capacity !== undefined ? Number(row.capacity) : null,
    reminderSent: Boolean(row.reminder_sent),
    cancelled: Boolean(row.cancelled),
    createdAt: row.created_at,
  };
}

function mapRsvp(row: RawEventRsvpRow): EventRsvpRecord {
  return {
    eventId: row.event_id,
    userId: row.user_id,
    status: row.status,
    updatedAt: row.updated_at,
  };
}

export class EventRepo {
  constructor(
    private readonly db: AppDatabase,
    private readonly guildConfigRepo: GuildConfigRepo,
  ) {}

  createEvent(input: {
    id?: string;
    guildId: string;
    channelId: string;
    messageId?: string | null;
    creatorId: string;
    title: string;
    description?: string | null;
    location?: string | null;
    startsAt: number;
    remindAt?: number | null;
    capacity?: number | null;
  }): EventRecord {
    this.guildConfigRepo.ensure(input.guildId);
    const id = input.id ?? `evt-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO events (
          id, guild_id, channel_id, message_id, creator_id, title,
          description, location, starts_at, remind_at, capacity,
          reminder_sent, cancelled, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
      )
      .run(
        id,
        input.guildId,
        input.channelId,
        input.messageId ?? null,
        input.creatorId,
        input.title,
        input.description ?? null,
        input.location ?? null,
        input.startsAt,
        input.remindAt ?? null,
        input.capacity ?? null,
        nowIso,
      );

    const created = this.getById(id);
    if (!created) {
      throw new Error(`Failed to create event ${id}`);
    }
    return created;
  }

  getById(eventId: string): EventRecord | undefined {
    const raw = normalizeRow<RawEventRow>(
      this.db.prepare('SELECT * FROM events WHERE id = ?').get(eventId),
    );
    return raw ? mapEvent(raw) : undefined;
  }

  setMessageId(eventId: string, messageId: string): void {
    this.db
      .prepare('UPDATE events SET message_id = ? WHERE id = ?')
      .run(messageId, eventId);
  }

  listByGuild(
    guildId: string,
    opts: { includePast?: boolean; nowMs?: number } = {},
  ): EventRecord[] {
    const includePast = opts.includePast ?? false;
    const nowMs = opts.nowMs ?? Date.now();
    const rows = includePast
      ? normalizeRows<RawEventRow>(
          this.db
            .prepare(
              'SELECT * FROM events WHERE guild_id = ? ORDER BY starts_at ASC',
            )
            .all(guildId),
        )
      : normalizeRows<RawEventRow>(
          this.db
            .prepare(
              `SELECT * FROM events
               WHERE guild_id = ? AND cancelled = 0 AND starts_at >= ?
               ORDER BY starts_at ASC`,
            )
            .all(guildId, nowMs),
        );
    return rows.map(mapEvent);
  }

  cancelEvent(eventId: string): EventRecord | undefined {
    this.db
      .prepare('UPDATE events SET cancelled = 1 WHERE id = ?')
      .run(eventId);
    return this.getById(eventId);
  }

  findDueReminders(nowMs: number): EventRecord[] {
    const rows = normalizeRows<RawEventRow>(
      this.db
        .prepare(
          `SELECT * FROM events
           WHERE cancelled = 0
             AND reminder_sent = 0
             AND COALESCE(remind_at, starts_at - 900000) <= ?
           ORDER BY starts_at ASC`,
        )
        .all(nowMs),
    );
    return rows.map(mapEvent);
  }

  markReminderSent(eventId: string): boolean {
    const res = this.db
      .prepare(
        'UPDATE events SET reminder_sent = 1 WHERE id = ? AND reminder_sent = 0',
      )
      .run(eventId);
    return Number(res.changes ?? 0) > 0;
  }

  getRsvp(eventId: string, userId: string): EventRsvpRecord | undefined {
    const raw = normalizeRow<RawEventRsvpRow>(
      this.db
        .prepare(
          'SELECT * FROM event_rsvps WHERE event_id = ? AND user_id = ?',
        )
        .get(eventId, userId),
    );
    return raw ? mapRsvp(raw) : undefined;
  }

  toggleOrSetRsvp(
    eventId: string,
    userId: string,
    status: RsvpStatus,
    capacity: number | null,
  ): { status: RsvpStatus | null; counts: RsvpCounts } {
    return this.db.transaction(() => {
      const current = this.getRsvp(eventId, userId);

      if (current?.status === status) {
        this.db
          .prepare(
            'DELETE FROM event_rsvps WHERE event_id = ? AND user_id = ?',
          )
          .run(eventId, userId);
        return {
          status: null,
          counts: this.countByStatus(eventId),
        };
      }

      if (status === 'going' && capacity !== null && current?.status !== 'going') {
        const row = this.db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM event_rsvps
             WHERE event_id = ? AND status = 'going'`,
          )
          .get(eventId) as { cnt: number } | undefined;
        const goingCount = Number(row?.cnt ?? 0);
        if (goingCount >= capacity) {
          throw new StateError(
            `This event has reached its maximum capacity (${capacity}).`,
            'CAPACITY_FULL',
          );
        }
      }

      const nowIso = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO event_rsvps (event_id, user_id, status, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(event_id, user_id) DO UPDATE SET
             status = excluded.status,
             updated_at = excluded.updated_at`,
        )
        .run(eventId, userId, status, nowIso);

      return {
        status,
        counts: this.countByStatus(eventId),
      };
    });
  }

  getRsvps(eventId: string): EventRsvpRecord[] {
    const rows = normalizeRows<RawEventRsvpRow>(
      this.db
        .prepare(
          'SELECT * FROM event_rsvps WHERE event_id = ? ORDER BY updated_at ASC',
        )
        .all(eventId),
    );
    return rows.map(mapRsvp);
  }

  countByStatus(eventId: string): RsvpCounts {
    const rows = normalizeRows<{ status: RsvpStatus; cnt: number }>(
      this.db
        .prepare(
          'SELECT status, COUNT(*) AS cnt FROM event_rsvps WHERE event_id = ? GROUP BY status',
        )
        .all(eventId),
    );
    const counts: RsvpCounts = { going: 0, maybe: 0, declined: 0 };
    for (const row of rows) {
      counts[row.status] = Number(row.cnt);
    }
    return counts;
  }
}
