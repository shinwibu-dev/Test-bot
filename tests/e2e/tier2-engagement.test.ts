import { PermissionsBitField } from 'discord.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MockPermissions,
  createE2EHarness,
  expectChannelMessage,
  expectDmReceived,
  expectEmbed,
  expectErrorReply,
  expectMemberLacksRole,
  expectReplyText,
  findAllComponentCustomIds,
  findComponentCustomId,
  type E2EHarness,
  type InteractionResult,
  type MockMessage,
  type MockTextChannel,
} from './harness/index.js';

function expectDomainError(result: InteractionResult, matcher?: string | RegExp): void {
  expectErrorReply(result, matcher);
  const text = resultAllText(result);
  expect(text).not.toContain('UNKNOWN_COMMAND');
  expect(text).not.toContain('UNKNOWN_COMPONENT');
}

function resultAllText(result: InteractionResult): string {
  const parts: string[] = [];
  for (const r of result.replies) {
    if (r.content) parts.push(r.content);
    for (const e of r.embeds) {
      if (e.title) parts.push(e.title);
      if (e.description) parts.push(e.description);
      if (e.footer?.text) parts.push(e.footer.text);
      for (const f of e.fields ?? []) {
        parts.push(`${f.name}: ${f.value}`);
      }
    }
  }
  return parts.join('\n');
}

function extractRankXp(result: InteractionResult): number {
  const embed = expectEmbed(result, {});
  const xpField = (embed.fields ?? []).find((f) => /\bxp\b|experience/i.test(f.name));
  const source = xpField ? xpField.value : resultAllText(result);
  const totalMatch = /total[:\s]*(\d[\d,]*)/i.exec(source);
  if (totalMatch?.[1]) {
    return Number(totalMatch[1].replace(/,/g, ''));
  }
  const numMatch = /(\d[\d,]*)/.exec(source);
  if (!numMatch?.[1]) {
    throw new Error(`Could not extract XP value from /rank output:\n${resultAllText(result)}`);
  }
  return Number(numMatch[1].replace(/,/g, ''));
}

function findPostedComponentTarget(
  result: InteractionResult,
  channel: MockTextChannel,
  prefix: string,
): { target: InteractionResult | MockMessage; message?: MockMessage } {
  for (let i = channel.messagesList.length - 1; i >= 0; i -= 1) {
    const msg = channel.messagesList[i];
    if (msg && !msg.deleted && findAllComponentCustomIds(msg, prefix).length > 0) {
      return { target: msg, message: msg };
    }
  }
  if (findAllComponentCustomIds(result, prefix).length > 0) {
    return { target: result };
  }
  throw new Error(`No message or reply found with component prefix "${prefix}"`);
}

function extractCustomIdSuffixId(customId: string, prefix: string): number | string {
  if (!customId.startsWith(prefix)) {
    throw new Error(`customId "${customId}" does not start with "${prefix}"`);
  }
  const rest = customId.slice(prefix.length);
  const token = rest.split(':')[0] ?? '';
  if (!token) {
    throw new Error(`No entity ID segment found in customId "${customId}"`);
  }
  return /^\d+$/.test(token) ? Number(token) : token;
}

function stripDiscordTokens(text: string): string {
  return text
    .replace(/<#[0-9]+>/g, '')
    .replace(/<@!?[0-9]+>/g, '')
    .replace(/<@&[0-9]+>/g, '')
    .replace(/<t:[0-9]+(?::[A-Za-z])?>/g, '');
}

function matchEntityIdInText(text: string): number | string | null {
  const cleaned = stripDiscordTokens(text);
  const labeled =
    /(?:\b(?:id|reminder\s+id|announcement\s+id)\b[*_`\s]*[:#][*_`\s]*|`id\b[*_`\s]*[:#]?[*_`\s]*)([A-Za-z0-9_-]+)/i.exec(
      cleaned,
    );
  if (labeled?.[1]) {
    return /^\d+$/.test(labeled[1]) ? Number(labeled[1]) : labeled[1];
  }
  const backticked =
    /`((?:rem|ann|evt|poll|case|note|tkt)-[A-Za-z0-9_-]+|[0-9a-f]{8}-[0-9a-f-]{27}|\d+)`/i.exec(
      cleaned,
    );
  if (backticked?.[1]) {
    return /^\d+$/.test(backticked[1]) ? Number(backticked[1]) : backticked[1];
  }
  const hashed =
    /(?:^|\s)#(\d+|[0-9a-f]{8}-[0-9a-f-]{27}|(?:rem|ann)-[A-Za-z0-9_-]+)|\b(?:reminder|announcement)\s*[:#][*_`\s]*([A-Za-z0-9_-]+)/i.exec(
      cleaned,
    );
  const fallbackToken = hashed?.[1] ?? hashed?.[2];
  if (fallbackToken) {
    return /^\d+$/.test(fallbackToken) ? Number(fallbackToken) : fallbackToken;
  }
  return null;
}

function extractEntityId(
  createResult: InteractionResult,
  listResult?: InteractionResult,
  matchLine?: string,
): number | string {
  const primaryText = resultAllText(createResult);
  const direct = matchEntityIdInText(primaryText);
  if (direct !== null) {
    return direct;
  }
  if (listResult) {
    const listText = resultAllText(listResult);
    const lines = listText.split('\n');
    if (matchLine) {
      const idx = lines.findIndex((l) => l.toLowerCase().includes(matchLine.toLowerCase()));
      if (idx !== -1) {
        const block = lines.slice(Math.max(0, idx - 1), idx + 2).join('\n');
        const fromBlock = matchEntityIdInText(block);
        if (fromBlock !== null) {
          return fromBlock;
        }
      }
    }
    const fromList = matchEntityIdInText(listText);
    if (fromList !== null) {
      return fromList;
    }
  }
  throw new Error(`Could not extract entity ID from output:\n${primaryText}`);
}

describe('Tier 2 Engagement Boundary & Error E2E (F4, F5, F6)', () => {
  let harness: E2EHarness;

  beforeEach(async () => {
    harness = await createE2EHarness();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await harness.cleanup();
  });

  describe('F4: Leveling & Streaks Boundary/Error Cases', () => {
    it('suppresses duplicate XP within cooldown, ignores xpconfig ignore-channel, and ignores bot messages', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      await harness.sendMessage(harness.channels.general, harness.member1, 'First message', {
        createdTimestamp: t0.getTime(),
      });
      const xp1 = extractRankXp(await harness.slash('rank', { member: harness.member1 }, harness.member1));
      expect(xp1).toBeGreaterThan(0);

      // Within 60s default cooldown -> XP must stay unchanged
      const tWithin = new Date(t0.getTime() + 5_000);
      vi.setSystemTime(tWithin);
      await harness.sendMessage(harness.channels.general, harness.member1, 'Spam within cooldown', {
        createdTimestamp: tWithin.getTime(),
      });
      const xp2 = extractRankXp(await harness.slash('rank', { member: harness.member1 }, harness.member1));
      expect(xp2).toBe(xp1);

      // Ignored channel -> member2 gets 0 XP
      await harness.slash(
        'xpconfig ignore-channel',
        { channel: harness.channels.ignoredXp, ignored: true },
        harness.admin,
      );
      await harness.sendMessage(harness.channels.ignoredXp, harness.member2, 'In ignored channel', {
        createdTimestamp: tWithin.getTime(),
      });
      const ignoredRank = await harness.slash('rank', { member: harness.member2 }, harness.member2);
      expect(extractRankXp(ignoredRank)).toBe(0);

      // Bot message -> bot gets 0 XP
      const extraBotUser = harness.world.createUser({ username: 'helperbot', bot: true });
      const extraBotMember = harness.guild.addMember(extraBotUser);
      await harness.sendMessage(harness.channels.general, extraBotMember, 'Automated bot message', {
        createdTimestamp: tWithin.getTime(),
      });
      const botRank = await harness.slash('rank', { member: extraBotMember }, harness.member1);
      if (botRank.ephemeral) {
        expectDomainError(botRank, /bot/i);
      } else {
        expect(extractRankXp(botRank)).toBe(0);
      }
    });

    it('/daily claimed twice on the same calendar day is rejected with reset countdown', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T15:00:00.000Z'));

      const first = await harness.slash('daily', {}, harness.member1);
      expectEmbed(first, { description: /streak|daily|xp/i });

      vi.setSystemTime(new Date('2026-12-01T16:00:00.000Z'));
      const second = await harness.slash('daily', {}, harness.member1);
      expectDomainError(second, /already|claimed|reset|tomorrow|<t:/i);
    });

    it('/xpadmin rejects bot targets, non-positive grant, negative set, and non-ManageGuild callers', async () => {
      const botTargetRes = await harness.slash(
        'xpadmin grant',
        { member: harness.botMember, amount: 50 },
        harness.admin,
      );
      expectDomainError(botTargetRes, /bot/i);

      const zeroGrantRes = await harness.slash(
        'xpadmin grant',
        { member: harness.member1, amount: 0 },
        harness.admin,
      );
      expectDomainError(zeroGrantRes);

      const negGrantRes = await harness.slash(
        'xpadmin grant',
        { member: harness.member1, amount: -25 },
        harness.admin,
      );
      expectDomainError(negGrantRes);

      const negSetRes = await harness.slash(
        'xpadmin set',
        { member: harness.member1, xp: -1 },
        harness.admin,
      );
      expectDomainError(negSetRes);

      const unauthRes = await harness.slash(
        'xpadmin grant',
        { member: harness.member2, amount: 100 },
        harness.member1,
      );
      expectDomainError(unauthRes, /permission|manage/i);
    });

    it('/xpconfig reward-add rejects @everyone, managed roles, and roles >= botMember.roles.highest', async () => {
      const everyoneRes = await harness.slash(
        'xpconfig reward-add',
        { level: 1, role: harness.roles.everyone },
        harness.admin,
      );
      expectDomainError(everyoneRes, /everyone/i);

      const managedRole = harness.guild.createRole({
        name: 'IntegrationRole',
        position: 2,
        managed: true,
      });
      const managedRes = await harness.slash(
        'xpconfig reward-add',
        { level: 1, role: managedRole },
        harness.admin,
      );
      expectDomainError(managedRes, /managed|integration|hierarchy/i);

      const higherRes = await harness.slash(
        'xpconfig reward-add',
        { level: 1, role: harness.roles.higherThanBot },
        harness.admin,
      );
      expectDomainError(higherRes, /hierarchy|highest|above/i);
    });

    it('handles faults.failNextAddRole during level-up cleanly without rolling back XP or crashing messageCreate', async () => {
      await harness.slash(
        'xpconfig reward-add',
        { level: 1, role: harness.roles.level5 },
        harness.admin,
      );
      await harness.slash('xpadmin set', { member: harness.member1, xp: 90 }, harness.admin);

      const forbiddenErr = Object.assign(new Error('Missing Permissions'), { code: 50013 });
      harness.faults.failNextAddRole(forbiddenErr);

      await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Level up with role grant fault!',
      );

      const rankRes = await harness.slash('rank', { member: harness.member1 }, harness.member1);
      expect(extractRankXp(rankRes)).toBeGreaterThanOrEqual(100);
      expectReplyText(rankRes, /\b1\b/);
      expectMemberLacksRole(harness.member1, harness.roles.level5.id);
    });

    it('/daily resets streak back to 1 after missing >1 calendar day', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });

      vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
      const d1 = await harness.slash('daily', {}, harness.member1);
      expect(resultAllText(d1)).not.toContain('UNKNOWN_COMMAND');
      expectEmbed(d1, { description: /streak/i });
      expectReplyText(d1, /\b1\b/);
      const rank1 = await harness.slash('rank', { member: harness.member1 }, harness.member1);
      expectEmbed(rank1, { title: /rank|member1/i });
      const xp1 = extractRankXp(rank1);
      expect(xp1).toBeGreaterThanOrEqual(100);

      // Consecutive day -> streak 2
      vi.setSystemTime(new Date('2026-12-02T10:00:00.000Z'));
      const d2 = await harness.slash('daily', {}, harness.member1);
      expect(resultAllText(d2)).not.toContain('UNKNOWN_COMMAND');
      expectReplyText(d2, /\b2\b/);
      const xp2 = extractRankXp(
        await harness.slash('rank', { member: harness.member1 }, harness.member1),
      );
      const day2Gain = xp2 - xp1;
      expect(day2Gain).toBeGreaterThan(xp1);

      // Skip Dec 3 (>1 missed day) and claim on Dec 4 -> streak resets back to 1
      vi.setSystemTime(new Date('2026-12-04T10:00:00.000Z'));
      const d4 = await harness.slash('daily', {}, harness.member1);
      expect(resultAllText(d4)).not.toContain('UNKNOWN_COMMAND');
      expectEmbed(d4, { description: /streak/i });
      expectReplyText(d4, /\b1\b/);
      expect(resultAllText(d4)).not.toMatch(/streak[^\d]*3\b/i);

      const rank4 = await harness.slash('rank', { member: harness.member1 }, harness.member1);
      expectReplyText(rank4, /streak/i);
      const xp4 = extractRankXp(rank4);
      const day4Gain = xp4 - xp2;
      expect(day4Gain).toBe(xp1);
      expect(day4Gain).toBeLessThan(day2Gain);
    });

    it('voiceStateUpdate ignores selfDeaf: true members and bot users (0 voice XP awarded)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T14:00:00.000Z'));

      // Control: non-deafened member3 earns voice XP
      await harness.voiceTransition(harness.member3, null, harness.channels.voice1.id, {
        selfDeaf: false,
      });
      // Self-deafened member1 joins at same time
      await harness.voiceTransition(harness.member1, null, harness.channels.voice1.id, {
        selfDeaf: true,
      });
      // Bot user joins at same time
      const voiceBotUser = harness.world.createUser({ username: 'voicebot', bot: true });
      const voiceBotMember = harness.guild.addMember(voiceBotUser);
      await harness.voiceTransition(voiceBotMember, null, harness.channels.voice1.id);

      vi.setSystemTime(new Date('2026-12-01T14:10:00.000Z'));
      await harness.voiceTransition(harness.member3, harness.channels.voice1.id, null, {
        selfDeaf: false,
      });
      await harness.voiceTransition(harness.member1, harness.channels.voice1.id, null, {
        selfDeaf: true,
      });
      await harness.voiceTransition(voiceBotMember, harness.channels.voice1.id, null);

      const rankControl = await harness.slash('rank', { member: harness.member3 }, harness.member3);
      expect(resultAllText(rankControl)).not.toContain('UNKNOWN_COMMAND');
      expectEmbed(rankControl, { title: /rank|member3/i });
      expect(extractRankXp(rankControl)).toBeGreaterThan(0);

      const rankDeaf = await harness.slash('rank', { member: harness.member1 }, harness.member1);
      expect(resultAllText(rankDeaf)).not.toContain('UNKNOWN_COMMAND');
      expectEmbed(rankDeaf, { title: /rank|member1/i });
      expect(extractRankXp(rankDeaf)).toBe(0);

      const rankBot = await harness.slash('rank', { member: voiceBotMember }, harness.member1);
      if (rankBot.ephemeral) {
        expectDomainError(rankBot, /bot/i);
      } else {
        expect(resultAllText(rankBot)).not.toContain('UNKNOWN_COMMAND');
        expect(extractRankXp(rankBot)).toBe(0);
      }
    });

    it('/xpconfig cooldown rejects invalid bounds (< 0 or > 3600) and unauthorized callers', async () => {
      const negRes = await harness.slash('xpconfig cooldown', { seconds: -1 }, harness.admin);
      expectDomainError(negRes, /cooldown|second|0|3600|between|negative|min|invalid/i);

      const overRes = await harness.slash('xpconfig cooldown', { seconds: 3601 }, harness.admin);
      expectDomainError(overRes, /cooldown|second|0|3600|between|max|exceed|invalid/i);

      const unauthRes = await harness.slash('xpconfig cooldown', { seconds: 60 }, harness.member1);
      expectDomainError(unauthRes, /permission|manage/i);
    });
  });

  describe('F5: Polls & Events Boundary/Error Cases', () => {
    it('/poll create rejects <2 options, >10 options, duplicate options, and invalid durations (0s, 31d)', async () => {
      const tooFew = await harness.slash(
        'poll create',
        { question: 'Too few?', options: 'SingleOption' },
        harness.member1,
      );
      expectDomainError(tooFew);

      const tooMany = await harness.slash(
        'poll create',
        { question: 'Too many?', options: '1|2|3|4|5|6|7|8|9|10|11' },
        harness.member1,
      );
      expectDomainError(tooMany);

      const duplicate = await harness.slash(
        'poll create',
        { question: 'Duplicate?', options: 'Pizza | pizza' },
        harness.member1,
      );
      expectDomainError(duplicate, /duplicate|unique/i);

      const zeroDur = await harness.slash(
        'poll create',
        { question: 'Zero duration?', options: 'A | B', duration: '0s' },
        harness.member1,
      );
      expectDomainError(zeroDur);

      const tooLongDur = await harness.slash(
        'poll create',
        { question: 'Too long?', options: 'A | B', duration: '31d' },
        harness.member1,
      );
      expectDomainError(tooLongDur);
    });

    it('rejects voting on closed/expired polls and rejects unauthorized close attempts', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      const createRes = await harness.slash(
        'poll create',
        { question: 'Lunch vote', options: 'Tacos | Sushi', duration: '10m' },
        harness.member1,
        harness.channels.general,
      );
      const posted = findPostedComponentTarget(createRes, harness.channels.general, 'gp:poll:');
      const voteBtnId = findComponentCustomId(posted.target, 'gp:poll:vote:');
      const closeBtnId = findComponentCustomId(posted.target, 'gp:poll:close:');
      const pollId = extractCustomIdSuffixId(closeBtnId, 'gp:poll:close:');

      // Non-creator without ManageGuild cannot close via button or slash
      const unauthBtn = await harness.button(closeBtnId, harness.member2, posted.message);
      expectDomainError(unauthBtn, /permission|creator|manage/i);

      const unauthSlash = await harness.slash('poll close', { poll_id: pollId }, harness.member2);
      expectDomainError(unauthSlash, /permission|creator|manage/i);

      // Creator closes poll -> voting must be rejected
      const closed = await harness.button(closeBtnId, harness.member1, posted.message);
      expectReplyText(closed, /closed/i);

      const voteClosed = await harness.button(voteBtnId, harness.member2, posted.message);
      expectDomainError(voteClosed, /closed/i);

      // Expired poll by scheduler -> voting rejected
      const createExp = await harness.slash(
        'poll create',
        { question: 'Expiring vote', options: 'Yes | No', duration: '5m' },
        harness.member1,
        harness.channels.general,
      );
      const expPosted = findPostedComponentTarget(createExp, harness.channels.general, 'gp:poll:');
      const expVoteId = findComponentCustomId(expPosted.target, 'gp:poll:vote:');

      const tExpired = new Date(t0.getTime() + 6 * 60_000);
      vi.setSystemTime(tExpired);
      await harness.tickScheduler(tExpired);

      const voteExpired = await harness.button(expVoteId, harness.member2, expPosted.message);
      expectDomainError(voteExpired, /closed|expired/i);
    });

    it('/event create rejects past when and invalid max_attendees, and unauthorized /event cancel fails', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));

      const pastRes = await harness.slash(
        'event create',
        { title: 'Past Event', when: '2026-11-30 10:00', channel: harness.channels.general },
        harness.member1,
      );
      expectDomainError(pastRes, /past|future/i);

      const invalidCapRes = await harness.slash(
        'event create',
        {
          title: 'Zero Cap Event',
          when: '2h',
          channel: harness.channels.general,
          max_attendees: 0,
        },
        harness.member1,
      );
      expectDomainError(invalidCapRes);

      const validRes = await harness.slash(
        'event create',
        { title: 'Protected Event', when: '2h', channel: harness.channels.general },
        harness.member1,
        harness.channels.general,
      );
      const posted = findPostedComponentTarget(validRes, harness.channels.general, 'gp:evt:');
      const cancelBtnId = findComponentCustomId(posted.target, 'gp:evt:cancel:');
      const eventId = extractCustomIdSuffixId(cancelBtnId, 'gp:evt:cancel:');

      const unauthCancelBtn = await harness.button(cancelBtnId, harness.member2, posted.message);
      expectDomainError(unauthCancelBtn, /permission|creator|manage/i);

      const unauthCancelSlash = await harness.slash(
        'event cancel',
        { event_id: eventId },
        harness.member2,
      );
      expectDomainError(unauthCancelSlash, /permission|creator|manage/i);
    });

    it('enforces event max_attendees capacity boundary and frees slot when Going switches to Declined', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));

      const evtRes = await harness.slash(
        'event create',
        {
          title: '1-on-1 Mentoring',
          when: '2h',
          channel: harness.channels.general,
          max_attendees: 1,
        },
        harness.member1,
        harness.channels.general,
      );
      const posted = findPostedComponentTarget(evtRes, harness.channels.general, 'gp:evt:');
      const rsvpIds = findAllComponentCustomIds(posted.target, 'gp:evt:rsvp:');
      const goingId = rsvpIds.find((id) => id.endsWith(':going'))!;
      const declinedId = rsvpIds.find((id) => id.endsWith(':declined'))!;

      const firstGoing = await harness.button(goingId, harness.member1, posted.message);
      expectReplyText(firstGoing, /going/i);

      const secondGoingFull = await harness.button(goingId, harness.member2, posted.message);
      expectDomainError(secondGoingFull, /full|capacity|limit|max/i);

      const firstDeclines = await harness.button(declinedId, harness.member1, posted.message);
      expectReplyText(firstDeclines, /declined/i);

      const secondGoingFreed = await harness.button(goingId, harness.member2, posted.message);
      expectReplyText(secondGoingFreed, /going/i);
    });

    it('tickScheduler handles deleted poll/event messages or send failure without throwing out of runOnce', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      const pollCreate = await harness.slash(
        'poll create',
        { question: 'Deleted Poll Msg', options: 'A | B', duration: '5m' },
        harness.member1,
        harness.channels.general,
      );
      const pollPosted = findPostedComponentTarget(pollCreate, harness.channels.general, 'gp:poll:');
      if (pollPosted.message) {
        pollPosted.message.deleted = true;
      }
      const pollId = extractCustomIdSuffixId(
        findComponentCustomId(pollPosted.target, 'gp:poll:close:'),
        'gp:poll:close:',
      );

      await harness.slash(
        'event create',
        {
          title: 'Failed Channel Event',
          when: '10m',
          channel: harness.channels.general,
          remind_before: '5m',
        },
        harness.member1,
        harness.channels.general,
      );

      await harness.slash(
        'remind set',
        { when: '5m', message: 'Healthy job in same tick', target: 'dm' },
        harness.member2,
      );

      harness.faults.failNextSend(
        harness.channels.general.id,
        Object.assign(new Error('Unknown Channel / Missing Access'), { code: 50001 }),
      );

      const tTick = new Date(t0.getTime() + 6 * 60_000);
      vi.setSystemTime(tTick);
      await expect(harness.tickScheduler(tTick)).resolves.toBeDefined();

      // Poll was still marked closed in DB and member2's reminder still ran
      const pollResults = await harness.slash('poll results', { poll_id: pollId }, harness.member1);
      expectReplyText(pollResults, /closed/i);
      expectDmReceived(harness.member2.user, 'Healthy job in same tick');
    });

    it('/event create rejects remind_before >= (when - now) with validation error', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));

      const equalLead = await harness.slash(
        'event create',
        {
          title: 'Equal Lead Event',
          when: '30m',
          channel: harness.channels.general,
          remind_before: '30m',
        },
        harness.member1,
      );
      expectDomainError(equalLead, /remind|before|less|past|event|future|time|invalid/i);

      const greaterLead = await harness.slash(
        'event create',
        {
          title: 'Greater Lead Event',
          when: '30m',
          channel: harness.channels.general,
          remind_before: '1h',
        },
        harness.member1,
      );
      expectDomainError(greaterLead, /remind|before|less|past|event|future|time|invalid/i);
    });
  });

  describe('F6: Reminders & Announcements Boundary/Error Cases', () => {
    it('/remind set rejects unparseable time, past date, <10s, >365d, empty message, and >1800-char message', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));

      expectDomainError(
        await harness.slash('remind set', { when: 'sometime', message: 'Task' }, harness.member1),
      );
      expectDomainError(
        await harness.slash(
          'remind set',
          { when: '2026-11-01 10:00', message: 'Past task' },
          harness.member1,
        ),
      );
      expectDomainError(
        await harness.slash('remind set', { when: '5s', message: 'Too soon' }, harness.member1),
      );
      expectDomainError(
        await harness.slash('remind set', { when: '366d', message: 'Too far' }, harness.member1),
      );
      expectDomainError(
        await harness.slash('remind set', { when: '10m', message: '   ' }, harness.member1),
      );
      expectDomainError(
        await harness.slash(
          'remind set',
          { when: '10m', message: 'a'.repeat(1801) },
          harness.member1,
        ),
      );
    });

    it('enforces 25-reminder per-user cap and allows creating another after canceling one', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));

      let firstSetResult: InteractionResult | null = null;
      for (let i = 1; i <= 25; i += 1) {
        const res = await harness.slash(
          'remind set',
          { when: '1h', message: `Reminder #${i}`, target: 'dm' },
          harness.member1,
        );
        expect(res.thrownError).toBeNull();
        expect(res.replied).toBe(true);
        expect(resultAllText(res)).not.toContain('Action Failed');
        if (i === 1) firstSetResult = res;
      }

      const res26 = await harness.slash(
        'remind set',
        { when: '1h', message: 'Reminder #26', target: 'dm' },
        harness.member1,
      );
      expectDomainError(res26, /limit|25|max/i);

      // Different user has separate quota
      const otherUserRes = await harness.slash(
        'remind set',
        { when: '1h', message: 'Member2 reminder', target: 'dm' },
        harness.member2,
      );
      expect(otherUserRes.replied).toBe(true);
      expectReplyText(otherUserRes, /Member2 reminder|reminder/i);

      const listRes = await harness.slash('remind list', {}, harness.member1);
      const firstId = extractEntityId(firstSetResult!, listRes, 'Reminder #1');
      const cancelRes = await harness.slash(
        'remind cancel',
        { reminder_id: firstId },
        harness.member1,
      );
      expect(cancelRes.thrownError).toBeNull();
      expect(cancelRes.replied).toBe(true);
      expect(resultAllText(cancelRes)).not.toContain('Action Failed');
      expectReplyText(cancelRes, /cancel/i);

      const replacementRes = await harness.slash(
        'remind set',
        { when: '1h', message: 'Replacement reminder', target: 'dm' },
        harness.member1,
      );
      expect(replacementRes.thrownError).toBeNull();
      expect(replacementRes.replied).toBe(true);
      expect(resultAllText(replacementRes)).not.toContain('Action Failed');
      expectReplyText(replacementRes, /Reminder Scheduled/i);

      const listAfterRes = await harness.slash('remind list', {}, harness.member1);
      expectReplyText(listAfterRes, /Replacement reminder/);
    });

    it('/remind cancel on non-existent ID or another user private reminder fails without leaking content', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));

      const secretMessage = 'Confidential medical follow-up token-991';
      const setRes = await harness.slash(
        'remind set',
        { when: '1h', message: secretMessage, target: 'dm' },
        harness.member1,
      );
      const listRes = await harness.slash('remind list', {}, harness.member1);
      const reminderId = extractEntityId(setRes, listRes, secretMessage);

      const otherUserCancel = await harness.slash(
        'remind cancel',
        { reminder_id: reminderId },
        harness.member2,
      );
      expectDomainError(otherUserCancel);
      expect(resultAllText(otherUserCancel)).not.toContain(secretMessage);

      const adminCancelPrivate = await harness.slash(
        'remind cancel',
        { reminder_id: reminderId },
        harness.admin,
      );
      expectDomainError(adminCancelPrivate);
      expect(resultAllText(adminCancelPrivate)).not.toContain(secretMessage);

      const missingCancel = await harness.slash(
        'remind cancel',
        { reminder_id: 999999 },
        harness.member1,
      );
      expectDomainError(missingCancel, /not found|exist/i);
    });

    it('/announce fails in DM, fails without ManageGuild, and fails when bot lacks SendMessages/EmbedLinks in target channel', async () => {
      const dmList = await harness.slash('announce list', {}, harness.member1.user, null);
      expectDomainError(dmList, /server|guild/i);

      const dmSchedule = await harness.slash(
        'announce schedule',
        {
          channel: harness.channels.general,
          when: '10m',
          message: 'DM attempt',
        },
        harness.member1.user,
        null,
      );
      expectDomainError(dmSchedule, /server|guild/i);

      const unauthSchedule = await harness.slash(
        'announce schedule',
        {
          channel: harness.channels.general,
          when: '10m',
          message: 'Regular member attempt',
        },
        harness.member1,
      );
      expectDomainError(unauthSchedule, /permission|manage/i);

      const restrictedChannel = harness.guild.createChannel({ name: 'readonly-announcements' });
      restrictedChannel.permissionsFor = () =>
        new MockPermissions(PermissionsBitField.Flags.ViewChannel);

      const missingBotPerms = await harness.slash(
        'announce schedule',
        {
          channel: restrictedChannel,
          when: '10m',
          message: 'Cannot post here',
        },
        harness.admin,
      );
      expectDomainError(missingBotPerms, /permission|send|embed/i);
    });

    it('tickScheduler handles blocked DMs gracefully without halting other due reminders or announcements', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      await harness.slash(
        'remind set',
        { when: '10m', message: 'Blocked user reminder', target: 'dm' },
        harness.member1,
      );
      await harness.slash(
        'remind set',
        { when: '10m', message: 'Healthy user reminder', target: 'dm' },
        harness.member2,
      );
      await harness.slash(
        'announce schedule',
        {
          channel: harness.channels.general,
          when: '10m',
          title: 'Healthy Scheduled Broadcast',
          message: 'Broadcast still fires!',
        },
        harness.admin,
      );

      harness.faults.setDmBlocked(harness.member1.user.id, true);

      const tDue = new Date(t0.getTime() + 11 * 60_000);
      vi.setSystemTime(tDue);
      await expect(harness.tickScheduler(tDue)).resolves.toBeDefined();

      expect(harness.member1.user.sentDms.length).toBe(0);
      expectDmReceived(harness.member2.user, 'Healthy user reminder');
      expectChannelMessage(harness.channels.general, 'Broadcast still fires!');
    });

    it('/remind set target: channel rejects cleanly when bot lacks SendMessages in target channel', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));

      const restrictedChannel = harness.guild.createChannel({ name: 'readonly-reminders' });
      restrictedChannel.permissionsFor = () =>
        new MockPermissions(PermissionsBitField.Flags.ViewChannel);

      const missingPermsRes = await harness.slash(
        'remind set',
        { when: '10m', message: 'Cannot post reminder here', target: 'channel' },
        harness.member1,
        restrictedChannel,
      );
      expectDomainError(missingPermsRes, /permission|send/i);

      const listRes = await harness.slash('remind list', {}, harness.member1);
      expect(resultAllText(listRes)).not.toContain('UNKNOWN_COMMAND');
      expect(resultAllText(listRes)).not.toContain('Cannot post reminder here');
    });
  });
});
