import { randomUUID } from 'node:crypto';
import { StateError, ValidationError } from '../../config/errors.js';
import { normalizeRow, normalizeRows, type AppDatabase } from '../database.js';
import type { GuildConfigRepo } from './guildConfigRepo.js';

export type RolePanelMode = 'multiple' | 'exclusive';
export type RolePanelRenderStyle = 'buttons' | 'select';
export type TicketStatus = 'open' | 'claimed' | 'closed';

export interface RolePanelRecord {
  id: string;
  guildId: string;
  channelId: string | null;
  messageId: string | null;
  title: string;
  description: string | null;
  mode: RolePanelMode;
  renderStyle: RolePanelRenderStyle;
  createdAt: string;
}

export interface RolePanelItemRecord {
  id: number;
  panelId: string;
  roleId: string;
  label: string;
  emoji: string | null;
  description: string | null;
  position: number;
}

export interface StarboardPostRecord {
  id: number;
  guildId: string;
  sourceChannelId: string;
  sourceMessageId: string;
  starboardChannelId: string;
  starboardMessageId: string;
  authorId: string;
  starCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TicketRecord {
  id: string;
  guildId: string;
  ticketNumber: number;
  channelId: string;
  threadId: string;
  messageId: string | null;
  openerId: string;
  claimerId: string | null;
  subject: string;
  description: string | null;
  status: TicketStatus;
  closedBy: string | null;
  closeReason: string | null;
  createdAt: string;
  closedAt: string | null;
}

interface RawRolePanelRow extends Record<string, unknown> {
  id: string;
  guild_id: string;
  channel_id: string | null;
  message_id: string | null;
  title: string;
  description: string | null;
  mode: RolePanelMode;
  render_style: RolePanelRenderStyle;
  created_at: string;
}

interface RawRolePanelItemRow extends Record<string, unknown> {
  id: number;
  panel_id: string;
  role_id: string;
  label: string;
  emoji: string | null;
  description: string | null;
  position: number;
}

interface RawStarboardPostRow extends Record<string, unknown> {
  id: number;
  guild_id: string;
  source_channel_id: string;
  source_message_id: string;
  starboard_channel_id: string;
  starboard_message_id: string;
  author_id: string;
  star_count: number;
  created_at: string;
  updated_at: string;
}

interface RawTicketRow extends Record<string, unknown> {
  id: string;
  guild_id: string;
  ticket_number: number;
  channel_id: string;
  thread_id: string;
  message_id: string | null;
  opener_id: string;
  claimer_id: string | null;
  subject: string;
  description: string | null;
  status: TicketStatus;
  closed_by: string | null;
  close_reason: string | null;
  created_at: string;
  closed_at: string | null;
}

function mapRolePanel(row: RawRolePanelRow): RolePanelRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    channelId: row.channel_id,
    messageId: row.message_id,
    title: row.title,
    description: row.description,
    mode: row.mode,
    renderStyle: row.render_style,
    createdAt: row.created_at,
  };
}

function mapRolePanelItem(row: RawRolePanelItemRow): RolePanelItemRecord {
  return {
    id: Number(row.id),
    panelId: row.panel_id,
    roleId: row.role_id,
    label: row.label,
    emoji: row.emoji,
    description: row.description,
    position: Number(row.position),
  };
}

function mapStarboardPost(row: RawStarboardPostRow): StarboardPostRecord {
  return {
    id: Number(row.id),
    guildId: row.guild_id,
    sourceChannelId: row.source_channel_id,
    sourceMessageId: row.source_message_id,
    starboardChannelId: row.starboard_channel_id,
    starboardMessageId: row.starboard_message_id,
    authorId: row.author_id,
    starCount: Number(row.star_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTicket(row: RawTicketRow): TicketRecord {
  return {
    id: row.id,
    guildId: row.guild_id,
    ticketNumber: Number(row.ticket_number),
    channelId: row.channel_id,
    threadId: row.thread_id,
    messageId: row.message_id ?? null,
    openerId: row.opener_id,
    claimerId: row.claimer_id,
    subject: row.subject,
    description: row.description,
    status: row.status,
    closedBy: row.closed_by,
    closeReason: row.close_reason,
    createdAt: row.created_at,
    closedAt: row.closed_at,
  };
}

export class CommunityRepo {
  constructor(
    private readonly db: AppDatabase,
    private readonly guildConfigRepo: GuildConfigRepo,
  ) {}

  createRolePanel(input: {
    id?: string;
    guildId: string;
    channelId?: string | null;
    messageId?: string | null;
    title: string;
    description?: string | null;
    mode?: RolePanelMode;
    renderStyle?: RolePanelRenderStyle;
  }): RolePanelRecord {
    this.guildConfigRepo.ensure(input.guildId);
    const id = input.id ?? `rp-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO role_panels (
          id, guild_id, channel_id, message_id, title, description, mode, render_style, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.guildId,
        input.channelId ?? null,
        input.messageId ?? null,
        input.title,
        input.description ?? null,
        input.mode ?? 'multiple',
        input.renderStyle ?? 'buttons',
        nowIso,
      );

    const created = this.getRolePanel(id);
    if (!created) {
      throw new Error(`Failed to create role panel ${id}`);
    }
    return created;
  }

  getRolePanel(panelId: string): RolePanelRecord | undefined {
    const raw = normalizeRow<RawRolePanelRow>(
      this.db.prepare('SELECT * FROM role_panels WHERE id = ?').get(panelId),
    );
    return raw ? mapRolePanel(raw) : undefined;
  }

  listRolePanels(guildId: string): RolePanelRecord[] {
    const rows = normalizeRows<RawRolePanelRow>(
      this.db
        .prepare(
          'SELECT * FROM role_panels WHERE guild_id = ? ORDER BY created_at DESC',
        )
        .all(guildId),
    );
    return rows.map(mapRolePanel);
  }

  setRolePanelMessage(
    panelId: string,
    channelId: string,
    messageId: string,
  ): void {
    this.db
      .prepare(
        'UPDATE role_panels SET channel_id = ?, message_id = ? WHERE id = ?',
      )
      .run(channelId, messageId, panelId);
  }

  addRolePanelItem(input: {
    panelId: string;
    roleId: string;
    label: string;
    emoji?: string | null;
    description?: string | null;
    maxItems?: number;
  }): RolePanelItemRecord {
    const maxItems = input.maxItems ?? 10;
    return this.db.transaction(() => {
      const existingItems = this.getRolePanelItems(input.panelId);
      if (existingItems.some((item) => item.roleId === input.roleId)) {
        throw new StateError(
          'This role is already added to the panel.',
          'ROLE_ALREADY_IN_PANEL',
        );
      }
      if (existingItems.length >= maxItems) {
        throw new ValidationError(
          `A role panel cannot have more than ${maxItems} roles.`,
        );
      }
      const nextPos =
        existingItems.reduce((max, item) => Math.max(max, item.position), -1) +
        1;

      const res = this.db
        .prepare(
          `INSERT INTO role_panel_items (panel_id, role_id, label, emoji, description, position)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.panelId,
          input.roleId,
          input.label,
          input.emoji ?? null,
          input.description ?? null,
          nextPos,
        );

      const raw = normalizeRow<RawRolePanelItemRow>(
        this.db
          .prepare('SELECT * FROM role_panel_items WHERE id = ?')
          .get(Number(res.lastInsertRowid)),
      );
      if (!raw) {
        throw new Error('Failed to load inserted role panel item');
      }
      return mapRolePanelItem(raw);
    });
  }

  removeRolePanelItem(panelId: string, roleId: string): boolean {
    const res = this.db
      .prepare(
        'DELETE FROM role_panel_items WHERE panel_id = ? AND role_id = ?',
      )
      .run(panelId, roleId);
    return Number(res.changes) > 0;
  }

  getRolePanelItems(panelId: string): RolePanelItemRecord[] {
    const rows = normalizeRows<RawRolePanelItemRow>(
      this.db
        .prepare(
          'SELECT * FROM role_panel_items WHERE panel_id = ? ORDER BY position ASC, id ASC',
        )
        .all(panelId),
    );
    return rows.map(mapRolePanelItem);
  }

  getStarboardPost(
    guildId: string,
    sourceMessageId: string,
  ): StarboardPostRecord | undefined {
    const raw = normalizeRow<RawStarboardPostRow>(
      this.db
        .prepare(
          'SELECT * FROM starboard_posts WHERE guild_id = ? AND source_message_id = ?',
        )
        .get(guildId, sourceMessageId),
    );
    return raw ? mapStarboardPost(raw) : undefined;
  }

  upsertStarboardPost(input: {
    guildId: string;
    sourceChannelId: string;
    sourceMessageId: string;
    starboardChannelId: string;
    starboardMessageId: string;
    authorId: string;
    starCount: number;
  }): StarboardPostRecord {
    this.guildConfigRepo.ensure(input.guildId);
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO starboard_posts (
          guild_id, source_channel_id, source_message_id,
          starboard_channel_id, starboard_message_id, author_id, star_count,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (guild_id, source_message_id) DO UPDATE SET
          starboard_channel_id = excluded.starboard_channel_id,
          starboard_message_id = excluded.starboard_message_id,
          star_count = excluded.star_count,
          updated_at = excluded.updated_at`,
      )
      .run(
        input.guildId,
        input.sourceChannelId,
        input.sourceMessageId,
        input.starboardChannelId,
        input.starboardMessageId,
        input.authorId,
        input.starCount,
        nowIso,
        nowIso,
      );

    const record = this.getStarboardPost(input.guildId, input.sourceMessageId);
    if (!record) {
      throw new Error('Failed to upsert starboard post');
    }
    return record;
  }

  deleteStarboardPost(guildId: string, sourceMessageId: string): boolean {
    const res = this.db
      .prepare(
        'DELETE FROM starboard_posts WHERE guild_id = ? AND source_message_id = ?',
      )
      .run(guildId, sourceMessageId);
    return Number(res.changes) > 0;
  }

  getTopStarboardPosts(guildId: string, limit = 10): StarboardPostRecord[] {
    const rows = normalizeRows<RawStarboardPostRow>(
      this.db
        .prepare(
          `SELECT * FROM starboard_posts
           WHERE guild_id = ? AND star_count > 0
           ORDER BY star_count DESC, id DESC
           LIMIT ?`,
        )
        .all(guildId, limit),
    );
    return rows.map(mapStarboardPost);
  }

  createTicket(input: {
    id?: string;
    guildId: string;
    ticketNumber: number;
    channelId: string;
    threadId: string;
    messageId?: string | null;
    openerId: string;
    subject: string;
    description?: string | null;
  }): TicketRecord {
    this.guildConfigRepo.ensure(input.guildId);
    const id = input.id ?? `tkt-${randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO tickets (
          id, guild_id, ticket_number, channel_id, thread_id, message_id,
          opener_id, subject, description, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      )
      .run(
        id,
        input.guildId,
        input.ticketNumber,
        input.channelId,
        input.threadId,
        input.messageId ?? null,
        input.openerId,
        input.subject,
        input.description ?? null,
        nowIso,
      );

    const created = this.getTicketById(id);
    if (!created) {
      throw new Error(`Failed to create ticket ${id}`);
    }
    return created;
  }

  getTicketById(id: string): TicketRecord | undefined {
    const raw = normalizeRow<RawTicketRow>(
      this.db.prepare('SELECT * FROM tickets WHERE id = ?').get(id),
    );
    return raw ? mapTicket(raw) : undefined;
  }

  getTicketByThreadId(threadId: string): TicketRecord | undefined {
    const raw = normalizeRow<RawTicketRow>(
      this.db.prepare('SELECT * FROM tickets WHERE thread_id = ?').get(threadId),
    );
    return raw ? mapTicket(raw) : undefined;
  }

  setTicketMessageId(id: string, messageId: string): void {
    this.db
      .prepare('UPDATE tickets SET message_id = ? WHERE id = ?')
      .run(messageId, id);
  }

  claimTicket(id: string, claimerId: string): TicketRecord | undefined {
    const res = this.db
      .prepare(
        `UPDATE tickets
         SET claimer_id = ?, status = 'claimed'
         WHERE id = ? AND status != 'closed'`,
      )
      .run(claimerId, id);
    if (Number(res.changes) === 0) {
      return undefined;
    }
    return this.getTicketById(id);
  }

  closeTicket(
    id: string,
    closedBy: string,
    reason: string | null,
  ): TicketRecord | undefined {
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare(
        `UPDATE tickets
         SET status = 'closed', closed_by = ?, close_reason = ?, closed_at = ?
         WHERE id = ? AND status != 'closed'`,
      )
      .run(closedBy, reason, nowIso, id);
    if (Number(res.changes) === 0) {
      return undefined;
    }
    return this.getTicketById(id);
  }
}
