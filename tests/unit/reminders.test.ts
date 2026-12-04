import { PermissionFlagsBits } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBotApp, type BotApp } from '../../src/app.js';
import { remindersModule } from '../../src/commands/reminders.js';
import { ReminderService } from '../../src/services/reminderService.js';
import { openDatabase, type AppDatabase } from '../../src/storage/database.js';
import { runMigrations } from '../../src/storage/migrations.js';
import { GuildConfigRepo } from '../../src/storage/repositories/guildConfigRepo.js';
import {
  AnnouncementRepo,
  ReminderRepo,
} from '../../src/storage/repositories/reminderRepo.js';
import { createLogger } from '../../src/utils/logger.js';
import { computeNextOccurrence } from '../../src/utils/time.js';
import {
  createMockChatInputInteraction,
  createMockClient,
  createMockGuild,
  createMockMember,
  createMockPermissions,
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

function setupReminders(initialNow = new Date('2026-01-31T14:00:00Z')) {
  let currentNow = initialNow;
  const db = openDatabase(':memory:');
  dbsToClose.push(db);
  runMigrations(db);
  const logger = createLogger({ level: 'error', sink: () => undefined });
  const guildConfigRepo = new GuildConfigRepo(db, 'UTC');
  const reminderRepo = new ReminderRepo(db, guildConfigRepo);
  const announcementRepo = new AnnouncementRepo(db, guildConfigRepo);
  const service = new ReminderService(
    reminderRepo,
    announcementRepo,
    guildConfigRepo,
    'UTC',
    logger,
    { now: () => currentNow },
  );

  const channel = createMockTextChannel({ id: 'chan-ann', name: 'announcements' });
  const guild = createMockGuild({
    id: 'guild-1',
    ownerId: 'owner-1',
    channels: [channel],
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
      modules: [remindersModule],
    },
  );
  app.getContext().services.reminder = service;
  appsToStop.push(app);

  return {
    app,
    db,
    guild,
    client,
    channel,
    guildConfigRepo,
    reminderRepo,
    announcementRepo,
    service,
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

describe('Time DST & Monthly Clamping', () => {
  it('handles monthly day clamping (Jan 31 -> Feb 28) and DST spring-forward gap without throwing', () => {
    const jan31 = new Date('2026-01-31T10:00:00Z');
    const feb = computeNextOccurrence(jan31, 'monthly', 'UTC');
    expect(feb.toISOString()).toBe('2026-02-28T10:00:00.000Z');

    // 2026-03-08 02:30 in America/New_York does not exist (spring forward 02:00 -> 03:00)
    const mar7Est = new Date('2026-03-07T07:30:00Z'); // 2026-03-07 02:30 EST
    const mar8Next = computeNextOccurrence(mar7Est, 'daily', 'America/New_York');
    expect(mar8Next.getTime()).toBeGreaterThan(mar7Est.getTime());
    expect(mar8Next.toISOString()).toBe('2026-03-08T07:00:00.000Z'); // 03:00 EDT
  });
});

describe('Reminders & Announcements (F6)', () => {
  it('supports /remind set in DM and Guild, enforces bounds, 25-cap, and privacy isolation', async () => {
    const h = setupReminders(new Date('2026-06-01T10:00:00Z'));
    const router = h.app.getRouter();

    const alice = createMockUser({ id: 'alice', username: 'Alice' });
    const bob = createMockUser({ id: 'bob', username: 'Bob' });
    h.client.userMap.set('alice', alice);
    h.client.userMap.set('bob', bob);

    // DM channel target rejected
    const dmChanErr = createMockChatInputInteraction({
      commandName: 'remind',
      subcommand: 'set',
      options: { when: '10m', message: 'Ping', target: 'channel' },
      user: alice,
      guild: null,
      guildId: null,
      member: null,
    });
    await router.route(dmChanErr);
    expect(getErrorCode(dmChanErr.replies[0])).toContain('GUILD_ONLY');

    // Too short (< 10s) and too far (> 365d) rejected
    const tooShort = createMockChatInputInteraction({
      commandName: 'remind',
      subcommand: 'set',
      options: { when: '5s', message: 'Too fast' },
      user: alice,
      guild: null,
      guildId: null,
      member: null,
    });
    await router.route(tooShort);
    expect(getErrorCode(tooShort.replies[0])).toContain('VALIDATION_ERROR');

    const tooFar = createMockChatInputInteraction({
      commandName: 'remind',
      subcommand: 'set',
      options: { when: '400d', message: 'Too far' },
      user: alice,
      guild: null,
      guildId: null,
      member: null,
    });
    await router.route(tooFar);
    expect(getErrorCode(tooFar.replies[0])).toContain('VALIDATION_ERROR');

    // DM reminder succeeds
    await router.route(
      createMockChatInputInteraction({
        commandName: 'remind',
        subcommand: 'set',
        options: { when: '15m', message: 'Check oven', repeat: 'daily' },
        user: alice,
        guild: null,
        guildId: null,
        member: null,
      }),
    );
    const aliceList = h.reminderRepo.listActiveByUser('alice');
    expect(aliceList).toHaveLength(1);
    const dmRemId = aliceList[0]!.id;

    // Bob cannot cancel Alice's DM reminder (privacy-preserving NOT_FOUND)
    const bobCancelAlice = createMockChatInputInteraction({
      commandName: 'remind',
      subcommand: 'cancel',
      options: { reminder_id: dmRemId },
      user: bob,
      member: createMockMember({
        id: 'bob',
        user: bob,
        permissions: PermissionFlagsBits.ManageGuild,
      }),
      guild: h.guild,
    });
    await router.route(bobCancelAlice);
    expect(getErrorCode(bobCancelAlice.replies[0])).toContain('REMINDER_NOT_FOUND');

    // Enforce 25 active reminder cap for Bob
    for (let i = 0; i < 25; i += 1) {
      await router.route(
        createMockChatInputInteraction({
          commandName: 'remind',
          subcommand: 'set',
          options: { when: '1h', message: `Rem ${i}`, target: 'channel' },
          user: bob,
          guild: h.guild,
          channel: h.channel,
        }),
      );
    }
    const overCap = createMockChatInputInteraction({
      commandName: 'remind',
      subcommand: 'set',
      options: { when: '1h', message: 'Rem 26', target: 'channel' },
      user: bob,
      guild: h.guild,
      channel: h.channel,
    });
    await router.route(overCap);
    expect(getErrorCode(overCap.replies[0])).toContain('REMINDER_LIMIT_REACHED');

    // Admin with ManageGuild can cancel Bob's guild channel reminder
    const bobRemId = h.reminderRepo.listActiveByUser('bob')[0]!.id;
    const admin = createMockUser({ id: 'adm', username: 'Admin' });
    await router.route(
      createMockChatInputInteraction({
        commandName: 'remind',
        subcommand: 'cancel',
        options: { reminder_id: bobRemId },
        user: admin,
        member: createMockMember({
          id: 'adm',
          user: admin,
          permissions: PermissionFlagsBits.ManageGuild,
        }),
        guild: h.guild,
      }),
    );
    expect(h.reminderRepo.getReminderById(bobRemId)?.status).toBe('cancelled');
  });

  it('delivers reminders & announcements via Scheduler.runOnce, reschedules repeats, and isolates Forbidden/NotFound', async () => {
    const h = setupReminders(new Date('2026-03-07T07:30:00Z')); // 02:30 EST
    const router = h.app.getRouter();
    h.guildConfigRepo.setTimezone('guild-1', 'America/New_York');

    const alice = createMockUser({ id: 'alice', username: 'Alice' });
    const blockedUser = createMockUser({
      id: 'blocked',
      username: 'Blocked',
      send: vi.fn(async () => {
        throw Object.assign(new Error('Cannot send messages to this user'), {
          status: 403,
          code: 50007,
        });
      }),
    });
    h.client.userMap.set('alice', alice);
    h.client.userMap.set('blocked', blockedUser);

    const admin = createMockUser({ id: 'adm', username: 'Admin' });
    const adminMember = createMockMember({
      id: 'adm',
      user: admin,
      permissions: PermissionFlagsBits.ManageGuild,
    });

    // Reminder 1: repeating daily across DST spring-forward gap (02:30 EST -> 03:00 EDT next day)
    await router.route(
      createMockChatInputInteraction({
        commandName: 'remind',
        subcommand: 'set',
        options: { when: '1m', message: 'Daily DST', repeat: 'daily' },
        user: alice,
        guild: h.guild,
        channel: h.channel,
      }),
    );

    // Reminder 2: user has DMs closed -> should mark failed and stop
    await router.route(
      createMockChatInputInteraction({
        commandName: 'remind',
        subcommand: 'set',
        options: { when: '1m', message: 'Closed DM', repeat: 'daily' },
        user: blockedUser,
        guild: h.guild,
        channel: h.channel,
      }),
    );

    // Announcement without EmbedLinks permission rejected
    const noEmbedChan = createMockTextChannel({
      id: 'chan-no-embed',
      channelPermissions: new Map([
        ['bot-1', createMockPermissions([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])],
      ]),
    });
    const noPermsAnn = createMockChatInputInteraction({
      commandName: 'announce',
      subcommand: 'schedule',
      options: {
        channel: noEmbedChan,
        when: '5m',
        message: 'News',
      },
      user: admin,
      member: adminMember,
      guild: h.guild,
    });
    await router.route(noPermsAnn);
    expect(getErrorCode(noPermsAnn.replies[0])).toContain('PERMISSION_DENIED');

    // Valid weekly announcement
    await router.route(
      createMockChatInputInteraction({
        commandName: 'announce',
        subcommand: 'schedule',
        options: {
          channel: h.channel,
          when: '5m',
          title: 'Weekly Update',
          message: 'Community sync starts soon!',
          repeat: 'weekly',
        },
        user: admin,
        member: adminMember,
        guild: h.guild,
      }),
    );

    // Run scheduler after 6m
    const tick = await h.app
      .getScheduler()
      .runOnce(new Date('2026-03-07T07:36:00Z'));

    expect(tick.reminders_sent).toBe(1);
    expect(tick.announcements_sent).toBe(1);
    expect(tick.errors).toHaveLength(0);

    expect(alice.sentMessages).toHaveLength(1);
    expect(h.channel.sentMessages).toHaveLength(1);

    const blockedRow = h.db
      .prepare("SELECT status, failure_reason FROM reminders WHERE user_id = 'blocked'")
      .get() as { status: string; failure_reason: string | null };
    expect(blockedRow.status).toBe('failed');
    expect(blockedRow.failure_reason).toContain('Forbidden');

    const aliceRow = h.db
      .prepare("SELECT status, remind_at FROM reminders WHERE user_id = 'alice'")
      .get() as { status: string; remind_at: number };
    expect(aliceRow.status).toBe('pending');
    expect(aliceRow.remind_at).toBeGreaterThan(Date.parse('2026-03-08T06:00:00Z'));

    const annRow = h.db
      .prepare('SELECT status, publish_at FROM announcements')
      .get() as { status: string; publish_at: number };
    expect(annRow.status).toBe('scheduled');
    expect(annRow.publish_at).toBeGreaterThan(Date.parse('2026-03-14T00:00:00Z'));
  });
});
