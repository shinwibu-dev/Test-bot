import { normalizeRow, normalizeRows, type AppDatabase } from '../database.js';
import type { GuildConfigRepo } from './guildConfigRepo.js';

export interface UserLevelRecord {
  guildId: string;
  userId: string;
  xp: number;
  level: number;
  totalMessages: number;
  voiceMinutes: number;
  lastXpAt: number;
  dailyStreak: number;
  lastDailyDate: string | null;
  updatedAt: string;
}

export interface LevelRewardRecord {
  id: number;
  guildId: string;
  level: number;
  roleId: string;
  createdAt: string;
}

interface RawUserLevelRow extends Record<string, unknown> {
  guild_id: string;
  user_id: string;
  xp: number;
  level: number;
  total_messages: number;
  voice_minutes: number;
  last_xp_at: number;
  daily_streak: number;
  last_daily_date: string | null;
  updated_at: string;
}

interface RawLevelRewardRow extends Record<string, unknown> {
  id: number;
  guild_id: string;
  level: number;
  role_id: string;
  created_at: string;
}

function mapUserLevel(row: RawUserLevelRow): UserLevelRecord {
  return {
    guildId: row.guild_id,
    userId: row.user_id,
    xp: Number(row.xp),
    level: Number(row.level),
    totalMessages: Number(row.total_messages),
    voiceMinutes: Number(row.voice_minutes),
    lastXpAt: Number(row.last_xp_at),
    dailyStreak: Number(row.daily_streak),
    lastDailyDate: row.last_daily_date,
    updatedAt: row.updated_at,
  };
}

function mapLevelReward(row: RawLevelRewardRow): LevelRewardRecord {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    level: Number(row.level),
    roleId: row.role_id,
    createdAt: row.created_at,
  };
}

export class LevelingRepo {
  constructor(
    private readonly db: AppDatabase,
    private readonly guildConfigRepo: GuildConfigRepo,
  ) {}

  getUserLevel(guildId: string, userId: string): UserLevelRecord | undefined {
    const raw = normalizeRow<RawUserLevelRow>(
      this.db
        .prepare('SELECT * FROM user_levels WHERE guild_id = ? AND user_id = ?')
        .get(guildId, userId),
    );
    return raw ? mapUserLevel(raw) : undefined;
  }

  ensureUserLevel(guildId: string, userId: string): UserLevelRecord {
    const existing = this.getUserLevel(guildId, userId);
    if (existing) return existing;

    this.guildConfigRepo.ensure(guildId);
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO user_levels (guild_id, user_id, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(guild_id, user_id) DO NOTHING`,
      )
      .run(guildId, userId, now);

    const created = this.getUserLevel(guildId, userId);
    if (!created) {
      throw new Error(`Failed to ensure user_levels for ${guildId}:${userId}`);
    }
    return created;
  }

  awardMessageXp(
    guildId: string,
    userId: string,
    input: { xpDelta: number; newLevel: number; nowMs: number },
  ): UserLevelRecord {
    return this.db.transaction(() => {
      this.ensureUserLevel(guildId, userId);
      const nowIso = new Date(input.nowMs).toISOString();
      this.db
        .prepare(
          `UPDATE user_levels
           SET xp = xp + ?,
               level = ?,
               total_messages = total_messages + 1,
               last_xp_at = ?,
               updated_at = ?
           WHERE guild_id = ? AND user_id = ?`,
        )
        .run(
          input.xpDelta,
          input.newLevel,
          input.nowMs,
          nowIso,
          guildId,
          userId,
        );
      return this.ensureUserLevel(guildId, userId);
    });
  }

  awardVoiceXp(
    guildId: string,
    userId: string,
    input: { xpDelta: number; minutesDelta: number; newLevel: number },
  ): UserLevelRecord {
    return this.db.transaction(() => {
      this.ensureUserLevel(guildId, userId);
      const nowIso = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE user_levels
           SET xp = xp + ?,
               level = ?,
               voice_minutes = voice_minutes + ?,
               updated_at = ?
           WHERE guild_id = ? AND user_id = ?`,
        )
        .run(
          input.xpDelta,
          input.newLevel,
          input.minutesDelta,
          nowIso,
          guildId,
          userId,
        );
      return this.ensureUserLevel(guildId, userId);
    });
  }

  claimDaily(
    guildId: string,
    userId: string,
    input: {
      xpDelta: number;
      newLevel: number;
      dailyStreak: number;
      dailyDate: string;
    },
  ): UserLevelRecord {
    return this.db.transaction(() => {
      this.ensureUserLevel(guildId, userId);
      const nowIso = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE user_levels
           SET xp = xp + ?,
               level = ?,
               daily_streak = ?,
               last_daily_date = ?,
               updated_at = ?
           WHERE guild_id = ? AND user_id = ?`,
        )
        .run(
          input.xpDelta,
          input.newLevel,
          input.dailyStreak,
          input.dailyDate,
          nowIso,
          guildId,
          userId,
        );
      return this.ensureUserLevel(guildId, userId);
    });
  }

  setUserXp(
    guildId: string,
    userId: string,
    xp: number,
    level: number,
  ): UserLevelRecord {
    return this.db.transaction(() => {
      this.ensureUserLevel(guildId, userId);
      const nowIso = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE user_levels
           SET xp = ?, level = ?, updated_at = ?
           WHERE guild_id = ? AND user_id = ?`,
        )
        .run(xp, level, nowIso, guildId, userId);
      return this.ensureUserLevel(guildId, userId);
    });
  }

  resetUser(guildId: string, userId: string): boolean {
    const existing = this.getUserLevel(guildId, userId);
    if (!existing) return false;
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE user_levels
         SET xp = 0,
             level = 0,
             total_messages = 0,
             voice_minutes = 0,
             last_xp_at = 0,
             daily_streak = 0,
             last_daily_date = NULL,
             updated_at = ?
         WHERE guild_id = ? AND user_id = ?`,
      )
      .run(nowIso, guildId, userId);
    return Number(res.changes ?? 0) > 0;
  }

  getLeaderboard(guildId: string, sort: 'xp' | 'streak'): UserLevelRecord[] {
    const orderBy =
      sort === 'streak'
        ? 'daily_streak DESC, xp DESC, user_id ASC'
        : 'xp DESC, level DESC, user_id ASC';
    const rows = normalizeRows<RawUserLevelRow>(
      this.db
        .prepare(
          `SELECT * FROM user_levels WHERE guild_id = ? ORDER BY ${orderBy}`,
        )
        .all(guildId),
    );
    return rows.map(mapUserLevel);
  }

  getUserRank(
    guildId: string,
    userId: string,
  ): { rank: number; total: number } | undefined {
    const rows = this.getLeaderboard(guildId, 'xp');
    const idx = rows.findIndex((r) => r.userId === userId);
    if (idx === -1) return undefined;
    return { rank: idx + 1, total: rows.length };
  }

  upsertReward(
    guildId: string,
    level: number,
    roleId: string,
  ): LevelRewardRecord {
    this.guildConfigRepo.ensure(guildId);
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO level_rewards (guild_id, level, role_id, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(guild_id, level) DO UPDATE SET role_id = excluded.role_id`,
      )
      .run(guildId, level, roleId, nowIso);

    const row = normalizeRow<RawLevelRewardRow>(
      this.db
        .prepare(
          'SELECT * FROM level_rewards WHERE guild_id = ? AND level = ?',
        )
        .get(guildId, level),
    );
    if (!row) {
      throw new Error(`Failed to upsert level reward ${guildId}:${level}`);
    }
    return mapLevelReward(row);
  }

  removeReward(guildId: string, level: number): boolean {
    const res = this.db
      .prepare('DELETE FROM level_rewards WHERE guild_id = ? AND level = ?')
      .run(guildId, level);
    return Number(res.changes ?? 0) > 0;
  }

  listRewards(guildId: string): LevelRewardRecord[] {
    const rows = normalizeRows<RawLevelRewardRow>(
      this.db
        .prepare(
          'SELECT * FROM level_rewards WHERE guild_id = ? ORDER BY level ASC',
        )
        .all(guildId),
    );
    return rows.map(mapLevelReward);
  }

  getRewardsUpToLevel(guildId: string, level: number): LevelRewardRecord[] {
    const rows = normalizeRows<RawLevelRewardRow>(
      this.db
        .prepare(
          'SELECT * FROM level_rewards WHERE guild_id = ? AND level <= ? ORDER BY level ASC',
        )
        .all(guildId, level),
    );
    return rows.map(mapLevelReward);
  }
}
