import {
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { GuildOnlyError, ValidationError } from '../config/errors.js';
import { buildInfoEmbed, buildSuccessEmbed } from '../core/embeds.js';
import {
  requireBotPerms,
  requireGuild,
  requireUserPerms,
} from '../core/guards.js';
import type {
  BotContext,
  ChatInputInteractionLike,
  FeatureModule,
} from '../discord/types.js';
import { ReminderService } from '../services/reminderService.js';
import {
  AnnouncementRepo,
  ReminderRepo,
} from '../storage/repositories/reminderRepo.js';
import { formatDiscordTimestamp, type RepeatInterval } from '../utils/time.js';

function getReminderService(ctx: BotContext): ReminderService {
  if (ctx.services.reminder) {
    return ctx.services.reminder;
  }
  const svc = new ReminderService(
    new ReminderRepo(ctx.database, ctx.guildConfigRepo),
    new AnnouncementRepo(ctx.database, ctx.guildConfigRepo),
    ctx.guildConfigRepo,
    ctx.config.defaultTimezone,
    ctx.logger,
  );
  ctx.services.reminder = svc;
  return svc;
}

const remindCommandData = new SlashCommandBuilder()
  .setName('remind')
  .setDescription('Schedule, list, or cancel personal and channel reminders.')
  .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM)
  .addSubcommand((sub) =>
    sub
      .setName('set')
      .setDescription('Schedule a reminder.')
      .addStringOption((opt) =>
        opt
          .setName('when')
          .setDescription('When to remind (e.g. "10m", "2h30m", "tomorrow 09:00", "2026-12-05 14:00").')
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('message')
          .setDescription('Reminder message (1..1800 chars).')
          .setMaxLength(1800)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('target')
          .setDescription('Deliver via DM or current server channel.')
          .setRequired(false)
          .addChoices(
            { name: 'dm', value: 'dm' },
            { name: 'channel', value: 'channel' },
          ),
      )
      .addStringOption((opt) =>
        opt
          .setName('repeat')
          .setDescription('Optional repeat cadence.')
          .setRequired(false)
          .addChoices(
            { name: 'none', value: 'none' },
            { name: 'daily', value: 'daily' },
            { name: 'weekly', value: 'weekly' },
            { name: 'monthly', value: 'monthly' },
          ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('list')
      .setDescription('List your active reminders.'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('cancel')
      .setDescription('Cancel an active reminder by ID.')
      .addStringOption((opt) =>
        opt
          .setName('reminder_id')
          .setDescription('Reminder ID.')
          .setRequired(true),
      ),
  );

const announceCommandData = new SlashCommandBuilder()
  .setName('announce')
  .setDescription('Schedule and manage server announcements.')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((sub) =>
    sub
      .setName('schedule')
      .setDescription('Schedule a one-time or recurring server announcement.')
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Target text channel.')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('when')
          .setDescription('Publish time (e.g. "1h", "tomorrow 09:00", "2026-12-05 18:00").')
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('message')
          .setDescription('Announcement content (1..1800 chars).')
          .setMaxLength(1800)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('title')
          .setDescription('Optional embed title.')
          .setMaxLength(256)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('repeat')
          .setDescription('Optional repeat interval.')
          .setRequired(false)
          .addChoices(
            { name: 'none', value: 'none' },
            { name: 'daily', value: 'daily' },
            { name: 'weekly', value: 'weekly' },
          ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('list')
      .setDescription('List scheduled announcements in this server.'),
  )
  .addSubcommand((sub) =>
    sub
      .setName('cancel')
      .setDescription('Cancel a scheduled announcement by ID.')
      .addStringOption((opt) =>
        opt
          .setName('announcement_id')
          .setDescription('Announcement ID.')
          .setRequired(true),
      ),
  );

async function handleRemind(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const service = getReminderService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'set') {
    const when = interaction.options.getString('when', true);
    const message = interaction.options.getString('message', true);
    const target = interaction.options.getString('target') ?? 'dm';
    const rawRepeat = interaction.options.getString('repeat') ?? 'none';

    if (target !== 'dm' && target !== 'channel') {
      throw new ValidationError('Reminder target must be "dm" or "channel".');
    }
    if (
      rawRepeat !== 'none' &&
      rawRepeat !== 'daily' &&
      rawRepeat !== 'weekly' &&
      rawRepeat !== 'monthly'
    ) {
      throw new ValidationError(
        'Repeat must be one of "none", "daily", "weekly", or "monthly".',
      );
    }

    let isDm = target === 'dm';
    if (!interaction.guildId || !interaction.guild) {
      if (target === 'channel') {
        throw new GuildOnlyError(
          'Channel reminders can only be scheduled inside a Discord server.',
        );
      }
      isDm = true;
    } else if (target === 'channel') {
      if (!interaction.channel) {
        throw new ValidationError('Target channel is unavailable.');
      }
      requireBotPerms(
        interaction.guild,
        interaction.channel,
        [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages],
        'View Channel, Send Messages',
      );
      isDm = false;
    }

    const repeat: RepeatInterval | null =
      rawRepeat === 'none' ? null : rawRepeat;

    const created = service.createReminder({
      userId: interaction.user.id,
      guildId: interaction.guildId,
      channelId: isDm ? null : interaction.channelId,
      isDm,
      when,
      message,
      repeat,
    });

    const targetLabel = created.isDm
      ? 'Direct Message'
      : `<#${created.channelId}>`;

    const embed = buildSuccessEmbed(
      'Reminder Scheduled',
      `**ID:** \`${created.id}\`\n**When:** ${formatDiscordTimestamp(created.remindAt, 'F')} (${formatDiscordTimestamp(created.remindAt, 'R')})\n**Target:** ${targetLabel}\n**Repeat:** ${created.repeatInterval ?? 'none'}`,
    );
    await interaction.reply({ embeds: [embed], ephemeral: true });
    return;
  }

  if (sub === 'list') {
    const items = service.listUserReminders(interaction.user.id);
    const lines =
      items.length > 0
        ? items.map((r) => {
            const targetLabel = r.isDm ? 'DM' : `<#${r.channelId}>`;
            const repeatLabel = r.repeatInterval ? ` • ${r.repeatInterval}` : '';
            return `• \`${r.id}\` — ${formatDiscordTimestamp(r.remindAt, 'R')} (${targetLabel}${repeatLabel}): ${r.message.slice(0, 80)}`;
          })
        : ['_You have no active reminders._'];

    await interaction.reply({
      embeds: [buildInfoEmbed('Your Active Reminders', lines.join('\n'))],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'cancel') {
    const reminderId = interaction.options.getString('reminder_id', true).trim();
    const perms = interaction.memberPermissions ?? interaction.member?.permissions;
    const hasManageGuild = Boolean(
      interaction.guildId &&
        perms?.has(PermissionFlagsBits.ManageGuild, true),
    );

    service.cancelReminder(
      reminderId,
      interaction.user.id,
      interaction.guildId,
      hasManageGuild,
    );

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Reminder Cancelled',
          `Reminder \`${reminderId}\` has been cancelled.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /remind subcommand "${sub}".`);
}

async function handleAnnounce(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  requireUserPerms(
    interaction,
    [PermissionFlagsBits.ManageGuild],
    'Manage Server',
  );

  const service = getReminderService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'schedule') {
    const channel = interaction.options.getChannel('channel', true);
    const when = interaction.options.getString('when', true);
    const message = interaction.options.getString('message', true);
    const title = interaction.options.getString('title');
    const rawRepeat = interaction.options.getString('repeat') ?? 'none';

    if (rawRepeat !== 'none' && rawRepeat !== 'daily' && rawRepeat !== 'weekly') {
      throw new ValidationError(
        'Announcement repeat must be "none", "daily", or "weekly".',
      );
    }

    requireBotPerms(
      guild,
      channel,
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ],
      'View Channel, Send Messages, Embed Links',
    );

    const created = service.scheduleAnnouncement({
      guildId,
      channelId: channel.id,
      creatorId: interaction.user.id,
      when,
      message,
      title,
      repeat: rawRepeat === 'none' ? null : rawRepeat,
    });

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Announcement Scheduled',
          `**ID:** \`${created.id}\`\n**Channel:** <#${created.channelId}>\n**When:** ${formatDiscordTimestamp(created.publishAt, 'F')} (${formatDiscordTimestamp(created.publishAt, 'R')})\n**Repeat:** ${created.repeatInterval ?? 'none'}`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'list') {
    const items = service.listAnnouncements(guildId);
    const lines =
      items.length > 0
        ? items.map((a) => {
            const repeatLabel = a.repeatInterval ? ` • ${a.repeatInterval}` : '';
            const titleLabel = a.title ? `**${a.title}** — ` : '';
            return `• \`${a.id}\` — ${formatDiscordTimestamp(a.publishAt, 'R')} in <#${a.channelId}>${repeatLabel}: ${titleLabel}${a.content.slice(0, 70)}`;
          })
        : ['_No announcements scheduled in this server._'];

    await interaction.reply({
      embeds: [buildInfoEmbed('Scheduled Announcements', lines.join('\n'))],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'cancel') {
    const announcementId = interaction.options
      .getString('announcement_id', true)
      .trim();
    service.cancelAnnouncement(announcementId, guildId);
    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Announcement Cancelled',
          `Scheduled announcement \`${announcementId}\` has been cancelled.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /announce subcommand "${sub}".`);
}

export const remindersModule: FeatureModule = {
  id: 'reminders',
  name: 'Reminders & Announcements',
  description: 'Timezone-aware personal/channel reminders and scheduled announcements.',
  commands: [
    {
      data: remindCommandData,
      module: 'reminders',
      execute: handleRemind,
    },
    {
      data: announceCommandData,
      module: 'reminders',
      execute: handleAnnounce,
    },
  ],
  registerJobs(scheduler, ctx) {
    scheduler.registerJob('reminders:dispatch', (now) =>
      getReminderService(ctx).processDueReminders(now, ctx.client()),
    );
    scheduler.registerJob('announcements:dispatch', (now) =>
      getReminderService(ctx).processDueAnnouncements(now, ctx.client()),
    );
  },
};
