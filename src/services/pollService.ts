import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type EmbedBuilder,
} from 'discord.js';
import {
  NotFoundError,
  PermissionDeniedError,
  StateError,
  ValidationError,
} from '../config/errors.js';
import {
  COLORS,
  createBaseEmbed,
  formatProgressBar,
  truncateMentionList,
  truncateText,
} from '../core/embeds.js';
import type { GatewayClient, TextChannelLike } from '../discord/types.js';
import type { GuildConfigRepo } from '../storage/repositories/guildConfigRepo.js';
import type { PollRecord, PollRepo } from '../storage/repositories/pollRepo.js';
import type { Logger } from '../utils/logger.js';
import { formatDiscordTimestamp, parseDurationMs } from '../utils/time.js';

const MAX_POLL_DURATION_MS = 30 * 86_400_000;

export function parsePollOptions(raw: string): string[] {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new ValidationError('Poll options cannot be empty.');
  }
  const parts = raw.split('|').map((p) => p.trim());
  if (parts.some((p) => p.length === 0)) {
    throw new ValidationError(
      'Poll options cannot contain empty entries. Separate 2 to 10 options with "|".',
    );
  }
  if (parts.length < 2 || parts.length > 10) {
    throw new ValidationError(
      'A poll must have between 2 and 10 options separated by "|".',
    );
  }

  const seen = new Set<string>();
  for (const opt of parts) {
    if (opt.length > 80) {
      throw new ValidationError(
        `Poll option "${opt.slice(0, 30)}..." exceeds the 80-character limit.`,
      );
    }
    const key = opt.toLowerCase();
    if (seen.has(key)) {
      throw new ValidationError(
        `Duplicate poll option "${opt}". All options must be unique.`,
      );
    }
    seen.add(key);
  }

  return parts;
}

export class PollService {
  private readonly now: () => Date;

  constructor(
    private readonly pollRepo: PollRepo,
    private readonly guildConfigRepo: GuildConfigRepo,
    private readonly logger: Logger,
    options: { now?: () => Date } = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  createPoll(input: {
    guildId: string;
    channelId: string;
    creatorId: string;
    question: string;
    optionsRaw: string;
    duration?: string | null;
    multiSelect?: boolean;
    anonymous?: boolean;
  }): {
    poll: PollRecord;
    payload: {
      embeds: [EmbedBuilder];
      components: Array<
        ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>
      >;
    };
  } {
    const question = input.question.trim();
    if (question.length === 0 || question.length > 256) {
      throw new ValidationError(
        'Poll question must be between 1 and 256 characters.',
      );
    }

    const options = parsePollOptions(input.optionsRaw);
    let closesAt: number | null = null;
    if (input.duration && input.duration.trim().length > 0) {
      const durationMs = parseDurationMs(input.duration);
      if (durationMs <= 0 || durationMs > MAX_POLL_DURATION_MS) {
        throw new ValidationError(
          'Poll duration must be greater than 0 and at most 30 days.',
        );
      }
      closesAt = this.now().getTime() + durationMs;
    }

    this.guildConfigRepo.ensure(input.guildId);
    const poll = this.pollRepo.createPoll({
      guildId: input.guildId,
      channelId: input.channelId,
      creatorId: input.creatorId,
      question,
      options,
      multiSelect: input.multiSelect ?? false,
      anonymous: input.anonymous ?? false,
      closesAt,
    });

    return {
      poll,
      payload: this.buildPollPayload(poll),
    };
  }

  setMessageId(pollId: string, messageId: string): void {
    this.pollRepo.setMessageId(pollId, messageId);
  }

  buildPollPayload(poll: PollRecord): {
    embeds: [EmbedBuilder];
    components: Array<
      ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>
    >;
  } {
    const embed = this.buildPollEmbed(poll);
    const components: Array<
      ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>
    > = [];

    if (poll.options.length <= 5) {
      const voteRow = new ActionRowBuilder<ButtonBuilder>();
      poll.options.forEach((opt, idx) => {
        voteRow.addComponents(
          new ButtonBuilder()
            .setCustomId(`gp:poll:vote:${poll.id}:${idx}`)
            .setLabel(opt.slice(0, 80))
            .setStyle(ButtonStyle.Primary)
            .setDisabled(poll.closed),
        );
      });
      components.push(voteRow);
    } else {
      const select = new StringSelectMenuBuilder()
        .setCustomId(`gp:poll:sel:${poll.id}`)
        .setPlaceholder('Select your vote...')
        .setMinValues(1)
        .setMaxValues(poll.multiSelect ? poll.options.length : 1)
        .setDisabled(poll.closed)
        .addOptions(
          poll.options.map((opt, idx) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(opt.slice(0, 100))
              .setValue(String(idx)),
          ),
        );
      components.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
      );
    }

    const closeRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`gp:poll:close:${poll.id}`)
        .setLabel('Close Poll')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(poll.closed),
    );
    components.push(closeRow);

    return { embeds: [embed], components };
  }

  buildPollEmbed(poll: PollRecord): EmbedBuilder {
    const summary = this.pollRepo.getVoteSummary(poll.id, poll.options.length);
    const totalSelections = summary.counts.reduce((acc, c) => acc + c, 0);

    const metaParts: string[] = [
      poll.multiSelect ? 'Multi-select' : 'Single choice',
      poll.anonymous ? 'Anonymous' : 'Public votes',
    ];
    if (poll.closesAt !== null) {
      metaParts.push(
        poll.closed
          ? `Closed ${formatDiscordTimestamp(poll.closesAt, 'R')}`
          : `Closes ${formatDiscordTimestamp(poll.closesAt, 'R')}`,
      );
    }
    const metaHeader = metaParts.join(' • ');

    const baseLines = poll.options.map((opt, idx) => {
      const count = summary.counts[idx] ?? 0;
      const bar = formatProgressBar(count, totalSelections, { length: 10 });
      return `**${idx + 1}. ${opt}**\n${bar} (${count} vote${count === 1 ? '' : 's'})`;
    });

    const baseLength =
      metaHeader.length + 2 + baseLines.join('\n\n').length;
    const optionsWithVoters = poll.anonymous
      ? 0
      : poll.options.filter(
          (_, idx) => (summary.votersByOption[idx]?.length ?? 0) > 0,
        ).length;
    const remainingBudget = Math.max(0, 4096 - baseLength - 16);
    const perOptionVoterBudget =
      optionsWithVoters > 0
        ? Math.min(
            300,
            Math.floor(remainingBudget / optionsWithVoters) - '\n> Voters: '.length,
          )
        : 0;

    const lines = baseLines.map((baseLine, idx) => {
      const voters = summary.votersByOption[idx] ?? [];
      if (poll.anonymous || voters.length === 0) {
        return baseLine;
      }
      if (perOptionVoterBudget >= 24) {
        const rendered = truncateMentionList(voters, perOptionVoterBudget);
        return `${baseLine}\n> Voters: ${rendered}`;
      }
      return `${baseLine}\n> Voters: ${voters.length} voter${voters.length === 1 ? '' : 's'}`;
    });

    const titlePrefix = poll.closed ? '[CLOSED] ' : '📊 ';
    const description = truncateText(`${metaHeader}\n\n${lines.join('\n\n')}`, 4096);
    return createBaseEmbed({
      title: truncateText(`${titlePrefix}${poll.question}`, 256),
      description,
      color: poll.closed ? COLORS.neutral : COLORS.primary,
      footer: `Poll ID: ${poll.id} • Total voters: ${summary.totalVoters}`,
    });
  }

  private requireOpenPoll(pollId: string, guildId?: string): PollRecord {
    const poll = this.pollRepo.getById(pollId);
    if (!poll || (guildId && poll.guildId !== guildId)) {
      throw new NotFoundError(`Poll "${pollId}" was not found.`, 'POLL_NOT_FOUND');
    }
    const nowMs = this.now().getTime();
    if (poll.closed || (poll.closesAt !== null && poll.closesAt <= nowMs)) {
      throw new StateError('This poll is already closed.', 'POLL_CLOSED');
    }
    return poll;
  }

  voteButton(
    pollId: string,
    userId: string,
    optionIndex: number,
    guildId?: string,
  ): ReturnType<PollService['buildPollPayload']> {
    const poll = this.requireOpenPoll(pollId, guildId);
    if (
      !Number.isInteger(optionIndex) ||
      optionIndex < 0 ||
      optionIndex >= poll.options.length
    ) {
      throw new ValidationError('Invalid poll option index.');
    }

    if (poll.multiSelect) {
      this.pollRepo.toggleMultiVote(poll.id, userId, optionIndex);
    } else {
      this.pollRepo.castSingleVote(poll.id, userId, optionIndex);
    }

    const updated = this.pollRepo.getById(poll.id) ?? poll;
    return this.buildPollPayload(updated);
  }

  voteSelect(
    pollId: string,
    userId: string,
    selectedValues: readonly string[],
    guildId?: string,
  ): ReturnType<PollService['buildPollPayload']> {
    const poll = this.requireOpenPoll(pollId, guildId);
    if (selectedValues.length === 0) {
      throw new ValidationError('Please select at least one option.');
    }

    const indices = Array.from(
      new Set(
        selectedValues.map((val) => {
          const parsed = Number(val);
          if (
            !Number.isInteger(parsed) ||
            parsed < 0 ||
            parsed >= poll.options.length
          ) {
            throw new ValidationError(`Invalid poll option selection "${val}".`);
          }
          return parsed;
        }),
      ),
    );

    if (!poll.multiSelect && indices.length > 1) {
      throw new ValidationError(
        'This poll only allows selecting a single option.',
      );
    }

    this.pollRepo.replaceVotes(poll.id, userId, indices);
    const updated = this.pollRepo.getById(poll.id) ?? poll;
    return this.buildPollPayload(updated);
  }

  getResults(pollId: string, guildId?: string): EmbedBuilder {
    const poll = this.pollRepo.getById(pollId);
    if (!poll || (guildId && poll.guildId !== guildId)) {
      throw new NotFoundError(`Poll "${pollId}" was not found.`, 'POLL_NOT_FOUND');
    }
    return this.buildPollEmbed(poll);
  }

  closePoll(
    pollId: string,
    actorId: string,
    hasManageGuild: boolean,
    guildId?: string,
  ): {
    poll: PollRecord;
    payload: ReturnType<PollService['buildPollPayload']>;
  } {
    const poll = this.pollRepo.getById(pollId);
    if (!poll || (guildId && poll.guildId !== guildId)) {
      throw new NotFoundError(`Poll "${pollId}" was not found.`, 'POLL_NOT_FOUND');
    }
    if (poll.creatorId !== actorId && !hasManageGuild) {
      throw new PermissionDeniedError(
        'Only the poll creator or a member with Manage Server can close this poll.',
      );
    }
    if (poll.closed) {
      throw new StateError('This poll is already closed.', 'POLL_CLOSED');
    }

    const closed = this.pollRepo.closePoll(poll.id) ?? { ...poll, closed: true };
    return {
      poll: closed,
      payload: this.buildPollPayload(closed),
    };
  }

  private async resolveChannel(
    client: GatewayClient,
    guildId: string,
    channelId: string,
  ): Promise<TextChannelLike | null> {
    const direct =
      client.channels.cache.get(channelId) ??
      (await client.channels.fetch(channelId));
    if (direct) return direct;

    const guild =
      client.guilds.cache.get(guildId) ??
      (client.guilds.fetch ? await client.guilds.fetch(guildId) : null);
    if (!guild) return null;

    return (
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId))
    );
  }

  async closeDuePolls(
    now: Date,
    client: GatewayClient,
  ): Promise<{ polls_closed: number }> {
    const duePolls = this.pollRepo.findDuePolls(now.getTime());
    let closedCount = 0;

    for (const poll of duePolls) {
      const closed = this.pollRepo.closePoll(poll.id) ?? {
        ...poll,
        closed: true,
      };
      closedCount += 1;

      if (closed.messageId) {
        try {
          const channel = await this.resolveChannel(
            client,
            closed.guildId,
            closed.channelId,
          );
          const msg = channel?.messages
            ? await channel.messages.fetch(closed.messageId)
            : null;
          if (msg) {
            await msg.edit(this.buildPollPayload(closed));
          }
        } catch (err) {
          this.logger.warn('Failed to update closed poll message', {
            pollId: closed.id,
            channelId: closed.channelId,
            messageId: closed.messageId,
            err,
          });
        }
      }
    }

    return { polls_closed: closedCount };
  }
}
