import { Events, PermissionFlagsBits } from 'discord.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createBotApp, type BotApp } from '../../src/app.js';
import { moderationModule } from '../../src/commands/moderation.js';
import { ModService } from '../../src/services/modService.js';
import { openDatabase, type AppDatabase } from '../../src/storage/database.js';
import { runMigrations } from '../../src/storage/migrations.js';
import { GuildConfigRepo } from '../../src/storage/repositories/guildConfigRepo.js';
import { ModerationRepo } from '../../src/storage/repositories/moderationRepo.js';
import { createLogger } from '../../src/utils/logger.js';
import {
  createMockChatInputInteraction,
  createMockClient,
  createMockGuild,
  createMockMember,
  createMockMessage,
  createMockRole,
  createMockTextChannel,
  createMockUser,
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

function setupModeration(initialNow = new Date('2026-08-01T12:00:00Z')) {
  let currentNow = initialNow;
  const db = openDatabase(':memory:');
  dbsToClose.push(db);
  runMigrations(db);
  const logger = createLogger({ level: 'error', sink: () => undefined });
  const guildConfigRepo = new GuildConfigRepo(db, 'UTC');
  const moderationRepo = new ModerationRepo(db, guildConfigRepo);
  const modService = new ModService(moderationRepo, guildConfigRepo, logger, {
    now: () => currentNow,
  });

  const generalChan = createMockTextChannel({ id: 'chan-1', name: 'general' });
  const exemptChan = createMockTextChannel({ id: 'chan-exempt', name: 'bot-spam' });
  const logChan = createMockTextChannel({ id: 'chan-logs', name: 'mod-logs' });

  const exemptRole = createMockRole({ id: 'role-vip', name: 'VIP', position: 4 });
  const modRole = createMockRole({ id: 'role-mod', name: 'Moderator', position: 20 });
  const userRole = createMockRole({ id: 'role-user', name: 'Member', position: 5 });
  const seniorRole = createMockRole({ id: 'role-sr', name: 'SeniorMod', position: 30 });

  const modUser = createMockUser({ id: 'mod-1', username: 'Mod' });
  const modMember = createMockMember({
    id: 'mod-1',
    user: modUser,
    permissions: [
      PermissionFlagsBits.ManageGuild,
      PermissionFlagsBits.ModerateMembers,
      PermissionFlagsBits.ManageMessages,
    ],
    rolesList: [modRole],
  });

  const targetUser = createMockUser({ id: 'u1', username: 'Troublemaker' });
  const targetMember = createMockMember({
    id: 'u1',
    user: targetUser,
    permissions: 0n,
    rolesList: [userRole],
  });

  const seniorUser = createMockUser({ id: 'sr-1', username: 'Senior' });
  const seniorMember = createMockMember({
    id: 'sr-1',
    user: seniorUser,
    permissions: PermissionFlagsBits.ModerateMembers,
    rolesList: [seniorRole],
  });

  const ownerUser = createMockUser({ id: 'owner-1', username: 'Owner' });
  const ownerMember = createMockMember({
    id: 'owner-1',
    user: ownerUser,
    permissions: PermissionFlagsBits.Administrator,
    highestPosition: 100,
  });

  const botUser = createMockUser({ id: 'bot-2', username: 'OtherBot', bot: true });
  const botTarget = createMockMember({
    id: 'bot-2',
    user: botUser,
    permissions: 0n,
    highestPosition: 1,
  });

  const guild = createMockGuild({
    id: 'guild-1',
    ownerId: 'owner-1',
    channels: [generalChan, exemptChan, logChan],
    roles: [exemptRole, modRole, userRole, seniorRole],
    members: [modMember, targetMember, seniorMember, ownerMember, botTarget],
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
      modules: [moderationModule],
    },
  );
  app.getContext().services.moderation = modService;
  appsToStop.push(app);

  return {
    app,
    db,
    guild,
    client,
    generalChan,
    exemptChan,
    logChan,
    exemptRole,
    modUser,
    modMember,
    targetUser,
    targetMember,
    seniorUser,
    seniorMember,
    ownerUser,
    ownerMember,
    botUser,
    botTarget,
    guildConfigRepo,
    moderationRepo,
    modService,
    setNow: (d: Date) => {
      currentNow = d;
    },
  };
}

function getErrorCode(reply: unknown): string | undefined {
  const opts = reply as {
    embeds?: Array<{ toJSON(): { footer?: { text?: string } } }>;
  };
  return opts.embeds?.[0]?.toJSON().footer?.text;
}

describe('F11 AutoMod Rules, Exemptions & Escalation', () => {
  it('enforces blocked words, invites, links, caps, mentions, spam burst, exemptions, and 24h auto-timeout', async () => {
    const h = setupModeration(new Date('2026-08-01T12:00:00Z'));
    const router = h.app.getRouter();
    const dispatcher = h.app.getEventDispatcher();

    h.guildConfigRepo.setLogChannel('guild-1', h.logChan.id);
    h.guildConfigRepo.updateGuildConfig('guild-1', {
      automodExemptRoles: [h.exemptRole.id],
      automodWarnThreshold: 3,
      automodTimeoutMinutes: 15,
    });

    // Configure via /automod commands
    await router.route(
      createMockChatInputInteraction({
        commandName: 'automod',
        subcommand: 'word-add',
        options: { word: 'badword' },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    await router.route(
      createMockChatInputInteraction({
        commandName: 'automod',
        subcommand: 'toggle',
        options: { rule: 'invites', enabled: true },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    await router.route(
      createMockChatInputInteraction({
        commandName: 'automod',
        subcommand: 'toggle',
        options: { rule: 'caps', enabled: true },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    await router.route(
      createMockChatInputInteraction({
        commandName: 'automod',
        subcommand: 'spam',
        options: { max_messages: 3, window_seconds: 10 },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    await router.route(
      createMockChatInputInteraction({
        commandName: 'automod',
        subcommand: 'exempt-channel',
        options: { channel: h.exemptChan, exempt: true },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );

    // 1. Blocked word on MessageCreate -> deleted, case logged (warn #1)
    const badMsg = createMockMessage({
      id: 'm1',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: 'This contains a BADWORD here',
      author: h.targetUser,
      member: h.targetMember,
      channel: h.generalChan,
      guild: h.guild,
    });
    await dispatcher.dispatch(Events.MessageCreate, badMsg);
    expect(badMsg.deleted).toBe(true);
    expect(h.moderationRepo.listModLog('guild-1')).toHaveLength(1);

    // 2. Invite link on MessageUpdate -> deleted even if delete() throws NotFound (warn #2)
    const editedInvite = createMockMessage({
      id: 'm2',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: 'Join discord.gg/abc123 now!',
      author: h.targetUser,
      member: h.targetMember,
      channel: h.generalChan,
      guild: h.guild,
    });
    editedInvite.delete = async () => {
      throw new Error('Unknown Message (NotFound)');
    };
    await dispatcher.dispatch(Events.MessageUpdate, editedInvite, editedInvite);
    expect(h.moderationRepo.listModLog('guild-1')).toHaveLength(2);

    // 3. Caps violation -> warn #3 -> triggers auto-timeout escalation!
    const capsMsg = createMockMessage({
      id: 'm3',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: 'THIS IS ALL CAPS SPAMMING IN CHAT',
      author: h.targetUser,
      member: h.targetMember,
      channel: h.generalChan,
      guild: h.guild,
    });
    await dispatcher.dispatch(Events.MessageCreate, capsMsg);
    expect(capsMsg.deleted).toBe(true);
    expect(h.targetMember.timeouts).toHaveLength(1);
    expect(h.targetMember.timeouts[0]!.durationMs).toBe(15 * 60_000);
    // 3 automod_warn + 1 timeout
    expect(h.moderationRepo.listModLog('guild-1')).toHaveLength(4);

    // 4. Exemptions: moderator, exempt channel, exempt role are NOT deleted
    const modMsg = createMockMessage({
      id: 'm4',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: 'badword discord.gg/test',
      author: h.modUser,
      member: h.modMember,
      channel: h.generalChan,
      guild: h.guild,
    });
    await dispatcher.dispatch(Events.MessageCreate, modMsg);
    expect(modMsg.deleted).toBe(false);

    const exemptChanMsg = createMockMessage({
      id: 'm5',
      channelId: h.exemptChan.id,
      guildId: 'guild-1',
      content: 'badword',
      author: h.targetUser,
      member: h.targetMember,
      channel: h.exemptChan,
      guild: h.guild,
    });
    await dispatcher.dispatch(Events.MessageCreate, exemptChanMsg);
    expect(exemptChanMsg.deleted).toBe(false);

    const vipMember = createMockMember({
      id: 'vip-1',
      user: createMockUser({ id: 'vip-1', username: 'VIP' }),
      rolesList: [h.exemptRole],
    });
    const vipMsg = createMockMessage({
      id: 'm6',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: 'badword',
      author: vipMember.user,
      member: vipMember,
      channel: h.generalChan,
      guild: h.guild,
    });
    await dispatcher.dispatch(Events.MessageCreate, vipMsg);
    expect(vipMsg.deleted).toBe(false);

    // 5. Spam burst sliding window with injectable clock
    const spamUser = createMockUser({ id: 'spammer-1', username: 'Spammer' });
    const spamMember = createMockMember({ id: 'spammer-1', user: spamUser });
    for (let i = 1; i <= 3; i += 1) {
      h.setNow(new Date(Date.parse('2026-08-01T12:05:00Z') + i * 1000));
      const msg = createMockMessage({
        id: `sp-${i}`,
        channelId: h.generalChan.id,
        guildId: 'guild-1',
        content: `hello ${i}`,
        author: spamUser,
        member: spamMember,
        channel: h.generalChan,
        guild: h.guild,
      });
      await dispatcher.dispatch(Events.MessageCreate, msg);
      expect(msg.deleted).toBe(i === 3);
    }

    // Status command works
    const statusRes = createMockChatInputInteraction({
      commandName: 'automod',
      subcommand: 'status',
      user: h.modUser,
      member: h.modMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(statusRes);
    expect((statusRes.replies[0] as { ephemeral?: boolean }).ephemeral).toBe(true);

    // /automod word-remove removes blocked word so future messages pass
    await router.route(
      createMockChatInputInteraction({
        commandName: 'automod',
        subcommand: 'word-remove',
        options: { word: 'badword' },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    const afterWordRemove = createMockMessage({
      id: 'm-word-removed',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: 'This contains badword after removal',
      author: h.targetUser,
      member: h.targetMember,
      channel: h.generalChan,
      guild: h.guild,
    });
    await dispatcher.dispatch(Events.MessageCreate, afterWordRemove);
    expect(afterWordRemove.deleted).toBe(false);

    // AutoMod links & mentions rules
    await router.route(
      createMockChatInputInteraction({
        commandName: 'automod',
        subcommand: 'toggle',
        options: { rule: 'links', enabled: true },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    await router.route(
      createMockChatInputInteraction({
        commandName: 'automod',
        subcommand: 'toggle',
        options: { rule: 'mentions', enabled: true },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );

    const linkMsg = createMockMessage({
      id: 'm-link',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: 'Visit https://example.com right now',
      author: h.targetUser,
      member: h.targetMember,
      channel: h.generalChan,
      guild: h.guild,
    });
    await dispatcher.dispatch(Events.MessageCreate, linkMsg);
    expect(linkMsg.deleted).toBe(true);

    const mentionMsg = createMockMessage({
      id: 'm-mentions',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: '<@1> <@2> <@3> <@4> <@5> <@6>',
      author: h.targetUser,
      member: h.targetMember,
      channel: h.generalChan,
      guild: h.guild,
    });
    await dispatcher.dispatch(Events.MessageCreate, mentionMsg);
    expect(mentionMsg.deleted).toBe(true);

    // spamWindows prunes stale entries once size > 1000
    h.setNow(new Date('2026-08-01T13:00:00Z'));
    for (let i = 0; i < 1005; i += 1) {
      const uid = `bulk-${i}`;
      const u = createMockUser({ id: uid, username: `Bulk${i}` });
      const m = createMockMember({ id: uid, user: u });
      const msg = createMockMessage({
        id: `bulk-msg-${i}`,
        channelId: h.generalChan.id,
        guildId: 'guild-1',
        content: 'hi',
        author: u,
        member: m,
        channel: h.generalChan,
        guild: h.guild,
      });
      await dispatcher.dispatch(Events.MessageCreate, msg);
    }
    const spamMap = (
      h.modService as unknown as {
        spamWindows: Map<string, { timestamps: number[]; windowMs: number }>;
      }
    ).spamWindows;
    expect(spamMap.size).toBeGreaterThan(1000);

    h.setNow(new Date('2026-08-01T13:05:00Z'));
    const postWindowUser = createMockUser({ id: 'fresh-1', username: 'Fresh' });
    const postWindowMember = createMockMember({ id: 'fresh-1', user: postWindowUser });
    await dispatcher.dispatch(
      Events.MessageCreate,
      createMockMessage({
        id: 'fresh-msg',
        channelId: h.generalChan.id,
        guildId: 'guild-1',
        content: 'fresh message',
        author: postWindowUser,
        member: postWindowMember,
        channel: h.generalChan,
        guild: h.guild,
      }),
    );
    expect(spamMap.size).toBe(1);
    expect(spamMap.has('guild-1:fresh-1')).toBe(true);
  });

  it('isolates per-guild spam windowMs during >1000-entry stale cleanup', async () => {
    const h = setupModeration(new Date('2026-08-01T14:00:00Z'));
    const guildAChan = h.generalChan;
    const guildA = h.guild;

    const guildBChan = createMockTextChannel({ id: 'chan-b', name: 'general-b' });
    const guildBOwner = createMockUser({ id: 'owner-b', username: 'OwnerB' });
    const guildBOwnerMember = createMockMember({
      id: 'owner-b',
      user: guildBOwner,
      permissions: PermissionFlagsBits.Administrator,
      highestPosition: 100,
    });
    const guildB = createMockGuild({
      id: 'guild-b',
      ownerId: 'owner-b',
      channels: [guildBChan],
      members: [guildBOwnerMember],
    });
    const client = createMockClient([guildA, guildB]);

    // Guild A uses a 60s window (limit 4); Guild B uses a 2s window (limit 4)
    h.guildConfigRepo.ensure(guildA.id);
    h.guildConfigRepo.updateGuildConfig(guildA.id, {
      automodEnabled: true,
      automodSpamEnabled: true,
      automodSpamLimit: 4,
      automodSpamWindowSeconds: 60,
    });
    h.guildConfigRepo.ensure(guildB.id);
    h.guildConfigRepo.updateGuildConfig(guildB.id, {
      automodEnabled: true,
      automodSpamEnabled: true,
      automodSpamLimit: 4,
      automodSpamWindowSeconds: 2,
    });

    // At t=0: userA sends 3 messages in Guild A (below limit 4)
    const userA = createMockUser({ id: 'user-a', username: 'UserA' });
    const memberA = createMockMember({ id: 'user-a', user: userA, permissions: 0n });
    for (let i = 0; i < 3; i += 1) {
      const m = createMockMessage({
        id: `ga-init-${i}`,
        channelId: guildAChan.id,
        guildId: guildA.id,
        content: `hello ${i}`,
        author: userA,
        member: memberA,
        channel: guildAChan,
        guild: guildA,
      });
      const res = await h.modService.handleMessageForAutomod(m, client);
      expect(res.triggered).toBe(false);
    }

    // Populate >1000 Guild B entries at t=0 so cleanup triggers on the next Guild B message
    for (let i = 0; i < 1005; i += 1) {
      const u = createMockUser({ id: `gb-user-${i}`, username: `GB${i}` });
      const mem = createMockMember({ id: `gb-user-${i}`, user: u, permissions: 0n });
      await h.modService.handleMessageForAutomod(
        createMockMessage({
          id: `gb-bulk-${i}`,
          channelId: guildBChan.id,
          guildId: guildB.id,
          content: 'bulk',
          author: u,
          member: mem,
          channel: guildBChan,
          guild: guildB,
        }),
        client,
      );
    }

    // Advance 10s (> Guild B's 2s window, well inside Guild A's 60s window)
    h.setNow(new Date('2026-08-01T14:00:10Z'));
    const triggerBUser = createMockUser({ id: 'gb-fresh', username: 'GBFresh' });
    const triggerBMember = createMockMember({ id: 'gb-fresh', user: triggerBUser, permissions: 0n });
    await h.modService.handleMessageForAutomod(
      createMockMessage({
        id: 'gb-fresh-msg',
        channelId: guildBChan.id,
        guildId: guildB.id,
        content: 'fresh b',
        author: triggerBUser,
        member: triggerBMember,
        channel: guildBChan,
        guild: guildB,
      }),
      client,
    );

    const spamMap = (
      h.modService as unknown as {
        spamWindows: Map<string, { timestamps: number[]; windowMs: number }>;
      }
    ).spamWindows;
    // Guild B stale entries (2s window) should be pruned, but Guild A user-a (60s window) MUST remain
    expect(spamMap.has(`${guildB.id}:gb-user-0`)).toBe(false);
    expect(spamMap.get(`${guildA.id}:${userA.id}`)).toEqual({
      timestamps: [
        new Date('2026-08-01T14:00:00Z').getTime(),
        new Date('2026-08-01T14:00:00Z').getTime(),
        new Date('2026-08-01T14:00:00Z').getTime(),
      ],
      windowMs: 60000,
    });

    // At t=11s, userA's 4th message in Guild A triggers spam burst
    h.setNow(new Date('2026-08-01T14:00:11Z'));
    const finalMsgA = createMockMessage({
      id: 'ga-final',
      channelId: guildAChan.id,
      guildId: guildA.id,
      content: 'hello 4',
      author: userA,
      member: memberA,
      channel: guildAChan,
      guild: guildA,
    });
    const finalRes = await h.modService.handleMessageForAutomod(finalMsgA, client);
    expect(finalRes.triggered).toBe(true);
    expect(finalRes.rule).toBe('spam');
    expect(finalMsgA.deleted).toBe(true);
  });
});

describe('F11 Active Moderation Commands (/warn, /warnings, /clearwarn, /timeout, /purge, /modlog)', () => {
  it('enforces hierarchy matrix, timeout bounds, warning clearing, DM error isolation, purge filtering, and modlog pagination', async () => {
    const h = setupModeration();
    const router = h.app.getRouter();

    // Hierarchy errors on /warn: self, bot, owner, senior role
    for (const badTarget of [h.modUser, h.botUser, h.ownerUser, h.seniorUser]) {
      const res = createMockChatInputInteraction({
        commandName: 'warn',
        options: { member: badTarget, reason: 'Rule check' },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      });
      await router.route(res);
      expect(res.replies).toHaveLength(1);
      expect(
        getErrorCode(res.replies[0])?.includes('HIERARCHY_ERROR') ||
          getErrorCode(res.replies[0])?.includes('VALIDATION_ERROR'),
      ).toBe(true);
    }

    // Valid /warn even when target DM throws Forbidden
    h.targetUser.send = async () => {
      throw new Error('Cannot send messages to this user (Forbidden)');
    };
    await router.route(
      createMockChatInputInteraction({
        commandName: 'warn',
        options: { member: h.targetUser, reason: 'Off-topic spam' },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.moderationRepo.listWarnings('guild-1', h.targetUser.id)).toHaveLength(1);

    // Target can inspect own /warnings without ModerateMembers, but cannot inspect others
    const selfWarns = createMockChatInputInteraction({
      commandName: 'warnings',
      options: {},
      user: h.targetUser,
      member: h.targetMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(selfWarns);
    expect(
      (selfWarns.replies[0] as { embeds: Array<{ toJSON(): { description?: string } }> })
        .embeds[0]!.toJSON().description,
    ).toContain('Off-topic spam');

    const otherWarns = createMockChatInputInteraction({
      commandName: 'warnings',
      options: { member: h.modUser },
      user: h.targetUser,
      member: h.targetMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(otherWarns);
    expect(getErrorCode(otherWarns.replies[0])).toContain('PERMISSION_DENIED');

    // Clear warning #1
    await router.route(
      createMockChatInputInteraction({
        commandName: 'clearwarn',
        options: { case_id: 1 },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.moderationRepo.listWarnings('guild-1', h.targetUser.id)).toHaveLength(0);

    // /clearwarn rejects missing or cross-guild warning case IDs
    const missingClear = createMockChatInputInteraction({
      commandName: 'clearwarn',
      options: { case_id: 999 },
      user: h.modUser,
      member: h.modMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(missingClear);
    expect(getErrorCode(missingClear.replies[0])).toContain('WARNING_NOT_FOUND');

    const otherGuildWarn = h.moderationRepo.createCase({
      guildId: 'guild-other',
      targetUserId: 'u-other',
      moderatorId: 'mod-other',
      action: 'warn',
      reason: 'Other guild warning',
      active: true,
      source: 'manual',
      createdAt: new Date().toISOString(),
    });
    const crossGuildClear = createMockChatInputInteraction({
      commandName: 'clearwarn',
      options: { case_id: otherGuildWarn.caseNumber },
      user: h.modUser,
      member: h.modMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(crossGuildClear);
    expect(getErrorCode(crossGuildClear.replies[0])).toContain('WARNING_NOT_FOUND');

    // /timeout rejects higher-role target
    const higherRoleTimeout = createMockChatInputInteraction({
      commandName: 'timeout',
      options: { member: h.seniorUser, duration: '10m', reason: 'Hierarchy test' },
      user: h.modUser,
      member: h.modMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(higherRoleTimeout);
    expect(getErrorCode(higherRoleTimeout.replies[0])).toContain('HIERARCHY_ERROR');

    // Timeout validation bounds (< 1m and > 28d rejected)
    const tooShort = createMockChatInputInteraction({
      commandName: 'timeout',
      options: { member: h.targetUser, duration: '30s', reason: 'Too short' },
      user: h.modUser,
      member: h.modMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(tooShort);
    expect(getErrorCode(tooShort.replies[0])).toContain('VALIDATION_ERROR');

    const tooLong = createMockChatInputInteraction({
      commandName: 'timeout',
      options: { member: h.targetUser, duration: '29d', reason: 'Too long' },
      user: h.modUser,
      member: h.modMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(tooLong);
    expect(getErrorCode(tooLong.replies[0])).toContain('VALIDATION_ERROR');

    // Valid timeout (10m)
    await router.route(
      createMockChatInputInteraction({
        commandName: 'timeout',
        options: { member: h.targetUser, duration: '10m', reason: 'Cool down' },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.targetMember.timeouts).toHaveLength(1);
    expect(h.targetMember.timeouts[0]!.durationMs).toBe(600_000);

    // Purge with member filter using messageStore + fetchMany
    const m1 = createMockMessage({
      id: 'p-1',
      author: h.targetUser,
      channelId: h.generalChan.id,
      channel: h.generalChan,
    });
    const m2 = createMockMessage({
      id: 'p-2',
      author: h.modUser,
      channelId: h.generalChan.id,
      channel: h.generalChan,
    });
    const m3 = createMockMessage({
      id: 'p-3',
      author: h.targetUser,
      channelId: h.generalChan.id,
      channel: h.generalChan,
    });
    h.generalChan.messageStore.set(m1.id, m1);
    h.generalChan.messageStore.set(m2.id, m2);
    h.generalChan.messageStore.set(m3.id, m3);

    await router.route(
      createMockChatInputInteraction({
        commandName: 'purge',
        options: { count: 10, member: h.targetUser },
        user: h.modUser,
        member: h.modMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.generalChan.messageStore.has('p-1')).toBe(false);
    expect(h.generalChan.messageStore.has('p-3')).toBe(false);
    expect(h.generalChan.messageStore.has('p-2')).toBe(true);

    // Modlog shows all cases
    const modlogRes = createMockChatInputInteraction({
      commandName: 'modlog',
      options: { page: 1 },
      user: h.modUser,
      member: h.modMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(modlogRes);
    const modlogFooter = (
      modlogRes.replies[0] as { embeds: Array<{ toJSON(): { footer?: { text?: string } } }> }
    ).embeds[0]!.toJSON().footer?.text ?? '';
    expect(modlogFooter).toContain('Total cases: 3');
  });
});
