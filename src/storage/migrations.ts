import type { AppDatabase } from './database.js';

export interface Migration {
  version: number;
  name: string;
  up: (db: AppDatabase) => void;
}

export const EXPECTED_TABLES = [
  'guild_configs',
  'user_levels',
  'level_rewards',
  'polls',
  'poll_votes',
  'events',
  'event_rsvps',
  'reminders',
  'announcements',
  'role_panels',
  'role_panel_items',
  'starboard_posts',
  'tickets',
  'mod_cases',
  'tags',
  'notes',
] as const;

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: 'initial_16_table_schema',
    up(db: AppDatabase) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS guild_configs (
          guild_id TEXT PRIMARY KEY,
          timezone TEXT NOT NULL DEFAULT 'UTC',
          log_channel_id TEXT,
          modules_json TEXT NOT NULL DEFAULT '{}',
          xp_cooldown_seconds INTEGER NOT NULL DEFAULT 60,
          xp_min INTEGER NOT NULL DEFAULT 15,
          xp_max INTEGER NOT NULL DEFAULT 25,
          xp_announce_channel_id TEXT,
          xp_ignored_channels_json TEXT NOT NULL DEFAULT '[]',
          starboard_channel_id TEXT,
          starboard_threshold INTEGER NOT NULL DEFAULT 3,
          starboard_emoji TEXT NOT NULL DEFAULT '⭐',
          starboard_self_star INTEGER NOT NULL DEFAULT 0,
          welcome_channel_id TEXT,
          welcome_message TEXT,
          goodbye_channel_id TEXT,
          goodbye_message TEXT,
          welcome_auto_role_id TEXT,
          ticket_channel_id TEXT,
          ticket_staff_role_id TEXT,
          ticket_counter INTEGER NOT NULL DEFAULT 0,
          automod_enabled INTEGER NOT NULL DEFAULT 0,
          automod_blocked_words_json TEXT NOT NULL DEFAULT '[]',
          automod_block_invites INTEGER NOT NULL DEFAULT 0,
          automod_block_links INTEGER NOT NULL DEFAULT 0,
          automod_max_mentions INTEGER NOT NULL DEFAULT 0,
          automod_caps_threshold INTEGER NOT NULL DEFAULT 0,
          automod_spam_limit INTEGER NOT NULL DEFAULT 5,
          automod_spam_window_seconds INTEGER NOT NULL DEFAULT 10,
          automod_exempt_channels_json TEXT NOT NULL DEFAULT '[]',
          automod_warn_threshold INTEGER NOT NULL DEFAULT 3,
          automod_timeout_minutes INTEGER NOT NULL DEFAULT 10,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS user_levels (
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          xp INTEGER NOT NULL DEFAULT 0,
          level INTEGER NOT NULL DEFAULT 0,
          total_messages INTEGER NOT NULL DEFAULT 0,
          voice_minutes INTEGER NOT NULL DEFAULT 0,
          last_xp_at INTEGER NOT NULL DEFAULT 0,
          daily_streak INTEGER NOT NULL DEFAULT 0,
          last_daily_date TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (guild_id, user_id)
        );
        CREATE INDEX IF NOT EXISTS idx_user_levels_rank
          ON user_levels (guild_id, xp DESC, level DESC);

        CREATE TABLE IF NOT EXISTS level_rewards (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          level INTEGER NOT NULL,
          role_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE (guild_id, level)
        );

        CREATE TABLE IF NOT EXISTS polls (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          channel_id TEXT NOT NULL,
          message_id TEXT,
          creator_id TEXT NOT NULL,
          question TEXT NOT NULL,
          options_json TEXT NOT NULL,
          multi_select INTEGER NOT NULL DEFAULT 0,
          anonymous INTEGER NOT NULL DEFAULT 0,
          closes_at INTEGER,
          closed INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_polls_due
          ON polls (closed, closes_at);

        CREATE TABLE IF NOT EXISTS poll_votes (
          poll_id TEXT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          option_index INTEGER NOT NULL,
          voted_at TEXT NOT NULL,
          PRIMARY KEY (poll_id, user_id, option_index)
        );

        CREATE TABLE IF NOT EXISTS events (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          channel_id TEXT NOT NULL,
          message_id TEXT,
          creator_id TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          location TEXT,
          starts_at INTEGER NOT NULL,
          capacity INTEGER,
          reminder_sent INTEGER NOT NULL DEFAULT 0,
          cancelled INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_due
          ON events (cancelled, reminder_sent, starts_at);

        CREATE TABLE IF NOT EXISTS event_rsvps (
          event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN ('going', 'maybe', 'declined')),
          updated_at TEXT NOT NULL,
          PRIMARY KEY (event_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS reminders (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          guild_id TEXT,
          channel_id TEXT,
          is_dm INTEGER NOT NULL DEFAULT 0,
          message TEXT NOT NULL,
          timezone TEXT NOT NULL DEFAULT 'UTC',
          remind_at INTEGER NOT NULL,
          repeat_interval TEXT CHECK (repeat_interval IN ('daily', 'weekly', 'monthly') OR repeat_interval IS NULL),
          status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'cancelled', 'failed')),
          failure_reason TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_reminders_due
          ON reminders (status, remind_at);
        CREATE INDEX IF NOT EXISTS idx_reminders_user
          ON reminders (user_id, status);

        CREATE TABLE IF NOT EXISTS announcements (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          channel_id TEXT NOT NULL,
          creator_id TEXT NOT NULL,
          title TEXT,
          content TEXT NOT NULL,
          mention_role_id TEXT,
          publish_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'pending', 'sent', 'cancelled', 'failed')),
          failure_reason TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_announcements_due
          ON announcements (status, publish_at);

        CREATE TABLE IF NOT EXISTS role_panels (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          channel_id TEXT,
          message_id TEXT,
          title TEXT NOT NULL,
          description TEXT,
          mode TEXT NOT NULL DEFAULT 'multiple' CHECK (mode IN ('multiple', 'exclusive')),
          render_style TEXT NOT NULL DEFAULT 'buttons' CHECK (render_style IN ('buttons', 'select')),
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS role_panel_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          panel_id TEXT NOT NULL REFERENCES role_panels(id) ON DELETE CASCADE,
          role_id TEXT NOT NULL,
          label TEXT NOT NULL,
          emoji TEXT,
          description TEXT,
          position INTEGER NOT NULL DEFAULT 0,
          UNIQUE (panel_id, role_id)
        );

        CREATE TABLE IF NOT EXISTS starboard_posts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          source_channel_id TEXT NOT NULL,
          source_message_id TEXT NOT NULL,
          starboard_channel_id TEXT NOT NULL,
          starboard_message_id TEXT NOT NULL,
          author_id TEXT NOT NULL,
          star_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (guild_id, source_message_id)
        );

        CREATE TABLE IF NOT EXISTS tickets (
          id TEXT PRIMARY KEY,
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          ticket_number INTEGER NOT NULL,
          channel_id TEXT NOT NULL,
          thread_id TEXT NOT NULL,
          opener_id TEXT NOT NULL,
          claimer_id TEXT,
          subject TEXT NOT NULL,
          description TEXT,
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'claimed', 'closed')),
          closed_by TEXT,
          close_reason TEXT,
          created_at TEXT NOT NULL,
          closed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_tickets_guild_status
          ON tickets (guild_id, status);

        CREATE TABLE IF NOT EXISTS mod_cases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          case_number INTEGER NOT NULL,
          target_user_id TEXT NOT NULL,
          moderator_id TEXT NOT NULL,
          action TEXT NOT NULL,
          reason TEXT NOT NULL,
          duration_ms INTEGER,
          active INTEGER NOT NULL DEFAULT 1,
          source TEXT NOT NULL DEFAULT 'manual',
          created_at TEXT NOT NULL,
          UNIQUE (guild_id, case_number)
        );
        CREATE INDEX IF NOT EXISTS idx_mod_cases_target
          ON mod_cases (guild_id, target_user_id, active);

        CREATE TABLE IF NOT EXISTS tags (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          guild_id TEXT NOT NULL REFERENCES guild_configs(guild_id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          content TEXT NOT NULL,
          author_id TEXT NOT NULL,
          uses INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (guild_id, name)
        );

        CREATE TABLE IF NOT EXISTS notes (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notes_user
          ON notes (user_id, created_at);
      `);
    },
  },
  {
    version: 2,
    name: 'm2_event_remind_at_and_announcement_repeat',
    up(db: AppDatabase) {
      db.exec(`
        ALTER TABLE events ADD COLUMN remind_at INTEGER;
        ALTER TABLE announcements ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';
        ALTER TABLE announcements ADD COLUMN repeat_interval TEXT CHECK (repeat_interval IN ('daily', 'weekly', 'monthly') OR repeat_interval IS NULL);
        CREATE INDEX IF NOT EXISTS idx_events_remind_due
          ON events (cancelled, reminder_sent, remind_at);
      `);
    },
  },
  {
    version: 3,
    name: 'm3_automod_toggles_and_ticket_message',
    up(db: AppDatabase) {
      db.exec(`
        ALTER TABLE guild_configs ADD COLUMN automod_spam_enabled INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE guild_configs ADD COLUMN automod_words_enabled INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE guild_configs ADD COLUMN automod_exempt_roles_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE tickets ADD COLUMN message_id TEXT;
        CREATE INDEX IF NOT EXISTS idx_starboard_top
          ON starboard_posts (guild_id, star_count DESC);
        CREATE INDEX IF NOT EXISTS idx_mod_cases_guild_created
          ON mod_cases (guild_id, case_number DESC);
      `);
    },
  },
];

export const LATEST_SCHEMA_VERSION =
  MIGRATIONS[MIGRATIONS.length - 1]?.version ?? 0;

export function runMigrations(db: AppDatabase): number {
  const currentVersion = db.getUserVersion();
  const pending = MIGRATIONS.filter((m) => m.version > currentVersion).sort(
    (a, b) => a.version - b.version,
  );

  for (const migration of pending) {
    db.transaction(() => {
      migration.up(db);
      db.setUserVersion(migration.version);
    });
  }

  return db.getUserVersion();
}
