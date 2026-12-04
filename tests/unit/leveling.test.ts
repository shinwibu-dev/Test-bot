import { Events, PermissionFlagsBits } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBotApp, type BotApp } from '../../src/app.js';
import { levelingModule } from '../../src/commands/leveling.js';
import {
  calculateLevelFromXp,
  LevelingService,
  totalXpForLevel,
  xpForNextLevel,
} from '../../src/services/levelingService.js';
import { openDatabase, type AppDatabase } from '../../src/storage/database.js';
import { runMigrations } from '../../src/storage/migrations.js';
import { GuildConfigRepo } from '../../src/storage/repositories/guildConfigRepo.js';
import { LevelingRepo } from '../../src/storage/repositories/levelingRepo.js';
import { createLogger } from '../../src/utils/logger.js';
import {
  createMockButtonInteraction,
  createMockChatInputInteraction,
  createMockClient,
  createMockGuild,
  createMockMember,
  createMockMessage,
  createMockRole,
  createMockTextChannel,
  createMockUser,
  createMockVoiceState,
} from '../helpers/discordMocks.js';

const VALID_TOKEN =
  'MTIzNDU2Nzg5MDEyMzQ1Njc4.GhIjKl.MnOpQrStUvWxYz0123456789_-abcd';

const appsToStop: BotApp[] = [];
const dbsToClose: AppDatabase[] = [];

afterEach(async () => {
  for (const app of appsToStop.splice(0)) {
    await app.stop();
  }
  for (const db of dbsToClose.splice(0)) {
    if (!db.isClosed()) db.close();
  }
});

function setupHarness(initialNow = new Date('2026-06-15T12:00:00Z')) {
  let currentNow = initialNow;
  const db = openDatabase(':memory:');
  dbsToClose.push(db);
  runMigrations(db);
  const logger = createLogger({ level: 'error', sink: () => undefined });
  const guildConfigRepo = new GuildConfigRepo(db, 'UTC');
  const levelingRepo = new LevelingRepo(db, guildConfigRepo);
  const service = new LevelingService(levelingRepo, guildConfigRepo, logger, {
    now: () => currentNow,
    randomInt: () => 20,
  });

  const channel = createMockTextChannel({ id: 'chan-general', name: 'general' });
  const announceChannel = createMockTextChannel({
    id: 'chan-announce',
    name: 'level-ups',
  });
  const ignoredChannel = createMockTextChannel({
    id: 'chan-spam',
    name: 'bot-spam',
  });
  const roleLvl1 = createMockRole({ id: 'role-lvl1', name: 'Regular', position: 5 });
  const roleLvl2 = createMockRole({ id: 'role-lvl2', name: 'Veteran', position: 10 });
  const guild = createMockGuild({
    id: 'guild-1',
    ownerId: 'owner-1',
    afkChannelId: 'chan-afk',
    channels: [channel, announceChannel, ignoredChannel],
    roles: [roleLvl1, roleLvl2],
  });
  const client = createMockClient([guild]);

  const app = createBotApp(
    {
      discordToken: VALID_TOKEN,
      databasePath: ':memory:',
      defaultTimezone: 'UTC',
      logLevel: 'error',
    },
    {
      database: db,
      client,
      gatewayLogin: async () => undefined,
      modules: [levelingModule],
    },
  );
  app.getContext().services.leveling = service;
  appsToStop.push(app);

  return {
    app,
    db,
    guild,
    client,
    channel,
    announceChannel,
    ignoredChannel,
    roleLvl1,
    roleLvl2,
    guildConfigRepo,
    levelingRepo,
    service,
    setNow: (d: Date) => {
      currentNow = d;
    },
  };
}

function extractEmbedErrorCode(reply: unknown): string | undefined {
  const opts = reply as {
    embeds?: Array<{ toJSON(): { footer?: { text?: string }; description?: string } }>;
  };
  return opts.embeds?.[0]?.toJSON().footer?.text;
}

describe('Leveling XP Math', () => {
  it('computes per-level costs, cumulative thresholds, and multi-level jumps accurately', () => {
    expect(xpForNextLevel(0)).toBe(100);
    expect(xpForNextLevel(1)).toBe(155);
    expect(xpForNextLevel(2)).toBe(220);

    expect(totalXpForLevel(0)).toBe(0);
    expect(totalXpForLevel(1)).toBe(100);
    expect(totalXpForLevel(2)).toBe(255);
    expect(totalXpForLevel(3)).toBe(475);

    expect(calculateLevelFromXp(0)).toBe(0);
    expect(calculateLevelFromXp(99)).toBe(0);
    expect(calculateLevelFromXp(100)).toBe(1);
    expect(calculateLevelFromXp(254)).toBe(1);
    expect(calculateLevelFromXp(255)).toBe(2);
    expect(calculateLevelFromXp(500)).toBe(3);
  });
});

describe('Leveling Message & Voice XP', () => {
  it('enforces cooldown, ignored channels, disabled module, bot ignore, and awards level-up rewards', async () => {
    const h = setupHarness(new Date('2026-06-15T12:00:00Z'));
    const dispatcher = h.app.getEventDispatcher();

    h.guildConfigRepo.updateGuildConfig('guild-1', {
      xpCooldownSeconds: 60,
      xpIgnoredChannels: [h.ignoredChannel.id],
      xpAnnounceChannelId: h.announceChannel.id,
    });
    h.levelingRepo.upsertReward('guild-1', 1, h.roleLvl1.id);

    const user = createMockUser({ id: 'u1', username: 'Alice' });
    const member = createMockMember({ id: 'u1', user });
    h.guild.memberMap.set('u1', member);

    // 1. Bot message ignored
    const botMsg = createMockMessage({
      author: createMockUser({ id: 'bot-2', bot: true }),
      channel: h.channel,
      guild: h.guild,
      guildId: h.guild.id,
    });
    await dispatcher.dispatch(Events.MessageCreate, botMsg);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')).toBeUndefined();

    // 2. DM ignored
    const dmMsg = createMockMessage({
      author: user,
      guild: null,
      guildId: null,
    });
    await dispatcher.dispatch(Events.MessageCreate, dmMsg);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')).toBeUndefined();

    // 3. Ignored channel skipped
    const spamMsg = createMockMessage({
      author: user,
      member,
      channel: h.ignoredChannel,
      channelId: h.ignoredChannel.id,
      guild: h.guild,
      guildId: h.guild.id,
    });
    await dispatcher.dispatch(Events.MessageCreate, spamMsg);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')).toBeUndefined();

    // 4. First valid message awards 20 XP; second within 60s cooldown is skipped
    const msg1 = createMockMessage({
      author: user,
      member,
      channel: h.channel,
      guild: h.guild,
      guildId: h.guild.id,
    });
    await dispatcher.dispatch(Events.MessageCreate, msg1);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.xp).toBe(20);

    h.setNow(new Date('2026-06-15T12:00:30Z'));
    await dispatcher.dispatch(Events.MessageCreate, msg1);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.xp).toBe(20);

    // 5. Advance past cooldown 4 more times to reach 100 XP (level 1)
    for (let i = 1; i <= 4; i += 1) {
      h.setNow(new Date(Date.parse('2026-06-15T12:00:00Z') + i * 65_000));
      await dispatcher.dispatch(Events.MessageCreate, msg1);
    }

    const updated = h.levelingRepo.getUserLevel('guild-1', 'u1');
    expect(updated?.xp).toBe(100);
    expect(updated?.level).toBe(1);
    expect(member.addedRoles.some((r) => r.roles.includes(h.roleLvl1.id))).toBe(true);
    expect(h.announceChannel.sentMessages).toHaveLength(1);

    // 6. Disabled module is silent no-op
    h.guildConfigRepo.setModuleEnabled('guild-1', 'leveling', false);
    h.setNow(new Date('2026-06-15T12:30:00Z'));
    await dispatcher.dispatch(Events.MessageCreate, msg1);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.xp).toBe(100);
  });

  it('catches Forbidden when granting reward role without losing XP or crashing', async () => {
    const h = setupHarness(new Date('2026-06-15T12:00:00Z'));
    h.levelingRepo.upsertReward('guild-1', 1, h.roleLvl1.id);
    h.levelingRepo.setUserXp('guild-1', 'u1', 90, 0);

    const user = createMockUser({ id: 'u1', username: 'Alice' });
    const member = createMockMember({ id: 'u1', user });
    member.roles.add = vi.fn(async () => {
      throw Object.assign(new Error('Missing Permissions'), { status: 403, code: 50013 });
    });

    const msg = createMockMessage({
      author: user,
      member,
      channel: h.channel,
      guild: h.guild,
      guildId: h.guild.id,
    });

    const result = await h.service.handleMessageXp(msg);
    expect(result.awarded).toBe(true);
    expect(result.leveledUp).toBe(true);
    expect(result.newLevel).toBe(1);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.xp).toBe(110);
    expect(h.channel.sentMessages).toHaveLength(1);
  });

  it('awards first message XP when row was pre-created with lastXpAt=0 on a small epoch clock', async () => {
    const h = setupHarness(new Date(10_000));
    const user = createMockUser({ id: 'u-epoch', username: 'EpochUser' });
    const member = createMockMember({ id: 'u-epoch', user });
    h.guild.memberMap.set('u-epoch', member);

    // /daily creates user_levels row with lastXpAt === 0
    await h.service.claimDaily('guild-1', 'u-epoch', member, h.guild);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u-epoch')?.lastXpAt).toBe(0);

    const msg = createMockMessage({
      author: user,
      member,
      channel: h.channel,
      guild: h.guild,
      guildId: h.guild.id,
    });

    // First message at nowMs = 10_000 (< 60_000 cooldown) must still be awarded
    const first = await h.service.handleMessageXp(msg);
    expect(first.awarded).toBe(true);
    expect(first.xpDelta).toBe(20);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u-epoch')?.lastXpAt).toBe(10_000);

    // Subsequent message within 60s cooldown is still blocked
    h.setNow(new Date(20_000));
    const second = await h.service.handleMessageXp(msg);
    expect(second.awarded).toBe(false);
    expect(second.xpDelta).toBe(0);
  });

  it('awards voice XP on active sessions and ignores bots, deafened users, and AFK channel', async () => {
    const h = setupHarness(new Date('2026-06-15T12:00:00Z'));
    const dispatcher = h.app.getEventDispatcher();

    const user = createMockUser({ id: 'u-voice', username: 'VoiceUser' });
    const member = createMockMember({ id: 'u-voice', user });

    // Join normal voice channel
    await dispatcher.dispatch(
      Events.VoiceStateUpdate,
      createMockVoiceState({ guild: h.guild, member, channelId: null }),
      createMockVoiceState({ guild: h.guild, member, channelId: 'vc-1' }),
    );

    // Leave after 10 minutes -> 50 XP
    h.setNow(new Date('2026-06-15T12:10:00Z'));
    await dispatcher.dispatch(
      Events.VoiceStateUpdate,
      createMockVoiceState({ guild: h.guild, member, channelId: 'vc-1' }),
      createMockVoiceState({ guild: h.guild, member, channelId: null }),
    );

    const rec = h.levelingRepo.getUserLevel('guild-1', 'u-voice');
    expect(rec?.xp).toBe(50);
    expect(rec?.voiceMinutes).toBe(10);

    // Join AFK channel -> no session started
    h.setNow(new Date('2026-06-15T12:20:00Z'));
    await dispatcher.dispatch(
      Events.VoiceStateUpdate,
      createMockVoiceState({ guild: h.guild, member, channelId: null }),
      createMockVoiceState({ guild: h.guild, member, channelId: 'chan-afk' }),
    );
    h.setNow(new Date('2026-06-15T12:35:00Z'));
    await dispatcher.dispatch(
      Events.VoiceStateUpdate,
      createMockVoiceState({ guild: h.guild, member, channelId: 'chan-afk' }),
      createMockVoiceState({ guild: h.guild, member, channelId: null }),
    );
    expect(h.levelingRepo.getUserLevel('guild-1', 'u-voice')?.xp).toBe(50);

    // Join self-deafened -> ignored
    await dispatcher.dispatch(
      Events.VoiceStateUpdate,
      createMockVoiceState({ guild: h.guild, member, channelId: null }),
      createMockVoiceState({
        guild: h.guild,
        member,
        channelId: 'vc-1',
        selfDeaf: true,
      }),
    );
    h.setNow(new Date('2026-06-15T12:50:00Z'));
    await dispatcher.dispatch(
      Events.VoiceStateUpdate,
      createMockVoiceState({
        guild: h.guild,
        member,
        channelId: 'vc-1',
        selfDeaf: true,
      }),
      createMockVoiceState({ guild: h.guild, member, channelId: null }),
    );
    expect(h.levelingRepo.getUserLevel('guild-1', 'u-voice')?.xp).toBe(50);
  });
});

describe('Daily, Rank, Leaderboard, XPAdmin & XPConfig Commands', () => {
  it('handles /daily streaks, timezone boundaries, 7d/30d bonuses, and same-day rejection', async () => {
    const h = setupHarness(new Date('2026-06-15T03:00:00Z')); // 2026-06-14 23:00 in America/New_York
    h.guildConfigRepo.setTimezone('guild-1', 'America/New_York');
    const router = h.app.getRouter();
    const user = createMockUser({ id: 'u1', username: 'Alice' });
    const member = createMockMember({ id: 'u1', user });

    // Day 1 (2026-06-14 EDT)
    const d1 = createMockChatInputInteraction({
      commandName: 'daily',
      user,
      member,
      guild: h.guild,
    });
    await router.route(d1);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.dailyStreak).toBe(1);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.xp).toBe(110);

    // Same local day (2026-06-14 EDT, 2026-06-15T03:30:00Z) -> rejected with <t:...:R>
    h.setNow(new Date('2026-06-15T03:30:00Z'));
    const sameDay = createMockChatInputInteraction({
      commandName: 'daily',
      user,
      member,
      guild: h.guild,
    });
    await router.route(sameDay);
    expect(extractEmbedErrorCode(sameDay.replies[0])).toContain('DAILY_ALREADY_CLAIMED');
    const desc = (
      sameDay.replies[0] as { embeds: Array<{ toJSON(): { description?: string } }> }
    ).embeds[0]!.toJSON().description;
    expect(desc).toMatch(/<t:\d+:R>/);

    // Next local day (2026-06-15 EDT, 2026-06-15T04:05:00Z) -> streak 2
    h.setNow(new Date('2026-06-15T04:05:00Z'));
    const d2 = createMockChatInputInteraction({
      commandName: 'daily',
      user,
      member,
      guild: h.guild,
    });
    await router.route(d2);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.dailyStreak).toBe(2);

    // Simulate streak=6 yesterday -> claiming today hits day 7 (+150 bonus)
    h.db
      .prepare(
        `UPDATE user_levels SET daily_streak = 6, last_daily_date = '2026-06-14', xp = 0 WHERE guild_id = 'guild-1' AND user_id = 'u1'`,
      )
      .run();
    const d7 = createMockChatInputInteraction({
      commandName: 'daily',
      user,
      member,
      guild: h.guild,
    });
    await router.route(d7);
    // 100 + 7*10 + 150 = 320
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.xp).toBe(320);

    // Simulate streak=29 yesterday -> claiming today hits day 30 (+500 bonus)
    h.db
      .prepare(
        `UPDATE user_levels SET daily_streak = 29, last_daily_date = '2026-06-14', xp = 0 WHERE guild_id = 'guild-1' AND user_id = 'u1'`,
      )
      .run();
    const d30 = createMockChatInputInteraction({
      commandName: 'daily',
      user,
      member,
      guild: h.guild,
    });
    await router.route(d30);
    // 100 + 30*10 + 500 = 900
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.xp).toBe(900);

    // Gap > 1 day resets streak to 1
    h.setNow(new Date('2026-06-18T12:00:00Z'));
    const resetStreak = createMockChatInputInteraction({
      commandName: 'daily',
      user,
      member,
      guild: h.guild,
    });
    await router.route(resetStreak);
    expect(h.levelingRepo.getUserLevel('guild-1', 'u1')?.dailyStreak).toBe(1);
  });

  it('renders /rank and paginates /leaderboard via gp:lb: buttons', async () => {
    const h = setupHarness();
    const router = h.app.getRouter();

    for (let i = 1; i <= 15; i += 1) {
      h.levelingRepo.setUserXp('guild-1', `u-${i}`, i * 100, calculateLevelFromXp(i * 100));
    }

    const botUser = createMockUser({ id: 'bot-9', bot: true, username: 'HelperBot' });
    const rankBot = createMockChatInputInteraction({
      commandName: 'rank',
      options: { member: botUser },
      guild: h.guild,
    });
    await router.route(rankBot);
    expect(extractEmbedErrorCode(rankBot.replies[0])).toContain('VALIDATION_ERROR');

    const targetUser = createMockUser({ id: 'u-15', username: 'TopUser' });
    const rankValid = createMockChatInputInteraction({
      commandName: 'rank',
      options: { member: targetUser },
      guild: h.guild,
    });
    await router.route(rankValid);
    const rankJson = (
      rankValid.replies[0] as { embeds: Array<{ toJSON(): { fields?: Array<{ name: string; value: string }> } }> }
    ).embeds[0]!.toJSON();
    expect(rankJson.fields?.find((f) => f.name === 'Server Rank')?.value).toBe('#1 of 15');

    // /leaderboard page 1 -> click Next -> page 2
    const lb1 = createMockChatInputInteraction({
      commandName: 'leaderboard',
      options: { sort: 'xp', page: 1 },
      guild: h.guild,
    });
    await router.route(lb1);
    const lbReply = lb1.replies[0] as {
      embeds: Array<{ toJSON(): { footer?: { text?: string } } }>;
      components: Array<{ toJSON(): { components: Array<{ custom_id: string; disabled?: boolean }> } }>;
    };
    expect(lbReply.embeds[0]!.toJSON().footer?.text).toContain('Page 1 of 2');
    const row1 = lbReply.components[0]!.toJSON();
    expect(row1.components[0]!.disabled).toBe(true); // Previous disabled on page 1
    expect(row1.components[1]!.disabled).toBe(false);
    const nextCustomId = row1.components[1]!.custom_id;

    const btn = createMockButtonInteraction({
      customId: nextCustomId,
      guild: h.guild,
    });
    await router.route(btn);
    expect(btn.updates).toHaveLength(1);
    const page2Json = (
      btn.message.embeds?.[0] as { toJSON(): { footer?: { text?: string } } }
    ).toJSON();
    expect(page2Json.footer?.text).toContain('Page 2 of 2');
  });

  it('enforces permissions, hierarchy, and validation in /xpadmin and /xpconfig', async () => {
    const h = setupHarness();
    const router = h.app.getRouter();

    const regularUser = createMockUser({ id: 'reg-1', username: 'Regular' });
    const regularMember = createMockMember({
      id: 'reg-1',
      user: regularUser,
      permissions: 0n,
      highestPosition: 5,
    });
    const adminUser = createMockUser({ id: 'adm-1', username: 'Admin' });
    const adminMember = createMockMember({
      id: 'adm-1',
      user: adminUser,
      permissions: PermissionFlagsBits.ManageGuild,
      highestPosition: 20,
    });
    const targetUser = createMockUser({ id: 'tgt-1', username: 'Target' });
    const targetMember = createMockMember({ id: 'tgt-1', user: targetUser });
    h.guild.memberMap.set('tgt-1', targetMember);

    // Non-admin blocked
    const unauth = createMockChatInputInteraction({
      commandName: 'xpadmin',
      subcommand: 'grant',
      options: { member: targetUser, amount: 100 },
      user: regularUser,
      member: regularMember,
      guild: h.guild,
    });
    await router.route(unauth);
    expect(extractEmbedErrorCode(unauth.replies[0])).toContain('PERMISSION_DENIED');

    // Admin grant -> set -> reset
    await router.route(
      createMockChatInputInteraction({
        commandName: 'xpadmin',
        subcommand: 'grant',
        options: { member: targetUser, amount: 260 },
        user: adminUser,
        member: adminMember,
        guild: h.guild,
      }),
    );
    expect(h.levelingRepo.getUserLevel('guild-1', 'tgt-1')?.level).toBe(2);

    await router.route(
      createMockChatInputInteraction({
        commandName: 'xpadmin',
        subcommand: 'set',
        options: { member: targetUser, xp: 105 },
        user: adminUser,
        member: adminMember,
        guild: h.guild,
      }),
    );
    expect(h.levelingRepo.getUserLevel('guild-1', 'tgt-1')?.level).toBe(1);

    await router.route(
      createMockChatInputInteraction({
        commandName: 'xpadmin',
        subcommand: 'reset',
        options: { member: targetUser },
        user: adminUser,
        member: adminMember,
        guild: h.guild,
      }),
    );
    expect(h.levelingRepo.getUserLevel('guild-1', 'tgt-1')?.xp).toBe(0);

    // /xpconfig reward-add hierarchy rejection (above actor and above bot)
    const highRole = createMockRole({ id: 'role-high', name: 'Boss', position: 30 });
    const addHigh = createMockChatInputInteraction({
      commandName: 'xpconfig',
      subcommand: 'reward-add',
      options: { level: 5, role: highRole },
      user: adminUser,
      member: adminMember,
      guild: h.guild,
    });
    await router.route(addHigh);
    expect(extractEmbedErrorCode(addHigh.replies[0])).toContain('HIERARCHY_ERROR');

    // Valid reward-add + reward-remove + missing reward-remove
    await router.route(
      createMockChatInputInteraction({
        commandName: 'xpconfig',
        subcommand: 'reward-add',
        options: { level: 5, role: h.roleLvl1 },
        user: adminUser,
        member: adminMember,
        guild: h.guild,
      }),
    );
    expect(h.levelingRepo.listRewards('guild-1')).toHaveLength(1);

    await router.route(
      createMockChatInputInteraction({
        commandName: 'xpconfig',
        subcommand: 'reward-remove',
        options: { level: 5 },
        user: adminUser,
        member: adminMember,
        guild: h.guild,
      }),
    );
    expect(h.levelingRepo.listRewards('guild-1')).toHaveLength(0);

    const removeMissing = createMockChatInputInteraction({
      commandName: 'xpconfig',
      subcommand: 'reward-remove',
      options: { level: 99 },
      user: adminUser,
      member: adminMember,
      guild: h.guild,
    });
    await router.route(removeMissing);
    expect(extractEmbedErrorCode(removeMissing.replies[0])).toContain('REWARD_NOT_FOUND');

    // /xpconfig cooldown + announce-channel + ignore-channel
    await router.route(
      createMockChatInputInteraction({
        commandName: 'xpconfig',
        subcommand: 'cooldown',
        options: { seconds: 30 },
        user: adminUser,
        member: adminMember,
        guild: h.guild,
      }),
    );
    await router.route(
      createMockChatInputInteraction({
        commandName: 'xpconfig',
        subcommand: 'announce-channel',
        options: { channel: h.announceChannel },
        user: adminUser,
        member: adminMember,
        guild: h.guild,
      }),
    );
    await router.route(
      createMockChatInputInteraction({
        commandName: 'xpconfig',
        subcommand: 'ignore-channel',
        options: { channel: h.ignoredChannel, ignored: true },
        user: adminUser,
        member: adminMember,
        guild: h.guild,
      }),
    );

    const cfg = h.guildConfigRepo.ensure('guild-1');
    expect(cfg.xpCooldownSeconds).toBe(30);
    expect(cfg.xpAnnounceChannelId).toBe(h.announceChannel.id);
    expect(cfg.xpIgnoredChannels).toContain(h.ignoredChannel.id);
  });
});
