import type { EmbedBuilder } from 'discord.js';
import {
  LimitError,
  NotFoundError,
  PermissionDeniedError,
  ValidationError,
} from '../config/errors.js';
import {
  buildInfoEmbed,
  paginate,
  truncateText,
} from '../core/embeds.js';
import type {
  NoteRecord,
  TagRecord,
  UtilityRepo,
} from '../storage/repositories/utilityRepo.js';
import { formatDiscordTimestamp } from '../utils/time.js';

const TAG_NAME_REGEX = /^[a-z0-9_-]{1,32}$/;
const MAX_CONTENT_LENGTH = 1800;
const MAX_NOTES_PER_USER = 50;

export class UtilityService {
  constructor(private readonly utilityRepo: UtilityRepo) {}

  // ==================== F12A: Server FAQ Tags ====================

  createTag(input: {
    guildId: string;
    name: string;
    content: string;
    authorId: string;
  }): TagRecord {
    const normalized = input.name.trim().toLowerCase();
    if (!TAG_NAME_REGEX.test(normalized)) {
      throw new ValidationError(
        'Tag name must be 1–32 lowercase characters using only letters, numbers, "-" or "_".',
      );
    }
    const content = input.content.trim();
    if (content.length === 0 || content.length > MAX_CONTENT_LENGTH) {
      throw new ValidationError(
        `Tag content must be between 1 and ${MAX_CONTENT_LENGTH} characters.`,
      );
    }

    return this.utilityRepo.createTag({
      guildId: input.guildId,
      name: normalized,
      content,
      authorId: input.authorId,
    });
  }

  getAndUseTag(guildId: string, name: string): TagRecord {
    const normalized = name.trim().toLowerCase();
    const updated = this.utilityRepo.incrementTagUses(guildId, normalized);
    if (!updated) {
      throw new NotFoundError(
        `Tag "${normalized}" was not found in this server.`,
        'TAG_NOT_FOUND',
      );
    }
    return updated;
  }

  getTagInfo(guildId: string, name: string): TagRecord {
    const normalized = name.trim().toLowerCase();
    const tag = this.utilityRepo.getTag(guildId, normalized);
    if (!tag) {
      throw new NotFoundError(
        `Tag "${normalized}" was not found in this server.`,
        'TAG_NOT_FOUND',
      );
    }
    return tag;
  }

  buildTagListEmbed(guildId: string, page = 1): EmbedBuilder {
    const tags = this.utilityRepo.listTags(guildId);
    const paged = paginate(tags, page, 15);

    const lines =
      paged.items.length > 0
        ? paged.items.map(
            (t) =>
              `• **${t.name}** — ${t.uses} use${t.uses === 1 ? '' : 's'} (by <@${t.authorId}>)`,
          )
        : ['_No tags have been created in this server yet._'];

    return buildInfoEmbed(
      'Server Tags',
      truncateText(lines.join('\n'), 4096),
      `Page ${paged.page}/${paged.totalPages} • Total tags: ${paged.totalItems}`,
    );
  }

  buildTagInfoEmbed(tag: TagRecord): EmbedBuilder {
    return buildInfoEmbed(
      `Tag Info: ${tag.name}`,
      truncateText(tag.content, 1000),
    ).addFields(
      { name: 'Author', value: `<@${tag.authorId}>`, inline: true },
      { name: 'Uses', value: String(tag.uses), inline: true },
      {
        name: 'Created',
        value: formatDiscordTimestamp(new Date(tag.createdAt), 'f'),
        inline: true,
      },
    );
  }

  deleteTag(
    guildId: string,
    name: string,
    actorId: string,
    hasManageMessages: boolean,
  ): TagRecord {
    const normalized = name.trim().toLowerCase();
    const existing = this.utilityRepo.getTag(guildId, normalized);
    if (!existing) {
      throw new NotFoundError(
        `Tag "${normalized}" was not found in this server.`,
        'TAG_NOT_FOUND',
      );
    }
    if (existing.authorId !== actorId && !hasManageMessages) {
      throw new PermissionDeniedError(
        'Only the tag creator or a member with Manage Messages can delete this tag.',
      );
    }
    this.utilityRepo.deleteTag(guildId, normalized);
    return existing;
  }

  // ==================== F12B: Personal Private Notes ====================

  addNote(input: {
    userId: string;
    title: string;
    content: string;
  }): NoteRecord {
    const title = input.title.trim();
    if (title.length === 0 || title.length > 60) {
      throw new ValidationError(
        'Note title must be between 1 and 60 characters.',
      );
    }
    const content = input.content.trim();
    if (content.length === 0 || content.length > MAX_CONTENT_LENGTH) {
      throw new ValidationError(
        `Note content must be between 1 and ${MAX_CONTENT_LENGTH} characters.`,
      );
    }

    const currentCount = this.utilityRepo.countNotesByUser(input.userId);
    if (currentCount >= MAX_NOTES_PER_USER) {
      throw new LimitError(
        `You have reached the maximum of ${MAX_NOTES_PER_USER} personal notes. Delete an old note before adding a new one.`,
        'NOTE_LIMIT_REACHED',
      );
    }

    return this.utilityRepo.createNote({
      userId: input.userId,
      title,
      content,
    });
  }

  buildNoteListEmbed(userId: string, page = 1): EmbedBuilder {
    const notes = this.utilityRepo.listNotesByUser(userId);
    const paged = paginate(notes, page, 10);

    const lines =
      paged.items.length > 0
        ? paged.items.map(
            (n) =>
              `• **${n.title}** (\`${n.id}\`) — ${formatDiscordTimestamp(new Date(n.createdAt), 'R')}`,
          )
        : ['_You have no saved notes._'];

    return buildInfoEmbed(
      'Your Personal Notes',
      truncateText(lines.join('\n'), 4096),
      `Page ${paged.page}/${paged.totalPages} • ${paged.totalItems}/${MAX_NOTES_PER_USER} notes`,
    );
  }

  getNote(userId: string, query: string): NoteRecord {
    const trimmed = query.trim();
    if (!trimmed) {
      throw new ValidationError('Provide a note ID or title to look up.');
    }
    const note = this.utilityRepo.findNoteForUser(userId, trimmed);
    if (!note) {
      throw new NotFoundError(
        `No personal note matching "${trimmed}" was found.`,
        'NOTE_NOT_FOUND',
      );
    }
    return note;
  }

  deleteNote(userId: string, noteId: string): void {
    const trimmed = noteId.trim();
    if (!trimmed) {
      throw new ValidationError('Provide a note ID to delete.');
    }
    const deleted = this.utilityRepo.deleteNoteForUser(userId, trimmed);
    if (!deleted) {
      throw new NotFoundError(
        `Personal note "${trimmed}" was not found.`,
        'NOTE_NOT_FOUND',
      );
    }
  }
}
