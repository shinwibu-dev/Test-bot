import {
  ActionRowBuilder,
  ChannelType,
  Events,
  InteractionContextType,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { ValidationError } from '../config/errors.js';
import { buildInfoEmbed, buildSuccessEmbed } from '../core/embeds.js';
import {
  requireBotPerms,
  requireGuild,
  requireUserPerms,
} from '../core/guards.js';
import type {
  BotContext,
  ButtonInteractionLike,
  ChatInputInteractionLike,
  FeatureModule,
  GuildLike,
  MemberLike,
  ModalInteractionLike,
  ReactionLike,
  SelectInteractionLike,
  UserLike,
} from '../discord/types.js';
import { CommunityService } from '../services/communityService.js';
import {
  CommunityRepo,
  type RolePanelMode,
  type RolePanelRenderStyle,
} from '../storage/repositories/communityRepo.js';

export function getCommunityService(ctx: BotContext): CommunityService {
  if (ctx.services.community) {
    return ctx.services.community;
  }
  const svc = new CommunityService(
    new CommunityRepo(ctx.database, ctx.guildConfigRepo),
    ctx.guildConfigRepo,
    ctx.logger,
  );
  ctx.services.community = svc;
  return svc;
}

async function resolveActorMember(
  guild: GuildLike,
  userId: string,
  fallbackMember: MemberLike | null,
): Promise<MemberLike | null> {
  return (
    guild.members.cache.get(userId) ??
    (await guild.members.fetch(userId)) ??
    fallbackMember
  );
}

// ==================== /roles ====================

const rolesCommandData = new SlashCommandBuilder()
  .setName('roles')
  .setDescription('Create and manage self-service role picker panels.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(
    PermissionFlagsBits.ManageGuild | PermissionFlagsBits.ManageRoles,
  )
  .addSubcommand((sub) =>
    sub
      .setName('panel-create')
      .setDescription('Create a new role picker panel.')
      .addStringOption((opt) =>
        opt
          .setName('title')
          .setDescription('Title of the role panel.')
          .setMaxLength(100)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('description')
          .setDescription('Optional panel description.')
          .setMaxLength(1000)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('mode')
          .setDescription('Multiple roles or exclusive single role.')
          .addChoices(
            { name: 'multiple', value: 'multiple' },
            { name: 'exclusive', value: 'exclusive' },
          )
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('style')
          .setDescription('UI control style (buttons or select menu).')
          .addChoices(
            { name: 'buttons', value: 'buttons' },
            { name: 'select', value: 'select' },
          )
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('panel-add')
      .setDescription('Add a role to a role picker panel (max 10 roles).')
      .addStringOption((opt) =>
        opt.setName('panel_id').setDescription('Panel ID.').setRequired(true),
      )
      .addRoleOption((opt) =>
        opt.setName('role').setDescription('Role to add.').setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('label')
          .setDescription('Optional button/option label.')
          .setMaxLength(80)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('emoji')
          .setDescription('Optional emoji.')
          .setMaxLength(64)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('description')
          .setDescription('Optional description (for select menu).')
          .setMaxLength(100)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('panel-remove')
      .setDescription('Remove a role from a role picker panel.')
      .addStringOption((opt) =>
        opt.setName('panel_id').setDescription('Panel ID.').setRequired(true),
      )
      .addRoleOption((opt) =>
        opt.setName('role').setDescription('Role to remove.').setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('panel-publish')
      .setDescription('Publish or refresh a role picker panel in a channel.')
      .addStringOption((opt) =>
        opt.setName('panel_id').setDescription('Panel ID.').setRequired(true),
      )
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target channel (defaults to current channel).')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false),
      ),
  );

async function handleRolesCommand(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ManageGuild, PermissionFlagsBits.ManageRoles],
    'Manage Server & Manage Roles',
  );

  const service = getCommunityService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'panel-create') {
    const title = interaction.options.getString('title', true);
    const description = interaction.options.getString('description');
    const mode =
      (interaction.options.getString('mode') as RolePanelMode | null) ??
      'multiple';
    const style =
      (interaction.options.getString('style') as RolePanelRenderStyle | null) ??
      'buttons';

    const panel = service.createRolePanel({
      guildId,
      title,
      description,
      mode,
      renderStyle: style,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Role Panel Created',
          `Created panel **${panel.title}** (ID: \`${panel.id}\`, mode: \`${panel.mode}\`, style: \`${panel.renderStyle}\`).\nAdd roles with \`/roles panel-add panel_id:${panel.id} role:@Role\`, then publish with \`/roles panel-publish panel_id:${panel.id}\`.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'panel-add') {
    const panelId = interaction.options.getString('panel_id', true).trim();
    const role = interaction.options.getRole('role', true);
    const label = interaction.options.getString('label');
    const emoji = interaction.options.getString('emoji');
    const description = interaction.options.getString('description');
    const actor = await resolveActorMember(
      guild,
      interaction.user.id,
      interaction.member,
    );
    const botMember =
      guild.members.me ??
      (guild.members.fetchMe ? await guild.members.fetchMe() : null);

    const item = service.addRoleToPanel({
      guildId,
      panelId,
      role,
      botMember,
      actor,
      guildOwnerId: guild.ownerId,
      label,
      emoji,
      description,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Role Added to Panel',
          `Added <@&${item.roleId}> (**${item.label}**) to panel \`${panelId}\`.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'panel-remove') {
    const panelId = interaction.options.getString('panel_id', true).trim();
    const role = interaction.options.getRole('role', true);
    service.removeRoleFromPanel(guildId, panelId, role.id);

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Role Removed from Panel',
          `Removed <@&${role.id}> from panel \`${panelId}\`.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'panel-publish') {
    const panelId = interaction.options.getString('panel_id', true).trim();
    const targetChannel =
      interaction.options.getChannel('channel') ?? interaction.channel;
    if (!targetChannel) {
      throw new ValidationError('Target channel could not be resolved.');
    }

    const res = await service.publishRolePanel({
      guild,
      panelId,
      channel: targetChannel,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Role Panel Published',
          `Published panel **${res.panel.title}** (\`${res.panel.id}\`) to <#${targetChannel.id}>.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /roles subcommand "${sub}".`);
}

async function handleRoleButton(
  interaction: ButtonInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guild } = requireGuild(interaction);
  const parts = interaction.customId.split(':');
  // gp:role:<panelId>:<roleId>
  const panelId = parts[2];
  const roleId = parts[3];
  if (!panelId || !roleId) {
    throw new ValidationError('Invalid role panel button.');
  }

  const member = await resolveActorMember(
    guild,
    interaction.user.id,
    interaction.member,
  );
  if (!member) {
    throw new ValidationError('Could not resolve your server member record.');
  }

  const res = await getCommunityService(ctx).togglePanelRole({
    guild,
    member,
    panelId,
    roleIds: [roleId],
  });

  const lines: string[] = [];
  if (res.added.length > 0) {
    lines.push(`Added: ${res.added.map((id) => `<@&${id}>`).join(', ')}`);
  }
  if (res.removed.length > 0) {
    lines.push(`Removed: ${res.removed.map((id) => `<@&${id}>`).join(', ')}`);
  }

  await interaction.reply({
    embeds: [
      buildSuccessEmbed(
        'Roles Updated',
        lines.join('\n') || 'No role changes applied.',
      ),
    ],
    ephemeral: true,
  });
}

async function handleRoleSelect(
  interaction: SelectInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guild } = requireGuild(interaction);
  const parts = interaction.customId.split(':');
  // gp:rolesel:<panelId>
  const panelId = parts[2];
  if (!panelId) {
    throw new ValidationError('Invalid role panel select menu.');
  }

  const member = await resolveActorMember(
    guild,
    interaction.user.id,
    interaction.member,
  );
  if (!member) {
    throw new ValidationError('Could not resolve your server member record.');
  }

  const res = await getCommunityService(ctx).togglePanelRole({
    guild,
    member,
    panelId,
    roleIds: interaction.values,
  });

  const lines: string[] = [];
  if (res.added.length > 0) {
    lines.push(`Added: ${res.added.map((id) => `<@&${id}>`).join(', ')}`);
  }
  if (res.removed.length > 0) {
    lines.push(`Removed: ${res.removed.map((id) => `<@&${id}>`).join(', ')}`);
  }

  await interaction.reply({
    embeds: [
      buildSuccessEmbed(
        'Roles Updated',
        lines.join('\n') || 'No role changes applied.',
      ),
    ],
    ephemeral: true,
  });
}

// ==================== /starboard ====================

const starboardCommandData = new SlashCommandBuilder()
  .setName('starboard')
  .setDescription('Configure and view the server Starboard highlights.')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub
      .setName('config')
      .setDescription('Configure the starboard channel and threshold.')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Channel where starred messages are posted.')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('threshold')
          .setDescription('Minimum stars required (1..50).')
          .setMinValue(1)
          .setMaxValue(50)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('emoji')
          .setDescription('Reaction emoji to track (default ⭐).')
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('allow_self_star')
          .setDescription('Allow message authors to star their own messages.')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('disable').setDescription('Disable starboard highlights.'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('top')
      .setDescription('Show the top starred messages in this server.')
      .addIntegerOption((opt) =>
        opt
          .setName('limit')
          .setDescription('Number of top messages to show (1..15).')
          .setMinValue(1)
          .setMaxValue(15)
          .setRequired(false),
      ),
  );

async function handleStarboardCommand(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  const service = getCommunityService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'config') {
    requireUserPerms(
      interaction,
      [PermissionFlagsBits.ManageGuild],
      'Manage Server',
    );
    const channel = interaction.options.getChannel('channel', true);
    const threshold = interaction.options.getInteger('threshold');
    const emoji = interaction.options.getString('emoji');
    const allowSelfStar = interaction.options.getBoolean('allow_self_star');

    const updated = service.configureStarboard({
      guild,
      channel,
      threshold,
      emoji,
      allowSelfStar,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Starboard Configured',
          `Channel: <#${updated.starboardChannelId}>\nThreshold: **${updated.starboardThreshold}**\nEmoji: ${updated.starboardEmoji}\nSelf-star: **${updated.starboardSelfStar ? 'Allowed' : 'Disallowed'}**`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'disable') {
    requireUserPerms(
      interaction,
      [PermissionFlagsBits.ManageGuild],
      'Manage Server',
    );
    service.disableStarboard(guildId);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Starboard Disabled',
          'Starboard highlights have been disabled for this server.',
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'top') {
    const limit = interaction.options.getInteger('limit') ?? 10;
    const cfg = ctx.guildConfigRepo.ensure(guildId);
    const posts = service.getTopStarboardPosts(guildId, limit);
    const lines =
      posts.length > 0
        ? posts.map(
            (p, idx) =>
              `**${idx + 1}.** ${cfg.starboardEmoji} **${p.starCount}** — by <@${p.authorId}> in <#${p.sourceChannelId}> ([Source](https://discord.com/channels/${guildId}/${p.sourceChannelId}/${p.sourceMessageId}))`,
          )
        : ['_No starred messages recorded yet._'];

    await interaction.reply({
      embeds: [buildInfoEmbed('Top Starboard Highlights', lines.join('\n'))],
    });
    return;
  }

  throw new ValidationError(`Unsupported /starboard subcommand "${sub}".`);
}

// ==================== /welcome ====================

const welcomeCommandData = new SlashCommandBuilder()
  .setName('welcome')
  .setDescription('Configure welcome and goodbye onboarding cards.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('config')
      .setDescription('Configure welcome channel, message template, and optional auto-role.')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Channel for welcome cards.')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('message')
          .setDescription('Template supporting {user}, {username}, {server}, {member_count}.')
          .setMaxLength(1500)
          .setRequired(false),
      )
      .addRoleOption((opt) =>
        opt
          .setName('auto_role')
          .setDescription('Optional role assigned to new human members.')
          .setRequired(false),
      )
      .addChannelOption((opt) =>
        opt
          .setName('goodbye_channel')
          .setDescription('Optional channel for goodbye cards.')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('goodbye_message')
          .setDescription('Optional goodbye template.')
          .setMaxLength(1500)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName('disable').setDescription('Disable welcome and goodbye cards.'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('test')
      .setDescription('Preview your welcome/goodbye card ephemerally.'),
  );

async function handleWelcomeCommand(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ManageGuild],
    'Manage Server',
  );
  const service = getCommunityService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'config') {
    const channel = interaction.options.getChannel('channel', true);
    const message = interaction.options.getString('message');
    const autoRole = interaction.options.getRole('auto_role');
    const goodbyeChannel = interaction.options.getChannel('goodbye_channel');
    const goodbyeMessage = interaction.options.getString('goodbye_message');
    const actor = await resolveActorMember(
      guild,
      interaction.user.id,
      interaction.member,
    );

    const cfg = service.configureWelcome({
      guild,
      channel,
      message: message ?? undefined,
      autoRole: autoRole ?? undefined,
      goodbyeChannel: goodbyeChannel ?? undefined,
      goodbyeMessage: goodbyeMessage ?? undefined,
      actor,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Welcome Onboarding Configured',
          `Welcome Channel: <#${cfg.welcomeChannelId}>\nAuto-Role: ${cfg.welcomeAutoRoleId ? `<@&${cfg.welcomeAutoRoleId}>` : 'None'}\nGoodbye Channel: ${cfg.goodbyeChannelId ? `<#${cfg.goodbyeChannelId}>` : 'None'}`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'disable') {
    service.disableWelcome(guildId);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Welcome Onboarding Disabled',
          'Welcome/goodbye cards and auto-role have been cleared.',
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'test') {
    const member =
      (await resolveActorMember(
        guild,
        interaction.user.id,
        interaction.member,
      )) ??
      ({
        id: interaction.user.id,
        user: interaction.user,
        displayName: interaction.user.username,
        permissions: interaction.memberPermissions ?? {
          has: () => false,
        },
        roles: {
          highest: { id: guildId, position: 0 },
          add: async () => undefined,
          remove: async () => undefined,
        },
      } as MemberLike);

    const preview = service.buildWelcomePreview(guild, member);
    const embeds = preview.goodbyeEmbed
      ? [preview.welcomeEmbed, preview.goodbyeEmbed]
      : [preview.welcomeEmbed];
    await interaction.reply({ embeds, ephemeral: true });
    return;
  }

  throw new ValidationError(`Unsupported /welcome subcommand "${sub}".`);
}

// ==================== /ticket ====================

const ticketCommandData = new SlashCommandBuilder()
  .setName('ticket')
  .setDescription('Create and manage thread-based support tickets.')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub
      .setName('setup')
      .setDescription('Post a persistent support ticket launcher card.')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Channel where the ticket panel and threads live.')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addRoleOption((opt) =>
        opt
          .setName('staff_role')
          .setDescription('Optional staff role pinged on new tickets.')
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('title')
          .setDescription('Optional ticket panel title.')
          .setMaxLength(100)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('open')
      .setDescription('Open a new support ticket thread directly.')
      .addStringOption((opt) =>
        opt
          .setName('subject')
          .setDescription('Brief ticket subject (3..100 chars).')
          .setMinLength(3)
          .setMaxLength(100)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('details')
          .setDescription('Optional details about your issue.')
          .setMaxLength(1000)
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('close')
      .setDescription('Close the current ticket thread (or by ticket ID).')
      .addStringOption((opt) =>
        opt
          .setName('reason')
          .setDescription('Optional close reason.')
          .setMaxLength(500)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('ticket_id')
          .setDescription('Optional ticket ID (if closing outside the thread).')
          .setRequired(false),
      ),
  );

async function handleTicketCommand(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  const service = getCommunityService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'setup') {
    requireUserPerms(
      interaction,
      [PermissionFlagsBits.ManageGuild],
      'Manage Server',
    );
    const channel = interaction.options.getChannel('channel', true);
    const staffRole = interaction.options.getRole('staff_role');
    const title = interaction.options.getString('title');

    await service.setupTicketPanel({
      guild,
      channel,
      staffRole,
      title,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Ticket System Configured',
          `Posted ticket launcher in <#${channel.id}>.${staffRole ? ` Staff role: <@&${staffRole.id}>.` : ''}`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'open') {
    const subject = interaction.options.getString('subject', true);
    const details = interaction.options.getString('details');
    const cfg = ctx.guildConfigRepo.ensure(guildId);
    const parentChannel =
      (cfg.ticketChannelId
        ? guild.channels.cache.get(cfg.ticketChannelId) ??
          (await guild.channels.fetch(cfg.ticketChannelId))
        : null) ?? interaction.channel;

    if (!parentChannel) {
      throw new ValidationError(
        'Ticket parent channel could not be resolved.',
      );
    }

    const res = await service.openTicket({
      guild,
      parentChannel,
      openerId: interaction.user.id,
      subject,
      details,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Ticket Opened',
          `Created **Ticket #${res.ticket.ticketNumber}** (\`${res.ticket.id}\`) in <#${res.thread.id}>.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'close') {
    const reason = interaction.options.getString('reason');
    const ticketId = interaction.options.getString('ticket_id')?.trim();
    const actor = await resolveActorMember(
      guild,
      interaction.user.id,
      interaction.member,
    );
    if (!actor) {
      throw new ValidationError('Could not resolve your member record.');
    }

    const res = await service.closeTicket({
      guild,
      actor,
      ticketId: ticketId || undefined,
      threadId: ticketId ? undefined : (interaction.channelId ?? undefined),
      currentChannel: interaction.channel,
      reason,
      client: ctx.client(),
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Ticket Closed',
          `Closed **Ticket #${res.ticket.ticketNumber}** (\`${res.ticket.id}\`).`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /ticket subcommand "${sub}".`);
}

async function handleTicketOpenButton(
  interaction: ButtonInteractionLike,
): Promise<void> {
  requireGuild(interaction);
  if (!interaction.showModal) {
    throw new ValidationError('Modal interaction is not supported here.');
  }

  const modal = new ModalBuilder()
    .setCustomId('gp:ticket:modal')
    .setTitle('Open Support Ticket')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('subject')
          .setLabel('Subject')
          .setStyle(TextInputStyle.Short)
          .setMinLength(3)
          .setMaxLength(100)
          .setRequired(true),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('description')
          .setLabel('How can we help?')
          .setStyle(TextInputStyle.Paragraph)
          .setMinLength(10)
          .setMaxLength(1000)
          .setRequired(true),
      ),
    );

  await interaction.showModal(modal);
}

async function handleTicketModalSubmit(
  interaction: ModalInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  const subject = interaction.fields.getTextInputValue('subject');
  const description = interaction.fields.getTextInputValue('description');
  const cfg = ctx.guildConfigRepo.ensure(guildId);
  const parentChannel =
    interaction.channel ??
    (cfg.ticketChannelId
      ? guild.channels.cache.get(cfg.ticketChannelId) ??
        (await guild.channels.fetch(cfg.ticketChannelId))
      : null);

  if (!parentChannel) {
    throw new ValidationError('Ticket parent channel could not be resolved.');
  }

  const res = await getCommunityService(ctx).openTicket({
    guild,
    parentChannel,
    openerId: interaction.user.id,
    subject,
    details: description,
  });

  await interaction.reply({
    embeds: [
      buildSuccessEmbed(
        'Ticket Opened',
        `Created **Ticket #${res.ticket.ticketNumber}** (\`${res.ticket.id}\`) in <#${res.thread.id}>.`,
      ),
    ],
    ephemeral: true,
  });
}

async function handleTicketClaimButton(
  interaction: ButtonInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guild } = requireGuild(interaction);
  const ticketId = interaction.customId.split(':')[3];
  if (!ticketId) {
    throw new ValidationError('Invalid ticket claim button.');
  }

  const actor = await resolveActorMember(
    guild,
    interaction.user.id,
    interaction.member,
  );
  if (!actor) {
    throw new ValidationError('Could not resolve your member record.');
  }

  const res = await getCommunityService(ctx).claimTicket({
    guild,
    actor,
    ticketId,
  });
  await interaction.update(res.payload);
}

async function handleTicketCloseButton(
  interaction: ButtonInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guild } = requireGuild(interaction);
  const ticketId = interaction.customId.split(':')[3];
  if (!ticketId) {
    throw new ValidationError('Invalid ticket close button.');
  }

  const actor = await resolveActorMember(
    guild,
    interaction.user.id,
    interaction.member,
  );
  if (!actor) {
    throw new ValidationError('Could not resolve your member record.');
  }

  let updatedViaHook = false;
  await getCommunityService(ctx).closeTicket({
    guild,
    actor,
    ticketId,
    currentChannel: interaction.channel,
    client: ctx.client(),
    beforeThreadArchive: async (payload) => {
      await interaction.update(payload);
      updatedViaHook = true;
    },
  });
  if (!updatedViaHook && !interaction.replied && !interaction.deferred) {
    // Fallback safety if hook was skipped
    await interaction.deferUpdate();
  }
}

// ==================== Module Exports ====================

export const rolesModule: FeatureModule = {
  id: 'roles',
  name: 'Role Picker Panels',
  description: 'Self-service role picker panels with buttons or select menus.',
  commands: [
    {
      data: rolesCommandData,
      module: 'roles',
      execute: handleRolesCommand,
    },
  ],
  componentHandlers: [
    {
      prefix: 'gp:rolesel:',
      module: 'roles',
      kinds: ['select'],
      execute: async (interaction, ctx) => {
        await handleRoleSelect(interaction as SelectInteractionLike, ctx);
      },
    },
    {
      prefix: 'gp:role:',
      module: 'roles',
      kinds: ['button'],
      execute: async (interaction, ctx) => {
        await handleRoleButton(interaction as ButtonInteractionLike, ctx);
      },
    },
  ],
};

export const starboardModule: FeatureModule = {
  id: 'starboard',
  name: 'Starboard',
  description: 'Highlight top-reacted messages in a dedicated starboard channel.',
  commands: [
    {
      data: starboardCommandData,
      module: 'starboard',
      execute: handleStarboardCommand,
    },
  ],
  registerEvents(dispatcher, ctx) {
    dispatcher.on(
      Events.MessageReactionAdd,
      'starboard:reactionAdd',
      async (reaction: ReactionLike, user: UserLike) => {
        await getCommunityService(ctx).handleReactionChange(
          reaction,
          user,
          ctx.client(),
        );
      },
    );
    dispatcher.on(
      Events.MessageReactionRemove,
      'starboard:reactionRemove',
      async (reaction: ReactionLike, user: UserLike) => {
        await getCommunityService(ctx).handleReactionChange(
          reaction,
          user,
          ctx.client(),
        );
      },
    );
  },
};

export const welcomeModule: FeatureModule = {
  id: 'welcome',
  name: 'Welcome & Goodbye',
  description: 'Automated onboarding welcome/goodbye cards and optional auto-role.',
  commands: [
    {
      data: welcomeCommandData,
      module: 'welcome',
      execute: handleWelcomeCommand,
    },
  ],
  registerEvents(dispatcher, ctx) {
    dispatcher.on(
      Events.GuildMemberAdd,
      'welcome:memberAdd',
      async (member: MemberLike) => {
        await getCommunityService(ctx).handleMemberJoin(member, ctx.client());
      },
    );
    dispatcher.on(
      Events.GuildMemberRemove,
      'welcome:memberRemove',
      async (member: MemberLike) => {
        await getCommunityService(ctx).handleMemberRemove(member, ctx.client());
      },
    );
  },
};

export const ticketsModule: FeatureModule = {
  id: 'tickets',
  name: 'Support Tickets',
  description: 'Thread-based support tickets with modal intake, claim, and transcripts.',
  commands: [
    {
      data: ticketCommandData,
      module: 'tickets',
      execute: handleTicketCommand,
    },
  ],
  componentHandlers: [
    {
      prefix: 'gp:ticket:open',
      module: 'tickets',
      kinds: ['button'],
      execute: async (interaction) => {
        await handleTicketOpenButton(interaction as ButtonInteractionLike);
      },
    },
    {
      prefix: 'gp:ticket:modal',
      module: 'tickets',
      kinds: ['modal'],
      execute: async (interaction, ctx) => {
        await handleTicketModalSubmit(interaction as ModalInteractionLike, ctx);
      },
    },
    {
      prefix: 'gp:ticket:claim:',
      module: 'tickets',
      kinds: ['button'],
      execute: async (interaction, ctx) => {
        await handleTicketClaimButton(interaction as ButtonInteractionLike, ctx);
      },
    },
    {
      prefix: 'gp:ticket:close:',
      module: 'tickets',
      kinds: ['button'],
      execute: async (interaction, ctx) => {
        await handleTicketCloseButton(interaction as ButtonInteractionLike, ctx);
      },
    },
  ],
};
