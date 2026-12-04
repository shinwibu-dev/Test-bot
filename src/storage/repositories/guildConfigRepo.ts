import { ValidationError } from '../../config/errors.js';
import type { ModuleId } from '../../discord/types.js';
import { isValidTimeZone } from '../../utils/time.js';
import { normalizeRow, type AppDatabase } from '../database.js';

export interface GuildConfigRecord {
  guildId: string;
  timezone: string;
  logChannelId: string | null;
  modules: Partial<Record<ModuleId, boolean>>;
  xpCooldownSeconds: number;
  xpMin: number;
  xpMax: number;
  xpAnnounceChannelId: string | null;
  xpIgnoredChannels: string[];
  starboardChannelId: string | null;
  starboardThreshold: number;
  starboardEmoji: string;
  starboardSelfStar: boolean;
  welcomeChannelId: string | null;
  welcomeMessage: string | null;
  goodbyeChannelId: string | null;
  goodbyeMessage: string | null;
  welcomeAutoRoleId: string | null;
  ticketChannelId: string | null;
  ticketStaffRoleId: string | null;
  ticketCounter: number;
  automodEnabled: boolean;
  automodBlockedWords: string[];
  automodBlockInvites: boolean;
  automodBlockLinks: boolean;
  automodMaxMentions: number;
  automodCapsThreshold: number;
  automodSpamLimit: number;
  automodSpamWindowSeconds: number;
  automodExemptChannels: string[];
  automodWarnThreshold: number;
  automodTimeoutMinutes: number;
  automodSpamEnabled: boolean;
  automodWordsEnabled: boolean;
  automodExemptRoles: string[];
  createdAt: string;
  updatedAt: string;
}

interface RawGuildConfigRow extends Record<string, unknown> {
  guild_id: string;
  timezone: string;
  log_channel_id: string | null;
  modules_json: string;
  xp_cooldown_seconds: number;
  xp_min: number;
  xp_max: number;
  xp_announce_channel_id: string | null;
  xp_ignored_channels_json: string;
  starboard_channel_id: string | null;
  starboard_threshold: number;
  starboard_emoji: string;
  starboard_self_star: number;
  welcome_channel_id: string | null;
  welcome_message: string | null;
  goodbye_channel_id: string | null;
  goodbye_message: string | null;
  welcome_auto_role_id: string | null;
  ticket_channel_id: string | null;
  ticket_staff_role_id: string | null;
  ticket_counter: number;
  automod_enabled: number;
  automod_blocked_words_json: string;
  automod_block_invites: number;
  automod_block_links: number;
  automod_max_mentions: number;
  automod_caps_threshold: number;
  automod_spam_limit: number;
  automod_spam_window_seconds: number;
  automod_exempt_channels_json: string;
  automod_warn_threshold: number;
  automod_timeout_minutes: number;
  automod_spam_enabled: number;
  automod_words_enabled: number;
  automod_exempt_roles_json: string;
  created_at: string;
  updated_at: string;
}

export type GuildConfigUpdate = Partial<{
  timezone: string;
  logChannelId: string | null;
  modules: Partial<Record<ModuleId, boolean>>;
  xpCooldownSeconds: number;
  xpMin: number;
  xpMax: number;
  xpAnnounceChannelId: string | null;
  xpIgnoredChannels: string[];
  starboardChannelId: string | null;
  starboardThreshold: number;
  starboardEmoji: string;
  starboardSelfStar: boolean;
  welcomeChannelId: string | null;
  welcomeMessage: string | null;
  goodbyeChannelId: string | null;
  goodbyeMessage: string | null;
  welcomeAutoRoleId: string | null;
  ticketChannelId: string | null;
  ticketStaffRoleId: string | null;
  ticketCounter: number;
  automodEnabled: boolean;
  automodBlockedWords: string[];
  automodBlockInvites: boolean;
  automodBlockLinks: boolean;
  automodMaxMentions: number;
  automodCapsThreshold: number;
  automodSpamLimit: number;
  automodSpamWindowSeconds: number;
  automodExemptChannels: string[];
  automodWarnThreshold: number;
  automodTimeoutMinutes: number;
  automodSpamEnabled: boolean;
  automodWordsEnabled: boolean;
  automodExemptRoles: string[];
}>;

function safeParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapRow(row: RawGuildConfigRow): GuildConfigRecord {
  return {
    guildId: row.guild_id,
    timezone: row.timezone,
    logChannelId: row.log_channel_id,
    modules: safeParseJson<Partial<Record<ModuleId, boolean>>>(
      row.modules_json,
      {},
    ),
    xpCooldownSeconds: row.xp_cooldown_seconds,
    xpMin: row.xp_min,
    xpMax: row.xp_max,
    xpAnnounceChannelId: row.xp_announce_channel_id,
    xpIgnoredChannels: safeParseJson<string[]>(
      row.xp_ignored_channels_json,
      [],
    ),
    starboardChannelId: row.starboard_channel_id,
    starboardThreshold: row.starboard_threshold,
    starboardEmoji: row.starboard_emoji,
    starboardSelfStar: Boolean(row.starboard_self_star),
    welcomeChannelId: row.welcome_channel_id,
    welcomeMessage: row.welcome_message,
    goodbyeChannelId: row.goodbye_channel_id,
    goodbyeMessage: row.goodbye_message,
    welcomeAutoRoleId: row.welcome_auto_role_id,
    ticketChannelId: row.ticket_channel_id,
    ticketStaffRoleId: row.ticket_staff_role_id,
    ticketCounter: row.ticket_counter,
    automodEnabled: Boolean(row.automod_enabled),
    automodBlockedWords: safeParseJson<string[]>(
      row.automod_blocked_words_json,
      [],
    ),
    automodBlockInvites: Boolean(row.automod_block_invites),
    automodBlockLinks: Boolean(row.automod_block_links),
    automodMaxMentions: row.automod_max_mentions,
    automodCapsThreshold: row.automod_caps_threshold,
    automodSpamLimit: row.automod_spam_limit,
    automodSpamWindowSeconds: row.automod_spam_window_seconds,
    automodExemptChannels: safeParseJson<string[]>(
      row.automod_exempt_channels_json,
      [],
    ),
    automodWarnThreshold: row.automod_warn_threshold,
    automodTimeoutMinutes: row.automod_timeout_minutes,
    automodSpamEnabled: Boolean(row.automod_spam_enabled),
    automodWordsEnabled: Boolean(row.automod_words_enabled),
    automodExemptRoles: safeParseJson<string[]>(
      row.automod_exempt_roles_json,
      [],
    ),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class GuildConfigRepo {
  constructor(
    private readonly db: AppDatabase,
    private readonly defaultTimezone = 'UTC',
  ) {}

  getById(guildId: string): GuildConfigRecord | undefined {
    const raw = normalizeRow<RawGuildConfigRow>(
      this.db
        .prepare('SELECT * FROM guild_configs WHERE guild_id = ?')
        .get(guildId),
    );
    return raw ? mapRow(raw) : undefined;
  }

  ensure(guildId: string): GuildConfigRecord {
    const existing = this.getById(guildId);
    if (existing) return existing;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO guild_configs (guild_id, timezone, created_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(guild_id) DO NOTHING`,
      )
      .run(guildId, this.defaultTimezone, now, now);

    const created = this.getById(guildId);
    if (!created) {
      throw new Error(`Failed to create guild config for guild ${guildId}`);
    }
    return created;
  }

  setTimezone(guildId: string, timezone: string): GuildConfigRecord {
    if (!isValidTimeZone(timezone)) {
      throw new ValidationError(
        `Invalid IANA timezone "${timezone}". Examples: "UTC", "America/New_York", "Europe/London".`,
      );
    }
    this.ensure(guildId);
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE guild_configs SET timezone = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(timezone, now, guildId);
    return this.ensure(guildId);
  }

  setLogChannel(guildId: string, channelId: string | null): GuildConfigRecord {
    this.ensure(guildId);
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE guild_configs SET log_channel_id = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(channelId, now, guildId);
    return this.ensure(guildId);
  }

  setModuleEnabled(
    guildId: string,
    moduleId: ModuleId,
    enabled: boolean,
  ): GuildConfigRecord {
    if (moduleId === 'core' && !enabled) {
      throw new ValidationError('The core module cannot be disabled.');
    }
    const current = this.ensure(guildId);
    const nextModules: Partial<Record<ModuleId, boolean>> = {
      ...current.modules,
      [moduleId]: enabled,
    };
    if (moduleId === 'core') {
      nextModules.core = true;
    }
    const now = new Date().toISOString();
    this.db
      .prepare(
        'UPDATE guild_configs SET modules_json = ?, updated_at = ? WHERE guild_id = ?',
      )
      .run(JSON.stringify(nextModules), now, guildId);
    return this.ensure(guildId);
  }

  isModuleEnabled(guildId: string, moduleId: ModuleId): boolean {
    if (moduleId === 'core') return true;
    const config = this.getById(guildId);
    if (!config) return true;
    const value = config.modules[moduleId];
    return value !== false;
  }

  updateGuildConfig(
    guildId: string,
    patch: GuildConfigUpdate,
  ): GuildConfigRecord {
    const current = this.ensure(guildId);
    if (patch.timezone !== undefined && !isValidTimeZone(patch.timezone)) {
      throw new ValidationError(`Invalid IANA timezone "${patch.timezone}".`);
    }
    if (patch.modules && patch.modules.core === false) {
      throw new ValidationError('The core module cannot be disabled.');
    }

    const nextModules =
      patch.modules !== undefined
        ? { ...current.modules, ...patch.modules, core: true }
        : current.modules;

    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE guild_configs SET
          timezone = ?,
          log_channel_id = ?,
          modules_json = ?,
          xp_cooldown_seconds = ?,
          xp_min = ?,
          xp_max = ?,
          xp_announce_channel_id = ?,
          xp_ignored_channels_json = ?,
          starboard_channel_id = ?,
          starboard_threshold = ?,
          starboard_emoji = ?,
          starboard_self_star = ?,
          welcome_channel_id = ?,
          welcome_message = ?,
          goodbye_channel_id = ?,
          goodbye_message = ?,
          welcome_auto_role_id = ?,
          ticket_channel_id = ?,
          ticket_staff_role_id = ?,
          ticket_counter = ?,
          automod_enabled = ?,
          automod_blocked_words_json = ?,
          automod_block_invites = ?,
          automod_block_links = ?,
          automod_max_mentions = ?,
          automod_caps_threshold = ?,
          automod_spam_limit = ?,
          automod_spam_window_seconds = ?,
          automod_exempt_channels_json = ?,
          automod_warn_threshold = ?,
          automod_timeout_minutes = ?,
          automod_spam_enabled = ?,
          automod_words_enabled = ?,
          automod_exempt_roles_json = ?,
          updated_at = ?
        WHERE guild_id = ?`,
      )
      .run(
        patch.timezone ?? current.timezone,
        patch.logChannelId !== undefined
          ? patch.logChannelId
          : current.logChannelId,
        JSON.stringify(nextModules),
        patch.xpCooldownSeconds ?? current.xpCooldownSeconds,
        patch.xpMin ?? current.xpMin,
        patch.xpMax ?? current.xpMax,
        patch.xpAnnounceChannelId !== undefined
          ? patch.xpAnnounceChannelId
          : current.xpAnnounceChannelId,
        JSON.stringify(
          patch.xpIgnoredChannels ?? current.xpIgnoredChannels,
        ),
        patch.starboardChannelId !== undefined
          ? patch.starboardChannelId
          : current.starboardChannelId,
        patch.starboardThreshold ?? current.starboardThreshold,
        patch.starboardEmoji ?? current.starboardEmoji,
        (patch.starboardSelfStar ?? current.starboardSelfStar) ? 1 : 0,
        patch.welcomeChannelId !== undefined
          ? patch.welcomeChannelId
          : current.welcomeChannelId,
        patch.welcomeMessage !== undefined
          ? patch.welcomeMessage
          : current.welcomeMessage,
        patch.goodbyeChannelId !== undefined
          ? patch.goodbyeChannelId
          : current.goodbyeChannelId,
        patch.goodbyeMessage !== undefined
          ? patch.goodbyeMessage
          : current.goodbyeMessage,
        patch.welcomeAutoRoleId !== undefined
          ? patch.welcomeAutoRoleId
          : current.welcomeAutoRoleId,
        patch.ticketChannelId !== undefined
          ? patch.ticketChannelId
          : current.ticketChannelId,
        patch.ticketStaffRoleId !== undefined
          ? patch.ticketStaffRoleId
          : current.ticketStaffRoleId,
        patch.ticketCounter ?? current.ticketCounter,
        (patch.automodEnabled ?? current.automodEnabled) ? 1 : 0,
        JSON.stringify(
          patch.automodBlockedWords ?? current.automodBlockedWords,
        ),
        (patch.automodBlockInvites ?? current.automodBlockInvites) ? 1 : 0,
        (patch.automodBlockLinks ?? current.automodBlockLinks) ? 1 : 0,
        patch.automodMaxMentions ?? current.automodMaxMentions,
        patch.automodCapsThreshold ?? current.automodCapsThreshold,
        patch.automodSpamLimit ?? current.automodSpamLimit,
        patch.automodSpamWindowSeconds ?? current.automodSpamWindowSeconds,
        JSON.stringify(
          patch.automodExemptChannels ?? current.automodExemptChannels,
        ),
        patch.automodWarnThreshold ?? current.automodWarnThreshold,
        patch.automodTimeoutMinutes ?? current.automodTimeoutMinutes,
        (patch.automodSpamEnabled ?? current.automodSpamEnabled) ? 1 : 0,
        (patch.automodWordsEnabled ?? current.automodWordsEnabled) ? 1 : 0,
        JSON.stringify(
          patch.automodExemptRoles ?? current.automodExemptRoles,
        ),
        now,
        guildId,
      );

    return this.ensure(guildId);
  }

  incrementTicketCounter(guildId: string): number {
    return this.db.transaction(() => {
      this.ensure(guildId);
      const now = new Date().toISOString();
      this.db
        .prepare(
          'UPDATE guild_configs SET ticket_counter = ticket_counter + 1, updated_at = ? WHERE guild_id = ?',
        )
        .run(now, guildId);
      const row = normalizeRow<{ ticket_counter: number }>(
        this.db
          .prepare('SELECT ticket_counter FROM guild_configs WHERE guild_id = ?')
          .get(guildId),
      );
      return Number(row?.ticket_counter ?? 1);
    });
  }
}
