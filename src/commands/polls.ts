import {
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { ValidationError } from '../config/errors.js';
import { buildInfoEmbed, buildSuccessEmbed } from '../core/embeds.js';
import { requireBotPerms, requireGuild } from '../core/guards.js';
import type {
  BotContext,
  ButtonInteractionLike,
  ChatInputInteractionLike,
  FeatureModule,
  SelectInteractionLike,
} from '../discord/types.js';
import { EventService } from '../services/eventService.js';
import { PollService } from '../services/pollService.js';
import { EventRepo, type RsvpStatus } from '../storage/repositories/eventRepo.js';
import { PollRepo } from '../storage/repositories/pollRepo.js';
import { formatDiscordTimestamp } from '../utils/time.js';

function getPollService(ctx: BotContext): PollService {
  if (ctx.services.poll) {
    return ctx.services.poll;
  }
  const svc = new PollService(
    new PollRepo(ctx.database, ctx.guildConfigRepo),
    ctx.guildConfigRepo,
    ctx.logger,
  );
  ctx.services.poll = svc;
  return svc;
}

function getEventService(ctx: BotContext): EventService {
  if (ctx.services.event) {
    return ctx.services.event;
  }
  const svc = new EventService(
    new EventRepo(ctx.database, ctx.guildConfigRepo),
    ctx.guildConfigRepo,
    ctx.logger,
  );
  ctx.services.event = svc;
  return svc;
}

function hasManageGuildPerm(interaction: {
  memberPermissions?: { has(p: bigint | string, checkAdmin?: boolean): boolean } | null;
  member?: { permissions: { has(p: bigint | string, checkAdmin?: boolean): boolean } } | null;
}): boolean {
  const perms = interaction.memberPermissions ?? interaction.member?.permissions;
  return Boolean(perms?.has(PermissionFlagsBits.ManageGuild, true));
}

const pollCommandData = new SlashCommandBuilder()
  .setName('poll')
  .setDescription('Create and manage interactive community polls.')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub
      .setName('create')
      .setDescription('Create an interactive poll with buttons or select menu.')
      .addStringOption((opt) =>
        opt
          .setName('question')
          .setDescription('Poll question.')
          .setMaxLength(256)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('options')
          .setDescription('2 to 10 options separated by "|".')
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('duration')
          .setDescription('Optional duration (e.g. "30m", "2h", "7d", max 30d).')
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('multi_select')
          .setDescription('Allow voters to select multiple options.')
          .setRequired(false),
      )
      .addBooleanOption((opt) =>
        opt
          .setName('anonymous')
          .setDescription('Hide voter identities on the poll card.')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('results')
      .setDescription('Display current or final results for a poll.')
      .addStringOption((opt) =>
        opt
          .setName('poll_id')
          .setDescription('Poll ID.')
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('close')
      .setDescription('Close a poll early (creator or Manage Server).')
      .addStringOption((opt) =>
        opt
          .setName('poll_id')
          .setDescription('Poll ID.')
          .setRequired(true),
      ),
  );

const eventCommandData = new SlashCommandBuilder()
  .setName('event')
  .setDescription('Create and manage server events with RSVP tracking.')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub
      .setName('create')
      .setDescription('Create an event RSVP card.')
      .addStringOption((opt) =>
        opt
          .setName('title')
          .setDescription('Event title.')
          .setMaxLength(100)
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('when')
          .setDescription('When the event starts (e.g. "in 2h", "tomorrow 18:00", "2026-12-05 20:00").')
          .setRequired(true),
      )
      .addStringOption((opt) =>
        opt
          .setName('description')
          .setDescription('Optional event description.')
          .setMaxLength(1000)
          .setRequired(false),
      )
      .addChannelOption((opt) =>
        opt
          .setName('channel')
          .setDescription('Channel to post the event in (defaults to current channel).')
          .addChannelTypes(ChannelType.GuildText)
          .setRequired(false),
      )
      .addIntegerOption((opt) =>
        opt
          .setName('max_attendees')
          .setDescription('Optional Going capacity limit (1..500).')
          .setMinValue(1)
          .setMaxValue(500)
          .setRequired(false),
      )
      .addStringOption((opt) =>
        opt
          .setName('remind_before')
          .setDescription('Optional reminder lead time before start (default "15m").')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('list')
      .setDescription('List upcoming (or past) server events.')
      .addBooleanOption((opt) =>
        opt
          .setName('include_past')
          .setDescription('Include past and cancelled events.')
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('cancel')
      .setDescription('Cancel a scheduled event (creator or Manage Server).')
      .addStringOption((opt) =>
        opt
          .setName('event_id')
          .setDescription('Event ID.')
          .setRequired(true),
      ),
  );

async function handlePollCommand(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  const service = getPollService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'create') {
    const question = interaction.options.getString('question', true);
    const optionsRaw = interaction.options.getString('options', true);
    const duration = interaction.options.getString('duration');
    const multiSelect = interaction.options.getBoolean('multi_select') ?? false;
    const anonymous = interaction.options.getBoolean('anonymous') ?? false;

    const targetChannel = interaction.channel;
    if (targetChannel) {
      requireBotPerms(
        guild,
        targetChannel,
        [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ],
        'View Channel, Send Messages, Embed Links',
      );
    }

    const created = service.createPoll({
      guildId,
      channelId: targetChannel?.id ?? interaction.channelId ?? 'unknown',
      creatorId: interaction.user.id,
      question,
      optionsRaw,
      duration,
      multiSelect,
      anonymous,
    });

    if (targetChannel) {
      const msg = await targetChannel.send(created.payload);
      service.setMessageId(created.poll.id, msg.id);
      await interaction.reply({
        embeds: [
          buildSuccessEmbed(
            'Poll Created',
            `Poll **${created.poll.id}** posted in <#${targetChannel.id}>.`,
          ),
        ],
        ephemeral: true,
      });
    } else {
      await interaction.reply(created.payload);
    }
    return;
  }

  if (sub === 'results') {
    const pollId = interaction.options.getString('poll_id', true).trim();
    const embed = service.getResults(pollId, guildId);
    await interaction.reply({ embeds: [embed] });
    return;
  }

  if (sub === 'close') {
    const pollId = interaction.options.getString('poll_id', true).trim();
    const res = service.closePoll(
      pollId,
      interaction.user.id,
      hasManageGuildPerm(interaction),
      guildId,
    );

    if (res.poll.messageId) {
      try {
        const channel =
          guild.channels.cache.get(res.poll.channelId) ??
          (await guild.channels.fetch(res.poll.channelId));
        const msg = channel?.messages
          ? await channel.messages.fetch(res.poll.messageId)
          : null;
        if (msg) {
          await msg.edit(res.payload);
        }
      } catch (err) {
        ctx.logger.warn('Failed to edit closed poll message', {
          pollId: res.poll.id,
          err,
        });
      }
    }

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Poll Closed',
          `Poll **${res.poll.id}** is now closed.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /poll subcommand "${sub}".`);
}

async function handlePollVoteButton(
  interaction: ButtonInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  const parts = interaction.customId.split(':');
  // gp:poll:vote:<pollId>:<idx>
  const pollId = parts[3];
  const idx = Number(parts[4]);
  if (!pollId || !Number.isInteger(idx)) {
    throw new ValidationError('Invalid poll vote button.');
  }

  const payload = getPollService(ctx).voteButton(
    pollId,
    interaction.user.id,
    idx,
    guildId,
  );
  await interaction.update(payload);
}

async function handlePollSelect(
  interaction: SelectInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  const parts = interaction.customId.split(':');
  // gp:poll:sel:<pollId>
  const pollId = parts[3];
  if (!pollId) {
    throw new ValidationError('Invalid poll select menu.');
  }

  const payload = getPollService(ctx).voteSelect(
    pollId,
    interaction.user.id,
    interaction.values,
    guildId,
  );
  await interaction.update(payload);
}

async function handlePollCloseButton(
  interaction: ButtonInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  const parts = interaction.customId.split(':');
  // gp:poll:close:<pollId>
  const pollId = parts[3];
  if (!pollId) {
    throw new ValidationError('Invalid poll close button.');
  }

  const res = getPollService(ctx).closePoll(
    pollId,
    interaction.user.id,
    hasManageGuildPerm(interaction),
    guildId,
  );
  await interaction.update(res.payload);
}

async function handleEventCommand(
  interaction: ChatInputInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId, guild } = requireGuild(interaction);
  const service = getEventService(ctx);
  const sub = interaction.options.getSubcommand(true);

  if (sub === 'create') {
    const title = interaction.options.getString('title', true);
    const when = interaction.options.getString('when', true);
    const description = interaction.options.getString('description');
    const targetChannel =
      interaction.options.getChannel('channel') ?? interaction.channel;
    const maxAttendees = interaction.options.getInteger('max_attendees');
    const remindBefore = interaction.options.getString('remind_before');

    if (targetChannel) {
      requireBotPerms(
        guild,
        targetChannel,
        [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ],
        'View Channel, Send Messages, Embed Links',
      );
    }

    const created = service.createEvent({
      guildId,
      channelId: targetChannel?.id ?? interaction.channelId ?? 'unknown',
      creatorId: interaction.user.id,
      title,
      when,
      description,
      maxAttendees,
      remindBefore,
    });

    if (targetChannel) {
      const msg = await targetChannel.send(created.payload);
      service.setMessageId(created.event.id, msg.id);
      await interaction.reply({
        embeds: [
          buildSuccessEmbed(
            'Event Created',
            `Event **${created.event.id}** (${created.event.title}) posted in <#${targetChannel.id}>.`,
          ),
        ],
        ephemeral: true,
      });
    } else {
      await interaction.reply(created.payload);
    }
    return;
  }

  if (sub === 'list') {
    const includePast = interaction.options.getBoolean('include_past') ?? false;
    const events = service.listEvents(guildId, includePast);
    const lines =
      events.length > 0
        ? events.map((e) => {
            const status = e.cancelled ? ' [CANCELLED]' : '';
            const cap = e.capacity !== null ? ` (cap: ${e.capacity})` : '';
            return `• **${e.title}**${status} (\`${e.id}\`) — ${formatDiscordTimestamp(e.startsAt, 'f')} (${formatDiscordTimestamp(e.startsAt, 'R')})${cap}`;
          })
        : ['_No events found._'];

    await interaction.reply({
      embeds: [buildInfoEmbed('Server Events', lines.join('\n'))],
      ephemeral: true,
    });
    return;
  }

  if (sub === 'cancel') {
    const eventId = interaction.options.getString('event_id', true).trim();
    const res = service.cancelEvent(
      eventId,
      interaction.user.id,
      hasManageGuildPerm(interaction),
      guildId,
    );

    if (res.event.messageId) {
      try {
        const channel =
          guild.channels.cache.get(res.event.channelId) ??
          (await guild.channels.fetch(res.event.channelId));
        const msg = channel?.messages
          ? await channel.messages.fetch(res.event.messageId)
          : null;
        if (msg) {
          await msg.edit(res.payload);
        }
      } catch (err) {
        ctx.logger.warn('Failed to edit cancelled event message', {
          eventId: res.event.id,
          err,
        });
      }
    }

    await interaction.reply({
      embeds: [
        buildSuccessEmbed(
          'Event Cancelled',
          `Event **${res.event.id}** (${res.event.title}) has been cancelled.`,
        ),
      ],
      ephemeral: true,
    });
    return;
  }

  throw new ValidationError(`Unsupported /event subcommand "${sub}".`);
}

async function handleEventRsvpButton(
  interaction: ButtonInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  const parts = interaction.customId.split(':');
  // gp:evt:rsvp:<eventId>:<status>
  const eventId = parts[3];
  const status = parts[4] as RsvpStatus | undefined;

  if (
    !eventId ||
    (status !== 'going' && status !== 'maybe' && status !== 'declined')
  ) {
    throw new ValidationError('Invalid event RSVP button.');
  }

  const res = getEventService(ctx).handleRsvp(
    eventId,
    interaction.user.id,
    status,
    guildId,
  );
  await interaction.update(res.payload);
}

async function handleEventCancelButton(
  interaction: ButtonInteractionLike,
  ctx: BotContext,
): Promise<void> {
  const { guildId } = requireGuild(interaction);
  const parts = interaction.customId.split(':');
  // gp:evt:cancel:<eventId>
  const eventId = parts[3];
  if (!eventId) {
    throw new ValidationError('Invalid event cancel button.');
  }

  const res = getEventService(ctx).cancelEvent(
    eventId,
    interaction.user.id,
    hasManageGuildPerm(interaction),
    guildId,
  );
  await interaction.update(res.payload);
}

export const pollsModule: FeatureModule = {
  id: 'polls',
  name: 'Polls',
  description: 'Interactive single/multi-choice polls with auto-closing.',
  commands: [
    {
      data: pollCommandData,
      module: 'polls',
      execute: handlePollCommand,
    },
  ],
  componentHandlers: [
    {
      prefix: 'gp:poll:vote:',
      module: 'polls',
      kinds: ['button'],
      execute: async (interaction, ctx) => {
        await handlePollVoteButton(interaction as ButtonInteractionLike, ctx);
      },
    },
    {
      prefix: 'gp:poll:sel:',
      module: 'polls',
      kinds: ['select'],
      execute: async (interaction, ctx) => {
        await handlePollSelect(interaction as SelectInteractionLike, ctx);
      },
    },
    {
      prefix: 'gp:poll:close:',
      module: 'polls',
      kinds: ['button'],
      execute: async (interaction, ctx) => {
        await handlePollCloseButton(interaction as ButtonInteractionLike, ctx);
      },
    },
  ],
  registerJobs(scheduler, ctx) {
    scheduler.registerJob('polls:autoClose', (now) =>
      getPollService(ctx).closeDuePolls(now, ctx.client()),
    );
  },
};

export const eventsModule: FeatureModule = {
  id: 'events',
  name: 'Events & RSVPs',
  description: 'Scheduled server events with Going/Maybe/Declined RSVPs and reminders.',
  commands: [
    {
      data: eventCommandData,
      module: 'events',
      execute: handleEventCommand,
    },
  ],
  componentHandlers: [
    {
      prefix: 'gp:evt:rsvp:',
      module: 'events',
      kinds: ['button'],
      execute: async (interaction, ctx) => {
        await handleEventRsvpButton(interaction as ButtonInteractionLike, ctx);
      },
    },
    {
      prefix: 'gp:evt:cancel:',
      module: 'events',
      kinds: ['button'],
      execute: async (interaction, ctx) => {
        await handleEventCancelButton(interaction as ButtonInteractionLike, ctx);
      },
    },
  ],
  registerJobs(scheduler, ctx) {
    scheduler.registerJob('events:reminders', (now) =>
      getEventService(ctx).sendDueReminders(now, ctx.client()),
    );
  },
};
