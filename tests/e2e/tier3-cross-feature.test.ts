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

function extractRankXp(result: InteractionResult): number {
  const embed = expectEmbed(result, {});
  const fields = embed.fields ?? [];

  const xpField = fields.find((f) => /^(?:total\s*)?xp$|^experience$/i.test(f.name.trim()));
  if (xpField) {
    const totalMatch = /total[:\s]*(\d[\d,]*)/i.exec(xpField.value);
    if (totalMatch?.[1]) {
      return Number(totalMatch[1].replace(/,/g, ''));
    }
    const numMatch = /(\d[\d,]*)/.exec(xpField.value);
    if (numMatch?.[1]) {
      return Number(numMatch[1].replace(/,/g, ''));
    }
  }

  const progressField = fields.find((f) => /progress/i.test(f.name));
  if (progressField) {
    const progMatch = /(\d[\d,]*)\s*\/\s*\d[\d,]*(?:\s*xp)?/i.exec(progressField.value);
    if (progMatch?.[1]) {
      return Number(progMatch[1].replace(/,/g, ''));
    }
    const numMatch = /(\d[\d,]*)/.exec(progressField.value);
    if (numMatch?.[1]) {
      return Number(numMatch[1].replace(/,/g, ''));
    }
  }

  const allText = combineResultText(result);
  const fallbackMatch =
    /total(?:\s*xp)?[:\t ]+(\d[\d,]*)/i.exec(allText) ??
    /(\d[\d,]*)[ \t]*\/[ \t]*\d[\d,]*[ \t]*xp\b/i.exec(allText) ??
    /\bxp[:\t ]+(\d[\d,]*)/i.exec(allText) ??
    /(\d[\d,]*)[ \t]*xp\b/i.exec(allText);
  if (fallbackMatch?.[1]) {
    return Number(fallbackMatch[1].replace(/,/g, ''));
  }

  throw new Error(`Could not extract XP value from /rank output:\n${allText}`);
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

describe('Tier 3: Cross-Feature Pairwise Combinations', () => {
  let harness: E2EHarness | null = null;

  afterEach(async () => {
    vi.useRealTimers();
    if (harness) {
      await harness.cleanup();
      harness = null;
    }
  });

  it('1. /config module disabling suppresses commands and event handlers while keeping other modules active', async () => {
    harness = await createE2EHarness();

    await harness.slash('config log_channel', { channel: harness.channels.logs }, harness.admin);
    await harness.slash('xpconfig cooldown', { seconds: 0 }, harness.admin);
    await harness.slash(
      'welcome config',
      {
        channel: harness.channels.welcome,
        message: 'Welcome {user}!',
        auto_role: harness.roles.member,
      },
      harness.admin,
    );
    await harness.slash(
      'starboard config',
      { channel: harness.channels.starboard, threshold: 1, emoji: '⭐' },
      harness.admin,
    );
    await harness.slash('automod word-add', { word: 'forbiddenword' }, harness.admin);
    await harness.slash('automod toggle', { rule: 'words', enabled: true }, harness.admin);

    // Disable leveling, welcome, starboard, moderation
    for (const modName of ['leveling', 'welcome', 'starboard', 'moderation']) {
      const res = await harness.slash(
        'config module',
        { name: modName, enabled: false },
        harness.admin,
      );
      expectEphemeral(res, true);
    }

    // Disabled module slash commands are blocked
    expectErrorReply(await harness.slash('rank', {}, harness.member1), /disabled/i);
    expectErrorReply(await harness.slash('daily', {}, harness.member1), /disabled/i);
    expectErrorReply(await harness.slash('welcome test', {}, harness.admin), /disabled/i);
    expectErrorReply(await harness.slash('starboard top', {}, harness.member1), /disabled/i);
    expectErrorReply(
      await harness.slash('warnings', { member: harness.member1 }, harness.moderator),
      /disabled/i,
    );

    // Event handlers for disabled modules are quietly suppressed:
    // 1) messageCreate XP & automod
    const msg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'forbiddenword still here',
    );
    expect(msg.deleted).toBe(false);
    expect(harness.channels.logs.messagesList.length).toBe(0);

    // 2) guildMemberAdd welcome & auto_role
    const newcomerUser = harness.world.createUser({ username: 'disabled_joiner' });
    const newcomer = harness.guild.addMember(newcomerUser);
    await harness.joinMember(newcomer);
    expect(harness.channels.welcome.messagesList.length).toBe(0);
    expectMemberLacksRole(newcomer, harness.roles.member.id);

    // 3) messageReactionAdd starboard
    await harness.addReaction(msg, harness.member2, '⭐');
    expect(harness.channels.starboard.messagesList.length).toBe(0);

    // Meanwhile enabled modules (tags, reminders) continue working normally
    const tagRes = await harness.slash(
      'tag create',
      { name: 'faq-live', content: 'Tags stay active' },
      harness.moderator,
    );
    expectReplyText(tagRes, /faq-live|created/i);
    expectReplyText(await harness.slash('tag get', { name: 'faq-live' }, harness.member1), 'Tags stay active');

    const remRes = await harness.slash(
      'remind set',
      { when: '15m', message: 'Still active', target: 'dm' },
      harness.member1,
    );
    expectReplyText(remRes, /reminder|set|15m|scheduled/i);

    // Re-enable leveling and confirm member1 accumulated 0 XP while disabled
    await harness.slash('config module', { name: 'leveling', enabled: true }, harness.admin);
    const rankRes = await harness.slash('rank', { member: harness.member1 }, harness.member1);
    expect(extractRankXp(rankRes)).toBe(0);
  });

  it('2. /config timezone shifts /daily midnight rollover and /remind set relative wall-clock scheduling', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    // 2026-12-01 23:30 UTC -> 15:30 in America/Los_Angeles (UTC-8)
    vi.setSystemTime(new Date('2026-12-01T23:30:00Z'));

    harness = await createE2EHarness({ defaultTimezone: 'UTC' });

    // Guild 1 in UTC
    await harness.slash('config timezone', { tz: 'UTC' }, harness.admin);
    const utcDaily1 = await harness.slash('daily', {}, harness.member1);
    expectReplyText(utcDaily1, /streak.*1|1\s*day|claimed/i);

    // Guild 2 in America/Los_Angeles (UTC-8 in December)
    const g2 = harness.createGuild('West Coast Guild');
    await harness.slash('config timezone', { tz: 'America/Los_Angeles' }, g2.admin, g2.channels.general);
    const laDaily1 = await harness.slash('daily', {}, g2.member1, g2.channels.general);
    expectReplyText(laDaily1, /streak.*1|1\s*day|claimed/i);

    // Schedule "tomorrow 09:00" in both guilds
    // In UTC: 2026-12-02 09:00:00Z
    // In LA (UTC-8): 2026-12-02 09:00 PST = 2026-12-02 17:00:00Z
    await harness.slash(
      'remind set',
      { when: 'tomorrow 09:00', message: 'UTC Morning Standup', target: 'channel' },
      harness.member1,
      harness.channels.general,
    );
    await harness.slash(
      'remind set',
      { when: 'tomorrow 09:00', message: 'LA Morning Standup', target: 'channel' },
      g2.member1,
      g2.channels.general,
    );

    // Advance 40 min to 2026-12-02T00:10:00Z:
    // UTC rolled over to Dec 2 -> /daily succeeds with streak 2!
    // LA is still Dec 1 16:10 -> /daily rejects as already claimed today!
    vi.setSystemTime(new Date('2026-12-02T00:10:00Z'));
    const utcDaily2 = await harness.slash('daily', {}, harness.member1);
    expectReplyText(utcDaily2, /streak.*2|2\s*day/i);

    const laDailySameDay = await harness.slash('daily', {}, g2.member1, g2.channels.general);
    expectErrorReply(laDailySameDay, /already|claimed|reset|tomorrow/i);

    // Advance to 2026-12-02T08:10:00Z (00:10 PST Dec 2 in LA) -> LA /daily succeeds!
    vi.setSystemTime(new Date('2026-12-02T08:10:00Z'));
    const laDaily2 = await harness.slash('daily', {}, g2.member1, g2.channels.general);
    expectReplyText(laDaily2, /streak.*2|2\s*day/i);

    // Tick at 09:05Z -> only UTC reminder fires, LA reminder waits
    await harness.tickScheduler(new Date('2026-12-02T09:05:00Z'));
    expectChannelMessage(harness.channels.general, 'UTC Morning Standup');
    expect(
      g2.channels.general.messagesList.some((m) => m.content.includes('LA Morning Standup')),
    ).toBe(false);

    // Tick at 17:05Z -> LA reminder fires
    await harness.tickScheduler(new Date('2026-12-02T17:05:00Z'));
    expectChannelMessage(g2.channels.general, 'LA Morning Standup');
  });

  it('3. /config log_channel routes AutoMod, /warn, /timeout, /purge audit embeds and clearing it remains safe', async () => {
    harness = await createE2EHarness();

    await harness.slash('config log_channel', { channel: harness.channels.logs }, harness.admin);
    await harness.slash('automod word-add', { word: 'badphrase' }, harness.admin);
    await harness.slash('automod toggle', { rule: 'words', enabled: true }, harness.admin);

    // AutoMod trigger
    const badMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'do not say badphrase here',
    );
    expect(badMsg.deleted).toBe(true);
    expectChannelMessage(harness.channels.logs, /automod|badphrase/i);

    // Manual /warn, /timeout, /purge
    await harness.slash(
      'warn',
      { member: harness.member1, reason: 'Off-topic warning' },
      harness.moderator,
    );
    expectChannelMessage(harness.channels.logs, /Off-topic warning/);

    await harness.slash(
      'timeout',
      { member: harness.member2, duration: '5m', reason: 'Cooldown timeout' },
      harness.moderator,
    );
    expect(harness.member2.isCommunicationDisabled()).toBe(true);
    expectChannelMessage(harness.channels.logs, /Cooldown timeout/);

    await harness.sendMessage(harness.channels.general, harness.member3, 'msg a');
    await harness.sendMessage(harness.channels.general, harness.member3, 'msg b');
    await harness.slash('purge', { count: 2 }, harness.moderator, harness.channels.general);
    expectChannelMessage(harness.channels.logs, /purge/i);

    const logCountBeforeClear = harness.channels.logs.messagesList.length;

    // Clear log_channel
    const clearRes = await harness.slash('config log_channel', {}, harness.admin);
    expectReplyText(clearRes, /clear|removed|disabled/i);

    // Subsequent moderation actions succeed without crashing or posting to old logs
    const warn2 = await harness.slash(
      'warn',
      { member: harness.member1, reason: 'Warning after clear' },
      harness.moderator,
    );
    expectReplyText(warn2, /warn|recorded|case/i);

    const badMsg2 = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'badphrase again',
    );
    expect(badMsg2.deleted).toBe(true);
    expect(harness.channels.logs.messagesList.length).toBe(logCountBeforeClear);

    const warningsRes = await harness.slash(
      'warnings',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(warningsRes, /Warning after clear/);
  });

  it('4. /config log_channel + /ticket close posts transcript summary to configured log_channel', async () => {
    harness = await createE2EHarness();

    await harness.slash('config log_channel', { channel: harness.channels.logs }, harness.admin);
    const setupRes = await harness.slash(
      'ticket setup',
      {
        channel: harness.channels.tickets,
        staff_role: harness.roles.staff,
        title: 'Support Desk',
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
      buildTicketModalFields(modal.fields, 'Account Sync Bug', 'Cannot link my profile'),
      harness.member1,
      harness.channels.tickets,
      openBtn.message ?? null,
    );
    expectEphemeral(submitRes, true);

    const thread = harness.channels.tickets.threadsList[0];
    expect(thread).toBeDefined();

    // Staff claims the ticket
    const claimBtn = findInteractiveTarget(submitRes, thread!, 'gp:ticket:claim:');
    const claimRes = await harness.button(claimBtn.customId, harness.staff, claimBtn.message, thread!);
    expect(claimRes.thrownError).toBeNull();

    // Conversation in thread
    await harness.sendMessage(thread!, harness.member1, 'Here are the reproduction steps');
    await harness.sendMessage(thread!, harness.staff, 'Thanks, fixed your account sync');

    // Staff closes ticket
    const closeBtn = findInteractiveTarget(claimRes, thread!, 'gp:ticket:close:');
    const closeRes = await harness.button(closeBtn.customId, harness.staff, closeBtn.message, thread!);
    expect(closeRes.thrownError).toBeNull();

    expect(thread!.archived).toBe(true);
    expect(thread!.locked).toBe(true);

    const transcriptMsg = expectChannelMessage(harness.channels.logs, /Account Sync Bug/);
    const transcriptCombined = [
      transcriptMsg.content,
      ...transcriptMsg.embeds.map((e) => `${e.title ?? ''} ${e.description ?? ''} ${(e.fields ?? []).map((f) => `${f.name} ${f.value}`).join(' ')}`),
    ].join('\n');
    expect(transcriptCombined).toMatch(new RegExp(`${harness.member1.user.username}|${harness.member1.id}`, 'i'));
    expect(transcriptCombined).toMatch(new RegExp(`${harness.staff.user.username}|${harness.staff.id}`, 'i'));
  });

  it('5. Welcome auto_role + Leveling role_rewards assigns auto_role on join and keeps it after level-up reward', async () => {
    harness = await createE2EHarness();

    await harness.slash(
      'welcome config',
      {
        channel: harness.channels.welcome,
        message: 'Hello {user}!',
        auto_role: harness.roles.member,
      },
      harness.admin,
    );
    await harness.slash('xpconfig cooldown', { seconds: 0 }, harness.admin);
    await harness.slash('xpconfig announce-channel', { channel: harness.channels.general }, harness.admin);
    await harness.slash('xpconfig reward-add', { level: 1, role: harness.roles.vip }, harness.admin);

    const joinerUser = harness.world.createUser({ username: 'fresh_joiner' });
    const joiner = harness.guild.addMember(joinerUser);
    expectMemberLacksRole(joiner, harness.roles.member.id);

    await harness.joinMember(joiner);
    expectChannelMessage(harness.channels.welcome, new RegExp(joiner.user.username, 'i'));
    expectMemberHasRole(joiner, harness.roles.member.id);
    expectMemberLacksRole(joiner, harness.roles.vip.id);

    // Send messages until level 1 threshold is reached (10 messages at 15-25 XP >= 150 XP)
    for (let i = 0; i < 10; i += 1) {
      await harness.sendMessage(harness.channels.general, joiner, `Onboarding chat #${i}`);
    }

    expectChannelMessage(harness.channels.general, /level\s*1|leveled up/i);
    expectMemberHasRole(joiner, harness.roles.vip.id);
    expectMemberHasRole(joiner, harness.roles.member.id);
  });

  it('6. xpconfig ignore-channel vs automod exempt-channel behave independently', async () => {
    harness = await createE2EHarness();

    await harness.slash('xpconfig cooldown', { seconds: 0 }, harness.admin);
    await harness.slash(
      'xpconfig ignore-channel',
      { channel: harness.channels.ignoredXp, ignored: true },
      harness.admin,
    );
    await harness.slash('automod word-add', { word: 'bannedterm' }, harness.admin);
    await harness.slash('automod toggle', { rule: 'words', enabled: true }, harness.admin);
    await harness.slash(
      'automod exempt-channel',
      { channel: harness.channels.exemptMod, exempt: true },
      harness.admin,
    );

    // Ignored XP channel: clean messages award 0 XP, but AutoMod still deletes violations
    await harness.sendMessage(harness.channels.ignoredXp, harness.member1, 'clean message one');
    await harness.sendMessage(harness.channels.ignoredXp, harness.member1, 'clean message two');
    const badInIgnored = await harness.sendMessage(
      harness.channels.ignoredXp,
      harness.member1,
      'contains bannedterm here',
    );
    expect(badInIgnored.deleted).toBe(true);

    const rankM1 = await harness.slash('rank', { member: harness.member1 }, harness.member1);
    expect(extractRankXp(rankM1)).toBe(0);

    // AutoMod-exempt channel: violations are NOT deleted AND XP IS awarded
    const badInExempt = await harness.sendMessage(
      harness.channels.exemptMod,
      harness.member2,
      'contains bannedterm safely',
    );
    expect(badInExempt.deleted).toBe(false);

    const rankM2 = await harness.slash('rank', { member: harness.member2 }, harness.member2);
    expect(extractRankXp(rankM2)).toBeGreaterThan(0);
  });

  it('7. AutoMod escalation records cases in /warnings and /modlog, and /clearwarn updates state', async () => {
    harness = await createE2EHarness();

    await harness.slash('config log_channel', { channel: harness.channels.logs }, harness.admin);
    await harness.slash('automod word-add', { word: 'toxicword' }, harness.admin);
    await harness.slash('automod toggle', { rule: 'words', enabled: true }, harness.admin);
    await harness.slash('automod spam', { max_messages: 3, window_seconds: 10 }, harness.admin);
    await harness.slash('automod toggle', { rule: 'spam', enabled: true }, harness.admin);

    const baseTs = Date.now();
    // Trigger AutoMod via blocked words & spam burst
    await harness.sendMessage(harness.channels.general, harness.member1, 'toxicword 1', {
      createdTimestamp: baseTs,
    });
    await harness.sendMessage(harness.channels.general, harness.member1, 'toxicword 2', {
      createdTimestamp: baseTs + 100,
    });
    await harness.sendMessage(harness.channels.general, harness.member1, 'burst message 3', {
      createdTimestamp: baseTs + 200,
    });
    const burst4 = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'burst message 4',
      { createdTimestamp: baseTs + 300 },
    );
    expect(burst4.deleted).toBe(true);

    const warningsBefore = await harness.slash(
      'warnings',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(warningsBefore, /automod/i);

    const modlogRes = await harness.slash(
      'modlog',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(modlogRes, /automod/i);

    const caseId = extractEntityId(warningsBefore);
    const clearRes = await harness.slash('clearwarn', { case_id: caseId }, harness.moderator);
    expectReplyText(clearRes, /cleared|removed|case/i);

    const warningsAfter = await harness.slash(
      'warnings',
      { member: harness.member1 },
      harness.moderator,
    );
    expect(combineResultText(warningsAfter)).not.toBe(combineResultText(warningsBefore));
  });

  it('8. Single tickScheduler(now) processes poll, pre-event reminder, user reminder, and announcement while surviving DM/channel failures', async () => {
    harness = await createE2EHarness();

    // 1. Poll expiring in 5m
    const pollRes = await harness.slash(
      'poll create',
      { question: 'Lunch choice?', options: 'Tacos|Sushi', duration: '5m' },
      harness.admin,
      harness.channels.general,
    );
    const voteTarget = findInteractiveTarget(pollRes, harness.channels.general, 'gp:poll:vote:');

    // 2. Event in 20m with 15m pre-event reminder (fires at +5m)
    const evtRes = await harness.slash(
      'event create',
      {
        title: 'Sync Call',
        when: '20m',
        channel: harness.channels.general,
        remind_before: '15m',
      },
      harness.admin,
      harness.channels.general,
    );
    const goingTarget = findInteractiveTarget(evtRes, harness.channels.general, 'gp:evt:rsvp:');
    const goingCustomId = goingTarget.customId.replace(/:(maybe|declined)$/, ':going');
    await harness.button(goingCustomId, harness.member1, goingTarget.message, harness.channels.general);

    // 3. Blocked DM reminder for member2 due in 3m
    harness.faults.setDmBlocked(harness.member2.id, true);
    await harness.slash(
      'remind set',
      { when: '3m', message: 'Blocked DM job', target: 'dm' },
      harness.member2,
    );

    // 4. Channel reminder for member1 due in 3m
    await harness.slash(
      'remind set',
      { when: '3m', message: 'Healthy channel reminder', target: 'channel' },
      harness.member1,
      harness.channels.general,
    );

    // 5. Announcement in deleted temp channel (fault) + announcement in general (healthy)
    const doomedChannel = harness.guild.createChannel({ name: 'doomed-announce' });
    await harness.slash(
      'announce schedule',
      { channel: doomedChannel, when: '4m', message: 'Doomed announcement' },
      harness.admin,
    );
    harness.guild.channelsMap.delete(doomedChannel.id);

    await harness.slash(
      'announce schedule',
      {
        channel: harness.channels.general,
        when: '4m',
        title: 'Live Notice',
        message: 'Healthy announcement delivered',
      },
      harness.admin,
    );

    // Single tick 10 minutes in the future processes all due jobs
    const tickTime = Date.now() + 10 * 60 * 1000;
    const tick1 = await harness.tickScheduler(tickTime);
    expect(tick1.ran).toBeGreaterThanOrEqual(4);

    // Poll is closed -> subsequent vote fails
    const lateVote = await harness.button(
      voteTarget.customId,
      harness.member2,
      voteTarget.message,
      harness.channels.general,
    );
    expectErrorReply(lateVote, /closed|ended/i);

    // Event reminder, channel reminder, and healthy announcement all delivered
    expectChannelMessage(harness.channels.general, /Sync Call/);
    expectChannelMessage(harness.channels.general, /Healthy channel reminder/);
    expectChannelMessage(harness.channels.general, /Healthy announcement delivered/);
    expect(harness.member2.user.sentDms.length).toBe(0);

    // Second tick is idempotent (no duplicate reminders/announcements)
    const msgCountAfterFirstTick = harness.channels.general.messagesList.length;
    await harness.tickScheduler(tickTime + 60_000);
    expect(harness.channels.general.messagesList.length).toBe(msgCountAfterFirstTick);
  });

  it('9. Exclusive Role Picker Panel swaps only panel roles and preserves leveling reward roles', async () => {
    harness = await createE2EHarness();

    await harness.slash('xpconfig reward-add', { level: 1, role: harness.roles.level5 }, harness.admin);
    await harness.slash(
      'xpadmin grant',
      { member: harness.member1, amount: 250 },
      harness.admin,
    );
    expectMemberHasRole(harness.member1, harness.roles.level5.id);

    const createRes = await harness.slash(
      'roles panel-create',
      {
        title: 'Team Color',
        channel: harness.channels.general,
        mode: 'button',
        exclusive: true,
      },
      harness.admin,
    );
    const panelId = extractEntityId(createRes);

    await harness.slash(
      'roles panel-add',
      { panel_id: panelId, role: harness.roles.vip, label: 'VIP Team' },
      harness.admin,
    );
    await harness.slash(
      'roles panel-add',
      { panel_id: panelId, role: harness.roles.staff, label: 'Helper Team' },
      harness.admin,
    );
    const pubRes = await harness.slash('roles panel-publish', { panel_id: panelId }, harness.admin);

    const vipBtn = findInteractiveTarget(
      pubRes,
      harness.channels.general,
      `gp:role:${panelId}:${harness.roles.vip.id}`,
    );
    const staffBtn = findInteractiveTarget(
      pubRes,
      harness.channels.general,
      `gp:role:${panelId}:${harness.roles.staff.id}`,
    );

    const clickVip = await harness.button(
      vipBtn.customId,
      harness.member1,
      vipBtn.message,
      harness.channels.general,
    );
    expectEphemeral(clickVip, true);
    expectMemberHasRole(harness.member1, harness.roles.vip.id);
    expectMemberHasRole(harness.member1, harness.roles.level5.id);

    const clickStaff = await harness.button(
      staffBtn.customId,
      harness.member1,
      staffBtn.message,
      harness.channels.general,
    );
    expectEphemeral(clickStaff, true);
    expectMemberHasRole(harness.member1, harness.roles.staff.id);
    expectMemberLacksRole(harness.member1, harness.roles.vip.id);
    expectMemberHasRole(harness.member1, harness.roles.level5.id);
  });

  it('10. Starboard deduplicates posts across multiple reactions and survives message deletion or send faults', async () => {
    harness = await createE2EHarness();

    await harness.slash(
      'starboard config',
      { channel: harness.channels.starboard, threshold: 2, emoji: '⭐' },
      harness.admin,
    );

    const msg1 = await harness.sendMessage(harness.channels.general, harness.member1, 'Highlight post');
    await harness.addReaction(msg1, harness.member2, '⭐');
    expect(harness.channels.starboard.messagesList.length).toBe(0);

    await harness.addReaction(msg1, harness.member3, '⭐');
    expect(harness.channels.starboard.messagesList.length).toBe(1);
    expectChannelMessage(harness.channels.starboard, /Highlight post/);

    // 3rd reaction updates existing starboard message rather than creating a duplicate
    await harness.addReaction(msg1, harness.admin, '⭐');
    expect(harness.channels.starboard.messagesList.length).toBe(1);

    // Fault resilience: deleted source message or send failure on starboard channel
    const msg2 = await harness.sendMessage(harness.channels.general, harness.member1, 'Ephemeral highlight');
    await harness.addReaction(msg2, harness.member2, '⭐');
    harness.faults.failNextSend(harness.channels.starboard.id, new Error('Missing Access'));
    await expect(harness.addReaction(msg2, harness.member3, '⭐')).resolves.toBeDefined();

    await msg2.delete();
    await expect(harness.addReaction(msg2, harness.admin, '⭐')).resolves.toBeDefined();

    // Subsequent valid message still posts to starboard normally
    const msg3 = await harness.sendMessage(harness.channels.general, harness.member2, 'Recovery highlight');
    await harness.addReaction(msg3, harness.member1, '⭐');
    await harness.addReaction(msg3, harness.member3, '⭐');
    expectChannelMessage(harness.channels.starboard, /Recovery highlight/);
  });

  it('11. Ticket staff_role permissions allow staff claim/close while blocking regular members', async () => {
    harness = await createE2EHarness();

    const setupRes = await harness.slash(
      'ticket setup',
      {
        channel: harness.channels.tickets,
        staff_role: harness.roles.staff,
        title: 'Help Tickets',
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
      buildTicketModalFields(modal.fields, 'Role Permission Test', 'Testing staff_role access'),
      harness.member1,
      harness.channels.tickets,
      openBtn.message ?? null,
    );
    const thread = harness.channels.tickets.threadsList[0]!;
    expect(thread).toBeDefined();

    const claimBtn = findInteractiveTarget(submitRes, thread, 'gp:ticket:claim:');
    const closeBtn = findInteractiveTarget(submitRes, thread, 'gp:ticket:close:');

    // Unrelated regular member2 cannot claim or close
    const unauthClaim = await harness.button(claimBtn.customId, harness.member2, claimBtn.message, thread);
    expectErrorReply(unauthClaim, /permission|staff|allowed/i);

    const unauthClose = await harness.button(closeBtn.customId, harness.member2, closeBtn.message, thread);
    expectErrorReply(unauthClose, /permission|staff|allowed/i);
    expect(thread.archived).toBe(false);

    // Member with staff_role CAN claim and close
    const staffClaim = await harness.button(claimBtn.customId, harness.staff, claimBtn.message, thread);
    expect(staffClaim.thrownError).toBeNull();
    expectReplyText(staffClaim, /claim/i);

    const staffClose = await harness.button(closeBtn.customId, harness.staff, closeBtn.message, thread);
    expect(staffClose.thrownError).toBeNull();
    expect(thread.archived).toBe(true);
    expect(thread.locked).toBe(true);
  });

  it('12. Server /tag is guild-isolated and shared within guild while /note is user-isolated, ephemeral in guild, and accessible in DM', async () => {
    harness = await createE2EHarness();
    const guild2 = harness.createGuild('Isolated Server');
    const m1InGuild2 = guild2.guild.addMember(harness.member1.user, {
      roles: [guild2.roles.member],
    });

    // Guild 1 tag shared among Guild 1 members, invisible in Guild 2
    await harness.slash(
      'tag create',
      { name: 'welcome-info', content: 'Guild 1 FAQ content' },
      harness.moderator,
    );
    const g1Get = await harness.slash('tag get', { name: 'welcome-info' }, harness.member1);
    expectReplyText(g1Get, 'Guild 1 FAQ content');

    const g2Get = await harness.slash(
      'tag get',
      { name: 'welcome-info' },
      m1InGuild2,
      guild2.channels.general,
    );
    expectErrorReply(g2Get, /not found|no tag/i);

    // Personal /note is ephemeral in Guild, isolated from other users, and accessible in DM
    const noteAdd = await harness.slash(
      'note add',
      { title: 'api-reminder', content: 'Rotate key on Friday' },
      harness.member1,
      harness.channels.general,
    );
    expectEphemeral(noteAdd, true);

    const otherList = await harness.slash('note list', {}, harness.member2, harness.channels.general);
    expect(combineResultText(otherList)).not.toContain('api-reminder');

    const dmList = await harness.slash('note list', {}, harness.member1.user, null);
    expectReplyText(dmList, 'api-reminder');

    const dmGet = await harness.slash('note get', { query: 'api-reminder' }, harness.member1.user, null);
    expectReplyText(dmGet, 'Rotate key on Friday');
  });

  it('13. File-backed SQLite persistence across harness.restart() preserves configs, XP, polls, reminders, role panels, starboard, tags, notes, and mod cases', async () => {
    harness = await createE2EHarness({ useTempFileDb: true });

    await harness.slash('config timezone', { tz: 'Europe/London' }, harness.admin);
    await harness.slash('config log_channel', { channel: harness.channels.logs }, harness.admin);
    await harness.slash('xpadmin grant', { member: harness.member1, amount: 300 }, harness.admin);

    const pollRes = await harness.slash(
      'poll create',
      { question: 'Survive restart?', options: 'Yes|No', duration: '1h' },
      harness.admin,
      harness.channels.general,
    );
    const pollTarget = findInteractiveTarget(pollRes, harness.channels.general, 'gp:poll:vote:');

    await harness.slash(
      'remind set',
      { when: '30m', message: 'Post-restart reminder', target: 'dm' },
      harness.member1,
    );

    const panelCreate = await harness.slash(
      'roles panel-create',
      { title: 'Persisted Roles', channel: harness.channels.general },
      harness.admin,
    );
    const panelId = extractEntityId(panelCreate);
    await harness.slash(
      'roles panel-add',
      { panel_id: panelId, role: harness.roles.vip, label: 'VIP' },
      harness.admin,
    );
    const panelPub = await harness.slash('roles panel-publish', { panel_id: panelId }, harness.admin);
    const roleBtn = findInteractiveTarget(panelPub, harness.channels.general, 'gp:role:');

    await harness.slash(
      'starboard config',
      { channel: harness.channels.starboard, threshold: 1, emoji: '⭐' },
      harness.admin,
    );
    const starSrc = await harness.sendMessage(harness.channels.general, harness.member1, 'Starred before restart');
    await harness.addReaction(starSrc, harness.member2, '⭐');

    await harness.slash('tag create', { name: 'persist-faq', content: 'FAQ survived' }, harness.moderator);
    await harness.slash('note add', { title: 'persist-note', content: 'Note survived' }, harness.member1);
    await harness.slash('warn', { member: harness.member2, reason: 'Persisted warn' }, harness.moderator);

    // Restart bot against same SQLite file
    await harness.restart();

    const cfgView = await harness.slash('config view', {}, harness.admin);
    expectReplyText(cfgView, 'Europe/London');

    const rankAfter = await harness.slash('rank', { member: harness.member1 }, harness.member1);
    expectReplyText(rankAfter, /300/);

    // Pre-restart interactive buttons still work
    const postRestartVote = await harness.button(
      pollTarget.customId,
      harness.member2,
      pollTarget.message,
      harness.channels.general,
    );
    expect(postRestartVote.thrownError).toBeNull();
    const pollId = toCmdId(pollTarget.customId.split(':')[3]!);
    const pollResults = await harness.slash('poll results', { poll_id: pollId }, harness.member1);
    expectReplyText(pollResults, /1/);

    const postRestartRole = await harness.button(
      roleBtn.customId,
      harness.member2,
      roleBtn.message,
      harness.channels.general,
    );
    expectEphemeral(postRestartRole, true);
    expectMemberHasRole(harness.member2, harness.roles.vip.id);

    expectReplyText(await harness.slash('tag get', { name: 'persist-faq' }, harness.member1), 'FAQ survived');
    expectReplyText(await harness.slash('note get', { query: 'persist-note' }, harness.member1), 'Note survived');
    expectReplyText(
      await harness.slash('warnings', { member: harness.member2 }, harness.moderator),
      'Persisted warn',
    );
    expectReplyText(await harness.slash('starboard top', {}, harness.member1), /Starred before restart|1/);
    expectReplyText(await harness.slash('remind list', {}, harness.member1), 'Post-restart reminder');

    await harness.tickScheduler(Date.now() + 45 * 60 * 1000);
    expectDmReceived(harness.member1.user, 'Post-restart reminder');
  });

  it('14. Global error boundary isolates unexpected runtime exceptions across commands, buttons, and events without crashing', async () => {
    harness = await createE2EHarness();

    harness.app.getRouter().registerModule({
      id: 'core',
      name: 'FaultProbe',
      description: 'Injects unexpected errors for boundary verification',
      commands: [
        {
          data: {
            name: 'testcrash',
            description: 'Throws unexpected error',
            toJSON: () => ({ name: 'testcrash', description: 'Throws unexpected error' }),
          },
          module: 'core',
          execute: async () => {
            throw new Error('Unexpected command failure');
          },
        },
      ],
      componentHandlers: [
        {
          prefix: 'gp:test:crash',
          kinds: ['button'],
          execute: async () => {
            throw new Error('Unexpected button failure');
          },
        },
      ],
    });

    harness.app.getEventDispatcher().on('messageCreate', 'fault-probe-listener', async () => {
      throw new Error('Unexpected event failure');
    });

    // 1. Slash command crash -> safe ephemeral ref reply, no unhandled throw
    const cmdCrash = await harness.slash('testcrash', {}, harness.member1);
    expectErrorReply(cmdCrash, /unexpected error|reference|ref/i);

    // 2. Button crash -> safe ephemeral ref reply, no unhandled throw
    const btnCrash = await harness.button('gp:test:crash:1', harness.member1);
    expectErrorReply(btnCrash, /unexpected error|reference|ref/i);

    // 3. Event listener crash -> caught cleanly, does not crash dispatcher
    await expect(
      harness.sendMessage(harness.channels.general, harness.member1, 'message during faulty listener'),
    ).resolves.toBeDefined();

    // 4. Subsequent legitimate commands continue working normally
    const helpAfter = await harness.slash('help', {}, harness.member1);
    expectEphemeral(helpAfter, true);
    expectEmbed(helpAfter, { title: /GuildPulse Help/i });
  });
});
