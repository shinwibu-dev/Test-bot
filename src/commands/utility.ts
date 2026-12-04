import {
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { ValidationError } from '../config/errors.js';
import { buildInfoEmbed, buildSuccessEmbed } from '../core/embeds.js';
import { requireGuild, requireUserPerms } from '../core/guards.js';
import type {
  BotContext,
  ChatInputInteractionLike,
  FeatureModule,
} from '../discord/types.js';
import { UtilityService } from '../services/utilityService.js';
import { UtilityRepo } from '../storage/repositories/utilityRepo.js';
import { formatDiscordTimestamp } from '../utils/time.js';

export function getUtilityService(ctx: BotContext): UtilityService {
  if (ctx.services.utility) {
    return ctx.services.utility;
  }
  const svc = new UtilityService(
    new UtilityRepo(ctx.database, ctx.guildConfigRepo),
  );
  ctx.services.utility = svc;
  return svc;
}

function hasManageMessagesPerm(interaction: {
  memberPermissions?: {
    has(p: bigint | string, checkAdmin?: boolean): boolean;
  } | null;
  member?: {
    permissions: { has(p: bigint | string, checkAdmin?: boolean): boolean };
  } | null;
}): boolean {
  const perms = interaction.memberPermissions ?? interaction.member?.permissions;
  return Boolean(perms?.has(PermissionFlagsBits.ManageMessages, true));
}

const tagCommandData = new SlashCommandBuilder()
  .setName('tag')
  .setDescription('Create and retrieve server FAQ tags.')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub
      .setName('create')
      .setDescription('Create a new server FAQ tag (Manage Messages).')
      .addStringOption((opt) =>
        opt
          .setName('name')
          .setDescription('Tag name (1–32 chars: a-z, 0-9, -, _).')
          .setMaxLength(32)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('content')
          .setDescription('Tag response content (1–1800 chars).')
          .setMaxLength(1800)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('get')
      .setDescription('Post a server tag.')
      .addStringOption((opt) =>
        opt.setName('name').setDescription('Tag name.').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('list')
      .setDescription('List tags in this server.')
      .addIntegerOption((opt) =>
        opt
          .setName('page')
          .setDescription('Page number (default 1).')
          .setMinValue(1)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('info')
      .setDescription('Inspect tag metadata (author, uses, created date).')
      .addStringOption((opt) =>
        opt.setName('name').setDescription('Tag name.').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('delete')
      .setDescription('Delete a server tag (creator or Manage Messages).')
      .addStringOption((opt) =>
        opt.setName('name').setDescription('Tag name.').setRequired(true),
      ),
  );

const noteCommandData = new SlashCommandBuilder()
  .setName('note')
  .setDescription('Manage your private personal notes (ephemeral, DM & Server).')
  .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
  .addSubcommand((sub) =>
    sub
      .setName('add')
      .setDescription('Save a private personal note (max 50 notes).')
      .addStringOption((opt) =>
        opt
          .setName('title')
          .setDescription('Note title (1–60 chars).')
          .setMaxLength(60)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('content')
          .setDescription('Note content (1–1800 chars).')
          .setMaxLength(1800)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('list')
      .setDescription('List your personal notes.')
      .addIntegerOption((opt) =>
        opt
          .setName('page')
          .setDescription('Page number (default 1).')
          .setMinValue(1)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('get')
      .setDescription('Retrieve a personal note by ID or title.')
      .addStringOption((opt) =>
        opt
          .setName('query')
          .setDescription('Note ID or title.')
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('delete')
      .setDescription('Delete one of your personal notes by ID.')
      .addStringOption((opt) =>
        opt
          .setName('note_id')
          .setDescription('Note ID to delete.')
          .setRequired(true),
      ),
  );

async function handleTagCommand(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  const service = getUtilityService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'create') {
    requireUserPerms(
      interaction,
      [PermissionFlagsBits.ManageMessages],
      'Manage Messages',
    );
    const name = interaction.options.getString('name', true);
    const content = interaction.options.getString('content', true);
    const created = service.createTag({
      guildId,
      name,
      content,
      authorId: interaction.user.id,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Tag Created',
          `Created tag **${created.name}**. Retrieve it anytime with \`/tag get name:${created.name}\`.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'get') {
    const name = interaction.options.getString('name', true);
    const tag = service.getAndUseTag(guildId, name);
    await interaction.reply({
      embeds: [
        buildInfoEmbed(
          tag.name,
          tag.content,
          `Tag • ${tag.uses} use${tag.uses === 1 ? '' : 's'}`,
        ),
      ],
    });
    return;
  }

  if (sub === 'list') {
    const page = interaction.options.getInteger('page') ?? 1;
    await interaction.reply({
      embeds: [service.buildTagListEmbed(guildId, page)],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'info') {
    const name = interaction.options.getString('name', true);
    const tag = service.getTagInfo(guildId, name);
    await interaction.reply({
      embeds: [service.buildTagInfoEmbed(tag)],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'delete') {
    const name = interaction.options.getString('name', true);
    const deleted = service.deleteTag(
      guildId,
      name,
      interaction.user.id,
      hasManageMessagesPerm(interaction),
    );
    await interaction.reply({
      embeds: [
        buildSuccessEmbed('Tag Deleted', `Deleted tag **${deleted.name}**.`),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /tag subcommand "${sub}".`);
}

async function handleNoteCommand(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const service = getUtilityService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'add') {
    const title = interaction.options.getString('title', true);
    const content = interaction.options.getString('content', true);
    const created = service.addNote({
      userId: interaction.user.id,
      title,
      content,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Personal Note Saved',
          `Saved note **${created.title}** (ID: \`${created.id}\`).`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'list') {
    const page = interaction.options.getInteger('page') ?? 1;
    await interaction.reply({
      embeds: [service.buildNoteListEmbed(interaction.user.id, page)],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'get') {
    const query = interaction.options.getString('query', true);
    const note = service.getNote(interaction.user.id, query);
    await interaction.reply({
      embeds: [
        buildInfoEmbed(
          note.title,
          note.content,
          `Note ID: ${note.id} • Saved ${formatDiscordTimestamp(new Date(note.createdAt), 'f')}`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'delete') {
    const noteId = interaction.options.getString('note_id', true);
    service.deleteNote(interaction.user.id, noteId);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Personal Note Deleted',
          `Deleted note \`${noteId.trim()}\`.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /note subcommand "${sub}".`);
}

export const tagsModule: FeatureModule = {
  id: 'tags',
  name: 'Server Tags',
  description: 'Custom server FAQ and quick-reference tags.',
  commands: [
    {
      data: tagCommandData,
      module: 'tags',
      execute: handleTagCommand,
    },
  ],
};

export const notesModule: FeatureModule = {
  id: 'notes',
  name: 'Personal Notes',
  description: 'Private ephemeral personal notes available in servers and DMs.',
  commands: [
    {
      data: noteCommandData,
      module: 'notes',
      execute: handleNoteCommand,
    },
  ],
};
