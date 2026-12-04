import { PermissionFlagsBits } from 'discord.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createBotApp, type BotApp } from '../../src/app.js';
import { eventsModule, pollsModule } from '../../src/commands/polls.js';
import { EventService } from '../../src/services/eventService.js';
import { parsePollOptions, PollService } from '../../src/services/pollService.js';
import { openDatabase, type AppDatabase } from '../../src/storage/database.js';
import { runMigrations } from '../../src/storage/migrations.js';
import { EventRepo } from '../../src/storage/repositories/eventRepo.js';
import { GuildConfigRepo } from '../../src/storage/repositories/guildConfigRepo.js';
import { PollRepo } from '../../src/storage/repositories/pollRepo.js';
import { createLogger } from '../../src/utils/logger.js';
import {
  createMockButtonInteraction,
  createMockChatInputInteraction,
  createMockClient,
  createMockGuild,
  createMockMember,
  createMockSelectInteraction,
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

function setupPollsEvents(initialNow = new Date('2026-07-01T12:00:00Z')) {
  let currentNow = initialNow;
  const db = openDatabase(':memory:');
  dbsToClose.push(db);
  runMigrations(db);
  const logger = createLogger({ level: 'error', sink: () => undefined });
  const guildConfigRepo = new GuildConfigRepo(db, 'UTC');
  const pollRepo = new PollRepo(db, guildConfigRepo);
  const eventRepo = new EventRepo(db, guildConfigRepo);
  const pollService = new PollService(pollRepo, guildConfigRepo, logger, {
    now: () => currentNow,
  });
  const eventService = new EventService(eventRepo, guildConfigRepo, logger, {
    now: () => currentNow,
  });

  const channel = createMockTextChannel({ id: 'chan-1', name: 'community' });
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
      modules: [pollsModule, eventsModule],
    },
  );
  app.getContext().services.poll = pollService;
  app.getContext().services.event = eventService;
  appsToStop.push(app);

  return {
    app,
    db,
    guild,
    client,
    channel,
    guildConfigRepo,
    pollRepo,
    eventRepo,
    pollService,
    eventService,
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

describe('Polls Feature (F5)', () => {
  it('validates poll options and duration bounds', () => {
    expect(() => parsePollOptions('OnlyOne')).toThrow();
    expect(() => parsePollOptions('A | a')).toThrow();
    expect(() => parsePollOptions('A | | B')).toThrow();
    expect(() => parsePollOptions(Array.from({ length: 11 }, (_, i) => `Opt ${i}`).join('|'))).toThrow();
    expect(() => parsePollOptions(`${'x'.repeat(81)} | B`)).toThrow();
    expect(parsePollOptions('Alpha | Beta | Gamma')).toEqual(['Alpha', 'Beta', 'Gamma']);
  });

  it('creates button polls (2-5 opts) and select polls (6-10 opts), handles single/multi/anonymous voting and closing', async () => {
    const h = setupPollsEvents();
    const router = h.app.getRouter();

    const creator = createMockUser({ id: 'creator-1', username: 'Creator' });
    const creatorMember = createMockMember({
      id: 'creator-1',
      user: creator,
      permissions: 0n,
    });
    const voter = createMockUser({ id: 'voter-1', username: 'Voter' });
    const voterMember = createMockMember({
      id: 'voter-1',
      user: voter,
      permissions: 0n,
    });

    // Reject invalid duration > 30d
    const badDuration = createMockChatInputInteraction({
      commandName: 'poll',
      subcommand: 'create',
      options: { question: 'Q?', options: 'Yes | No', duration: '31d' },
      user: creator,
      member: creatorMember,
      guild: h.guild,
      channel: h.channel,
    });
    await router.route(badDuration);
    expect(getErrorCode(badDuration.replies[0])).toContain('VALIDATION_ERROR');

    // Create 3-option single-select public poll
    await router.route(
      createMockChatInputInteraction({
        commandName: 'poll',
        subcommand: 'create',
        options: {
          question: 'Best language?',
          options: 'TypeScript | Rust | Go',
          duration: '2h',
          multi_select: false,
          anonymous: false,
        },
        user: creator,
        member: creatorMember,
        guild: h.guild,
        channel: h.channel,
      }),
    );

    expect(h.channel.sentMessages).toHaveLength(1);
    const pollMsg = h.channel.sentMessages[0]!;
    const footerText = (
      pollMsg.embeds?.[0] as { toJSON(): { footer?: { text?: string } } }
    ).toJSON().footer?.text ?? '';
    const pollId = /Poll ID:\s*(\S+)/.exec(footerText)?.[1]!;
    expect(pollId).toBeTruthy();

    // Vote option 0 then switch to option 1
    await router.route(
      createMockButtonInteraction({
        customId: `gp:poll:vote:${pollId}:0`,
        user: voter,
        member: voterMember,
        guild: h.guild,
        channel: h.channel,
        message: pollMsg,
      }),
    );
    expect(h.pollRepo.getVoteSummary(pollId, 3).counts).toEqual([1, 0, 0]);

    await router.route(
      createMockButtonInteraction({
        customId: `gp:poll:vote:${pollId}:1`,
        user: voter,
        member: voterMember,
        guild: h.guild,
        channel: h.channel,
        message: pollMsg,
      }),
    );
    expect(h.pollRepo.getVoteSummary(pollId, 3).counts).toEqual([0, 1, 0]);

    // Unauthorized close fails
    const unauthClose = createMockButtonInteraction({
      customId: `gp:poll:close:${pollId}`,
      user: voter,
      member: voterMember,
      guild: h.guild,
      channel: h.channel,
      message: pollMsg,
    });
    await router.route(unauthClose);
    expect(getErrorCode(unauthClose.replies[0])).toContain('PERMISSION_DENIED');

    // Creator closes poll -> components disabled, subsequent vote rejected
    const creatorClose = createMockButtonInteraction({
      customId: `gp:poll:close:${pollId}`,
      user: creator,
      member: creatorMember,
      guild: h.guild,
      channel: h.channel,
      message: pollMsg,
    });
    await router.route(creatorClose);
    expect(h.pollRepo.getById(pollId)?.closed).toBe(true);
    const closedRows = (pollMsg.components ?? []).map((c) =>
      (c as { toJSON(): { components: Array<{ disabled?: boolean }> } }).toJSON(),
    );
    expect(closedRows.every((r) => r.components.every((btn) => btn.disabled))).toBe(true);

    const lateVote = createMockButtonInteraction({
      customId: `gp:poll:vote:${pollId}:2`,
      user: voter,
      member: voterMember,
      guild: h.guild,
      channel: h.channel,
      message: pollMsg,
    });
    await router.route(lateVote);
    expect(getErrorCode(lateVote.replies[0])).toContain('POLL_CLOSED');

    // Create 6-option multi-select anonymous poll -> uses StringSelect
    await router.route(
      createMockChatInputInteraction({
        commandName: 'poll',
        subcommand: 'create',
        options: {
          question: 'Pick snacks',
          options: 'A | B | C | D | E | F',
          multi_select: true,
          anonymous: true,
        },
        user: creator,
        member: creatorMember,
        guild: h.guild,
        channel: h.channel,
      }),
    );
    const selectMsg = h.channel.sentMessages[1]!;
    const selectFooter = (
      selectMsg.embeds?.[0] as { toJSON(): { footer?: { text?: string } } }
    ).toJSON().footer?.text ?? '';
    const selectPollId = /Poll ID:\s*(\S+)/.exec(selectFooter)?.[1]!;

    await router.route(
      createMockSelectInteraction({
        customId: `gp:poll:sel:${selectPollId}`,
        values: ['0', '3'],
        user: voter,
        member: voterMember,
        guild: h.guild,
        channel: h.channel,
        message: selectMsg,
      }),
    );
    expect(h.pollRepo.getVoteSummary(selectPollId, 6).counts).toEqual([1, 0, 0, 1, 0, 0]);
    const selectDesc = (
      selectMsg.embeds?.[0] as { toJSON(): { description?: string } }
    ).toJSON().description ?? '';
    expect(selectDesc).not.toContain('<@voter-1>');
  });

  it('auto-closes expired polls in Scheduler.runOnce and survives deleted messages', async () => {
    const h = setupPollsEvents(new Date('2026-07-01T12:00:00Z'));
    const router = h.app.getRouter();
    const creator = createMockUser({ id: 'c1', username: 'C1' });

    // Poll 1: message exists
    await router.route(
      createMockChatInputInteraction({
        commandName: 'poll',
        subcommand: 'create',
        options: { question: 'Expire 1', options: 'Yes | No', duration: '10m' },
        user: creator,
        guild: h.guild,
        channel: h.channel,
      }),
    );

    // Poll 2: message deleted from channel store
    await router.route(
      createMockChatInputInteraction({
        commandName: 'poll',
        subcommand: 'create',
        options: { question: 'Expire 2', options: 'Yes | No', duration: '10m' },
        user: creator,
        guild: h.guild,
        channel: h.channel,
      }),
    );
    h.channel.messageStore.delete(h.channel.sentMessages[1]!.id);

    const tick = await h.app
      .getScheduler()
      .runOnce(new Date('2026-07-01T12:15:00Z'));

    expect(tick.polls_closed).toBe(2);
    expect(tick.errors).toHaveLength(0);
    expect(h.channel.sentMessages[0]!.edits).toHaveLength(1);
  });

  it('rejects late votes on expired polls without skipping Scheduler message edit or manual close', async () => {
    const h = setupPollsEvents(new Date('2026-07-01T12:00:00Z'));
    const router = h.app.getRouter();
    const creator = createMockUser({ id: 'creator-1', username: 'Creator' });
    const creatorMember = createMockMember({
      id: 'creator-1',
      user: creator,
      permissions: 0n,
    });
    const voter = createMockUser({ id: 'voter-1', username: 'Voter' });
    const voterMember = createMockMember({
      id: 'voter-1',
      user: voter,
      permissions: 0n,
    });

    // Poll A: 10m duration, late vote before Scheduler.runOnce
    await router.route(
      createMockChatInputInteraction({
        commandName: 'poll',
        subcommand: 'create',
        options: { question: 'Late vote test', options: 'Yes | No', duration: '10m' },
        user: creator,
        member: creatorMember,
        guild: h.guild,
        channel: h.channel,
      }),
    );
    const pollMsgA = h.channel.sentMessages[0]!;
    const footerA = (
      pollMsgA.embeds?.[0] as { toJSON(): { footer?: { text?: string } } }
    ).toJSON().footer?.text ?? '';
    const pollIdA = /Poll ID:\s*(\S+)/.exec(footerA)?.[1]!;

    // Poll B: 10m duration, 6 options (select menu), manually closed after expiry before Scheduler.runOnce
    await router.route(
      createMockChatInputInteraction({
        commandName: 'poll',
        subcommand: 'create',
        options: {
          question: 'Manual close after expiry',
          options: '1 | 2 | 3 | 4 | 5 | 6',
          duration: '10m',
        },
        user: creator,
        member: creatorMember,
        guild: h.guild,
        channel: h.channel,
      }),
    );
    const pollMsgB = h.channel.sentMessages[1]!;
    const footerB = (
      pollMsgB.embeds?.[0] as { toJSON(): { footer?: { text?: string } } }
    ).toJSON().footer?.text ?? '';
    const pollIdB = /Poll ID:\s*(\S+)/.exec(footerB)?.[1]!;

    // Advance clock by 11m (past 10m expiry) before Scheduler.runOnce runs
    const futureNow = new Date('2026-07-01T12:11:00Z');
    h.setNow(futureNow);

    // Late vote on Poll A -> ephemeral POLL_CLOSED error
    const lateButtonVote = createMockButtonInteraction({
      customId: `gp:poll:vote:${pollIdA}:0`,
      user: voter,
      member: voterMember,
      guild: h.guild,
      channel: h.channel,
      message: pollMsgA,
    });
    await router.route(lateButtonVote);
    expect(lateButtonVote.replies).toHaveLength(1);
    expect((lateButtonVote.replies[0] as { ephemeral?: boolean }).ephemeral).toBe(true);
    expect(getErrorCode(lateButtonVote.replies[0])).toContain('POLL_CLOSED');

    // Late select vote on Poll B -> ephemeral POLL_CLOSED error
    const lateSelectVote = createMockSelectInteraction({
      customId: `gp:poll:sel:${pollIdB}`,
      values: ['0'],
      user: voter,
      member: voterMember,
      guild: h.guild,
      channel: h.channel,
      message: pollMsgB,
    });
    await router.route(lateSelectVote);
    expect(lateSelectVote.replies).toHaveLength(1);
    expect((lateSelectVote.replies[0] as { ephemeral?: boolean }).ephemeral).toBe(true);
    expect(getErrorCode(lateSelectVote.replies[0])).toContain('POLL_CLOSED');

    // Creator can still manually close expired-but-unclosed Poll B and update its message
    await router.route(
      createMockChatInputInteraction({
        commandName: 'poll',
        subcommand: 'close',
        options: { poll_id: pollIdB },
        user: creator,
        member: creatorMember,
        guild: h.guild,
        channel: h.channel,
      }),
    );
    expect(h.pollRepo.getById(pollIdB)?.closed).toBe(true);
    expect(pollMsgB.edits).toHaveLength(1);
    const closedBTitle = (
      pollMsgB.embeds?.[0] as { toJSON(): { title?: string } }
    ).toJSON().title;
    expect(closedBTitle).toMatch(/^\[CLOSED\] /);
    const closedBRows = (pollMsgB.components ?? []).map((c) =>
      (c as { toJSON(): { components: Array<{ disabled?: boolean }> } }).toJSON(),
    );
    expect(closedBRows.every((r) => r.components.every((comp) => comp.disabled))).toBe(true);

    // Scheduler.runOnce closes Poll A and edits Poll A's message to [CLOSED] with disabled components
    const tick = await h.app.getScheduler().runOnce(futureNow);
    expect(tick.polls_closed).toBe(1);
    expect(tick.errors).toHaveLength(0);
    expect(pollMsgA.edits).toHaveLength(1);
    const closedATitle = (
      pollMsgA.embeds?.[0] as { toJSON(): { title?: string } }
    ).toJSON().title;
    expect(closedATitle).toMatch(/^\[CLOSED\] /);
    const closedARows = (pollMsgA.components ?? []).map((c) =>
      (c as { toJSON(): { components: Array<{ disabled?: boolean }> } }).toJSON(),
    );
    expect(closedARows.every((r) => r.components.every((btn) => btn.disabled))).toBe(true);
  });
});

describe('Events & RSVPs Feature (F5)', () => {
  it('enforces validation, capacity cap, RSVP toggling, cancel permissions, and idempotent reminders', async () => {
    const h = setupPollsEvents(new Date('2026-07-01T12:00:00Z'));
    const router = h.app.getRouter();

    const host = createMockUser({ id: 'host-1', username: 'Host' });
    const hostMember = createMockMember({ id: 'host-1', user: host, permissions: 0n });
    const u1 = createMockUser({ id: 'u1', username: 'U1' });
    const u2 = createMockUser({ id: 'u2', username: 'U2' });
    const u3 = createMockUser({ id: 'u3', username: 'U3' });

    // Reject past event
    const pastEvt = createMockChatInputInteraction({
      commandName: 'event',
      subcommand: 'create',
      options: { title: 'Past', when: '2026-06-01 12:00' },
      user: host,
      member: hostMember,
      guild: h.guild,
      channel: h.channel,
    });
    await router.route(pastEvt);
    expect(getErrorCode(pastEvt.replies[0])).toContain('VALIDATION_ERROR');

    // Reject remind_before >= startsAt - now
    const badRemind = createMockChatInputInteraction({
      commandName: 'event',
      subcommand: 'create',
      options: { title: 'Too Soon', when: '30m', remind_before: '1h' },
      user: host,
      member: hostMember,
      guild: h.guild,
      channel: h.channel,
    });
    await router.route(badRemind);
    expect(getErrorCode(badRemind.replies[0])).toContain('VALIDATION_ERROR');

    // Create event in 1h, max_attendees = 2, remind_before = 15m
    await router.route(
      createMockChatInputInteraction({
        commandName: 'event',
        subcommand: 'create',
        options: {
          title: 'Game Night',
          when: '1h',
          max_attendees: 2,
          remind_before: '15m',
        },
        user: host,
        member: hostMember,
        guild: h.guild,
        channel: h.channel,
      }),
    );

    const evtMsg = h.channel.sentMessages[0]!;
    const footer = (
      evtMsg.embeds?.[0] as { toJSON(): { footer?: { text?: string } } }
    ).toJSON().footer?.text ?? '';
    const eventId = /Event ID:\s*(\S+)/.exec(footer)?.[1]!;

    // u1 & u2 RSVP Going; u3 rejected (capacity full)
    await router.route(
      createMockButtonInteraction({
        customId: `gp:evt:rsvp:${eventId}:going`,
        user: u1,
        guild: h.guild,
        channel: h.channel,
        message: evtMsg,
      }),
    );
    await router.route(
      createMockButtonInteraction({
        customId: `gp:evt:rsvp:${eventId}:going`,
        user: u2,
        guild: h.guild,
        channel: h.channel,
        message: evtMsg,
      }),
    );
    const fullAttempt = createMockButtonInteraction({
      customId: `gp:evt:rsvp:${eventId}:going`,
      user: u3,
      guild: h.guild,
      channel: h.channel,
      message: evtMsg,
    });
    await router.route(fullAttempt);
    expect(getErrorCode(fullAttempt.replies[0])).toContain('CAPACITY_FULL');

    // u2 switches to Maybe -> frees slot -> u3 Going succeeds
    await router.route(
      createMockButtonInteraction({
        customId: `gp:evt:rsvp:${eventId}:maybe`,
        user: u2,
        guild: h.guild,
        channel: h.channel,
        message: evtMsg,
      }),
    );
    await router.route(
      createMockButtonInteraction({
        customId: `gp:evt:rsvp:${eventId}:going`,
        user: u3,
        guild: h.guild,
        channel: h.channel,
        message: evtMsg,
      }),
    );
    expect(h.eventRepo.countByStatus(eventId)).toEqual({
      going: 2,
      maybe: 1,
      declined: 0,
    });

    // Clicking same status toggles off u1
    await router.route(
      createMockButtonInteraction({
        customId: `gp:evt:rsvp:${eventId}:going`,
        user: u1,
        guild: h.guild,
        channel: h.channel,
        message: evtMsg,
      }),
    );
    expect(h.eventRepo.getRsvp(eventId, 'u1')).toBeUndefined();

    // Scheduler reminder at +46m mentions u2 (maybe) & u3 (going), idempotent on 2nd tick
    const sentBefore = h.channel.sentMessages.length;
    const tick1 = await h.app
      .getScheduler()
      .runOnce(new Date('2026-07-01T12:46:00Z'));
    expect(tick1.events_reminded).toBe(1);
    expect(h.channel.sentMessages).toHaveLength(sentBefore + 1);
    const reminderContent = h.channel.sentMessages[sentBefore]!.content;
    expect(reminderContent).toContain('<@u2>');
    expect(reminderContent).toContain('<@u3>');
    expect(reminderContent).not.toContain('<@u1>');

    const tick2 = await h.app
      .getScheduler()
      .runOnce(new Date('2026-07-01T12:47:00Z'));
    expect(tick2.events_reminded).toBe(0);

    // Non-creator without ManageGuild cannot cancel; ManageGuild admin can cancel
    const unauthCancel = createMockButtonInteraction({
      customId: `gp:evt:cancel:${eventId}`,
      user: u1,
      member: createMockMember({ id: 'u1', user: u1, permissions: 0n }),
      guild: h.guild,
      channel: h.channel,
      message: evtMsg,
    });
    await router.route(unauthCancel);
    expect(getErrorCode(unauthCancel.replies[0])).toContain('PERMISSION_DENIED');

    const admin = createMockUser({ id: 'adm-1', username: 'Admin' });
    await router.route(
      createMockChatInputInteraction({
        commandName: 'event',
        subcommand: 'cancel',
        options: { event_id: eventId },
        user: admin,
        member: createMockMember({
          id: 'adm-1',
          user: admin,
          permissions: PermissionFlagsBits.ManageGuild,
        }),
        guild: h.guild,
        channel: h.channel,
      }),
    );
    expect(h.eventRepo.getById(eventId)?.cancelled).toBe(true);
  });

  it('truncates large RSVP lists within Discord 1024-char embed field limit', () => {
    const h = setupPollsEvents(new Date('2026-07-01T12:00:00Z'));
    const created = h.eventService.createEvent({
      guildId: 'guild-1',
      channelId: 'chan-1',
      creatorId: 'host-1',
      title: 'Mega Meetup',
      when: '2h',
    });

    for (let i = 1; i <= 60; i += 1) {
      const uid = `1000000000000000${String(i).padStart(2, '0')}`;
      h.eventRepo.toggleOrSetRsvp(created.event.id, uid, 'going', null);
    }

    const payload = h.eventService.buildEventPayload(created.event);
    const json = payload.embeds[0].toJSON();
    const goingField = json.fields?.find((f) => f.name.startsWith('Going (60)'));
    expect(goingField).toBeDefined();
    expect(goingField!.value.length).toBeLessThanOrEqual(1024);
    expect(goingField!.value).toMatch(/, \+\d+ more$/);
    // Ensure no broken/partial mention tag before the "+N more" suffix
    const withoutSuffix = goingField!.value.replace(/, \+\d+ more$/, '');
    expect(withoutSuffix.split(', ').every((m) => /^<@\d+>$/.test(m))).toBe(true);
  });
});

describe('Polls & Events M2 Polish Guards', () => {
  it('caps large public poll voter lists within Discord 4096-char embed description limit', () => {
    const h = setupPollsEvents(new Date('2026-07-01T12:00:00Z'));
    const created = h.pollService.createPoll({
      guildId: 'guild-1',
      channelId: 'chan-1',
      creatorId: 'host-1',
      question: 'Mega public poll?',
      optionsRaw: Array.from({ length: 10 }, (_, i) => `Option ${i + 1}`).join(' | '),
      multiSelect: true,
      anonymous: false,
    });

    for (let u = 1; u <= 45; u += 1) {
      const uid = `9000000000000000${String(u).padStart(2, '0')}`;
      h.pollRepo.replaceVotes(
        created.poll.id,
        uid,
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      );
    }

    const updated = h.pollRepo.getById(created.poll.id)!;
    const payload = h.pollService.buildPollPayload(updated);
    const json = payload.embeds[0].toJSON();
    const desc = json.description ?? '';
    expect(desc.length).toBeLessThanOrEqual(4096);
    expect(desc).toContain('+33 more');
    expect(json.footer?.text).toContain('Total voters: 45');
  });

  it('rejects cross-guild button and select interactions for polls and events', async () => {
    const h = setupPollsEvents(new Date('2026-07-01T12:00:00Z'));
    const router = h.app.getRouter();

    const pollCreated = h.pollService.createPoll({
      guildId: 'guild-1',
      channelId: 'chan-1',
      creatorId: 'creator-1',
      question: 'Cross-guild poll',
      optionsRaw: 'A | B',
    });
    const selectPollCreated = h.pollService.createPoll({
      guildId: 'guild-1',
      channelId: 'chan-1',
      creatorId: 'creator-1',
      question: 'Cross-guild select poll',
      optionsRaw: '1 | 2 | 3 | 4 | 5 | 6',
    });
    const eventCreated = h.eventService.createEvent({
      guildId: 'guild-1',
      channelId: 'chan-1',
      creatorId: 'creator-1',
      title: 'Cross-guild event',
      when: '2h',
    });

    const otherGuild = createMockGuild({ id: 'guild-2', ownerId: 'owner-2' });
    const outsider = createMockUser({ id: 'outsider-1', username: 'Outsider' });

    const crossPollBtn = createMockButtonInteraction({
      customId: `gp:poll:vote:${pollCreated.poll.id}:0`,
      user: outsider,
      guild: otherGuild,
    });
    await router.route(crossPollBtn);
    expect(getErrorCode(crossPollBtn.replies[0])).toContain('POLL_NOT_FOUND');

    const crossPollSel = createMockSelectInteraction({
      customId: `gp:poll:sel:${selectPollCreated.poll.id}`,
      values: ['0'],
      user: outsider,
      guild: otherGuild,
    });
    await router.route(crossPollSel);
    expect(getErrorCode(crossPollSel.replies[0])).toContain('POLL_NOT_FOUND');

    const crossEventBtn = createMockButtonInteraction({
      customId: `gp:evt:rsvp:${eventCreated.event.id}:going`,
      user: outsider,
      guild: otherGuild,
    });
    await router.route(crossEventBtn);
    expect(getErrorCode(crossEventBtn.replies[0])).toContain('EVENT_NOT_FOUND');
  });

  it('caps poll embed titles at 256 chars on both createPoll and closePoll for 256-char questions', async () => {
    const h = setupPollsEvents(new Date('2026-07-01T12:00:00Z'));
    const router = h.app.getRouter();
    const creator = createMockUser({ id: 'creator-1', username: 'Creator' });
    const creatorMember = createMockMember({
      id: 'creator-1',
      user: creator,
      permissions: 0n,
    });

    const maxQuestion = 'Q'.repeat(256);
    const created = h.pollService.createPoll({
      guildId: 'guild-1',
      channelId: 'chan-1',
      creatorId: 'creator-1',
      question: maxQuestion,
      optionsRaw: 'Alpha | Beta',
    });
    const openTitle = created.payload.embeds[0].toJSON().title ?? '';
    expect(openTitle.length).toBeLessThanOrEqual(256);
    expect(openTitle.startsWith('📊 ')).toBe(true);

    const closed = h.pollService.closePoll(created.poll.id, 'creator-1', false, 'guild-1');
    const closedTitle = closed.payload.embeds[0].toJSON().title ?? '';
    expect(closedTitle.length).toBeLessThanOrEqual(256);
    expect(closedTitle.startsWith('[CLOSED] ')).toBe(true);

    // Also verify end-to-end via /poll create and /poll close for 254-char question
    await router.route(
      createMockChatInputInteraction({
        commandName: 'poll',
        subcommand: 'create',
        options: { question: 'A'.repeat(254), options: 'Yes | No' },
        user: creator,
        member: creatorMember,
        guild: h.guild,
        channel: h.channel,
      }),
    );
    expect(h.channel.sentMessages).toHaveLength(1);
    const pollMsg = h.channel.sentMessages[0]!;
    const msgEmbed = (
      pollMsg.embeds?.[0] as { toJSON(): { title?: string; footer?: { text?: string } } }
    ).toJSON();
    expect((msgEmbed.title ?? '').length).toBeLessThanOrEqual(256);
    const pollId = /Poll ID:\s*(\S+)/.exec(msgEmbed.footer?.text ?? '')?.[1]!;

    await router.route(
      createMockChatInputInteraction({
        commandName: 'poll',
        subcommand: 'close',
        options: { poll_id: pollId },
        user: creator,
        member: creatorMember,
        guild: h.guild,
        channel: h.channel,
      }),
    );
    const closedEmbedTitle = (
      pollMsg.embeds?.[0] as { toJSON(): { title?: string } }
    ).toJSON().title ?? '';
    expect(closedEmbedTitle.length).toBeLessThanOrEqual(256);
    expect(closedEmbedTitle.startsWith('[CLOSED] ')).toBe(true);
  });
});
