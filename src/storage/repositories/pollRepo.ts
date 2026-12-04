import { randomUUID } from 'node:crypto';
import { normalizeRow, normalizeRows, type AppDatabase } from '../database.js';
import type { GuildConfigRepo } from './guildConfigRepo.js';

export interface PollRecord {
  id: string;
  guildId: string;
  channelId: string;
  messageId: string | null;
  creatorId: string;
  question: string;
  options: string[];
  multiSelect: boolean;
  anonymous: boolean;
  closesAt: number | null;
  closed: boolean;
  createdAt: string;
}

export interface PollVoteRecord {
  pollId: string;
  userId: string;
  optionIndex: number;
  votedAt: string;
}

export interface PollVoteSummary {
  counts: number[];
  votersByOption: string[][];
  totalVoters: number;
}

interface RawPollRow extends Record<string, unknown> {
  id: string;
  guild_id: string;
  channel_id: string;
  message_id: string | null;
  creator_id: string;
  question: string;
  options_json: string;
  multi_select: number;
  anonymous: number;
  closes_at: number | null;
  closed: number;
  created_at: string;
}

interface RawPollVoteRow extends Record<string, unknown> {
  poll_id: string;
  user_id: string;
  option_index: number;
  voted_at: string;
}

function mapPoll(row: RawPollRow): PollRecord {
  let options: string[] = [];
  try {
    const parsed = JSON.parse(row.options_json);
    if (Array.isArray(parsed)) {
      options = parsed.map((v) => String(v));
    }
  } catch {
    options = [];
  }
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    creatorId: row.creator_id,
    question: row.question,
    options,
    multiSelect: Boolean(row.multi_select),
    anonymous: Boolean(row.anonymous),
    closesAt: row.closes_at !== null ? Number(row.closes_at) : null,
    closed: Boolean(row.closed),
    createdAt: row.created_at,
  };
}

function mapVote(row: RawPollVoteRow): PollVoteRecord {
  return {
    pollId: row.poll_id,
    userId: row.user_id,
    optionIndex: Number(row.option_index),
    votedAt: row.voted_at,
  };
}

export class PollRepo {
  constructor(
    private readonly db: AppDatabase,
    private readonly guildConfigRepo: GuildConfigRepo,
  ) {}

  createPoll(input: {
    id?: string;
    guildId: string;
    channelId: string;
    messageId?: string | null;
    creatorId: string;
    question: string;
    options: readonly string[];
    multiSelect?: boolean;
    anonymous?: boolean;
    closesAt?: number | null;
  }): PollRecord {
    this.guildConfigRepo.ensure(input.guildId);
    const id = input.id ?? `poll-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO polls (
          id, guild_id, channel_id, message_id, creator_id, question,
          options_json, multi_select, anonymous, closes_at, closed, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        id,
        input.guildId,
        input.channelId,
        input.messageId ?? null,
        input.creatorId,
        input.question,
        JSON.stringify([...input.options]),
        input.multiSelect ? 1 : 0,
        input.anonymous ? 1 : 0,
        input.closesAt ?? null,
        nowIso,
      );

    const created = this.getById(id);
    if (!created) {
      throw new Error(`Failed to create poll ${id}`);
    }
    return created;
  }

  getById(pollId: string): PollRecord | undefined {
    const raw = normalizeRow<RawPollRow>(
      this.db.prepare('SELECT * FROM polls WHERE id = ?').get(pollId),
    );
    return raw ? mapPoll(raw) : undefined;
  }

  setMessageId(pollId: string, messageId: string): void {
    this.db
      .prepare('UPDATE polls SET message_id = ? WHERE id = ?')
      .run(messageId, pollId);
  }

  closePoll(pollId: string): PollRecord | undefined {
    this.db
      .prepare('UPDATE polls SET closed = 1 WHERE id = ?')
      .run(pollId);
    return this.getById(pollId);
  }

  findDuePolls(nowMs: number): PollRecord[] {
    const rows = normalizeRows<RawPollRow>(
      this.db
        .prepare(
          `SELECT * FROM polls
           WHERE closed = 0 AND closes_at IS NOT NULL AND closes_at <= ?
           ORDER BY closes_at ASC`,
        )
        .all(nowMs),
    );
    return rows.map(mapPoll);
  }

  castSingleVote(
    pollId: string,
    userId: string,
    optionIndex: number,
  ): 'added' | 'switched' | 'unchanged' {
    return this.db.transaction(() => {
      const existing = normalizeRows<RawPollVoteRow>(
        this.db
          .prepare('SELECT * FROM poll_votes WHERE poll_id = ? AND user_id = ?')
          .all(pollId, userId),
      );
      if (
        existing.length === 1 &&
        Number(existing[0]?.option_index) === optionIndex
      ) {
        return 'unchanged';
      }
      const hadExisting = existing.length > 0;
      this.db
        .prepare('DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?')
        .run(pollId, userId);
      this.db
        .prepare(
          'INSERT INTO poll_votes (poll_id, user_id, option_index, voted_at) VALUES (?, ?, ?, ?)',
        )
        .run(pollId, userId, optionIndex, new Date().toISOString());
      return hadExisting ? 'switched' : 'added';
    });
  }

  toggleMultiVote(
    pollId: string,
    userId: string,
    optionIndex: number,
  ): { added: boolean } {
    return this.db.transaction(() => {
      const existing = this.db
        .prepare(
          'SELECT 1 FROM poll_votes WHERE poll_id = ? AND user_id = ? AND option_index = ?',
        )
        .get(pollId, userId, optionIndex);

      if (existing) {
        this.db
          .prepare(
            'DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ? AND option_index = ?',
          )
          .run(pollId, userId, optionIndex);
        return { added: false };
      }

      this.db
        .prepare(
          'INSERT INTO poll_votes (poll_id, user_id, option_index, voted_at) VALUES (?, ?, ?, ?)',
        )
        .run(pollId, userId, optionIndex, new Date().toISOString());
      return { added: true };
    });
  }

  replaceVotes(
    pollId: string,
    userId: string,
    optionIndices: readonly number[],
  ): void {
    this.db.transaction(() => {
      this.db
        .prepare('DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?')
        .run(pollId, userId);
      const nowIso = new Date().toISOString();
      const stmt = this.db.prepare(
        'INSERT INTO poll_votes (poll_id, user_id, option_index, voted_at) VALUES (?, ?, ?, ?)',
      );
      for (const idx of optionIndices) {
        stmt.run(pollId, userId, idx, nowIso);
      }
    });
  }

  getVotes(pollId: string): PollVoteRecord[] {
    const rows = normalizeRows<RawPollVoteRow>(
      this.db
        .prepare(
          'SELECT * FROM poll_votes WHERE poll_id = ? ORDER BY option_index ASC, voted_at ASC',
        )
        .all(pollId),
    );
    return rows.map(mapVote);
  }

  getVoteSummary(pollId: string, optionCount: number): PollVoteSummary {
    const counts = Array.from({ length: optionCount }, () => 0);
    const votersByOption: string[][] = Array.from(
      { length: optionCount },
      () => [],
    );
    const uniqueVoters = new Set<string>();

    for (const vote of this.getVotes(pollId)) {
      if (vote.optionIndex >= 0 && vote.optionIndex < optionCount) {
        counts[vote.optionIndex] = (counts[vote.optionIndex] ?? 0) + 1;
        votersByOption[vote.optionIndex]?.push(vote.userId);
        uniqueVoters.add(vote.userId);
      }
    }

    return {
      counts,
      votersByOption,
      totalVoters: uniqueVoters.size,
    };
  }
}
