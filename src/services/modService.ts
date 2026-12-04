import { PermissionFlagsBits, type EmbedBuilder } from 'discord.js';
import {
  NotFoundError,
  PermissionDeniedError,
  StateError,
  ValidationError,
} from '../config/errors.js';
import {
  buildInfoEmbed,
  buildSuccessEmbed,
  buildWarningEmbed,
  paginate,
  truncateText,
} from '../core/embeds.js';
import {
  checkModerationTarget,
  requireBotPerms,
} from '../core/guards.js';
import type {
  GatewayClient,
  GuildLike,
  MemberLike,
  MessageLike,
  TextChannelLike,
  UserLike,
} from '../discord/types.js';
import type { GuildConfigRepo } from '../storage/repositories/guildConfigRepo.js';
import type {
  ModCaseRecord,
  ModerationRepo,
} from '../storage/repositories/moderationRepo.js';
import type { Logger } from '../utils/logger.js';
import {
  formatDuration,
  formatDiscordTimestamp,
  parseDurationMs,
} from '../utils/time.js';

const MIN_TIMEOUT_MS = 60_000;
const MAX_TIMEOUT_MS = 28 * 86_400_000;
const INVITE_REGEX =
  /(?:https?:\/\/)?(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/[A-Za-z0-9-]+/i;
const LINK_REGEX = /https?:\/\/[^\s<>()]+/i;
const MENTION_TAG_REGEX = /<@!?\d+>|<@&\d+>/g;

export type AutomodRuleName =
  | 'all'
  | 'spam'
  | 'words'
  | 'invites'
  | 'links'
  | 'caps'
  | 'mentions';

export interface AutomodCheckResult {
  triggered: boolean;
  rule?: Exclude<AutomodRuleName, 'all'>;
  reason?: string;
  caseRecord?: ModCaseRecord;
  escalatedTimeout?: boolean;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesBlockedWord(content: string, word: string): boolean {
  const trimmed = word.trim();
  if (!trimmed) return false;
  if (/^[a-z0-9_]+$/i.test(trimmed)) {
    const pattern = new RegExp(
      `(?<![a-z0-9_])${escapeRegExp(trimmed)}(?![a-z0-9_])`,
      'i',
    );
    return pattern.test(content);
  }
  return content.toLowerCase().includes(trimmed.toLowerCase());
}

export class ModService {
  private readonly now: () => Date;
  private readonly spamWindows = new Map<
    string,
    { timestamps: number[]; windowMs: number }
  >();

  constructor(
    private readonly moderationRepo: ModerationRepo,
    private readonly guildConfigRepo: GuildConfigRepo,
    private readonly logger: Logger,
    options: { now?: () => Date } = {},
  ) {
    this.now = options.now ?? (() => new Date());
  }

  // ==================== AutoMod ====================

  private isExemptFromAutomod(
    message: MessageLike,
    guild: GuildLike | null,
    member: MemberLike | null,
    exemptChannels: readonly string[],
    exemptRoles: readonly string[],
  ): boolean {
    if (message.author.bot) return true;
    if (guild && message.author.id === guild.ownerId) return true;
    if (exemptChannels.includes(message.channelId)) return true;

    if (member) {
      if (
        member.permissions.has([PermissionFlagsBits.Administrator], true) ||
        member.permissions.has([PermissionFlagsBits.ManageGuild], true) ||
        member.permissions.has([PermissionFlagsBits.ModerateMembers], true)
      ) {
        return true;
      }
      if (exemptRoles.some((rid) => Boolean(member.roles.cache?.has(rid)))) {
        return true;
      }
    }
    return false;
  }

  async handleMessageForAutomod(
    message: MessageLike,
    client: GatewayClient,
  ): Promise<AutomodCheckResult> {
    const guildId = message.guildId;
    if (!guildId) return { triggered: false };
    if (message.author.bot) return { triggered: false };
    if (!this.guildConfigRepo.isModuleEnabled(guildId, 'moderation')) {
      return { triggered: false };
    }

    const cfg = this.guildConfigRepo.getById(guildId);
    if (!cfg?.automodEnabled) {
      return { triggered: false };
    }

    const guild =
      message.guild ??
      client.guilds.cache.get(guildId) ??
      (client.guilds.fetch ? await client.guilds.fetch(guildId) : null);

    let member = message.member;
    if (!member && guild) {
      member =
        guild.members.cache.get(message.author.id) ??
        (await guild.members.fetch(message.author.id));
    }

    if (
      this.isExemptFromAutomod(
        message,
        guild,
        member,
        cfg.automodExemptChannels,
        cfg.automodExemptRoles,
      )
    ) {
      return { triggered: false };
    }

    const content = message.content ?? '';
    let violatedRule: Exclude<AutomodRuleName, 'all'> | undefined;
    let reason: string | undefined;

    if (cfg.automodWordsEnabled && cfg.automodBlockedWords.length > 0) {
      const hit = cfg.automodBlockedWords.find((w) =>
        matchesBlockedWord(content, w),
      );
      if (hit) {
        violatedRule = 'words';
        reason = `AutoMod: blocked word/phrase detected ("${hit}")`;
      }
    }

    if (!violatedRule && cfg.automodBlockInvites && INVITE_REGEX.test(content)) {
      violatedRule = 'invites';
      reason = 'AutoMod: unauthorized Discord invite link';
    }

    if (!violatedRule && cfg.automodBlockLinks && LINK_REGEX.test(content)) {
      violatedRule = 'links';
      reason = 'AutoMod: external URLs are not permitted in this channel';
    }

    if (!violatedRule && cfg.automodMaxMentions > 0) {
      const contentMentions = (content.match(MENTION_TAG_REGEX) ?? []).length;
      const sdkMentions =
        (message.mentions?.users?.size ?? 0) +
        (message.mentions?.roles?.size ?? 0) +
        (message.mentions?.everyone ? 1 : 0);
      const totalMentions = Math.max(contentMentions, sdkMentions);
      if (totalMentions > cfg.automodMaxMentions) {
        violatedRule = 'mentions';
        reason = `AutoMod: mass mentions (${totalMentions} > ${cfg.automodMaxMentions})`;
      }
    }

    if (!violatedRule && cfg.automodCapsThreshold > 0) {
      const letters = content.replace(/[^A-Za-z]/g, '');
      if (letters.length >= 12) {
        const upperCount = letters.replace(/[^A-Z]/g, '').length;
        const pct = Math.round((upperCount / letters.length) * 100);
        if (pct >= cfg.automodCapsThreshold) {
          violatedRule = 'caps';
          reason = `AutoMod: excessive caps (${pct}% >= ${cfg.automodCapsThreshold}%)`;
        }
      }
    }

    if (!violatedRule && cfg.automodSpamEnabled && cfg.automodSpamLimit > 0) {
      const key = `${guildId}:${message.author.id}`;
      const nowMs = this.now().getTime();
      const windowMs = Math.max(1, cfg.automodSpamWindowSeconds) * 1000;
      if (this.spamWindows.size > 1000) {
        for (const [k, entry] of this.spamWindows.entries()) {
          const cutoff = nowMs - entry.windowMs;
          const active = entry.timestamps.filter((ts) => ts > cutoff);
          if (active.length === 0) {
            this.spamWindows.delete(k);
          } else if (active.length !== entry.timestamps.length) {
            this.spamWindows.set(k, {
              timestamps: active,
              windowMs: entry.windowMs,
            });
          }
        }
      }
      const prev = this.spamWindows.get(key)?.timestamps ?? [];
      const recent = prev.filter((ts) => nowMs - ts < windowMs);
      recent.push(nowMs);
      this.spamWindows.set(key, { timestamps: recent, windowMs });

      if (recent.length >= cfg.automodSpamLimit) {
        violatedRule = 'spam';
        reason = `AutoMod: spam burst (${recent.length} messages in ${cfg.automodSpamWindowSeconds}s)`;
      }
    }

    if (!violatedRule || !reason) {
      return { triggered: false };
    }

    try {
      await message.delete(reason);
    } catch (err) {
      this.logger.warn('AutoMod failed to delete offending message', {
        guildId,
        channelId: message.channelId,
        messageId: message.id,
        err,
      });
    }

    const modId = client.user?.id ?? 'automod';
    const caseRecord = this.moderationRepo.createCase({
      guildId,
      targetUserId: message.author.id,
      moderatorId: modId,
      action: 'automod_warn',
      reason,
      active: true,
      source: 'automod',
      createdAt: this.now().toISOString(),
    });

    await this.sendAuditLog(
      client,
      guildId,
      cfg.logChannelId,
      buildWarningEmbed(
        `AutoMod Triggered (Case #${caseRecord.caseNumber})`,
        `**User:** <@${message.author.id}>\n**Channel:** <#${message.channelId}>\n**Rule:** \`${violatedRule}\`\n**Reason:** ${reason}`,
        `Case ID: ${caseRecord.id}`,
      ),
      guild,
    );

    let escalatedTimeout = false;
    if (cfg.automodWarnThreshold > 0 && cfg.automodTimeoutMinutes > 0) {
      const sinceIso = new Date(
        this.now().getTime() - 24 * 60 * 60 * 1000,
      ).toISOString();
      const recentCount = this.moderationRepo.countRecentAutomodWarns(
        guildId,
        message.author.id,
        sinceIso,
      );

      if (recentCount >= cfg.automodWarnThreshold && member && guild) {
        const botMember = guild.members.me;
        const canTimeout =
          member.id !== guild.ownerId &&
          member.moderatable !== false &&
          (!botMember ||
            botMember.roles.highest.position > member.roles.highest.position) &&
          typeof member.timeout === 'function';

        if (canTimeout && member.timeout) {
          const durationMs = cfg.automodTimeoutMinutes * 60_000;
          try {
            await member.timeout(
              durationMs,
              `AutoMod escalation (${recentCount} warnings in 24h)`,
            );
            escalatedTimeout = true;
            const timeoutCase = this.moderationRepo.createCase({
              guildId,
              targetUserId: message.author.id,
              moderatorId: modId,
              action: 'timeout',
              reason: `AutoMod escalation (${recentCount} warnings in 24h)`,
              durationMs,
              active: true,
              source: 'automod',
              createdAt: this.now().toISOString(),
            });
            await this.sendAuditLog(
              client,
              guildId,
              cfg.logChannelId,
              buildWarningEmbed(
                `AutoMod Timeout Escalation (Case #${timeoutCase.caseNumber})`,
                `**User:** <@${message.author.id}>\n**Duration:** ${formatDuration(durationMs)}\n**Trigger:** ${recentCount} AutoMod warnings in 24h`,
                `Case ID: ${timeoutCase.id}`,
              ),
              guild,
            );
          } catch (err) {
            this.logger.warn('AutoMod failed to apply escalation timeout', {
              guildId,
              userId: message.author.id,
              err,
            });
          }
        }
      }
    }

    return {
      triggered: true,
      rule: violatedRule,
      reason,
      caseRecord,
      escalatedTimeout,
    };
  }

  // ==================== AutoMod Config ====================

  getAutomodStatusEmbed(guildId: string): EmbedBuilder {
    const cfg = this.guildConfigRepo.ensure(guildId);
    const lines = [
      `**Master Status:** ${cfg.automodEnabled ? '🟢 Enabled' : '⚪ Disabled'}`,
      `**Spam Burst:** ${cfg.automodSpamEnabled ? '🟢 On' : '⚪ Off'} (${cfg.automodSpamLimit} msgs / ${cfg.automodSpamWindowSeconds}s)`,
      `**Blocked Words:** ${cfg.automodWordsEnabled ? '🟢 On' : '⚪ Off'} (${cfg.automodBlockedWords.length} word(s))`,
      `**Invite Filter:** ${cfg.automodBlockInvites ? '🟢 On' : '⚪ Off'}`,
      `**Link Filter:** ${cfg.automodBlockLinks ? '🟢 On' : '⚪ Off'}`,
      `**Caps Filter:** ${cfg.automodCapsThreshold > 0 ? `🟢 On (>= ${cfg.automodCapsThreshold}%)` : '⚪ Off'}`,
      `**Mass Mentions:** ${cfg.automodMaxMentions > 0 ? `🟢 On (> ${cfg.automodMaxMentions})` : '⚪ Off'}`,
      `**Auto-Timeout Escalation:** ${cfg.automodWarnThreshold} warn(s) / 24h -> ${cfg.automodTimeoutMinutes}m`,
      `**Exempt Channels:** ${
        cfg.automodExemptChannels.length > 0
          ? cfg.automodExemptChannels.map((id) => `<#${id}>`).join(', ')
          : '_None_'
      }`,
    ];
    return buildInfoEmbed('AutoMod Configuration', lines.join('\n'));
  }

  toggleAutomodRule(
    guildId: string,
    rule: AutomodRuleName,
    enabled: boolean,
  ) {
    const current = this.guildConfigRepo.ensure(guildId);
    switch (rule) {
      case 'all':
        return this.guildConfigRepo.updateGuildConfig(guildId, {
          automodEnabled: enabled,
        });
      case 'spam':
        return this.guildConfigRepo.updateGuildConfig(guildId, {
          ...(enabled ? { automodEnabled: true } : {}),
          automodSpamEnabled: enabled,
        });
      case 'words':
        return this.guildConfigRepo.updateGuildConfig(guildId, {
          ...(enabled ? { automodEnabled: true } : {}),
          automodWordsEnabled: enabled,
        });
      case 'invites':
        return this.guildConfigRepo.updateGuildConfig(guildId, {
          ...(enabled ? { automodEnabled: true } : {}),
          automodBlockInvites: enabled,
        });
      case 'links':
        return this.guildConfigRepo.updateGuildConfig(guildId, {
          ...(enabled ? { automodEnabled: true } : {}),
          automodBlockLinks: enabled,
        });
      case 'caps':
        return this.guildConfigRepo.updateGuildConfig(guildId, {
          ...(enabled ? { automodEnabled: true } : {}),
          automodCapsThreshold: enabled
            ? current.automodCapsThreshold > 0
              ? current.automodCapsThreshold
              : 70
            : 0,
        });
      case 'mentions':
        return this.guildConfigRepo.updateGuildConfig(guildId, {
          ...(enabled ? { automodEnabled: true } : {}),
          automodMaxMentions: enabled
            ? current.automodMaxMentions > 0
              ? current.automodMaxMentions
              : 5
            : 0,
        });
      default:
        throw new ValidationError(`Unknown AutoMod rule "${String(rule)}".`);
    }
  }

  addBlockedWord(guildId: string, rawWord: string): string[] {
    const word = rawWord.trim().toLowerCase();
    if (word.length === 0 || word.length > 64) {
      throw new ValidationError(
        'Blocked word/phrase must be between 1 and 64 characters.',
      );
    }
    const cfg = this.guildConfigRepo.ensure(guildId);
    if (cfg.automodBlockedWords.includes(word)) {
      throw new StateError(
        `"${word}" is already in the blocked words list.`,
        'WORD_ALREADY_BLOCKED',
      );
    }
    const nextWords = [...cfg.automodBlockedWords, word];
    this.guildConfigRepo.updateGuildConfig(guildId, {
      automodEnabled: true,
      automodWordsEnabled: true,
      automodBlockedWords: nextWords,
    });
    return nextWords;
  }

  removeBlockedWord(guildId: string, rawWord: string): string[] {
    const word = rawWord.trim().toLowerCase();
    const cfg = this.guildConfigRepo.ensure(guildId);
    if (!cfg.automodBlockedWords.includes(word)) {
      throw new NotFoundError(
        `"${word}" was not found in the blocked words list.`,
        'WORD_NOT_FOUND',
      );
    }
    const nextWords = cfg.automodBlockedWords.filter((w) => w !== word);
    this.guildConfigRepo.updateGuildConfig(guildId, {
      automodBlockedWords: nextWords,
    });
    return nextWords;
  }

  configureSpam(
    guildId: string,
    maxMessages: number,
    windowSeconds: number,
  ) {
    if (
      !Number.isInteger(maxMessages) ||
      maxMessages < 2 ||
      maxMessages > 20
    ) {
      throw new ValidationError(
        'max_messages must be an integer between 2 and 20.',
      );
    }
    if (
      !Number.isInteger(windowSeconds) ||
      windowSeconds < 2 ||
      windowSeconds > 60
    ) {
      throw new ValidationError(
        'window_seconds must be an integer between 2 and 60.',
      );
    }
    return this.guildConfigRepo.updateGuildConfig(guildId, {
      automodEnabled: true,
      automodSpamEnabled: true,
      automodSpamLimit: maxMessages,
      automodSpamWindowSeconds: windowSeconds,
    });
  }

  setExemptChannel(guildId: string, channelId: string, exempt: boolean) {
    const cfg = this.guildConfigRepo.ensure(guildId);
    const set = new Set(cfg.automodExemptChannels);
    if (exempt) {
      set.add(channelId);
    } else {
      set.delete(channelId);
    }
    return this.guildConfigRepo.updateGuildConfig(guildId, {
      automodExemptChannels: Array.from(set),
    });
  }

  // ==================== Active Moderation Commands ====================

  private async resolveTargetMember(
    guild: GuildLike,
    user: UserLike,
    resolvedMember: MemberLike | null,
  ): Promise<MemberLike> {
    const fetched =
      guild.members.cache.get(user.id) ?? (await guild.members.fetch(user.id));
    if (fetched) return fetched;
    if (resolvedMember) return resolvedMember;
    throw new NotFoundError(
      `Member <@${user.id}> was not found in this server.`,
      'MEMBER_NOT_FOUND',
    );
  }

  async warnMember(input: {
    guild: GuildLike;
    actor: MemberLike;
    targetUser: UserLike;
    resolvedMember?: MemberLike | null;
    reason: string;
    client: GatewayClient;
  }): Promise<{ caseRecord: ModCaseRecord; activeWarningsCount: number }> {
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > 500) {
      throw new ValidationError(
        'Warning reason must be between 1 and 500 characters.',
      );
    }
    if (input.targetUser.bot) {
      throw new ValidationError('You cannot warn a bot account.');
    }

    const target = await this.resolveTargetMember(
      input.guild,
      input.targetUser,
      input.resolvedMember ?? null,
    );
    if (target.user.bot) {
      throw new ValidationError('You cannot warn a bot account.');
    }

    checkModerationTarget(
      input.actor,
      target,
      input.guild.ownerId,
      input.guild.members.me,
    );

    const caseRecord = this.moderationRepo.createCase({
      guildId: input.guild.id,
      targetUserId: target.id,
      moderatorId: input.actor.id,
      action: 'warn',
      reason,
      active: true,
      source: 'manual',
      createdAt: this.now().toISOString(),
    });

    const activeWarningsCount = this.moderationRepo.listWarnings(
      input.guild.id,
      target.id,
      true,
    ).length;

    if (target.user.send) {
      try {
        await target.user.send({
          embeds: [
            buildWarningEmbed(
              `Warning in ${input.guild.name}`,
              `**Reason:** ${reason}\n**Case:** #${caseRecord.caseNumber}\n**Total Active Warnings:** ${activeWarningsCount}`,
            ),
          ],
        });
      } catch (err) {
        this.logger.debug('Could not DM warning notice to user', {
          guildId: input.guild.id,
          userId: target.id,
          err,
        });
      }
    }

    const cfg = this.guildConfigRepo.ensure(input.guild.id);
    await this.sendAuditLog(
      input.client,
      input.guild.id,
      cfg.logChannelId,
      buildWarningEmbed(
        `Member Warned (Case #${caseRecord.caseNumber})`,
        `**User:** <@${target.id}>\n**Moderator:** <@${input.actor.id}>\n**Reason:** ${reason}`,
        `Active Warnings: ${activeWarningsCount}`,
      ),
      input.guild,
    );

    return { caseRecord, activeWarningsCount };
  }

  listWarningsEmbed(guildId: string, targetUser: UserLike): EmbedBuilder {
    const warnings = this.moderationRepo.listWarnings(
      guildId,
      targetUser.id,
      true,
    );
    const lines =
      warnings.length > 0
        ? warnings.slice(0, 15).map(
            (w) =>
              `**Case #${w.caseNumber}** (${w.source}) — ${w.reason}\n> Moderator: <@${w.moderatorId}> • ${formatDiscordTimestamp(new Date(w.createdAt), 'R')}`,
          )
        : ['_No active warnings._'];

    return buildInfoEmbed(
      `Warnings for ${targetUser.username}`,
      truncateText(lines.join('\n\n'), 4096),
      `Active warnings: ${warnings.length}`,
    );
  }

  clearWarning(guildId: string, caseNumberOrId: number): ModCaseRecord {
    if (!Number.isInteger(caseNumberOrId) || caseNumberOrId < 1) {
      throw new ValidationError('Case ID must be a positive integer.');
    }
    const cleared = this.moderationRepo.clearWarning(guildId, caseNumberOrId);
    if (!cleared) {
      throw new NotFoundError(
        `Active warning case #${caseNumberOrId} was not found in this server.`,
        'WARNING_NOT_FOUND',
      );
    }
    return cleared;
  }

  async timeoutMember(input: {
    guild: GuildLike;
    actor: MemberLike;
    targetUser: UserLike;
    resolvedMember?: MemberLike | null;
    durationInput: string;
    reason: string;
    client: GatewayClient;
  }): Promise<{ caseRecord: ModCaseRecord; durationMs: number }> {
    const reason = input.reason.trim();
    if (reason.length === 0 || reason.length > 500) {
      throw new ValidationError(
        'Timeout reason must be between 1 and 500 characters.',
      );
    }
    if (input.targetUser.bot) {
      throw new ValidationError('You cannot timeout a bot account.');
    }

    const durationMs = parseDurationMs(input.durationInput);
    if (durationMs < MIN_TIMEOUT_MS || durationMs > MAX_TIMEOUT_MS) {
      throw new ValidationError(
        'Timeout duration must be between 1 minute (1m) and 28 days (28d).',
      );
    }

    requireBotPerms(
      input.guild,
      null,
      [PermissionFlagsBits.ModerateMembers],
      'Moderate Members',
    );

    const target = await this.resolveTargetMember(
      input.guild,
      input.targetUser,
      input.resolvedMember ?? null,
    );
    if (target.user.bot) {
      throw new ValidationError('You cannot timeout a bot account.');
    }

    checkModerationTarget(
      input.actor,
      target,
      input.guild.ownerId,
      input.guild.members.me,
    );

    if (typeof target.timeout !== 'function') {
      throw new PermissionDeniedError(
        'Timeout action is unavailable for this member.',
      );
    }

    await target.timeout(durationMs, `${reason} (by ${input.actor.id})`);

    const caseRecord = this.moderationRepo.createCase({
      guildId: input.guild.id,
      targetUserId: target.id,
      moderatorId: input.actor.id,
      action: 'timeout',
      reason,
      durationMs,
      active: true,
      source: 'manual',
      createdAt: this.now().toISOString(),
    });

    const cfg = this.guildConfigRepo.ensure(input.guild.id);
    await this.sendAuditLog(
      input.client,
      input.guild.id,
      cfg.logChannelId,
      buildWarningEmbed(
        `Member Timed Out (Case #${caseRecord.caseNumber})`,
        `**User:** <@${target.id}>\n**Moderator:** <@${input.actor.id}>\n**Duration:** ${formatDuration(durationMs)}\n**Reason:** ${reason}`,
        `Case ID: ${caseRecord.id}`,
      ),
      input.guild,
    );

    return { caseRecord, durationMs };
  }

  async purgeMessages(input: {
    guild: GuildLike;
    channel: TextChannelLike;
    actor: MemberLike;
    count: number;
    targetUser?: UserLike | null;
    client: GatewayClient;
  }): Promise<{ deletedCount: number; caseRecord: ModCaseRecord }> {
    if (!Number.isInteger(input.count) || input.count < 1 || input.count > 100) {
      throw new ValidationError(
        'Purge count must be an integer between 1 and 100.',
      );
    }

    requireBotPerms(
      input.guild,
      input.channel,
      [PermissionFlagsBits.ManageMessages],
      'Manage Messages',
    );

    if (!input.channel.bulkDelete) {
      throw new PermissionDeniedError(
        'Bulk message deletion is not supported in this channel.',
      );
    }

    let deletedCount = 0;
    if (input.targetUser) {
      if (!input.channel.messages?.fetchMany) {
        throw new ValidationError(
          'Filtering purge by member requires message history fetching in this channel.',
        );
      }
      const fetched = await input.channel.messages.fetchMany({ limit: 100 });
      const matchingIds = fetched
        .filter((m) => m.author.id === input.targetUser!.id)
        .slice(0, input.count)
        .map((m) => m.id);
      if (matchingIds.length > 0) {
        const res = await input.channel.bulkDelete(matchingIds, true);
        deletedCount = res.size;
      }
    } else {
      const res = await input.channel.bulkDelete(input.count, true);
      deletedCount = res.size;
    }

    const caseRecord = this.moderationRepo.createCase({
      guildId: input.guild.id,
      targetUserId: input.targetUser?.id ?? 'channel',
      moderatorId: input.actor.id,
      action: 'purge',
      reason: input.targetUser
        ? `Purged ${deletedCount} message(s) from ${input.targetUser.username} in #${input.channel.name}`
        : `Purged ${deletedCount} message(s) in #${input.channel.name}`,
      active: true,
      source: 'manual',
      createdAt: this.now().toISOString(),
    });

    const cfg = this.guildConfigRepo.ensure(input.guild.id);
    await this.sendAuditLog(
      input.client,
      input.guild.id,
      cfg.logChannelId,
      buildInfoEmbed(
        `Messages Purged (Case #${caseRecord.caseNumber})`,
        `**Channel:** <#${input.channel.id}>\n**Moderator:** <@${input.actor.id}>\n**Deleted:** ${deletedCount}${input.targetUser ? `\n**Filtered User:** <@${input.targetUser.id}>` : ''}`,
      ),
      input.guild,
    );

    return { deletedCount, caseRecord };
  }

  buildModLogEmbed(
    guildId: string,
    targetUser?: UserLike | null,
    page = 1,
  ): EmbedBuilder {
    const allCases = this.moderationRepo.listModLog(guildId, targetUser?.id);
    const paged = paginate(allCases, page, 10);

    const lines =
      paged.items.length > 0
        ? paged.items.map((c) => {
            const status = c.active ? '' : ' [CLEARED]';
            const dur = c.durationMs ? ` (${formatDuration(c.durationMs)})` : '';
            const targetLabel =
              c.targetUserId === 'channel' ? 'Channel' : `<@${c.targetUserId}>`;
            return `**#${c.caseNumber}** \`${c.action}\`${dur}${status} — ${targetLabel}\n> ${truncateText(c.reason, 120)} (by <@${c.moderatorId}> • ${formatDiscordTimestamp(new Date(c.createdAt), 'R')})`;
          })
        : ['_No moderation cases found._'];

    return buildInfoEmbed(
      targetUser ? `Mod Log: ${targetUser.username}` : 'Server Moderation Log',
      truncateText(lines.join('\n\n'), 4096),
      `Page ${paged.page}/${paged.totalPages} • Total cases: ${paged.totalItems}`,
    );
  }

  private async sendAuditLog(
    client: GatewayClient,
    guildId: string,
    logChannelId: string | null,
    embed: EmbedBuilder,
    guildHint?: GuildLike | null,
  ): Promise<void> {
    if (!logChannelId) return;
    try {
      const channel =
        guildHint?.channels.cache.get(logChannelId) ??
        (guildHint ? await guildHint.channels.fetch(logChannelId) : null) ??
        client.channels.cache.get(logChannelId) ??
        (await client.channels.fetch(logChannelId));
      if (channel) {
        await channel.send({ embeds: [embed] });
      }
    } catch (err) {
      this.logger.warn('Failed to post moderation audit log', {
        guildId,
        logChannelId,
        err,
      });
    }
  }
}
