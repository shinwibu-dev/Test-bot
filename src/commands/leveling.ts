import {
  ChannelType,
  Events,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { ValidationError } from '../config/errors.js';
import { buildInfoEmbed, buildSuccessEmbed } from '../core/embeds.js';
import { requireGuild, requireUserPerms } from '../core/guards.js';
import type {
  BotContext,
  ButtonInteractionLike,
  ChatInputInteractionLike,
  FeatureModule,
  MessageLike,
  VoiceStateLike,
} from '../discord/types.js';
import { LevelingService } from '../services/levelingService.js';
import { LevelingRepo } from '../storage/repositories/levelingRepo.js';

function getLevelingService(ctx: BotContext): LevelingService {
  if (ctx.services.leveling) {
    return ctx.services.leveling;
  }
  const svc = new LevelingService(
    new LevelingRepo(ctx.database, ctx.guildConfigRepo),
    ctx.guildConfigRepo,
    ctx.logger,
  );
  ctx.services.leveling = svc;
  return svc;
}

const dailyCommandData = new SlashCommandBuilder()
  .setName('daily')
  .setDescription('Claim your daily XP bonus and build your server streak.')
  .setContexts(InteractionContextType.Guild);

const rankCommandData = new SlashCommandBuilder()
  .setName('rank')
  .setDescription('View XP, level, server rank, and streak for yourself or a member.')
  .setContexts(InteractionContextType.Guild)
  .addUserOption((opt) =>
    opt
      .setName('member')
      .setDescription('Member to inspect (defaults to you).')
      .setRequired(false),
  );

const leaderboardCommandData = new SlashCommandBuilder()
  .setName('leaderboard')
  .setDescription('View the server XP or daily streak leaderboard.')
  .setContexts(InteractionContextType.Guild)
  .addStringOption((opt) =>
    opt
      .setName('sort')
      .setDescription('Leaderboard ranking metric.')
      .setRequired(false)
      .addChoices(
        { name: 'xp', value: 'xp' },
        { name: 'streak', value: 'streak' },
      ),
  )
  .addIntegerOption((opt) =>
    opt
      .setName('page')
      .setDescription('Page number to display.')
      .setMinValue(1)
      .setMaxValue(1000)
      .setRequired(false),
  );

const xpAdminCommandData = new SlashCommandBuilder()
  .setName('xpadmin')
  .setDescription('Manage member XP and levels (Admin).')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('grant')
      .setDescription('Grant bonus XP to a member.')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Target member.').setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('amount')
          .setDescription('XP amount to grant (1..1,000,000).')
          .setMinValue(1)
          .setMaxValue(1_000_000)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('set')
      .setDescription('Set total XP for a member.')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Target member.').setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('xp')
          .setDescription('Exact total XP (0..100,000,000).')
          .setMinValue(0)
          .setMaxValue(100_000_000)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('reset')
      .setDescription('Reset XP, level, and streak stats for a member.')
      .addUserOption((opt) =>
        opt.setName('member').setDescription('Target member.').setRequired(true),
      ),
  );

const xpConfigCommandData = new SlashCommandBuilder()
  .setName('xpconfig')
  .setDescription('Configure leveling cooldowns, rewards, and channels.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('cooldown')
      .setDescription('Set message XP cooldown in seconds.')
      .addIntegerOption((opt) =>
        opt
          .setName('seconds')
          .setDescription('Cooldown seconds (0..3600).')
          .setMinValue(0)
          .setMaxValue(3600)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('reward-add')
      .setDescription('Assign a role reward to unlock at a specific level.')
      .addIntegerOption((opt) =>
        opt
          .setName('level')
          .setDescription('Target level (1..500).')
          .setMinValue(1)
          .setMaxValue(500)
          .setRequired(true),
      )
      .addRoleOption((opt) =>
        opt
          .setName('role')
          .setDescription('Role to grant on reaching this level.')
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('reward-remove')
      .setDescription('Remove a level role reward.')
      .addIntegerOption((opt) =>
        opt
          .setName('level')
          .setDescription('Level reward to remove.')
          .setMinValue(1)
          .setMaxValue(500)
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('announce-channel')
      .setDescription('Set or clear the level-up announcement channel.')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Channel for level-up messages (omit to clear).')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('ignore-channel')
      .setDescription('Ignore or un-ignore a channel for message XP.')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target text channel.')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('ignored')
          .setDescription('Whether to ignore XP in this channel.')
          .setRequired(true),
      ),
  );

async function handleDaily(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  const service = getLevelingService(ctx);
  const res = await service.claimDaily(
    guildId,
    interaction.user.id,
    interaction.member,
    guild,
  );

  const bonusLine =
    res.milestoneBonus > 0
      ? `\nMilestone Bonus: **+${res.milestoneBonus} XP**`
      : '';
  const levelLine = res.leveledUp
    ? `\nLevel Up! You are now **Level ${res.newLevel}**!`
    : '';

  const embed = buildSuccessEmbed(
    'Daily XP Claimed!',
    `You earned **+${res.xpDelta} XP** (Base: ${res.baseXp} XP).${bonusLine}\nCurrent Streak: **${res.streak} day(s)**\nTotal XP: **${res.record.xp}** (Level ${res.record.level})${levelLine}`,
  );
  await interaction.reply({ embeds: [embed] });
}

async function handleRank(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  const targetUser =
    interaction.options.getUser('member') ??
    interaction.options.getMember('member')?.user ??
    interaction.user;

  const service = getLevelingService(ctx);
  const embed = service.buildRankEmbed(guildId, targetUser);
  await interaction.reply({ embeds: [embed] });
}

async function handleLeaderboard(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  const rawSort = interaction.options.getString('sort') ?? 'xp';
  if (rawSort !== 'xp' && rawSort !== 'streak') {
    throw new ValidationError('Sort must be "xp" or "streak".');
  }
  const page = interaction.options.getInteger('page') ?? 1;
  const service = getLevelingService(ctx);
  const payload = service.buildLeaderboardPayload(
    guildId,
    guild.name,
    rawSort,
    page,
  );
  await interaction.reply(payload);
}

async function handleLeaderboardButton(
  interaction: ButtonInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  const parts = interaction.customId.split(':');
  // gp:lb:<guildId>:<sort>:<page>:<dir>
  const targetGuildId = parts[2];
  const rawSort = parts[3];
  const rawPage = Number(parts[4]);

  if (
    targetGuildId !== guildId ||
    (rawSort !== 'xp' && rawSort !== 'streak') ||
    !Number.isInteger(rawPage)
  ) {
    throw new ValidationError('Invalid leaderboard pagination token.');
  }

  const service = getLevelingService(ctx);
  const payload = service.buildLeaderboardPayload(
    guildId,
    guild.name,
    rawSort,
    rawPage,
  );
  await interaction.update(payload);
}

async function handleXpAdmin(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ManageGuild],
    'Manage Server',
  );

  const sub = interaction.options.getSubcommand(true);
  const targetUser =
    interaction.options.getUser('member') ??
    interaction.options.getMember('member')?.user;
  if (!targetUser) {
    throw new ValidationError('Target member is required.');
  }
  const targetMember =
    interaction.options.getMember('member') ??
    guild.members.cache.get(targetUser.id) ??
    null;

  const service = getLevelingService(ctx);

  if (sub === 'grant') {
    const amount = interaction.options.getInteger('amount', true);
    const res = await service.adminGrant(
      guildId,
      targetUser,
      amount,
      guild,
      targetMember,
    );
    const embed = buildSuccessEmbed(
      'XP Granted',
      `Granted **+${amount} XP** to <@${targetUser.id}>.\nTotal XP: **${res.record.xp}** (Level ${res.record.level}).`,
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (sub === 'set') {
    const xp = interaction.options.getInteger('xp', true);
    const res = await service.adminSet(
      guildId,
      targetUser,
      xp,
      guild,
      targetMember,
    );
    const embed = buildSuccessEmbed(
      'XP Updated',
      `Set <@${targetUser.id}>'s XP to **${res.record.xp}** (Level ${res.record.level}).`,
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (sub === 'reset') {
    const reset = service.adminReset(guildId, targetUser);
    const embed = buildInfoEmbed(
      'XP Reset',
      reset
        ? `Reset leveling stats for <@${targetUser.id}>.`
        : `<@${targetUser.id}> had no recorded XP stats to reset.`,
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  throw new ValidationError(`Unsupported /xpadmin subcommand "${sub}".`);
}

async function handleXpConfig(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ManageGuild],
    'Manage Server',
  );

  const sub = interaction.options.getSubcommand(true);
  const service = getLevelingService(ctx);

  if (sub === 'cooldown') {
    const seconds = interaction.options.getInteger('seconds', true);
    service.configCooldown(guildId, seconds);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'XP Cooldown Updated',
          `Message XP cooldown set to **${seconds} second(s)**.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'reward-add') {
    const level = interaction.options.getInteger('level', true);
    const role = interaction.options.getRole('role', true);
    service.configRewardAdd(
      guildId,
      level,
      role,
      guild.members.me,
      interaction.member,
      guild.ownerId,
    );
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Level Reward Configured',
          `Members reaching **Level ${level}** will now receive <@&${role.id}>.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'reward-remove') {
    const level = interaction.options.getInteger('level', true);
    service.configRewardRemove(guildId, level);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Level Reward Removed',
          `Removed the role reward for **Level ${level}**.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'announce-channel') {
    const channel = interaction.options.getChannel('channel');
    service.configAnnounceChannel(guildId, channel ? channel.id : null);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Level-Up Channel Updated',
          channel
            ? `Level-up announcements will be sent to <#${channel.id}>.`
            : 'Level-up announcement channel cleared (falls back to active channel).',
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'ignore-channel') {
    const channel = interaction.options.getChannel('channel', true);
    const ignored = interaction.options.getBoolean('ignored', true);
    service.configIgnoreChannel(guildId, channel.id, ignored);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'XP Channel Filter Updated',
          ignored
            ? `<#${channel.id}> is now ignored for message XP.`
            : `<#${channel.id}> will now award message XP.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /xpconfig subcommand "${sub}".`);
}

export const levelingModule: FeatureModule = {
  id: 'leveling',
  name: 'Leveling & Streaks',
  description: 'Message/voice XP, daily streaks, rank cards, and role rewards.',
  commands: [
    {
      data: dailyCommandData,
      module: 'leveling',
      execute: handleDaily,
    },
    {
      data: rankCommandData,
      module: 'leveling',
      execute: handleRank,
    },
    {
      data: leaderboardCommandData,
      module: 'leveling',
      execute: handleLeaderboard,
    },
    {
      data: xpAdminCommandData,
      module: 'leveling',
      execute: handleXpAdmin,
    },
    {
      data: xpConfigCommandData,
      module: 'leveling',
      execute: handleXpConfig,
    },
  ],
  componentHandlers: [
    {
      prefix: 'gp:lb:',
      module: 'leveling',
      kinds: ['button'],
      execute: async (interaction, ctx) => {
        await handleLeaderboardButton(
          interaction as ButtonInteractionLike,
          ctx,
        );
      },
    },
  ],
  registerEvents(dispatcher, ctx) {
    dispatcher.on(
      Events.MessageCreate,
      'leveling:messageXp',
      async (message: MessageLike) => {
        await getLevelingService(ctx).handleMessageXp(message);
      },
    );
    dispatcher.on(
      Events.VoiceStateUpdate,
      'leveling:voiceXp',
      async (oldState: VoiceStateLike, newState: VoiceStateLike) => {
        await getLevelingService(ctx).handleVoiceStateUpdate(
          oldState,
          newState,
        );
      },
    );
  },
};
