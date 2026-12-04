import { randomUUID } from 'node:crypto';
import { StateError } from '../../config/errors.js';
import { normalizeRow, normalizeRows, type AppDatabase } from '../database.js';
import type { GuildConfigRepo } from './guildConfigRepo.js';

export interface TagRecord {
  id: number;
  guildId: string;
  name: string;
  content: string;
  authorId: string;
  uses: number;
  createdAt: string;
  updatedAt: string;
}

export interface NoteRecord {
  id: string;
  userId: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

interface RawTagRow extends Record<string, unknown> {
  id: number;
  guild_id: string;
  name: string;
  content: string;
  author_id: string;
  uses: number;
  created_at: string;
  updated_at: string;
}

interface RawNoteRow extends Record<string, unknown> {
  id: string;
  user_id: string;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
}

function mapTag(row: RawTagRow): TagRecord {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    name: row.name,
    content: row.content,
    authorId: row.author_id,
    uses: Number(row.uses),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapNote(row: RawNoteRow): NoteRecord {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    content: row.content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class UtilityRepo {
  constructor(
    private readonly db: AppDatabase,
    private readonly guildConfigRepo: GuildConfigRepo,
  ) {}

  createTag(input: {
    guildId: string;
    name: string;
    content: string;
    authorId: string;
  }): TagRecord {
    this.guildConfigRepo.ensure(input.guildId);
    const normalizedName = input.name.trim().toLowerCase();
    const existing = this.getTag(input.guildId, normalizedName);
    if (existing) {
      throw new StateError(
        `A tag named **${normalizedName}** already exists in this server.`,
        'TAG_EXISTS',
      );
    }

    const nowIso = new Date().toISOString();
    try {
      const res = this.db
        .prepare(
          `INSERT INTO tags (guild_id, name, content, author_id, uses, created_at, updated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?)`,
        )
        .run(
          input.guildId,
          normalizedName,
          input.content,
          input.authorId,
          nowIso,
          nowIso,
        );
      const raw = normalizeRow<RawTagRow>(
        this.db
          .prepare('SELECT * FROM tags WHERE id = ?')
          .get(Number(res.lastInsertRowid)),
      );
      if (!raw) {
        throw new Error('Failed to load inserted tag');
      }
      return mapTag(raw);
    } catch (err) {
      if (err instanceof Error && /UNIQUE/i.test(err.message)) {
        throw new StateError(
          `A tag named **${normalizedName}** already exists in this server.`,
          'TAG_EXISTS',
        );
      }
      throw err;
    }
  }

  getTag(guildId: string, name: string): TagRecord | undefined {
    const raw = normalizeRow<RawTagRow>(
      this.db
        .prepare('SELECT * FROM tags WHERE guild_id = ? AND name = ?')
        .get(guildId, name.trim().toLowerCase()),
    );
    return raw ? mapTag(raw) : undefined;
  }

  incrementTagUses(guildId: string, name: string): TagRecord | undefined {
    const normalized = name.trim().toLowerCase();
    const res = this.db
      .prepare(
        'UPDATE tags SET uses = uses + 1 WHERE guild_id = ? AND name = ?',
      )
      .run(guildId, normalized);
    if (Number(res.changes) === 0) {
      return undefined;
    }
    return this.getTag(guildId, normalized);
  }

  listTags(guildId: string): TagRecord[] {
    const rows = normalizeRows<RawTagRow>(
      this.db
        .prepare(
          'SELECT * FROM tags WHERE guild_id = ? ORDER BY uses DESC, name ASC',
        )
        .all(guildId),
    );
    return rows.map(mapTag);
  }

  deleteTag(guildId: string, name: string): boolean {
    const res = this.db
      .prepare('DELETE FROM tags WHERE guild_id = ? AND name = ?')
      .run(guildId, name.trim().toLowerCase());
    return Number(res.changes) > 0;
  }

  countNotesByUser(userId: string): number {
    const row = normalizeRow<{ cnt: number }>(
      this.db
        .prepare('SELECT COUNT(*) AS cnt FROM notes WHERE user_id = ?')
        .get(userId),
    );
    return Number(row?.cnt ?? 0);
  }

  createNote(input: {
    id?: string;
    userId: string;
    title: string;
    content: string;
  }): NoteRecord {
    const id = input.id ?? `note-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO notes (id, user_id, title, content, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.userId, input.title, input.content, nowIso, nowIso);

    const created = this.getNoteByIdForUser(input.userId, id);
    if (!created) {
      throw new Error(`Failed to create note ${id}`);
    }
    return created;
  }

  listNotesByUser(userId: string): NoteRecord[] {
    const rows = normalizeRows<RawNoteRow>(
      this.db
        .prepare(
          'SELECT * FROM notes WHERE user_id = ? ORDER BY created_at DESC, id ASC',
        )
        .all(userId),
    );
    return rows.map(mapNote);
  }

  getNoteByIdForUser(userId: string, noteId: string): NoteRecord | undefined {
    const raw = normalizeRow<RawNoteRow>(
      this.db
        .prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?')
        .get(noteId, userId),
    );
    return raw ? mapNote(raw) : undefined;
  }

  findNoteForUser(userId: string, query: string): NoteRecord | undefined {
    const trimmed = query.trim();
    if (!trimmed) return undefined;

    const byId = this.getNoteByIdForUser(userId, trimmed);
    if (byId) return byId;

    const byExactTitle = normalizeRow<RawNoteRow>(
      this.db
        .prepare(
          'SELECT * FROM notes WHERE user_id = ? AND LOWER(title) = LOWER(?) LIMIT 1',
        )
        .get(userId, trimmed),
    );
    if (byExactTitle) return mapNote(byExactTitle);

    const escaped = trimmed.replace(/[\\%_]/g, '\\$&');
    const byPrefix = normalizeRow<RawNoteRow>(
      this.db
        .prepare(
          `SELECT * FROM notes
           WHERE user_id = ? AND LOWER(title) LIKE LOWER(?) ESCAPE '\\'
           ORDER BY created_at DESC LIMIT 1`,
        )
        .get(userId, `${escaped}%`),
    );
    return byPrefix ? mapNote(byPrefix) : undefined;
  }

  deleteNoteForUser(userId: string, noteId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM notes WHERE id = ? AND user_id = ?')
      .run(noteId, userId);
    return Number(res.changes) > 0;
  }
}
