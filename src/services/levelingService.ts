import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  type EmbedBuilder,
} from 'discord.js';
import {
  NotFoundError,
  StateError,
  ValidationError,
} from '../config/errors.js';
import {
  buildInfoEmbed,
  buildSuccessEmbed,
  formatProgressBar,
  paginate,
} from '../core/embeds.js';
import { checkManageableRole } from '../core/guards.js';
import type {
  GuildLike,
  MemberLike,
  MessageLike,
  RoleLike,
  TextChannelLike,
  UserLike,
  VoiceStateLike,
} from '../discord/types.js';
import type { GuildConfigRepo } from '../storage/repositories/guildConfigRepo.js';
import type {
  LevelRewardRecord,
  LevelingRepo,
  UserLevelRecord,
} from '../storage/repositories/levelingRepo.js';
import type { Logger } from '../utils/logger.js';
import {
  computeNextLocalMidnight,
  formatDiscordTimestamp,
  getDateKeyInTimeZone,
  getPreviousDateKey,
} from '../utils/time.js';

export function xpForNextLevel(level: number): number {
  const safe = Math.max(0, Math.floor(level));
  return 5 * safe * safe + 50 * safe + 100;
}

export function totalXpForLevel(level: number): number {
  const safe = Math.max(0, Math.floor(level));
  let total = 0;
  for (let i = 0; i < safe; i += 1) {
    total += xpForNextLevel(i);
  }
  return total;
}

export function calculateLevelFromXp(xp: number): number {
  const safeXp = Math.max(0, Math.floor(xp));
  let level = 0;
  let nextThreshold = xpForNextLevel(0);
  let cumulative = 0;
  while (safeXp >= cumulative + nextThreshold) {
    cumulative += nextThreshold;
    level += 1;
    nextThreshold = xpForNextLevel(level);
  }
  return level;
}

export interface LevelingServiceOptions {
  now?: () => Date;
  randomInt?: (min: number, max: number) => number;
  voiceXpPerMinute?: number;
  maxVoiceSessionMinutes?: number;
}

export class LevelingService {
  private readonly now: () => Date;
  private readonly randomInt: (min: number, max: number) => number;
  private readonly voiceXpPerMinute: number;
  private readonly maxVoiceSessionMinutes: number;
  private readonly voiceSessions = new Map<string, number>();

  constructor(
    private readonly levelingRepo: LevelingRepo,
    private readonly guildConfigRepo: GuildConfigRepo,
    private readonly logger: Logger,
    options: LevelingServiceOptions = {},
  ) {
    this.now = options.now ?? (() => new Date());
    this.randomInt =
      options.randomInt ??
      ((min, max) => Math.floor(Math.random() * (max - min + 1)) + min);
    this.voiceXpPerMinute = options.voiceXpPerMinute ?? 5;
    this.maxVoiceSessionMinutes = options.maxVoiceSessionMinutes ?? 480;
  }

  private async applyLevelRewards(
    guild: GuildLike,
    member: MemberLike | null,
    newLevel: number,
  ): Promise<string[]> {
    const rewards = this.levelingRepo.getRewardsUpToLevel(guild.id, newLevel);
    if (rewards.length === 0 || !member) return [];

    const grantedRoles: string[] = [];
    for (const reward of rewards) {
      if (member.roles.cache?.has(reward.roleId)) {
        continue;
      }
      try {
        await member.roles.add(
          reward.roleId,
          `GuildPulse level ${reward.level} reward`,
        );
        grantedRoles.push(reward.roleId);
      } catch (err) {
        this.logger.warn('Failed to grant level reward role', {
          guildId: guild.id,
          userId: member.id,
          roleId: reward.roleId,
          level: reward.level,
          err,
        });
      }
    }
    return grantedRoles;
  }

  private async sendLevelUpAnnouncement(
    guild: GuildLike,
    fallbackChannel: TextChannelLike | null,
    userId: string,
    newLevel: number,
    grantedRoleIds: readonly string[],
  ): Promise<void> {
    const cfg = this.guildConfigRepo.ensure(guild.id);
    let targetChannel: TextChannelLike | null = null;

    if (cfg.xpAnnounceChannelId) {
      targetChannel =
        guild.channels.cache.get(cfg.xpAnnounceChannelId) ??
        (await guild.channels.fetch(cfg.xpAnnounceChannelId));
    }
    if (!targetChannel) {
      targetChannel = fallbackChannel;
    }
    if (!targetChannel) return;

    const me = guild.members.me;
    if (me && targetChannel.permissionsFor) {
      const perms = targetChannel.permissionsFor(me);
      if (
        perms &&
        !perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages], true)
      ) {
        this.logger.warn('Missing SendMessages permission for level-up announcement', {
          guildId: guild.id,
          channelId: targetChannel.id,
        });
        return;
      }
    }

    const rewardNote =
      grantedRoleIds.length > 0
        ? `\nUnlocked role(s): ${grantedRoleIds.map((r) => `<@&${r}>`).join(', ')}`
        : '';

    const embed = buildSuccessEmbed(
      'Level Up!',
      `<@${userId}> reached **Level ${newLevel}**!${rewardNote}`,
    );

    try {
      await targetChannel.send({ embeds: [embed] });
    } catch (err) {
      this.logger.warn('Failed to send level-up announcement', {
        guildId: guild.id,
        channelId: targetChannel.id,
        userId,
        err,
      });
    }
  }

  async handleMessageXp(message: MessageLike): Promise<{
    awarded: boolean;
    xpDelta: number;
    leveledUp: boolean;
    newLevel: number;
  }> {
    if (!message.guildId || !message.guild || message.author.bot) {
      return { awarded: false, xpDelta: 0, leveledUp: false, newLevel: 0 };
    }
    if (!this.guildConfigRepo.isModuleEnabled(message.guildId, 'leveling')) {
      return { awarded: false, xpDelta: 0, leveledUp: false, newLevel: 0 };
    }

    const cfg = this.guildConfigRepo.ensure(message.guildId);
    if (cfg.xpIgnoredChannels.includes(message.channelId)) {
      return { awarded: false, xpDelta: 0, leveledUp: false, newLevel: 0 };
    }

    const nowMs = this.now().getTime();
    const existing = this.levelingRepo.getUserLevel(
      message.guildId,
      message.author.id,
    );
    if (
      existing &&
      existing.lastXpAt > 0 &&
      cfg.xpCooldownSeconds > 0 &&
      nowMs - existing.lastXpAt < cfg.xpCooldownSeconds * 1000
    ) {
      return {
        awarded: false,
        xpDelta: 0,
        leveledUp: false,
        newLevel: existing.level,
      };
    }

    const minXp = Math.max(1, Math.min(cfg.xpMin, cfg.xpMax));
    const maxXp = Math.max(minXp, cfg.xpMax);
    const xpDelta = this.randomInt(minXp, maxXp);
    const prevLevel = existing?.level ?? 0;
    const nextTotalXp = (existing?.xp ?? 0) + xpDelta;
    const newLevel = calculateLevelFromXp(nextTotalXp);

    this.levelingRepo.awardMessageXp(message.guildId, message.author.id, {
      xpDelta,
      newLevel,
      nowMs,
    });

    const leveledUp = newLevel > prevLevel;
    if (leveledUp) {
      const member =
        message.member ??
        (await message.guild.members.fetch(message.author.id));
      const granted = await this.applyLevelRewards(
        message.guild,
        member,
        newLevel,
      );
      await this.sendLevelUpAnnouncement(
        message.guild,
        message.channel,
        message.author.id,
        newLevel,
        granted,
      );
    }

    return { awarded: true, xpDelta, leveledUp, newLevel };
  }

  async handleVoiceStateUpdate(
    oldState: VoiceStateLike,
    newState: VoiceStateLike,
  ): Promise<{ awarded: boolean; xpDelta: number; minutes: number }> {
    const guild = newState.guild ?? oldState.guild;
    const guildId = guild.id;
    const member = newState.member ?? oldState.member;
    const userId = member?.id ?? newState.id ?? oldState.id;

    if (!guildId || !member || member.user.bot) {
      return { awarded: false, xpDelta: 0, minutes: 0 };
    }

    const sessionKey = `${guildId}:${userId}`;
    if (!this.guildConfigRepo.isModuleEnabled(guildId, 'leveling')) {
      this.voiceSessions.delete(sessionKey);
      return { awarded: false, xpDelta: 0, minutes: 0 };
    }

    const isEligible = (state: VoiceStateLike): boolean =>
      state.channelId !== null &&
      state.channelId !== (guild.afkChannelId ?? null) &&
      !state.selfDeaf &&
      !state.serverDeaf;

    const wasActive = this.voiceSessions.has(sessionKey);
    const nowActive = isEligible(newState);
    const nowMs = this.now().getTime();

    if (wasActive && !nowActive) {
      const joinedAtMs = this.voiceSessions.get(sessionKey)!;
      this.voiceSessions.delete(sessionKey);
      const rawMinutes = Math.floor((nowMs - joinedAtMs) / 60_000);
      const minutes = Math.min(
        this.maxVoiceSessionMinutes,
        Math.max(0, rawMinutes),
      );
      if (minutes <= 0) {
        return { awarded: false, xpDelta: 0, minutes: 0 };
      }

      const xpDelta = minutes * this.voiceXpPerMinute;
      const existing = this.levelingRepo.getUserLevel(guildId, userId);
      const prevLevel = existing?.level ?? 0;
      const newLevel = calculateLevelFromXp((existing?.xp ?? 0) + xpDelta);

      this.levelingRepo.awardVoiceXp(guildId, userId, {
        xpDelta,
        minutesDelta: minutes,
        newLevel,
      });

      if (newLevel > prevLevel) {
        const granted = await this.applyLevelRewards(guild, member, newLevel);
        await this.sendLevelUpAnnouncement(
          guild,
          null,
          userId,
          newLevel,
          granted,
        );
      }

      return { awarded: true, xpDelta, minutes };
    }

    if (!wasActive && nowActive) {
      this.voiceSessions.set(sessionKey, nowMs);
    }

    return { awarded: false, xpDelta: 0, minutes: 0 };
  }

  async claimDaily(
    guildId: string,
    userId: string,
    member?: MemberLike | null,
    guild?: GuildLike | null,
  ): Promise<{
    record: UserLevelRecord;
    xpDelta: number;
    baseXp: number;
    milestoneBonus: number;
    streak: number;
    leveledUp: boolean;
    prevLevel: number;
    newLevel: number;
  }> {
    const cfg = this.guildConfigRepo.ensure(guildId);
    const now = this.now();
    const todayKey = getDateKeyInTimeZone(now, cfg.timezone);
    const existing = this.levelingRepo.getUserLevel(guildId, userId);

    if (existing?.lastDailyDate === todayKey) {
      const nextReset = computeNextLocalMidnight(now, cfg.timezone);
      throw new StateError(
        `You have already claimed your daily XP today. Next daily available ${formatDiscordTimestamp(nextReset, 'R')}.`,
        'DAILY_ALREADY_CLAIMED',
      );
    }

    const yesterdayKey = getPreviousDateKey(todayKey);
    const streak =
      existing?.lastDailyDate === yesterdayKey ? existing.dailyStreak + 1 : 1;

    const baseXp = 100 + Math.min(streak, 30) * 10;
    const milestoneBonus =
      (streak % 7 === 0 ? 150 : 0) + (streak % 30 === 0 ? 500 : 0);
    const xpDelta = baseXp + milestoneBonus;

    const prevLevel = existing?.level ?? 0;
    const newXp = (existing?.xp ?? 0) + xpDelta;
    const newLevel = calculateLevelFromXp(newXp);

    const record = this.levelingRepo.claimDaily(guildId, userId, {
      xpDelta,
      newLevel,
      dailyStreak: streak,
      dailyDate: todayKey,
    });

    const leveledUp = newLevel > prevLevel;
    if (leveledUp && guild && member) {
      await this.applyLevelRewards(guild, member, newLevel);
    }

    return {
      record,
      xpDelta,
      baseXp,
      milestoneBonus,
      streak,
      leveledUp,
      prevLevel,
      newLevel,
    };
  }

  getRank(
    guildId: string,
    targetUser: UserLike,
  ): {
    user: UserLike;
    record: UserLevelRecord;
    rank: number | null;
    totalRanked: number;
    xpIntoLevel: number;
    xpNeededForNext: number;
    progressBar: string;
  } {
    if (targetUser.bot) {
      throw new ValidationError('Bots do not earn XP or have a server rank.');
    }
    const existing = this.levelingRepo.getUserLevel(guildId, targetUser.id);
    const record: UserLevelRecord = existing ?? {
      guildId,
      userId: targetUser.id,
      xp: 0,
      level: 0,
      totalMessages: 0,
      voiceMinutes: 0,
      lastXpAt: 0,
      dailyStreak: 0,
      lastDailyDate: null,
      updatedAt: this.now().toISOString(),
    };

    const rankInfo = this.levelingRepo.getUserRank(guildId, targetUser.id);
    const currentFloor = totalXpForLevel(record.level);
    const xpNeededForNext = xpForNextLevel(record.level);
    const xpIntoLevel = Math.max(0, record.xp - currentFloor);
    const progressBar = formatProgressBar(xpIntoLevel, xpNeededForNext, {
      length: 12,
    });

    return {
      user: targetUser,
      record,
      rank: rankInfo?.rank ?? null,
      totalRanked: rankInfo?.total ?? 0,
      xpIntoLevel,
      xpNeededForNext,
      progressBar,
    };
  }

  buildRankEmbed(
    guildId: string,
    targetUser: UserLike,
  ): EmbedBuilder {
    const info = this.getRank(guildId, targetUser);
    const avatarUrl = targetUser.displayAvatarURL?.({ size: 128 });
    const rankLabel =
      info.rank !== null ? `#${info.rank} of ${info.totalRanked}` : 'Unranked';

    const embed = buildInfoEmbed(
      `Rank Card — ${targetUser.globalName ?? targetUser.username}`,
    ).addFields(
      { name: 'Level', value: String(info.record.level), inline: true },
      { name: 'Total XP', value: String(info.record.xp), inline: true },
      { name: 'Server Rank', value: rankLabel, inline: true },
      {
        name: `Progress to Level ${info.record.level + 1}`,
        value: `${info.progressBar} (${info.xpIntoLevel} / ${info.xpNeededForNext} XP)`,
        inline: false,
      },
      {
        name: 'Messages',
        value: String(info.record.totalMessages),
        inline: true,
      },
      {
        name: 'Voice Minutes',
        value: String(info.record.voiceMinutes),
        inline: true,
      },
      {
        name: 'Daily Streak',
        value: `${info.record.dailyStreak} day(s)`,
        inline: true,
      },
    );

    if (avatarUrl) {
      embed.setThumbnail(avatarUrl);
    }
    return embed;
  }

  buildLeaderboardPayload(
    guildId: string,
    guildName: string,
    sort: 'xp' | 'streak' = 'xp',
    page = 1,
  ): {
    embeds: [EmbedBuilder];
    components: ActionRowBuilder<ButtonBuilder>[];
  } {
    const rows = this.levelingRepo.getLeaderboard(guildId, sort);
    const paged = paginate(rows, page, 10);

    const startRank = (paged.page - 1) * 10;
    const lines =
      paged.items.length > 0
        ? paged.items.map((r, idx) => {
            const pos = startRank + idx + 1;
            if (sort === 'streak') {
              return `**#${pos}** <@${r.userId}> — **${r.dailyStreak}d** streak (${r.xp} XP, Lvl ${r.level})`;
            }
            return `**#${pos}** <@${r.userId}> — **Level ${r.level}** (${r.xp} XP, ${r.dailyStreak}d streak)`;
          })
        : ['_No XP activity recorded in this server yet._'];

    const embed = buildInfoEmbed(
      `${guildName} — ${sort === 'streak' ? 'Daily Streak' : 'XP'} Leaderboard`,
      lines.join('\n'),
      `Page ${paged.page} of ${paged.totalPages} • ${paged.totalItems} member(s)`,
    );

    const prevPage = Math.max(1, paged.page - 1);
    const nextPage = Math.min(paged.totalPages, paged.page + 1);

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`gp:lb:${guildId}:${sort}:${prevPage}:prev`)
        .setLabel('Previous')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(!paged.hasPrev),
      new ButtonBuilder()
        .setCustomId(`gp:lb:${guildId}:${sort}:${nextPage}:next`)
        .setLabel('Next')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(!paged.hasNext),
    );

    return { embeds: [embed], components: [row] };
  }

  async adminGrant(
    guildId: string,
    targetUser: UserLike,
    amount: number,
    guild?: GuildLike | null,
    targetMember?: MemberLike | null,
  ): Promise<{ record: UserLevelRecord; prevLevel: number; newLevel: number }> {
    if (targetUser.bot) {
      throw new ValidationError('Cannot grant XP to a bot.');
    }
    if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000) {
      throw new ValidationError('Grant amount must be an integer between 1 and 1,000,000.');
    }

    const existing = this.levelingRepo.getUserLevel(guildId, targetUser.id);
    const prevLevel = existing?.level ?? 0;
    const nextXp = (existing?.xp ?? 0) + amount;
    const newLevel = calculateLevelFromXp(nextXp);

    const record = this.levelingRepo.setUserXp(
      guildId,
      targetUser.id,
      nextXp,
      newLevel,
    );

    if (newLevel > prevLevel && guild) {
      const resolvedMember =
        targetMember ?? (await guild.members.fetch(targetUser.id));
      await this.applyLevelRewards(guild, resolvedMember, newLevel);
    }

    return { record, prevLevel, newLevel };
  }

  async adminSet(
    guildId: string,
    targetUser: UserLike,
    xp: number,
    guild?: GuildLike | null,
    targetMember?: MemberLike | null,
  ): Promise<{ record: UserLevelRecord; prevLevel: number; newLevel: number }> {
    if (targetUser.bot) {
      throw new ValidationError('Cannot set XP for a bot.');
    }
    if (!Number.isInteger(xp) || xp < 0 || xp > 100_000_000) {
      throw new ValidationError('XP must be an integer between 0 and 100,000,000.');
    }

    const existing = this.levelingRepo.getUserLevel(guildId, targetUser.id);
    const prevLevel = existing?.level ?? 0;
    const newLevel = calculateLevelFromXp(xp);

    const record = this.levelingRepo.setUserXp(
      guildId,
      targetUser.id,
      xp,
      newLevel,
    );

    if (newLevel > prevLevel && guild) {
      const resolvedMember =
        targetMember ?? (await guild.members.fetch(targetUser.id));
      await this.applyLevelRewards(guild, resolvedMember, newLevel);
    }

    return { record, prevLevel, newLevel };
  }

  adminReset(guildId: string, targetUser: UserLike): boolean {
    if (targetUser.bot) {
      throw new ValidationError('Cannot reset XP for a bot.');
    }
    return this.levelingRepo.resetUser(guildId, targetUser.id);
  }

  configCooldown(guildId: string, seconds: number): void {
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600) {
      throw new ValidationError('Cooldown must be an integer between 0 and 3600 seconds.');
    }
    this.guildConfigRepo.updateGuildConfig(guildId, {
      xpCooldownSeconds: seconds,
    });
  }

  configRewardAdd(
    guildId: string,
    level: number,
    role: RoleLike,
    botMember: MemberLike | null,
    actor: MemberLike | null,
    guildOwnerId: string,
  ): LevelRewardRecord {
    if (!Number.isInteger(level) || level < 1 || level > 500) {
      throw new ValidationError('Reward level must be an integer between 1 and 500.');
    }
    checkManageableRole(role, botMember, actor, guildOwnerId, guildId);
    return this.levelingRepo.upsertReward(guildId, level, role.id);
  }

  configRewardRemove(guildId: string, level: number): void {
    if (!Number.isInteger(level) || level < 1 || level > 500) {
      throw new ValidationError('Reward level must be an integer between 1 and 500.');
    }
    const removed = this.levelingRepo.removeReward(guildId, level);
    if (!removed) {
      throw new NotFoundError(
        `No role reward is configured for level ${level}.`,
        'REWARD_NOT_FOUND',
      );
    }
  }

  configAnnounceChannel(guildId: string, channelId: string | null): void {
    this.guildConfigRepo.updateGuildConfig(guildId, {
      xpAnnounceChannelId: channelId,
    });
  }

  configIgnoreChannel(
    guildId: string,
    channelId: string,
    ignored: boolean,
  ): string[] {
    const cfg = this.guildConfigRepo.ensure(guildId);
    const set = new Set(cfg.xpIgnoredChannels);
    if (ignored) {
      set.add(channelId);
    } else {
      set.delete(channelId);
    }
    const updated = Array.from(set);
    this.guildConfigRepo.updateGuildConfig(guildId, {
      xpIgnoredChannels: updated,
    });
    return updated;
  }
}
