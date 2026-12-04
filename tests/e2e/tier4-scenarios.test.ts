import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createE2EHarness,
  expectChannelMessage,
  expectDmReceived,
  expectEmbed,
  expectEphemeral,
  expectErrorReply,
  expectMemberHasRole,
  expectMemberLacksRole,
  expectModalShown,
  expectReplyText,
  findAllComponentCustomIds,
  findComponentCustomId,
  type E2EHarness,
  type InteractionResult,
  type MockMessage,
  type MockTextChannel,
  type MockThread,
} from './harness/index.js';

function combineResultText(result: InteractionResult): string {
  const parts: string[] = [];
  for (const r of result.replies) {
    if (r.content) parts.push(r.content);
    for (const e of r.embeds) {
      if (e.title) parts.push(e.title);
      if (e.description) parts.push(e.description);
      if (e.footer?.text) parts.push(e.footer.text);
      for (const f of e.fields ?? []) {
        parts.push(`${f.name} ${f.value}`);
      }
    }
  }
  return parts.join('\n');
}

function extractEntityId(result: InteractionResult): number | string {
  const text = combineResultText(result);
  const stripped = text
    .replace(/<#\d+>/g, '')
    .replace(/<@!?\d+>/g, '')
    .replace(/<@&\d+>/g, '')
    .replace(/<t:\d+(?::[A-Za-z])?>/g, '');
  const sanitizedForGenericId = stripped.replace(
    /\b(?:user|guild|member|channel|author|target)\s+id[*_` \t]*[:#][*_` \t]*\S+/gi,
    '',
  );
  const match =
    /\b(?:case|panel|poll|event|reminder|announcement|note|ticket)\s+(?:id[*_` \t]*[:#]|#)[*_` \t]*([A-Za-z0-9_-]+)/i.exec(
      stripped,
    ) ??
    /\b(?:case|panel|poll|event|reminder|announcement|note|ticket)[*_` \t]*#[*_` \t]*([A-Za-z0-9_-]+)/i.exec(
      stripped,
    ) ??
    /\b(?:case|panel|poll|event|reminder|announcement|note|ticket)[*_` \t]*[:#]?[*_` \t]*(\d+|[0-9a-f]{8}-[0-9a-f-]{27}|(?:rem|ann|case|note|pnl|poll|evt|tkt)-[A-Za-z0-9_-]+)/i.exec(
      stripped,
    ) ??
    /\bid[*_` \t]*[:#][*_` \t]*([A-Za-z0-9_-]+)/i.exec(sanitizedForGenericId) ??
    /#([A-Za-z0-9_-]*\d[A-Za-z0-9_-]*|[0-9a-f]{8}-[0-9a-f-]{27})\b/i.exec(stripped) ??
    /`(\d+|[0-9a-f]{8}-[0-9a-f-]{27}|[a-z]{2,5}-[A-Za-z0-9_-]+)`/i.exec(stripped);
  if (match?.[1]) {
    return toCmdId(match[1]);
  }
  throw new Error(`Could not extract entity ID from reply: ${text}`);
}

function toCmdId(raw: string): number | string {
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

function findInteractiveTarget(
  result: InteractionResult,
  channel: MockTextChannel | MockThread,
  prefix: string,
): { customId: string; message?: MockMessage } {
  const inResult = findAllComponentCustomIds(result, prefix);
  if (inResult.length > 0) {
    return { customId: inResult[0]! };
  }
  for (let i = channel.messagesList.length - 1; i >= 0; i -= 1) {
    const msg = channel.messagesList[i]!;
    if (msg.deleted) continue;
    const inMsg = findAllComponentCustomIds(msg, prefix);
    if (inMsg.length > 0) {
      return { customId: inMsg[0]!, message: msg };
    }
  }
  return { customId: findComponentCustomId(result, prefix) };
}

function buildTicketModalFields(
  fields: ReadonlyArray<{ customId: string; label: string }>,
  subject: string,
  details: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < fields.length; i += 1) {
    const f = fields[i]!;
    if (/subject|title|topic/i.test(`${f.customId} ${f.label}`) || i === 0) {
      out[f.customId] = subject;
    } else {
      out[f.customId] = details;
    }
  }
  return out;
}

describe('Tier 4: Real-World Multi-Step Scenarios', () => {
  let harness: E2EHarness | null = null;

  afterEach(async () => {
    vi.useRealTimers();
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  it('Scenario 1: New Community Server Onboarding & Launch Day', async () => {
    harness = await createE2EHarness();

    // Admin sets up timezone, log channel, welcome + auto_role, role picker panel, starboard, leveling, and FAQ tag
    await harness.slash('config timezone', { tz: 'America/Chicago' }, harness.admin);
    await harness.slash('config log_channel', { channel: harness.channels.logs }, harness.admin);

    await harness.slash(
      'welcome config',
      {
        channel: harness.channels.welcome,
        message: 'Welcome {user} to {server}! Member #{member_count}.',
        auto_role: harness.roles.member,
        goodbye_channel: harness.channels.welcome,
        goodbye_message: 'Goodbye {username}!',
      },
      harness.admin,
    );

    const panelCreate = await harness.slash(
      'roles panel-create',
      {
        title: 'Launch Day Roles',
        description: 'Pick your community roles below',
        channel: harness.channels.general,
        mode: 'button',
        exclusive: false,
      },
      harness.admin,
    );
    const panelId = extractEntityId(panelCreate);
    await harness.slash(
      'roles panel-add',
      { panel_id: panelId, role: harness.roles.vip, label: 'Early Supporter' },
      harness.admin,
    );
    await harness.slash(
      'roles panel-add',
      { panel_id: panelId, role: harness.roles.staff, label: 'Event Helper' },
      harness.admin,
    );
    const panelPub = await harness.slash('roles panel-publish', { panel_id: panelId }, harness.admin);

    await harness.slash(
      'starboard config',
      { channel: harness.channels.starboard, threshold: 2, emoji: '⭐' },
      harness.admin,
    );

    await harness.slash('xpconfig cooldown', { seconds: 0 }, harness.admin);
    await harness.slash('xpconfig announce-channel', { channel: harness.channels.general }, harness.admin);
    await harness.slash('xpconfig reward-add', { level: 1, role: harness.roles.level5 }, harness.admin);

    await harness.slash(
      'tag create',
      { name: 'faq', content: 'Welcome! Read the rules and pick roles in #general.' },
      harness.admin,
    );

    // New member joins
    const newcomerUser = harness.world.createUser({ username: 'launch_member' });
    const newcomer = harness.guild.addMember(newcomerUser);
    await harness.joinMember(newcomer);

    expectChannelMessage(harness.channels.welcome, /launch_member/);
    expectMemberHasRole(newcomer, harness.roles.member.id);

    // Newcomer toggles role panel button for VIP
    const vipBtn = findInteractiveTarget(
      panelPub,
      harness.channels.general,
      `gp:role:${panelId}:${harness.roles.vip.id}`,
    );
    const roleToggleRes = await harness.button(
      vipBtn.customId,
      newcomer,
      vipBtn.message,
      harness.channels.general,
    );
    expectEphemeral(roleToggleRes, true);
    expectMemberHasRole(newcomer, harness.roles.vip.id);
    expectMemberHasRole(newcomer, harness.roles.member.id);

    // Newcomer reads FAQ tag
    const faqRes = await harness.slash('tag get', { name: 'faq' }, newcomer);
    expectReplyText(faqRes, 'Read the rules and pick roles in #general.');
    const faqInfo = await harness.slash('tag info', { name: 'faq' }, newcomer);
    expectReplyText(faqInfo, /1/);

    // Newcomer chats to level up and earn Level 1 role reward while keeping auto_role + role panel role
    let highlightMsg: MockMessage | null = null;
    for (let i = 0; i < 10; i += 1) {
      highlightMsg = await harness.sendMessage(
        harness.channels.general,
        newcomer,
        `Launch day excitement message #${i}`,
      );
    }
    expectChannelMessage(harness.channels.general, /level\s*1|leveled up/i);
    expectMemberHasRole(newcomer, harness.roles.level5.id);
    expectMemberHasRole(newcomer, harness.roles.vip.id);
    expectMemberHasRole(newcomer, harness.roles.member.id);

    // Community members star newcomer's message onto starboard
    await harness.addReaction(highlightMsg!, harness.member1, '⭐');
    await harness.addReaction(highlightMsg!, harness.member2, '⭐');
    expectChannelMessage(harness.channels.starboard, /Launch day excitement message #9/);

    await harness.addReaction(highlightMsg!, harness.member3, '⭐');
    expect(harness.channels.starboard.messagesList.length).toBe(1);
    expectReplyText(await harness.slash('starboard top', {}, newcomer), /launch_member|3|⭐/i);
  });

  it('Scenario 2: Community Townhall (Poll -> Event RSVP -> Pre-Event Reminder -> Announcement)', async () => {
    harness = await createE2EHarness();

    // Organizer schedules townhall announcement for +55m
    await harness.slash(
      'announce schedule',
      {
        channel: harness.channels.general,
        when: '55m',
        title: 'Townhall Starting Now',
        message: 'Join the voice stage for our Community Townhall!',
      },
      harness.admin,
    );

    // Organizer creates multi-option poll lasting 30m
    const pollRes = await harness.slash(
      'poll create',
      {
        question: 'Primary Townhall Topic?',
        options: 'Roadmap|Q&A|Community Games',
        duration: '30m',
        multi_select: false,
      },
      harness.admin,
      harness.channels.general,
    );
    const vote0 = findInteractiveTarget(pollRes, harness.channels.general, 'gp:poll:vote:');
    const pollIdRaw = vote0.customId.split(':')[3]!;
    const pollId = toCmdId(pollIdRaw);
    const vote1CustomId = `gp:poll:vote:${pollIdRaw}:1`;

    // Members vote and switch votes
    await harness.button(vote0.customId, harness.member1, vote0.message, harness.channels.general);
    await harness.button(vote1CustomId, harness.member2, vote0.message, harness.channels.general);
    await harness.button(vote1CustomId, harness.member1, vote0.message, harness.channels.general);

    const pollResults = await harness.slash('poll results', { poll_id: pollId }, harness.admin);
    expectReplyText(pollResults, /Q&A/);
    expectReplyText(pollResults, /2/);

    // Organizer creates capacity-capped event starting in 60m with 15m pre-event reminder (fires at +45m)
    const evtRes = await harness.slash(
      'event create',
      {
        title: 'Q4 Community Townhall',
        when: '60m',
        description: 'Live roadmap & Q&A',
        channel: harness.channels.general,
        max_attendees: 2,
        remind_before: '15m',
      },
      harness.admin,
      harness.channels.general,
    );
    const rsvpTarget = findInteractiveTarget(evtRes, harness.channels.general, 'gp:evt:rsvp:');
    const eventIdRaw = rsvpTarget.customId.split(':')[3]!;
    const goingId = `gp:evt:rsvp:${eventIdRaw}:going`;
    const maybeId = `gp:evt:rsvp:${eventIdRaw}:maybe`;
    const declinedId = `gp:evt:rsvp:${eventIdRaw}:declined`;

    // member1 and member2 fill capacity=2; member3 is blocked on Going, takes Maybe, then takes freed Going slot
    expect((await harness.button(goingId, harness.member1, rsvpTarget.message, harness.channels.general)).thrownError).toBeNull();
    expect((await harness.button(goingId, harness.member2, rsvpTarget.message, harness.channels.general)).thrownError).toBeNull();

    const capBlocked = await harness.button(goingId, harness.member3, rsvpTarget.message, harness.channels.general);
    expectErrorReply(capBlocked, /full|capacity|limit|max/i);

    const maybeRes = await harness.button(maybeId, harness.member3, rsvpTarget.message, harness.channels.general);
    expect(maybeRes.thrownError).toBeNull();

    await harness.button(declinedId, harness.member2, rsvpTarget.message, harness.channels.general);
    const freedSlotRes = await harness.button(goingId, harness.member3, rsvpTarget.message, harness.channels.general);
    expect(freedSlotRes.thrownError).toBeNull();

    // Tick at +46m -> closes expired poll & sends pre-event reminder once
    const t46 = Date.now() + 46 * 60 * 1000;
    await harness.tickScheduler(t46);

    const lateVote = await harness.button(vote0.customId, harness.member3, vote0.message, harness.channels.general);
    expectErrorReply(lateVote, /closed|ended/i);

    const reminderMsg = expectChannelMessage(harness.channels.general, /Q4 Community Townhall/);
    expect(reminderMsg.content + JSON.stringify(reminderMsg.embeds)).toContain(harness.member1.id);
    expect(reminderMsg.content + JSON.stringify(reminderMsg.embeds)).toContain(harness.member3.id);

    // Tick at +56m -> delivers announcement without duplicating pre-event reminder
    const townhallRemCountBefore = harness.channels.general.messagesList.filter((m) =>
      (m.content + JSON.stringify(m.embeds)).includes('Q4 Community Townhall'),
    ).length;

    await harness.tickScheduler(Date.now() + 56 * 60 * 1000);
    expectChannelMessage(harness.channels.general, /Join the voice stage for our Community Townhall!/);

    const townhallRemCountAfter = harness.channels.general.messagesList.filter((m) =>
      (m.content + JSON.stringify(m.embeds)).includes('Q4 Community Townhall'),
    ).length;
    expect(townhallRemCountAfter).toBe(townhallRemCountBefore);
  });

  it('Scenario 3: Moderation Incident & Escalation Lifecycle', async () => {
    harness = await createE2EHarness();

    await harness.slash('config log_channel', { channel: harness.channels.logs }, harness.admin);
    await harness.slash('automod word-add', { word: 'scamlink' }, harness.admin);
    await harness.slash('automod toggle', { rule: 'words', enabled: true }, harness.admin);
    await harness.slash('automod spam', { max_messages: 3, window_seconds: 10 }, harness.admin);
    await harness.slash('automod toggle', { rule: 'spam', enabled: true }, harness.admin);

    // member1 triggers blocked word
    const blockedMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'free nitro at scamlink dot com',
    );
    expect(blockedMsg.deleted).toBe(true);

    // member1 triggers spam burst
    const t0 = Date.now();
    await harness.sendMessage(harness.channels.general, harness.member1, 'spam 1', { createdTimestamp: t0 });
    await harness.sendMessage(harness.channels.general, harness.member1, 'spam 2', { createdTimestamp: t0 + 100 });
    await harness.sendMessage(harness.channels.general, harness.member1, 'spam 3', { createdTimestamp: t0 + 200 });
    const spam4 = await harness.sendMessage(harness.channels.general, harness.member1, 'spam 4', {
      createdTimestamp: t0 + 300,
    });
    expect(spam4.deleted).toBe(true);
    expectChannelMessage(harness.channels.logs, /automod/i);

    // Admin is exempted from AutoMod
    const adminMsg = await harness.sendMessage(
      harness.channels.general,
      harness.admin,
      'Investigating report about scamlink',
    );
    expect(adminMsg.deleted).toBe(false);

    // Moderator issues manual /warn and /timeout
    await harness.slash(
      'warn',
      { member: harness.member1, reason: 'Persistent spam after automod' },
      harness.moderator,
    );
    await harness.slash(
      'timeout',
      { member: harness.member1, duration: '10m', reason: 'Cooldown period' },
      harness.moderator,
    );
    expect(harness.member1.isCommunicationDisabled()).toBe(true);

    // Moderator purges messages from member2
    await harness.sendMessage(harness.channels.general, harness.member2, 'noise 1');
    await harness.sendMessage(harness.channels.general, harness.member2, 'noise 2');
    await harness.sendMessage(harness.channels.general, harness.member2, 'noise 3');
    const purgeRes = await harness.slash(
      'purge',
      { count: 2, member: harness.member2 },
      harness.moderator,
      harness.channels.general,
    );
    expectReplyText(purgeRes, /2|deleted|purged/i);

    expectChannelMessage(harness.channels.logs, /Persistent spam after automod/);
    expectChannelMessage(harness.channels.logs, /Cooldown period/);

    // Check /warnings and /modlog, then clear one warning
    const warningsRes = await harness.slash(
      'warnings',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(warningsRes, /Persistent spam after automod/);

    const modlogRes = await harness.slash(
      'modlog',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(modlogRes, /timeout|warn|automod/i);

    const caseId = extractEntityId(warningsRes);
    const clearRes = await harness.slash('clearwarn', { case_id: caseId }, harness.moderator);
    expectReplyText(clearRes, /clear|removed/i);

    const warningsAfter = await harness.slash(
      'warnings',
      { member: harness.member1 },
      harness.moderator,
    );
    expect(combineResultText(warningsAfter)).not.toBe(combineResultText(warningsRes));
  });

  it('Scenario 4: Support Ticket End-to-End Lifecycle', async () => {
    harness = await createE2EHarness();

    await harness.slash('config log_channel', { channel: harness.channels.logs }, harness.admin);
    const setupRes = await harness.slash(
      'ticket setup',
      {
        channel: harness.channels.tickets,
        staff_role: harness.roles.staff,
        title: 'Community Support Desk',
      },
      harness.admin,
    );

    const openBtn = findInteractiveTarget(setupRes, harness.channels.tickets, 'gp:ticket:open');
    const modalRes = await harness.button(
      openBtn.customId,
      harness.member1,
      openBtn.message,
      harness.channels.tickets,
    );
    const modal = expectModalShown(modalRes, 'gp:ticket:modal');

    const submitRes = await harness.modalSubmit(
      modal.customId,
      buildTicketModalFields(modal.fields, 'Billing Question', 'My perk role did not sync'),
      harness.member1,
      harness.channels.tickets,
      openBtn.message ?? null,
    );
    expectEphemeral(submitRes, true);

    const thread = harness.channels.tickets.threadsList[0];
    expect(thread).toBeDefined();
    expect(thread!.private).toBe(true);
    expect(thread!.memberIds.has(harness.member1.id)).toBe(true);

    // Staff role pinged in ticket thread
    expectChannelMessage(thread!, new RegExp(harness.roles.staff.id));

    const claimBtn = findInteractiveTarget(submitRes, thread!, 'gp:ticket:claim:');
    const closeBtn = findInteractiveTarget(submitRes, thread!, 'gp:ticket:close:');

    // Regular member2 cannot close someone else's ticket
    const unauthClose = await harness.button(closeBtn.customId, harness.member2, closeBtn.message, thread!);
    expectErrorReply(unauthClose, /permission|staff|allowed/i);

    // Staff claims ticket
    const claimRes = await harness.button(claimBtn.customId, harness.staff, claimBtn.message, thread!);
    expect(claimRes.thrownError).toBeNull();
    expectReplyText(claimRes, /claim/i);

    // Conversation occurs in thread
    await harness.sendMessage(thread!, harness.member1, 'Order #9821 is missing role sync');
    await harness.sendMessage(thread!, harness.staff, 'Resynced your account, please verify!');

    // Staff closes ticket -> transcript logged, thread archived & locked
    const closeRes = await harness.button(closeBtn.customId, harness.staff, closeBtn.message, thread!);
    expect(closeRes.thrownError).toBeNull();
    expect(thread!.archived).toBe(true);
    expect(thread!.locked).toBe(true);

    const transcript = expectChannelMessage(harness.channels.logs, /Billing Question/);
    const transcriptText = `${transcript.content} ${JSON.stringify(transcript.embeds)}`;
    expect(transcriptText).toMatch(new RegExp(`${harness.member1.user.username}|${harness.member1.id}`, 'i'));
    expect(transcriptText).toMatch(new RegExp(`${harness.staff.user.username}|${harness.staff.id}`, 'i'));

    // Duplicate close rejected
    const doubleClose = await harness.button(closeBtn.customId, harness.staff, closeBtn.message, thread!);
    expectErrorReply(doubleClose, /already|closed/i);
  });

  it('Scenario 5: Personal Productivity in Guild & DM', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T20:00:00Z')); // 15:00 EST in America/New_York

    harness = await createE2EHarness();
    await harness.slash('config timezone', { tz: 'America/New_York' }, harness.admin);

    // Set repeating daily reminder in DM and one-off channel reminder in Guild
    const dmRemRes = await harness.slash(
      'remind set',
      { when: '10m', message: 'Daily Standup Prep', target: 'dm', repeat: 'daily' },
      harness.member1.user,
      null,
    );
    expectReplyText(dmRemRes, /reminder|Daily Standup Prep|daily/i);

    const chRemRes = await harness.slash(
      'remind set',
      { when: '15m', message: 'Post weekly changelog', target: 'channel', repeat: 'none' },
      harness.member1,
      harness.channels.general,
    );
    expectReplyText(chRemRes, /reminder|Post weekly changelog/i);

    // Create private ephemeral /note entries in Guild
    const note1Res = await harness.slash(
      'note add',
      { title: 'release-checklist', content: 'Tag v1.2.0 and verify migrations' },
      harness.member1,
      harness.channels.general,
    );
    expectEphemeral(note1Res, true);
    const note1Id = extractEntityId(note1Res);

    const note2Res = await harness.slash(
      'note add',
      { title: 'ssh-port', content: 'Use port 2222 on staging' },
      harness.member1,
      harness.channels.general,
    );
    expectEphemeral(note2Res, true);

    // Retrieve, list, and delete in DM
    const dmList1 = await harness.slash('note list', {}, harness.member1.user, null);
    expectReplyText(dmList1, 'release-checklist');
    expectReplyText(dmList1, 'ssh-port');

    const dmGet = await harness.slash('note get', { query: 'ssh-port' }, harness.member1.user, null);
    expectReplyText(dmGet, 'Use port 2222 on staging');

    await harness.slash('note delete', { note_id: note1Id }, harness.member1.user, null);
    const dmList2 = await harness.slash('note list', {}, harness.member1.user, null);
    expect(combineResultText(dmList2)).not.toContain('release-checklist');
    expectReplyText(dmList2, 'ssh-port');

    // Build 3-day /daily streak across consecutive NY calendar days
    const d1 = await harness.slash('daily', {}, harness.member1);
    expectReplyText(d1, /1/);

    vi.setSystemTime(new Date('2026-12-02T20:00:00Z'));
    const d2 = await harness.slash('daily', {}, harness.member1);
    expectReplyText(d2, /2/);

    vi.setSystemTime(new Date('2026-12-03T20:00:00Z'));
    const d3 = await harness.slash('daily', {}, harness.member1);
    expectReplyText(d3, /3/);

    // Tick scheduler for initial DM + channel reminders, then +24h for daily repeat DM
    const tFirst = new Date('2026-12-01T20:20:00Z');
    await harness.tickScheduler(tFirst);
    expectDmReceived(harness.member1.user, 'Daily Standup Prep');
    expectChannelMessage(harness.channels.general, 'Post weekly changelog');

    const dmCountBeforeRepeat = harness.member1.user.sentDms.length;
    await harness.tickScheduler(new Date('2026-12-02T20:20:00Z'));
    expect(harness.member1.user.sentDms.length).toBeGreaterThan(dmCountBeforeRepeat);
  });

  it('Scenario 6: Full Process Restart & Persistence Recovery (useTempFileDb: true)', async () => {
    harness = await createE2EHarness({ useTempFileDb: true });

    // Configure server & populate data across all modules
    await harness.slash('config timezone', { tz: 'Asia/Tokyo' }, harness.admin);
    await harness.slash('config log_channel', { channel: harness.channels.logs }, harness.admin);
    await harness.slash('xpadmin grant', { member: harness.member1, amount: 250 }, harness.admin);
    await harness.slash('daily', {}, harness.member1);

    const pollRes = await harness.slash(
      'poll create',
      { question: 'Next Sprint Focus?', options: 'Performance|UX|Docs', duration: '20m' },
      harness.admin,
      harness.channels.general,
    );
    const pollVoteTarget = findInteractiveTarget(pollRes, harness.channels.general, 'gp:poll:vote:');
    await harness.button(pollVoteTarget.customId, harness.member1, pollVoteTarget.message, harness.channels.general);

    const evtRes = await harness.slash(
      'event create',
      {
        title: 'Release Party',
        when: '30m',
        channel: harness.channels.general,
        remind_before: '15m',
      },
      harness.admin,
      harness.channels.general,
    );
    const evtGoingTarget = findInteractiveTarget(evtRes, harness.channels.general, 'gp:evt:rsvp:');
    const evtGoingId = evtGoingTarget.customId.replace(/:(maybe|declined)$/, ':going');
    await harness.button(evtGoingId, harness.member1, evtGoingTarget.message, harness.channels.general);

    await harness.slash(
      'remind set',
      { when: '15m', message: 'Check release health', target: 'dm' },
      harness.member1,
    );

    const panelCreate = await harness.slash(
      'roles panel-create',
      { title: 'Alerts', channel: harness.channels.general },
      harness.admin,
    );
    const panelId = extractEntityId(panelCreate);
    await harness.slash(
      'roles panel-add',
      { panel_id: panelId, role: harness.roles.vip, label: 'Release Alerts' },
      harness.admin,
    );
    const panelPub = await harness.slash('roles panel-publish', { panel_id: panelId }, harness.admin);
    const roleTarget = findInteractiveTarget(panelPub, harness.channels.general, 'gp:role:');

    await harness.slash(
      'starboard config',
      { channel: harness.channels.starboard, threshold: 1, emoji: '⭐' },
      harness.admin,
    );
    const starMsg = await harness.sendMessage(harness.channels.general, harness.member1, 'Shipped v1.0!');
    await harness.addReaction(starMsg, harness.member2, '⭐');

    await harness.slash('tag create', { name: 'changelog', content: 'v1.0 released!' }, harness.moderator);
    await harness.slash('note add', { title: 'ops-pin', content: 'Monitor error rate' }, harness.member1);
    await harness.slash('warn', { member: harness.member2, reason: 'Pre-restart infraction' }, harness.moderator);

    // Simulate full process stop & cold restart on same SQLite file
    await harness.restart();

    // Persistent gp: buttons on pre-restart messages still work
    const postRestartPollVote = await harness.button(
      pollVoteTarget.customId,
      harness.member2,
      pollVoteTarget.message,
      harness.channels.general,
    );
    expect(postRestartPollVote.thrownError).toBeNull();

    const postRestartRoleClick = await harness.button(
      roleTarget.customId,
      harness.member2,
      roleTarget.message,
      harness.channels.general,
    );
    expectEphemeral(postRestartRoleClick, true);
    expectMemberHasRole(harness.member2, harness.roles.vip.id);

    // Persisted state reflected in queries
    const rankRes = await harness.slash('rank', { member: harness.member1 }, harness.member1);
    expectReplyText(rankRes, /250|3\d\d/);
    expectReplyText(await harness.slash('tag get', { name: 'changelog' }, harness.member1), 'v1.0 released!');
    expectReplyText(await harness.slash('note get', { query: 'ops-pin' }, harness.member1), 'Monitor error rate');
    expectReplyText(
      await harness.slash('warnings', { member: harness.member2 }, harness.moderator),
      'Pre-restart infraction',
    );
    expectReplyText(await harness.slash('starboard top', {}, harness.member1), /Shipped v1\.0!|1/);

    // Scheduler finishes all due pre-restart jobs after restart
    await harness.tickScheduler(Date.now() + 25 * 60 * 1000);
    expectDmReceived(harness.member1.user, 'Check release health');
    expectChannelMessage(harness.channels.general, /Release Party/);

    const lateVoteAfterRestartTick = await harness.button(
      pollVoteTarget.customId,
      harness.member3,
      pollVoteTarget.message,
      harness.channels.general,
    );
    expectErrorReply(lateVoteAfterRestartTick, /closed|ended/i);
  });
});
