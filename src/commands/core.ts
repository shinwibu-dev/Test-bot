import {
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  version as discordJsVersion,
} from 'discord.js';
import { NotFoundError, ValidationError } from '../config/errors.js';
import { buildInfoEmbed, buildSuccessEmbed } from '../core/embeds.js';
import { requireGuild, requireUserPerms } from '../core/guards.js';
import {
  ALL_MODULE_IDS,
  type BotContext,
  type ChatInputInteractionLike,
  type FeatureModule,
  type ModuleId,
} from '../discord/types.js';
import { formatDuration, formatDiscordTimestamp } from '../utils/time.js';

const MODULE_CHOICES = ALL_MODULE_IDS.map((id) => ({ name: id, value: id }));

const helpCommandData = new SlashCommandBuilder()
  .setName('help')
  .setDescription('View available GuildPulse modules and commands.')
  .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
  .addStringOption((opt) =>
    opt
      .setName('module')
      .setDescription('Optional module name for detailed command help.')
      .setRequired(false),
  );

const botStatusCommandData = new SlashCommandBuilder()
  .setName('botstatus')
  .setDescription('Show GuildPulse runtime health, uptime, and diagnostics.')
  .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM);

const serverInfoCommandData = new SlashCommandBuilder()
  .setName('serverinfo')
  .setDescription('Display server metadata and GuildPulse configuration.')
  .setContexts(InteractionContextType.Guild);

const configCommandData = new SlashCommandBuilder()
  .setName('config')
  .setDescription('View or update GuildPulse settings for this server.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('view')
      .setDescription('View current GuildPulse settings for this server.'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('module')
      .setDescription('Enable or disable a feature module in this server.')
      .addStringOption((opt) =>
        opt
          .setName('name')
          .setDescription('Module to configure.')
          .setRequired(true)
          .addChoices(...MODULE_CHOICES),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('enabled')
          .setDescription('Whether the module should be enabled.')
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('timezone')
      .setDescription('Set the server IANA timezone (e.g. UTC, America/New_York).')
      .addStringOption((opt) =>
        opt
          .setName('tz')
          .setDescription('Valid IANA timezone identifier.')
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('log_channel')
      .setDescription('Set or clear the server audit log channel.')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Text channel for audit logs (omit to clear).')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false),
      ),
  );

async function handleHelp(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const requested = interaction.options.getString('module')?.trim();

  if (requested) {
    const normalized = requested.toLowerCase();
    const mod = ctx.modules.find(
      (m) =>
        m.id.toLowerCase() === normalized ||
        m.name.toLowerCase() === normalized,
    );
    if (!mod) {
      throw new NotFoundError(
        `Module "${requested}" was not found. Use \`/help\` without arguments to list all modules.`,
        'MODULE_NOT_FOUND',
      );
    }

    const enabled =
      !interaction.guildId ||
      mod.alwaysEnabled ||
      ctx.guildConfigRepo.isModuleEnabled(interaction.guildId, mod.id);

    const cmdLines =
      mod.commands.length > 0
        ? mod.commands
            .map((c) => {
              const json = c.data.toJSON() as {
                name: string;
                description?: string;
              };
              return `• **/${json.name}** — ${json.description ?? 'No description'}`;
            })
            .join('\n')
        : '_No slash commands in this module._';

    const embed = buildInfoEmbed(
      `Help: ${mod.name} (${mod.id})`,
      `${mod.description}\n\n**Status:** ${enabled ? 'Enabled' : 'Disabled'}\n\n**Commands:**\n${cmdLines}`,
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  const lines = ctx.modules.map((mod) => {
    const enabled =
      !interaction.guildId ||
      mod.alwaysEnabled ||
      ctx.guildConfigRepo.isModuleEnabled(interaction.guildId, mod.id);
    const badge = interaction.guildId ? (enabled ? '🟢' : '⚪') : '🔹';
    const cmdNames = mod.commands
      .map((c) => `\`/${c.data.name}\``)
      .join(', ');
    return `${badge} **${mod.name}** (\`${mod.id}\`) — ${cmdNames || 'events/jobs only'}`;
  });

  const embed = buildInfoEmbed(
    'GuildPulse Help',
    `Use \`/help module:<name>\` for detailed subcommands.\n\n${lines.join('\n')}`,
  );
  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleBotStatus(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const client = ctx.client();
  const uptimeMs = client.uptime ?? Date.now() - ctx.startedAt.getTime();
  const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

  let dbHealthy = false;
  try {
    const row = ctx.database.prepare('SELECT 1 AS ok').get() as
      | { ok?: number }
      | undefined;
    dbHealthy = row?.ok === 1;
  } catch {
    dbHealthy = false;
  }

  const embed = buildInfoEmbed('GuildPulse Bot Status')
    .addFields(
      { name: 'Uptime', value: formatDuration(uptimeMs), inline: true },
      { name: 'Node.js', value: process.version, inline: true },
      { name: 'discord.js', value: `v${discordJsVersion}`, inline: true },
      {
        name: 'Guilds Cached',
        value: String(client.guilds.cache.size),
        inline: true,
      },
      {
        name: 'Commands Registered',
        value: String(ctx.commandRegistry.list().length),
        inline: true,
      },
      {
        name: 'Database',
        value: dbHealthy ? 'Healthy (SQLite)' : 'Unavailable',
        inline: true,
      },
      {
        name: 'Scheduler',
        value: `${ctx.scheduler.isRunning() ? 'Running' : 'Stopped'} (${ctx.scheduler.getRegisteredJobs().length} jobs)`,
        inline: true,
      },
      { name: 'Memory (RSS)', value: `${rssMb} MB`, inline: true },
      {
        name: 'Started At',
        value: formatDiscordTimestamp(ctx.startedAt, 'R'),
        inline: true,
      },
    );

  await interaction.reply({ embeds: [embed], ephemeral: true });
}

async function handleServerInfo(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  const cfg = ctx.guildConfigRepo.ensure(guildId);

  const enabledModules = ALL_MODULE_IDS.filter(
    (id) => id === 'core' || ctx.guildConfigRepo.isModuleEnabled(guildId, id),
  );

  const embed = buildInfoEmbed(`Server Info: ${guild.name}`)
    .addFields(
      { name: 'Server ID', value: guild.id, inline: true },
      { name: 'Owner', value: `<@${guild.ownerId}>`, inline: true },
      { name: 'Members', value: String(guild.memberCount), inline: true },
      {
        name: 'Roles',
        value: String(guild.roles.cache.size ?? 0),
        inline: true,
      },
      {
        name: 'Channels',
        value: String(guild.channels.cache.size ?? 0),
        inline: true,
      },
      { name: 'Timezone', value: cfg.timezone, inline: true },
      {
        name: 'Log Channel',
        value: cfg.logChannelId ? `<#${cfg.logChannelId}>` : 'Not configured',
        inline: true,
      },
      {
        name: 'Enabled Modules',
        value: enabledModules.map((m) => `\`${m}\``).join(', '),
        inline: false,
      },
    );

  await interaction.reply({ embeds: [embed] });
}

async function handleConfig(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ManageGuild],
    'Manage Server',
  );

  const sub = interaction.options.getSubcommand(true);

  if (sub === 'view') {
    const cfg = ctx.guildConfigRepo.ensure(guildId);
    const moduleStates = ALL_MODULE_IDS.map((id) => {
      const enabled = ctx.guildConfigRepo.isModuleEnabled(guildId, id);
      return `${enabled ? '🟢' : '⚪'} \`${id}\``;
    }).join(' • ');

    const embed = buildInfoEmbed('Server Configuration')
      .addFields(
        { name: 'Timezone', value: cfg.timezone, inline: true },
        {
          name: 'Log Channel',
          value: cfg.logChannelId ? `<#${cfg.logChannelId}>` : 'Not set',
          inline: true,
        },
        { name: 'Modules', value: moduleStates, inline: false },
      );

    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (sub === 'module') {
    const name = interaction.options.getString('name', true) as ModuleId;
    const enabled = interaction.options.getBoolean('enabled', true);

    if (!ALL_MODULE_IDS.includes(name)) {
      throw new ValidationError(`Unknown module "${name}".`);
    }
    if (name === 'core' && !enabled) {
      throw new ValidationError('The core module cannot be disabled.');
    }

    ctx.guildConfigRepo.setModuleEnabled(guildId, name, enabled);
    const embed = buildSuccessEmbed(
      'Module Updated',
      `Module **${name}** is now **${enabled ? 'enabled' : 'disabled'}** in this server.`,
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (sub === 'timezone') {
    const tz = interaction.options.getString('tz', true).trim();
    const updated = ctx.guildConfigRepo.setTimezone(guildId, tz);
    const embed = buildSuccessEmbed(
      'Timezone Updated',
      `Server timezone set to **${updated.timezone}**.`,
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (sub === 'log_channel') {
    const channel = interaction.options.getChannel('channel');
    ctx.guildConfigRepo.setLogChannel(guildId, channel ? channel.id : null);
    const embed = buildSuccessEmbed(
      'Log Channel Updated',
      channel
        ? `Audit log channel set to <#${channel.id}>.`
        : 'Audit log channel cleared.',
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  throw new ValidationError(`Unsupported /config subcommand "${sub}".`);
}

export const coreModule: FeatureModule = {
  id: 'core',
  name: 'Core',
  description: 'Bot diagnostics, help, server info, and per-server configuration.',
  alwaysEnabled: true,
  commands: [
    {
      data: helpCommandData,
      module: 'core',
      execute: handleHelp,
    },
    {
      data: botStatusCommandData,
      module: 'core',
      execute: handleBotStatus,
    },
    {
      data: serverInfoCommandData,
      module: 'core',
      execute: handleServerInfo,
    },
    {
      data: configCommandData,
      module: 'core',
      execute: handleConfig,
    },
  ],
};
