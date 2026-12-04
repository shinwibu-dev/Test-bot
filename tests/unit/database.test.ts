import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ValidationError } from '../../src/config/errors.js';
import { openDatabase, type AppDatabase } from '../../src/storage/database.js';
import {
  EXPECTED_TABLES,
  LATEST_SCHEMA_VERSION,
  runMigrations,
} from '../../src/storage/migrations.js';
import { GuildConfigRepo } from '../../src/storage/repositories/guildConfigRepo.js';

const openDbs: AppDatabase[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) {
    if (!db.isClosed()) {
      db.close();
    }
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SQLite Persistence & Migrations', () => {
  it('creates all 16 tables idempotently in :memory: DB', () => {
    const db = openDatabase(':memory:');
    openDbs.push(db);

    const v1 = runMigrations(db);
    const v2 = runMigrations(db);

    expect(v1).toBe(LATEST_SCHEMA_VERSION);
    expect(v2).toBe(LATEST_SCHEMA_VERSION);

    const rows = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all() as Array<{ name: string }>;
    const tableNames = rows.map((r) => r.name);

    for (const expected of EXPECTED_TABLES) {
      expect(tableNames).toContain(expected);
    }
    expect(tableNames).toHaveLength(16);
  });

  it('enables WAL and foreign keys on file-backed DB and supports nested savepoints', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guildpulse-db-test-'));
    tempDirs.push(dir);
    const dbPath = path.join(dir, 'nested', 'guildpulse.db');

    const db = openDatabase(dbPath);
    openDbs.push(db);
    runMigrations(db);

    expect(fs.existsSync(dbPath)).toBe(true);

    const fkRow = db.prepare('PRAGMA foreign_keys;').get() as {
      foreign_keys?: number;
    };
    expect(fkRow.foreign_keys).toBe(1);

    const journalRow = db.prepare('PRAGMA journal_mode;').get() as {
      journal_mode?: string;
    };
    expect(journalRow.journal_mode?.toLowerCase()).toBe('wal');

    // Foreign key rejection: vote for non-existent poll fails
    expect(() =>
      db
        .prepare(
          `INSERT INTO poll_votes (poll_id, user_id, option_index, voted_at)
           VALUES ('missing-poll', 'u1', 0, '2026-01-01T00:00:00Z')`,
        )
        .run(),
    ).toThrow();

    // Transaction rollback + nested savepoint isolation
    db.transaction(() => {
      db.prepare(
        `INSERT INTO guild_configs (guild_id, timezone, created_at, updated_at)
         VALUES ('g1', 'UTC', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
      ).run();

      expect(() =>
        db.transaction(() => {
          db.prepare(
            `INSERT INTO guild_configs (guild_id, timezone, created_at, updated_at)
             VALUES ('g2', 'UTC', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
          ).run();
          throw new Error('Abort inner savepoint');
        }),
      ).toThrow('Abort inner savepoint');
    });

    expect(
      db.prepare("SELECT guild_id FROM guild_configs WHERE guild_id = 'g1'").get(),
    ).toBeDefined();
    expect(
      db.prepare("SELECT guild_id FROM guild_configs WHERE guild_id = 'g2'").get(),
    ).toBeUndefined();
  });

  it('manages guild configs via GuildConfigRepo and normalizes rows', () => {
    const db = openDatabase(':memory:');
    openDbs.push(db);
    runMigrations(db);

    const repo = new GuildConfigRepo(db, 'UTC');
    expect(repo.getById('guild-1')).toBeUndefined();
    expect(repo.isModuleEnabled('guild-1', 'leveling')).toBe(true);

    const created = repo.ensure('guild-1');
    expect(Object.getPrototypeOf(created)).toBe(Object.prototype);
    expect(created.guildId).toBe('guild-1');
    expect(created.timezone).toBe('UTC');
    expect(created.logChannelId).toBeNull();

    const tzUpdated = repo.setTimezone('guild-1', 'Europe/London');
    expect(tzUpdated.timezone).toBe('Europe/London');
    expect(() => repo.setTimezone('guild-1', 'Bad/Zone')).toThrow(
      ValidationError,
    );

    const logUpdated = repo.setLogChannel('guild-1', 'chan-log-1');
    expect(logUpdated.logChannelId).toBe('chan-log-1');
    expect(repo.setLogChannel('guild-1', null).logChannelId).toBeNull();

    repo.setModuleEnabled('guild-1', 'polls', false);
    expect(repo.isModuleEnabled('guild-1', 'polls')).toBe(false);
    expect(repo.isModuleEnabled('guild-1', 'events')).toBe(true);
    expect(repo.isModuleEnabled('guild-1', 'core')).toBe(true);

    expect(() => repo.setModuleEnabled('guild-1', 'core', false)).toThrow(
      ValidationError,
    );

    const updated = repo.updateGuildConfig('guild-1', {
      xpCooldownSeconds: 30,
      starboardThreshold: 5,
      automodEnabled: true,
      automodBlockedWords: ['spamword'],
    });
    expect(updated.xpCooldownSeconds).toBe(30);
    expect(updated.starboardThreshold).toBe(5);
    expect(updated.automodEnabled).toBe(true);
    expect(updated.automodBlockedWords).toEqual(['spamword']);
  });

  it('enforces foreign keys on all 10 guild-scoped tables and cascades DELETE FROM guild_configs', () => {
    const db = openDatabase(':memory:');
    openDbs.push(db);
    runMigrations(db);

    const orphanGuild = 'missing-guild';
    const nowIso = '2026-01-01T00:00:00.000Z';

    // Orphan inserts must fail with FOREIGN KEY constraint error
    expect(() =>
      db
        .prepare(
          `INSERT INTO user_levels (guild_id, user_id, updated_at) VALUES (?, 'u1', ?)`,
        )
        .run(orphanGuild, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    expect(() =>
      db
        .prepare(
          `INSERT INTO level_rewards (guild_id, level, role_id, created_at) VALUES (?, 5, 'r1', ?)`,
        )
        .run(orphanGuild, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    expect(() =>
      db
        .prepare(
          `INSERT INTO polls (id, guild_id, channel_id, creator_id, question, options_json, created_at)
           VALUES ('p-orphan', ?, 'c1', 'u1', 'Q?', '["A","B"]', ?)`,
        )
        .run(orphanGuild, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    expect(() =>
      db
        .prepare(
          `INSERT INTO events (id, guild_id, channel_id, creator_id, title, starts_at, created_at)
           VALUES ('e-orphan', ?, 'c1', 'u1', 'Meetup', 1800000000000, ?)`,
        )
        .run(orphanGuild, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    expect(() =>
      db
        .prepare(
          `INSERT INTO announcements (id, guild_id, channel_id, creator_id, content, publish_at, created_at)
           VALUES ('a-orphan', ?, 'c1', 'u1', 'Hello', 1800000000000, ?)`,
        )
        .run(orphanGuild, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    expect(() =>
      db
        .prepare(
          `INSERT INTO role_panels (id, guild_id, title, created_at)
           VALUES ('rp-orphan', ?, 'Roles', ?)`,
        )
        .run(orphanGuild, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    expect(() =>
      db
        .prepare(
          `INSERT INTO starboard_posts (guild_id, source_channel_id, source_message_id, starboard_channel_id, starboard_message_id, author_id, star_count, created_at, updated_at)
           VALUES (?, 'c1', 'm1', 'sb1', 'sbm1', 'u1', 3, ?, ?)`,
        )
        .run(orphanGuild, nowIso, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    expect(() =>
      db
        .prepare(
          `INSERT INTO tickets (id, guild_id, ticket_number, channel_id, thread_id, opener_id, subject, created_at)
           VALUES ('t-orphan', ?, 1, 'c1', 'th1', 'u1', 'Help', ?)`,
        )
        .run(orphanGuild, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    expect(() =>
      db
        .prepare(
          `INSERT INTO mod_cases (guild_id, case_number, target_user_id, moderator_id, action, reason, created_at)
           VALUES (?, 1, 'u2', 'u1', 'warn', 'test', ?)`,
        )
        .run(orphanGuild, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    expect(() =>
      db
        .prepare(
          `INSERT INTO tags (guild_id, name, content, author_id, created_at, updated_at)
           VALUES (?, 'faq', 'Answer', 'u1', ?, ?)`,
        )
        .run(orphanGuild, nowIso, nowIso),
    ).toThrow(/FOREIGN KEY/i);

    // Ensure parent guild exists, populate all 10 child tables + 3 grandchild tables, then delete guild_configs
    const repo = new GuildConfigRepo(db);
    repo.ensure('guild-cascade');

    db.prepare(
      `INSERT INTO user_levels (guild_id, user_id, xp, level, updated_at) VALUES ('guild-cascade', 'u1', 100, 1, ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO level_rewards (guild_id, level, role_id, created_at) VALUES ('guild-cascade', 5, 'r1', ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO polls (id, guild_id, channel_id, creator_id, question, options_json, created_at)
       VALUES ('p1', 'guild-cascade', 'c1', 'u1', 'Q?', '["A","B"]', ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO poll_votes (poll_id, user_id, option_index, voted_at) VALUES ('p1', 'u1', 0, ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO events (id, guild_id, channel_id, creator_id, title, starts_at, created_at)
       VALUES ('e1', 'guild-cascade', 'c1', 'u1', 'Evt', 1800000000000, ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO event_rsvps (event_id, user_id, status, updated_at) VALUES ('e1', 'u1', 'going', ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO announcements (id, guild_id, channel_id, creator_id, content, publish_at, created_at)
       VALUES ('a1', 'guild-cascade', 'c1', 'u1', 'Hi', 1800000000000, ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO role_panels (id, guild_id, title, created_at) VALUES ('rp1', 'guild-cascade', 'Roles', ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO role_panel_items (panel_id, role_id, label) VALUES ('rp1', 'r1', 'Role 1')`,
    ).run();
    db.prepare(
      `INSERT INTO starboard_posts (guild_id, source_channel_id, source_message_id, starboard_channel_id, starboard_message_id, author_id, star_count, created_at, updated_at)
       VALUES ('guild-cascade', 'c1', 'm1', 'sb1', 'sbm1', 'u1', 3, ?, ?)`,
    ).run(nowIso, nowIso);
    db.prepare(
      `INSERT INTO tickets (id, guild_id, ticket_number, channel_id, thread_id, opener_id, subject, created_at)
       VALUES ('t1', 'guild-cascade', 1, 'c1', 'th1', 'u1', 'Help', ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO mod_cases (guild_id, case_number, target_user_id, moderator_id, action, reason, created_at)
       VALUES ('guild-cascade', 1, 'u2', 'u1', 'warn', 'test', ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO tags (guild_id, name, content, author_id, created_at, updated_at)
       VALUES ('guild-cascade', 'faq', 'Answer', 'u1', ?, ?)`,
    ).run(nowIso, nowIso);

    db.prepare('DELETE FROM guild_configs WHERE guild_id = ?').run('guild-cascade');

    for (const table of [
      'user_levels',
      'level_rewards',
      'polls',
      'poll_votes',
      'events',
      'event_rsvps',
      'announcements',
      'role_panels',
      'role_panel_items',
      'starboard_posts',
      'tickets',
      'mod_cases',
      'tags',
    ]) {
      const countRow = db
        .prepare(`SELECT COUNT(*) AS cnt FROM ${table}`)
        .get() as { cnt: number };
      expect(countRow.cnt, `expected 0 rows in ${table} after cascade delete`).toBe(0);
    }
  });

  it('supports failed status and failure_reason on reminders and announcements', () => {
    const db = openDatabase(':memory:');
    openDbs.push(db);
    runMigrations(db);

    const repo = new GuildConfigRepo(db);
    repo.ensure('guild-1');

    const nowIso = '2026-01-01T00:00:00.000Z';

    db.prepare(
      `INSERT INTO reminders (id, user_id, is_dm, message, remind_at, status, failure_reason, created_at)
       VALUES ('rem-1', 'u1', 1, 'Ping', 1800000000000, 'failed', 'DM closed', ?)`,
    ).run(nowIso);

    const remRow = db
      .prepare('SELECT status, failure_reason FROM reminders WHERE id = ?')
      .get('rem-1') as { status: string; failure_reason: string | null };
    expect(remRow.status).toBe('failed');
    expect(remRow.failure_reason).toBe('DM closed');

    db.prepare(
      `INSERT INTO announcements (id, guild_id, channel_id, creator_id, content, publish_at, status, failure_reason, created_at)
       VALUES ('ann-1', 'guild-1', 'c1', 'u1', 'News', 1800000000000, 'failed', 'Channel deleted', ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO announcements (id, guild_id, channel_id, creator_id, content, publish_at, status, created_at)
       VALUES ('ann-2', 'guild-1', 'c1', 'u1', 'Pending News', 1800000000000, 'pending', ?)`,
    ).run(nowIso);

    const annRow = db
      .prepare('SELECT status, failure_reason FROM announcements WHERE id = ?')
      .get('ann-1') as { status: string; failure_reason: string | null };
    expect(annRow.status).toBe('failed');
    expect(annRow.failure_reason).toBe('Channel deleted');

    expect(() =>
      db
        .prepare(
          `INSERT INTO reminders (id, user_id, is_dm, message, remind_at, status, created_at)
           VALUES ('rem-bad', 'u1', 1, 'Ping', 1800000000000, 'invalid_status', ?)`,
        )
        .run(nowIso),
    ).toThrow(/CHECK constraint/i);
  });
});
