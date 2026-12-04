import { normalizeRow, normalizeRows, type AppDatabase } from '../database.js';
import type { GuildConfigRepo } from './guildConfigRepo.js';

export type ModAction =
  | 'warn'
  | 'automod_warn'
  | 'timeout'
  | 'purge'
  | 'kick'
  | 'ban';

export type ModCaseSource = 'manual' | 'automod';

export interface ModCaseRecord {
  id: number;
  guildId: string;
  caseNumber: number;
  targetUserId: string;
  moderatorId: string;
  action: ModAction | string;
  reason: string;
  durationMs: number | null;
  active: boolean;
  source: ModCaseSource | string;
  createdAt: string;
}

interface RawModCaseRow extends Record<string, unknown> {
  id: number;
  guild_id: string;
  case_number: number;
  target_user_id: string;
  moderator_id: string;
  action: string;
  reason: string;
  duration_ms: number | null;
  active: number;
  source: string;
  created_at: string;
}

function mapModCase(row: RawModCaseRow): ModCaseRecord {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    caseNumber: Number(row.case_number),
    targetUserId: row.target_user_id,
    moderatorId: row.moderator_id,
    action: row.action,
    reason: row.reason,
    durationMs: row.duration_ms !== null ? Number(row.duration_ms) : null,
    active: Boolean(row.active),
    source: row.source,
    createdAt: row.created_at,
  };
}

export class ModerationRepo {
  constructor(
    private readonly db: AppDatabase,
    private readonly guildConfigRepo: GuildConfigRepo,
  ) {}

  createCase(input: {
    guildId: string;
    targetUserId: string;
    moderatorId: string;
    action: ModAction | string;
    reason: string;
    durationMs?: number | null;
    active?: boolean;
    source?: ModCaseSource;
    createdAt?: string;
  }): ModCaseRecord {
    return this.db.transaction(() => {
      this.guildConfigRepo.ensure(input.guildId);
      const nextRow = normalizeRow<{ next_num: number }>(
        this.db
          .prepare(
            'SELECT COALESCE(MAX(case_number), 0) + 1 AS next_num FROM mod_cases WHERE guild_id = ?',
          )
          .get(input.guildId),
      );
      const caseNumber = Number(nextRow?.next_num ?? 1);
      const createdAt = input.createdAt ?? new Date().toISOString();

      const res = this.db
        .prepare(
          `INSERT INTO mod_cases (
            guild_id, case_number, target_user_id, moderator_id,
            action, reason, duration_ms, active, source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.guildId,
          caseNumber,
          input.targetUserId,
          input.moderatorId,
          input.action,
          input.reason,
          input.durationMs ?? null,
          input.active === false ? 0 : 1,
          input.source ?? 'manual',
          createdAt,
        );

      const inserted = this.getCaseById(Number(res.lastInsertRowid));
      if (!inserted) {
        throw new Error('Failed to load inserted moderation case');
      }
      return inserted;
    });
  }

  getCaseById(id: number): ModCaseRecord | undefined {
    const raw = normalizeRow<RawModCaseRow>(
      this.db.prepare('SELECT * FROM mod_cases WHERE id = ?').get(id),
    );
    return raw ? mapModCase(raw) : undefined;
  }

  getCaseByNumber(
    guildId: string,
    caseNumber: number,
  ): ModCaseRecord | undefined {
    const raw = normalizeRow<RawModCaseRow>(
      this.db
        .prepare(
          'SELECT * FROM mod_cases WHERE guild_id = ? AND case_number = ?',
        )
        .get(guildId, caseNumber),
    );
    return raw ? mapModCase(raw) : undefined;
  }

  getCaseByNumberOrId(
    guildId: string,
    caseNumberOrId: number,
  ): ModCaseRecord | undefined {
    return (
      this.getCaseByNumber(guildId, caseNumberOrId) ??
      (() => {
        const byId = this.getCaseById(caseNumberOrId);
        return byId && byId.guildId === guildId ? byId : undefined;
      })()
    );
  }

  listWarnings(
    guildId: string,
    targetUserId: string,
    activeOnly = true,
  ): ModCaseRecord[] {
    const sql = activeOnly
      ? `SELECT * FROM mod_cases
         WHERE guild_id = ? AND target_user_id = ?
           AND action IN ('warn', 'automod_warn') AND active = 1
         ORDER BY case_number DESC`
      : `SELECT * FROM mod_cases
         WHERE guild_id = ? AND target_user_id = ?
           AND action IN ('warn', 'automod_warn')
         ORDER BY case_number DESC`;
    const rows = normalizeRows<RawModCaseRow>(
      this.db.prepare(sql).all(guildId, targetUserId),
    );
    return rows.map(mapModCase);
  }

  clearWarning(
    guildId: string,
    caseNumberOrId: number,
  ): ModCaseRecord | undefined {
    return this.db.transaction(() => {
      const target = this.getCaseByNumberOrId(guildId, caseNumberOrId);
      if (
        !target ||
        (target.action !== 'warn' && target.action !== 'automod_warn') ||
        !target.active
      ) {
        return undefined;
      }

      const res = this.db
        .prepare(
          `UPDATE mod_cases
           SET active = 0
           WHERE id = ? AND guild_id = ? AND active = 1`,
        )
        .run(target.id, guildId);

      if (Number(res.changes) === 0) {
        return undefined;
      }
      return this.getCaseById(target.id);
    });
  }

  listModLog(guildId: string, targetUserId?: string): ModCaseRecord[] {
    const rows = targetUserId
      ? normalizeRows<RawModCaseRow>(
          this.db
            .prepare(
              `SELECT * FROM mod_cases
               WHERE guild_id = ? AND target_user_id = ?
               ORDER BY case_number DESC`,
            )
            .all(guildId, targetUserId),
        )
      : normalizeRows<RawModCaseRow>(
          this.db
            .prepare(
              `SELECT * FROM mod_cases
               WHERE guild_id = ?
               ORDER BY case_number DESC`,
            )
            .all(guildId),
        );
    return rows.map(mapModCase);
  }

  countRecentAutomodWarns(
    guildId: string,
    targetUserId: string,
    sinceIso: string,
  ): number {
    const row = normalizeRow<{ cnt: number }>(
      this.db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM mod_cases
           WHERE guild_id = ? AND target_user_id = ?
             AND source = 'automod' AND action = 'automod_warn'
             AND active = 1 AND created_at >= ?`,
        )
        .get(guildId, targetUserId, sinceIso),
    );
    return Number(row?.cnt ?? 0);
  }
}
