import {
  ChannelType,
  Events,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { ValidationError } from '../config/errors.js';
import { buildSuccessEmbed } from '../core/embeds.js';
import { requireGuild, requireUserPerms } from '../core/guards.js';
import type {
  BotContext,
  ChatInputInteractionLike,
  FeatureModule,
  MemberLike,
  MessageLike,
} from '../discord/types.js';
import {
  ModService,
  type AutomodRuleName,
} from '../services/modService.js';
import { ModerationRepo } from '../storage/repositories/moderationRepo.js';
import { formatDuration } from '../utils/time.js';

export function getModService(ctx: BotContext): ModService {
  if (ctx.services.moderation) {
    return ctx.services.moderation;
  }
  const svc = new ModService(
    new ModerationRepo(ctx.database, ctx.guildConfigRepo),
    ctx.guildConfigRepo,
    ctx.logger,
  );
  ctx.services.moderation = svc;
  return svc;
}

function getActorMember(interaction: ChatInputInteractionLike): MemberLike {
  if (interaction.member) return interaction.member;
  return {
    id: interaction.user.id,
    user: interaction.user,
    displayName: interaction.user.username,
    permissions: interaction.memberPermissions ?? { has: () => false },
    roles: {
      highest: { id: interaction.guildId ?? '0', position: 0 },
      add: async () => undefined,
      remove: async () => undefined,
    },
  };
}

const automodCommandData = new SlashCommandBuilder()
  .setName('automod')
  .setDescription('Configure automated server moderation rules.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub.setName('status').setDescription('Show current AutoMod configuration.'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('toggle')
      .setDescription('Enable or disable AutoMod or a specific rule.')
      .addStringOption((opt) =>
        opt
          .setName('rule')
          .setDescription('Rule to toggle.')
          .addChoices(
            { name: 'all', value: 'all' },
            { name: 'spam', value: 'spam' },
            { name: 'words', value: 'words' },
            { name: 'invites', value: 'invites' },
            { name: 'links', value: 'links' },
            { name: 'caps', value: 'caps' },
            { name: 'mentions', value: 'mentions' },
          )
          .setRequired(true),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('enabled')
          .setDescription('Enable or disable the rule.')
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('word-add')
      .setDescription('Add a word or phrase to the blocked list.')
      .addStringOption((opt) =>
        opt
          .setName('word')
          .setDescription('Word or phrase to block.')
          .setMaxLength(64)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('word-remove')
      .setDescription('Remove a word or phrase from the blocked list.')
      .addStringOption((opt) =>
        opt
          .setName('word')
          .setDescription('Word or phrase to remove.')
          .setMaxLength(64)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('spam')
      .setDescription('Configure spam burst threshold and time window.')
      .addIntegerOption((opt) =>
        opt
          .setName('max_messages')
          .setDescription('Messages allowed in window before triggering (2..20).')
          .setMinValue(2)
          .setMaxValue(20)
          .setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('window_seconds')
          .setDescription('Sliding window in seconds (2..60).')
          .setMinValue(2)
          .setMaxValue(60)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('exempt-channel')
      .setDescription('Exempt or unexempt a channel from AutoMod.')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target channel.')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('exempt')
          .setDescription('True to exempt, false to remove exemption.')
          .setRequired(true),
      ),
  );

const warnCommandData = new SlashCommandBuilder()
  .setName('warn')
  .setDescription('Issue an official warning to a server member.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addUserOption((opt) =>
    opt.setName('member').setDescription('Member to warn.').setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('reason')
      .setDescription('Reason for warning.')
      .setMaxLength(500)
      .setRequired(true),
  );

const warningsCommandData = new SlashCommandBuilder()
  .setName('warnings')
  .setDescription('View active warnings for yourself or another member.')
  .setContexts(InteractionContextType.Guild)
  .addUserOption((opt) =>
    opt
      .setName('member')
      .setDescription('Member to inspect (omit for your own warnings).')
      .setRequired(false),
  );

const clearWarnCommandData = new SlashCommandBuilder()
  .setName('clearwarn')
  .setDescription('Clear an active warning case by case number.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addIntegerOption((opt) =>
    opt
      .setName('case_id')
      .setDescription('Case number to clear.')
      .setMinValue(1)
      .setRequired(true),
  );

const timeoutCommandData = new SlashCommandBuilder()
  .setName('timeout')
  .setDescription('Timeout (mute) a member for 1m to 28d.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addUserOption((opt) =>
    opt
      .setName('member')
      .setDescription('Member to timeout.')
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('duration')
      .setDescription('Duration between 1m and 28d (e.g. 10m, 2h, 1d).')
      .setRequired(true),
  )
  .addStringOption((opt) =>
    opt
      .setName('reason')
      .setDescription('Reason for timeout.')
      .setMaxLength(500)
      .setRequired(true),
  );

const purgeCommandData = new SlashCommandBuilder()
  .setName('purge')
  .setDescription('Bulk-delete recent messages in the current channel.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
  .addIntegerOption((opt) =>
    opt
      .setName('count')
      .setDescription('Number of messages to delete (1..100).')
      .setMinValue(1)
      .setMaxValue(100)
      .setRequired(true),
  )
  .addUserOption((opt) =>
    opt
      .setName('member')
      .setDescription('Optional member to filter deleted messages.')
      .setRequired(false),
  );

const modLogCommandData = new SlashCommandBuilder()
  .setName('modlog')
  .setDescription('View paginated moderation audit history.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
  .addUserOption((opt) =>
    opt
      .setName('member')
      .setDescription('Optional member to filter moderation cases.')
      .setRequired(false),
  )
  .addIntegerOption((opt) =>
    opt
      .setName('page')
      .setDescription('Page number (default 1).')
      .setMinValue(1)
      .setRequired(false),
  );

async function handleAutomod(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ManageGuild],
    'Manage Server',
  );
  const service = getModService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'status') {
    await interaction.reply({
      embeds: [service.getAutomodStatusEmbed(guildId)],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'toggle') {
    const rule = interaction.options.getString('rule', true) as AutomodRuleName;
    const enabled = interaction.options.getBoolean('enabled', true);
    service.toggleAutomodRule(guildId, rule, enabled);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'AutoMod Updated',
          `Rule **${rule}** is now **${enabled ? 'enabled' : 'disabled'}**.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'word-add') {
    const word = interaction.options.getString('word', true);
    const list = service.addBlockedWord(guildId, word);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Blocked Word Added',
          `Added \`${word.trim().toLowerCase()}\` (${list.length} blocked word(s) total).`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'word-remove') {
    const word = interaction.options.getString('word', true);
    const list = service.removeBlockedWord(guildId, word);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Blocked Word Removed',
          `Removed \`${word.trim().toLowerCase()}\` (${list.length} blocked word(s) remaining).`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'spam') {
    const maxMessages = interaction.options.getInteger('max_messages', true);
    const windowSeconds = interaction.options.getInteger('window_seconds', true);
    service.configureSpam(guildId, maxMessages, windowSeconds);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Spam Filter Configured',
          `Spam burst limit set to **${maxMessages}** messages per **${windowSeconds}s**.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'exempt-channel') {
    const channel = interaction.options.getChannel('channel', true);
    const exempt = interaction.options.getBoolean('exempt', true);
    service.setExemptChannel(guildId, channel.id, exempt);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Channel Exemption Updated',
          `<#${channel.id}> is now **${exempt ? 'exempt' : 'monitored'}** by AutoMod.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /automod subcommand "${sub}".`);
}

async function handleWarn(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guild } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ModerateMembers],
    'Moderate Members',
  );

  const targetUser = interaction.options.getUser('member', true);
  const resolvedMember = interaction.options.getMember('member');
  const reason = interaction.options.getString('reason', true);
  const actor = getActorMember(interaction);

  const res = await getModService(ctx).warnMember({
    guild,
    actor,
    targetUser,
    resolvedMember,
    reason,
    client: ctx.client(),
  });

  await interaction.reply({
    embeds: [
      buildSuccessEmbed(
        `Warning Issued (Case #${res.caseRecord.caseNumber})`,
        `Warned <@${targetUser.id}>.\n**Reason:** ${res.caseRecord.reason}\n**Active Warnings:** ${res.activeWarningsCount}`,
      ),
    ],
    ephemeral: true,
  });
}

async function handleWarnings(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  const targetUser = interaction.options.getUser('member') ?? interaction.user;
  if (targetUser.id !== interaction.user.id) {
    requireUserPerms(
      interaction,
      [PermissionFlagsBits.ModerateMembers],
      'Moderate Members',
    );
  }

  const embed = getModService(ctx).listWarningsEmbed(guildId, targetUser);
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleClearWarn(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ModerateMembers],
    'Moderate Members',
  );
  const caseId = interaction.options.getInteger('case_id', true);
  const cleared = getModService(ctx).clearWarning(guildId, caseId);

  await interaction.reply({
    embeds: [
      buildSuccessEmbed(
        'Warning Cleared',
        `Cleared warning **Case #${cleared.caseNumber}** for <@${cleared.targetUserId}>.`,
      ),
    ],
    ephemeral: true,
  });
}

async function handleTimeout(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guild } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ModerateMembers],
    'Moderate Members',
  );

  const targetUser = interaction.options.getUser('member', true);
  const resolvedMember = interaction.options.getMember('member');
  const durationInput = interaction.options.getString('duration', true);
  const reason = interaction.options.getString('reason', true);
  const actor = getActorMember(interaction);

  const res = await getModService(ctx).timeoutMember({
    guild,
    actor,
    targetUser,
    resolvedMember,
    durationInput,
    reason,
    client: ctx.client(),
  });

  await interaction.reply({
    embeds: [
      buildSuccessEmbed(
        `Member Timed Out (Case #${res.caseRecord.caseNumber})`,
        `Timed out <@${targetUser.id}> for **${formatDuration(res.durationMs)}**.\n**Reason:** ${res.caseRecord.reason}`,
      ),
    ],
    ephemeral: true,
  });
}

async function handlePurge(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guild } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ManageMessages],
    'Manage Messages',
  );
  if (!interaction.channel) {
    throw new ValidationError('Current channel could not be resolved.');
  }

  const count = interaction.options.getInteger('count', true);
  const targetUser = interaction.options.getUser('member');
  const actor = getActorMember(interaction);

  const res = await getModService(ctx).purgeMessages({
    guild,
    channel: interaction.channel,
    actor,
    count,
    targetUser,
    client: ctx.client(),
  });

  await interaction.reply({
    embeds: [
      buildSuccessEmbed(
        'Messages Purged',
        `Deleted **${res.deletedCount}** message(s)${targetUser ? ` from <@${targetUser.id}>` : ''}.`,
        `Case #${res.caseRecord.caseNumber}`,
      ),
    ],
    ephemeral: true,
  });
}

async function handleModLog(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ModerateMembers],
    'Moderate Members',
  );
  const targetUser = interaction.options.getUser('member');
  const page = interaction.options.getInteger('page') ?? 1;

  const embed = getModService(ctx).buildModLogEmbed(
    guildId,
    targetUser,
    page,
  );
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

export const moderationModule: FeatureModule = {
  id: 'moderation',
  name: 'Moderation & AutoMod',
  description:
    'Automated spam/word/invite/link/caps filtering, warnings, timeouts, purge, and audit log.',
  commands: [
    {
      data: automodCommandData,
      module: 'moderation',
      execute: handleAutomod,
    },
    {
      data: warnCommandData,
      module: 'moderation',
      execute: handleWarn,
    },
    {
      data: warningsCommandData,
      module: 'moderation',
      execute: handleWarnings,
    },
    {
      data: clearWarnCommandData,
      module: 'moderation',
      execute: handleClearWarn,
    },
    {
      data: timeoutCommandData,
      module: 'moderation',
      execute: handleTimeout,
    },
    {
      data: purgeCommandData,
      module: 'moderation',
      execute: handlePurge,
    },
    {
      data: modLogCommandData,
      module: 'moderation',
      execute: handleModLog,
    },
  ],
  registerEvents(dispatcher, ctx) {
    dispatcher.on(
      Events.MessageCreate,
      'moderation:automodCreate',
      async (message: MessageLike) => {
        await getModService(ctx).handleMessageForAutomod(message, ctx.client());
      },
    );
    dispatcher.on(
      Events.MessageUpdate,
      'moderation:automodUpdate',
      async (_oldMessage: MessageLike, newMessage: MessageLike) => {
        await getModService(ctx).handleMessageForAutomod(
          newMessage,
          ctx.client(),
        );
      },
    );
  },
};
