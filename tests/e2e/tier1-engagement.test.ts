import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createE2EHarness,
  expectChannelMessage,
  expectDmReceived,
  expectEmbed,
  expectEphemeral,
  expectMemberHasRole,
  expectMemberLacksRole,
  expectReplyText,
  findAllComponentCustomIds,
  findComponentCustomId,
  type E2EHarness,
  type InteractionResult,
  type MockMessage,
  type MockTextChannel,
} from './harness/index.js';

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

function getSelectOptionValues(target: InteractionResult | MockMessage): string[] {
  const rows: Record<string, unknown>[] =
    'replies' in target ? target.replies.flatMap((r) => r.components) : target.components;
  const values: string[] = [];
  for (const row of rows) {
    const children = Array.isArray(row.components)
      ? (row.components as Record<string, unknown>[])
      : [row];
    for (const child of children) {
      if (Array.isArray(child.options)) {
        for (const opt of child.options as Array<Record<string, unknown>>) {
          if (typeof opt.value === 'string') {
            values.push(opt.value);
          }
        }
      }
    }
  }
  return values;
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

function extractPollOptionBlock(text: string, optionLabel: string): string {
  const lines = text.split('\n');
  const escaped = optionLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let idx = lines.findIndex((l) =>
    new RegExp(`^\\s*(?:\\*\\*)?\\d+\\..*\\b${escaped}\\b`, 'i').test(l),
  );
  if (idx === -1) {
    idx = lines.findIndex((l) => new RegExp(`\\b${escaped}\\b`, 'i').test(l));
  }
  if (idx === -1) return '';
  const nextLine = lines[idx + 1] ?? '';
  const isNextOption = /^\s*(?:\*\*)?\d+\./.test(nextLine);
  return isNextOption ? lines[idx]! : `${lines[idx]!}\n${nextLine}`;
}

function areAllComponentsDisabled(target: InteractionResult | MockMessage): boolean {
  const rows: Record<string, unknown>[] =
    'replies' in target ? target.replies.flatMap((r) => r.components) : target.components;
  let componentCount = 0;
  for (const row of rows) {
    const children = Array.isArray(row.components)
      ? (row.components as Record<string, unknown>[])
      : [row];
    for (const child of children) {
      if (child && typeof child === 'object') {
        componentCount += 1;
        if (child.disabled !== true) {
          return false;
        }
      }
    }
  }
  return componentCount > 0;
}

describe('Tier 1 Engagement E2E (F4, F5, F6)', () => {
  let harness: E2EHarness;

  beforeEach(async () => {
    harness = await createE2EHarness();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await harness.cleanup();
  });

  describe('F4: XP, Leveling & Daily Streaks', () => {
    it('awards XP on messageCreate, shows progress bar & count in /rank, and awards more XP after cooldown', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      await harness.sendMessage(harness.channels.general, harness.member1, 'Hello community!', {
        createdTimestamp: t0.getTime(),
      });

      const rank1 = await harness.slash('rank', {}, harness.member1);
      expectEmbed(rank1, { title: /rank|member1/i });
      const xp1 = extractRankXp(rank1);
      expect(xp1).toBeGreaterThan(0);
      expectReplyText(rank1, /█|░/);
      expectReplyText(rank1, /%/);
      expectReplyText(rank1, /#1\b/);
      expectReplyText(rank1, /\b1\b/);

      const t1 = new Date(t0.getTime() + 65_000);
      vi.setSystemTime(t1);
      await harness.sendMessage(harness.channels.general, harness.member1, 'Second message after cooldown', {
        createdTimestamp: t1.getTime(),
      });

      const rank2 = await harness.slash('rank', { member: harness.member1 }, harness.member1);
      const xp2 = extractRankXp(rank2);
      expect(xp2).toBeGreaterThan(xp1);
      expectReplyText(rank2, /\b2\b/);
    });

    it('/daily claims daily XP with streak=1, increments on consecutive day, and updates /rank', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));

      const daily1 = await harness.slash('daily', {}, harness.member1);
      expectEmbed(daily1, { description: /streak|daily|xp/i });
      expectReplyText(daily1, /1/);

      const rank1 = await harness.slash('rank', {}, harness.member1);
      const xpAfterDay1 = extractRankXp(rank1);
      expect(xpAfterDay1).toBeGreaterThanOrEqual(100);
      expectReplyText(rank1, /streak/i);
      expectReplyText(rank1, /\b1\b/);

      vi.setSystemTime(new Date('2026-12-02T10:00:00.000Z'));
      const daily2 = await harness.slash('daily', {}, harness.member1);
      expectReplyText(daily2, /\b2\b/);

      const rank2 = await harness.slash('rank', {}, harness.member1);
      expect(extractRankXp(rank2)).toBeGreaterThan(xpAfterDay1);
    });

    it('/xpadmin grant, set, reset update XP/level cleanly and /leaderboard ranks & paginates via gp:lb:', async () => {
      const grantRes = await harness.slash(
        'xpadmin grant',
        { member: harness.member1, amount: 250 },
        harness.admin,
      );
      expectReplyText(grantRes, /250|grant/i);
      expect(extractRankXp(await harness.slash('rank', { member: harness.member1 }, harness.member1))).toBe(250);

      await harness.slash('xpadmin set', { member: harness.member2, xp: 150 }, harness.admin);
      expect(extractRankXp(await harness.slash('rank', { member: harness.member2 }, harness.member2))).toBe(150);

      await harness.slash('xpadmin reset', { member: harness.member1 }, harness.admin);
      expect(extractRankXp(await harness.slash('rank', { member: harness.member1 }, harness.member1))).toBe(0);

      // Seed 12 ranked members so leaderboard has at least 2 pages
      await harness.slash('xpadmin set', { member: harness.member1, xp: 1200 }, harness.admin);
      await harness.slash('xpadmin set', { member: harness.member2, xp: 1100 }, harness.admin);
      await harness.slash('xpadmin set', { member: harness.member3, xp: 1000 }, harness.admin);
      for (let i = 4; i <= 12; i += 1) {
        const u = harness.world.createUser({ username: `lbuser${i}` });
        const m = harness.guild.addMember(u, { roles: [harness.roles.member] });
        await harness.slash('xpadmin set', { member: m, xp: 1000 - i * 50 }, harness.admin);
      }

      const lbPage1 = await harness.slash('leaderboard', { sort: 'xp', page: 1 }, harness.member1);
      expectEmbed(lbPage1, { title: /leaderboard/i });
      expectReplyText(lbPage1, /1,200|1200/);
      expectReplyText(lbPage1, /1,100|1100/);

      const lbButtons = findAllComponentCustomIds(lbPage1, 'gp:lb:');
      const nextBtn = lbButtons.find((id) => id.endsWith(':next')) ?? findComponentCustomId(lbPage1, 'gp:lb:');
      const page2Res = await harness.button(nextBtn, harness.member1);
      expectEmbed(page2Res, { title: /leaderboard/i });
      expectReplyText(page2Res, /lbuser11|lbuser12|450|400/);
    });

    it('/xpconfig reward-add grants role reward on level-up and posts announcement in announce-channel', async () => {
      const cfgAnnounce = await harness.slash(
        'xpconfig announce-channel',
        { channel: harness.channels.welcome },
        harness.admin,
      );
      expectReplyText(cfgAnnounce, /welcome|announce/i);

      const cfgReward = await harness.slash(
        'xpconfig reward-add',
        { level: 1, role: harness.roles.level5 },
        harness.admin,
      );
      expectReplyText(cfgReward, /level 5|reward|1/i);

      await harness.slash('xpadmin set', { member: harness.member1, xp: 90 }, harness.admin);
      expectMemberLacksRole(harness.member1, harness.roles.level5.id);

      await harness.sendMessage(harness.channels.general, harness.member1, 'Trigger level up!');

      expectMemberHasRole(harness.member1, harness.roles.level5.id);
      expectChannelMessage(harness.channels.welcome, /level\s*1|leveled up|member1/i);
    });

    it('/xpconfig reward-remove removes role reward so leveling past that level no longer grants it', async () => {
      await harness.slash(
        'xpconfig reward-add',
        { level: 1, role: harness.roles.level5 },
        harness.admin,
      );
      const remRes = await harness.slash('xpconfig reward-remove', { level: 1 }, harness.admin);
      expectReplyText(remRes, /removed|reward|1/i);

      await harness.slash('xpadmin set', { member: harness.member1, xp: 95 }, harness.admin);
      await harness.sendMessage(harness.channels.general, harness.member1, 'Cross level 1 without reward');

      expect(extractRankXp(await harness.slash('rank', {}, harness.member1))).toBeGreaterThanOrEqual(100);
      expectMemberLacksRole(harness.member1, harness.roles.level5.id);
    });

    it('voiceStateUpdate join -> leave awards proportional voice XP reflected in /rank', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T14:00:00.000Z'));

      await harness.voiceTransition(harness.member1, null, harness.channels.voice1.id);

      vi.setSystemTime(new Date('2026-12-01T14:10:00.000Z'));
      await harness.voiceTransition(harness.member1, harness.channels.voice1.id, null);

      const rankRes = await harness.slash('rank', { member: harness.member1 }, harness.member1);
      expect(extractRankXp(rankRes)).toBeGreaterThan(0);
      expectReplyText(rankRes, /10/);
    });

    it('/daily awards 7-day (+150) and 30-day (+500) milestone bonuses and caps streak multiplier at 30', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });

      let prevXp = 0;
      let day1Gain = 0;
      let day6Gain = 0;
      let day7Gain = 0;
      let day8Gain = 0;
      let day29Gain = 0;
      let day30Gain = 0;
      let day31Gain = 0;

      for (let day = 1; day <= 31; day += 1) {
        vi.setSystemTime(new Date(Date.UTC(2026, 11, day, 10, 0, 0)));
        const dailyRes = await harness.slash('daily', {}, harness.member1);
        expectEmbed(dailyRes, { description: /streak/i });
        expectReplyText(dailyRes, new RegExp(`\\b${day}\\b`));

        if ([1, 5, 6, 7, 8, 28, 29, 30, 31].includes(day)) {
          const rankRes = await harness.slash('rank', { member: harness.member1 }, harness.member1);
          const currentXp = extractRankXp(rankRes);
          const gain = currentXp - prevXp;
          if (day === 1) day1Gain = gain;
          if (day === 6) day6Gain = gain;
          if (day === 7) day7Gain = gain;
          if (day === 8) day8Gain = gain;
          if (day === 29) day29Gain = gain;
          if (day === 30) day30Gain = gain;
          if (day === 31) day31Gain = gain;
          prevXp = currentXp;
        } else {
          // Track cumulative XP directly on milestone-adjacent days
          const rankRes = await harness.slash('rank', { member: harness.member1 }, harness.member1);
          prevXp = extractRankXp(rankRes);
        }
      }

      expect(day1Gain).toBeGreaterThanOrEqual(100);
      expect(day6Gain).toBe(day1Gain + 50);
      // Day 7: base + 7*10 + 150 = day6Gain + 160
      expect(day7Gain).toBe(day6Gain + 160);
      // Day 8: bonus does not repeat
      expect(day8Gain).toBe(day6Gain + 20);
      expect(day29Gain).toBe(day1Gain + 280);
      // Day 30: base + 30*10 + 500 = day29Gain + 510
      expect(day30Gain).toBe(day29Gain + 510);
      // Day 31: min(streak, 30)*10 caps at 300 (= day29Gain + 10)
      expect(day31Gain).toBe(day29Gain + 10);
    });

    it('/leaderboard supports sort: streak ordering and gp:lb:...:prev backward pagination', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });

      // Give member1 highest XP but lowest streak (1), member3 streak 2, member2 lowest XP but highest streak (3)
      await harness.slash('xpadmin set', { member: harness.member1, xp: 5000 }, harness.admin);
      await harness.slash('xpadmin set', { member: harness.member3, xp: 300 }, harness.admin);
      await harness.slash('xpadmin set', { member: harness.member2, xp: 50 }, harness.admin);

      vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'));
      await harness.slash('daily', {}, harness.member1);
      await harness.slash('daily', {}, harness.member2);
      await harness.slash('daily', {}, harness.member3);

      vi.setSystemTime(new Date('2026-12-02T10:00:00.000Z'));
      await harness.slash('daily', {}, harness.member2);
      await harness.slash('daily', {}, harness.member3);

      vi.setSystemTime(new Date('2026-12-03T10:00:00.000Z'));
      await harness.slash('daily', {}, harness.member2);

      // Seed 9 more members so leaderboard has 12 rows (2 pages)
      for (let i = 4; i <= 12; i += 1) {
        const u = harness.world.createUser({ username: `streakuser${i}` });
        const m = harness.guild.addMember(u, { roles: [harness.roles.member] });
        await harness.slash('xpadmin set', { member: m, xp: 400 + i * 10 }, harness.admin);
      }

      const lbStreak1 = await harness.slash(
        'leaderboard',
        { sort: 'streak', page: 1 },
        harness.member1,
      );
      expectEmbed(lbStreak1, { title: /leaderboard/i });
      const streakText = resultAllText(lbStreak1);
      const posOf = (id: string, username: string): number => {
        const byName = streakText.indexOf(username);
        const byId = streakText.indexOf(id);
        return byName !== -1 ? byName : byId;
      };
      const posM2 = posOf(harness.member2.id, harness.member2.user.username);
      const posM3 = posOf(harness.member3.id, harness.member3.user.username);
      expect(posM2).toBeGreaterThanOrEqual(0);
      expect(posM3).toBeGreaterThanOrEqual(0);
      expect(posM2).toBeLessThan(posM3);

      // Navigate forward to page 2 then backward via gp:lb:...:prev to page 1
      const nextBtn = findAllComponentCustomIds(lbStreak1, 'gp:lb:').find((id) =>
        id.endsWith(':next'),
      );
      expect(nextBtn).toBeDefined();
      const page2Res = await harness.button(nextBtn!, harness.member1);
      expectEmbed(page2Res, { title: /leaderboard/i });
      expectReplyText(page2Res, /page\s*2\b|11\.|12\./i);

      const prevBtn = findAllComponentCustomIds(page2Res, 'gp:lb:').find((id) =>
        id.endsWith(':prev'),
      );
      expect(prevBtn).toBeDefined();
      const backToPage1 = await harness.button(prevBtn!, harness.member1);
      expectEmbed(backToPage1, { title: /leaderboard/i });
      const backText = resultAllText(backToPage1);
      const backPosM2 = backText.includes(harness.member2.user.username)
        ? backText.indexOf(harness.member2.user.username)
        : backText.indexOf(harness.member2.id);
      expect(backPosM2).toBeGreaterThanOrEqual(0);
      expectReplyText(backToPage1, /page\s*1\b|1\./i);
    });
  });

  describe('F5: Interactive Polls & Event RSVPs', () => {
    it('/poll create (2-5 options) posts embed + vote/close buttons, voting updates counts, and /poll results shows breakdown', async () => {
      const createRes = await harness.slash(
        'poll create',
        {
          question: 'Favorite editor?',
          options: 'Neovim | VSCode | Emacs',
        },
        harness.member1,
        harness.channels.general,
      );

      const { target, message } = findPostedComponentTarget(
        createRes,
        harness.channels.general,
        'gp:poll:',
      );
      const voteIds = findAllComponentCustomIds(target, 'gp:poll:vote:');
      const closeId = findComponentCustomId(target, 'gp:poll:close:');
      expect(voteIds.length).toBe(3);

      const v1 = await harness.button(voteIds[0]!, harness.member1, message);
      expectReplyText(v1, /Neovim|1/);

      const v2 = await harness.button(voteIds[1]!, harness.member2, message);
      expectReplyText(v2, /VSCode/);

      // Switch member1 vote from option 0 to option 1
      const v1Switch = await harness.button(voteIds[1]!, harness.member1, message);
      expectReplyText(v1Switch, /VSCode/);

      const pollId = extractCustomIdSuffixId(closeId, 'gp:poll:close:');
      const resultsRes = await harness.slash('poll results', { poll_id: pollId }, harness.member1);
      expectEmbed(resultsRes, { title: /Favorite editor/i });
      expectReplyText(resultsRes, /VSCode/);
      expectReplyText(resultsRes, /2/);
    });

    it('/poll create (6-10 options) uses select menu (gp:poll:sel:) and respects multi_select + anonymous flags', async () => {
      const createRes = await harness.slash(
        'poll create',
        {
          question: 'Pick team snacks',
          options: 'Chips | Pretzels | Fruit | Cookies | Nuts | Popcorn',
          multi_select: true,
          anonymous: true,
        },
        harness.member1,
        harness.channels.general,
      );

      const { target, message } = findPostedComponentTarget(
        createRes,
        harness.channels.general,
        'gp:poll:',
      );
      const selectId = findComponentCustomId(target, 'gp:poll:sel:');
      findComponentCustomId(target, 'gp:poll:close:');

      const optionValues = getSelectOptionValues(target);
      const picked = optionValues.length >= 3 ? [optionValues[0]!, optionValues[2]!] : ['0', '2'];

      const selRes = await harness.selectMenu(selectId, picked, harness.member2, message);
      expectReplyText(selRes, /Chips|Fruit/);
      const combined = resultAllText(selRes);
      expect(combined).not.toContain(harness.member2.user.username);
      expect(combined).not.toContain(`<@${harness.member2.id}>`);

      const pollId = extractCustomIdSuffixId(selectId, 'gp:poll:sel:');
      const resultsRes = await harness.slash('poll results', { poll_id: pollId }, harness.member1);
      expectReplyText(resultsRes, /anonymous/i);
      expect(resultAllText(resultsRes)).not.toContain(harness.member2.user.username);
    });

    it('/poll close and gp:poll:close: button close poll and disable interactive components', async () => {
      const createA = await harness.slash(
        'poll create',
        { question: 'Close via button?', options: 'Yes | No' },
        harness.member1,
        harness.channels.general,
      );
      const postedA = findPostedComponentTarget(createA, harness.channels.general, 'gp:poll:');
      const closeBtnIdA = findComponentCustomId(postedA.target, 'gp:poll:close:');
      const closeBtnRes = await harness.button(closeBtnIdA, harness.member1, postedA.message);
      expectReplyText(closeBtnRes, /closed/i);
      expect(areAllComponentsDisabled(postedA.message ?? closeBtnRes)).toBe(true);

      const createB = await harness.slash(
        'poll create',
        { question: 'Close via slash?', options: 'Alpha | Beta' },
        harness.member1,
        harness.channels.general,
      );
      const postedB = findPostedComponentTarget(createB, harness.channels.general, 'gp:poll:');
      const closeBtnIdB = findComponentCustomId(postedB.target, 'gp:poll:close:');
      const pollIdB = extractCustomIdSuffixId(closeBtnIdB, 'gp:poll:close:');

      const slashCloseRes = await harness.slash('poll close', { poll_id: pollIdB }, harness.admin);
      expectReplyText(slashCloseRes, /closed/i);
      const resultsB = await harness.slash('poll results', { poll_id: pollIdB }, harness.member1);
      expectReplyText(resultsB, /closed/i);
    });

    it('/event create posts RSVP buttons, multiple members RSVP, and /event list displays active event', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));

      const createRes = await harness.slash(
        'event create',
        {
          title: 'Community Game Night',
          when: '2h',
          description: 'Co-op matches in voice-1',
          channel: harness.channels.general,
          max_attendees: 10,
          remind_before: '15m',
        },
        harness.member1,
        harness.channels.general,
      );

      const { target, message } = findPostedComponentTarget(
        createRes,
        harness.channels.general,
        'gp:evt:',
      );
      const rsvpIds = findAllComponentCustomIds(target, 'gp:evt:rsvp:');
      const goingId = rsvpIds.find((id) => id.endsWith(':going'));
      const maybeId = rsvpIds.find((id) => id.endsWith(':maybe'));
      const declinedId = rsvpIds.find((id) => id.endsWith(':declined'));
      expect(goingId).toBeDefined();
      expect(maybeId).toBeDefined();
      expect(declinedId).toBeDefined();
      findComponentCustomId(target, 'gp:evt:cancel:');

      const r1 = await harness.button(goingId!, harness.member1, message);
      const r2 = await harness.button(maybeId!, harness.member2, message);
      const r3 = await harness.button(declinedId!, harness.member3, message);
      expectReplyText(r1, /going/i);
      expectReplyText(r2, /maybe/i);
      expectReplyText(r3, /declined/i);

      const listRes = await harness.slash('event list', {}, harness.member1);
      expectEmbed(listRes, { title: /events/i });
      expectReplyText(listRes, /Community Game Night/);
    });

    it('tickScheduler auto-closes expired polls and fires pre-event reminder once (idempotent), and /event cancel cancels event', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      const pollCreate = await harness.slash(
        'poll create',
        { question: 'Timed Poll', options: 'One | Two', duration: '10m' },
        harness.member1,
        harness.channels.general,
      );
      const pollPosted = findPostedComponentTarget(pollCreate, harness.channels.general, 'gp:poll:');
      const pollId = extractCustomIdSuffixId(
        findComponentCustomId(pollPosted.target, 'gp:poll:close:'),
        'gp:poll:close:',
      );

      const evtCreate = await harness.slash(
        'event create',
        {
          title: 'Townhall Briefing',
          when: '30m',
          channel: harness.channels.general,
          remind_before: '10m',
        },
        harness.member1,
        harness.channels.general,
      );
      const evtPosted = findPostedComponentTarget(evtCreate, harness.channels.general, 'gp:evt:');
      const goingId = findAllComponentCustomIds(evtPosted.target, 'gp:evt:rsvp:').find((id) =>
        id.endsWith(':going'),
      )!;
      await harness.button(goingId, harness.member2, evtPosted.message);

      // Tick at +15m: poll expired, event reminder not due yet (due at +20m)
      const t15 = new Date(t0.getTime() + 15 * 60_000);
      vi.setSystemTime(t15);
      await harness.tickScheduler(t15);

      const pollResultsAfterExpiry = await harness.slash(
        'poll results',
        { poll_id: pollId },
        harness.member1,
      );
      expectReplyText(pollResultsAfterExpiry, /closed/i);

      // Tick at +22m: pre-event reminder fires once
      const t22 = new Date(t0.getTime() + 22 * 60_000);
      vi.setSystemTime(t22);
      await harness.tickScheduler(t22);

      expectChannelMessage(harness.channels.general, /Townhall Briefing/);
      const reminderMatchesFirst = harness.channels.general.messagesList.filter(
        (m) =>
          !m.deleted &&
          ((m.content ?? '').includes('Townhall Briefing') ||
            m.embeds.some((e) => JSON.stringify(e).includes('Townhall Briefing'))),
      ).length;

      // Second tick at +25m must be idempotent (no duplicate reminder)
      const t25 = new Date(t0.getTime() + 25 * 60_000);
      vi.setSystemTime(t25);
      await harness.tickScheduler(t25);

      const reminderMatchesSecond = harness.channels.general.messagesList.filter(
        (m) =>
          !m.deleted &&
          ((m.content ?? '').includes('Townhall Briefing') ||
            m.embeds.some((e) => JSON.stringify(e).includes('Townhall Briefing'))),
      ).length;
      expect(reminderMatchesSecond).toBe(reminderMatchesFirst);

      // Create second event and cancel via /event cancel
      const evt2Create = await harness.slash(
        'event create',
        { title: 'Optional Hangout', when: '3h', channel: harness.channels.general },
        harness.member1,
        harness.channels.general,
      );
      const evt2Posted = findPostedComponentTarget(evt2Create, harness.channels.general, 'gp:evt:');
      const evt2Id = extractCustomIdSuffixId(
        findComponentCustomId(evt2Posted.target, 'gp:evt:cancel:'),
        'gp:evt:cancel:',
      );
      const cancelRes = await harness.slash('event cancel', { event_id: evt2Id }, harness.member1);
      expectReplyText(cancelRes, /cancel/i);
    });

    it('gp:evt:cancel: button cancels event and disables RSVP controls', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'));

      const evtCreate = await harness.slash(
        'event create',
        { title: 'Button Cancel Event', when: '2h', channel: harness.channels.general },
        harness.member1,
        harness.channels.general,
      );
      const posted = findPostedComponentTarget(evtCreate, harness.channels.general, 'gp:evt:');
      const cancelBtnId = findComponentCustomId(posted.target, 'gp:evt:cancel:');
      const cancelRes = await harness.button(cancelBtnId, harness.member1, posted.message);
      expectReplyText(cancelRes, /cancel/i);
      expect(areAllComponentsDisabled(posted.message ?? cancelRes)).toBe(true);
    });

    it('toggles an option OFF in a multi_select: true poll when clicked or deselected again', async () => {
      // 1) Button-based multi_select poll (2-5 options): clicking same option button again removes the vote
      const createBtnPoll = await harness.slash(
        'poll create',
        {
          question: 'Pick languages',
          options: 'TypeScript | Rust | Go',
          multi_select: true,
        },
        harness.member1,
        harness.channels.general,
      );
      const postedBtn = findPostedComponentTarget(
        createBtnPoll,
        harness.channels.general,
        'gp:poll:',
      );
      const voteIds = findAllComponentCustomIds(postedBtn.target, 'gp:poll:vote:');
      expect(voteIds.length).toBe(3);

      await harness.button(voteIds[0]!, harness.member1, postedBtn.message);
      await harness.button(voteIds[1]!, harness.member1, postedBtn.message);
      // Click option 0 again to toggle it OFF
      const toggleOffRes = await harness.button(voteIds[0]!, harness.member1, postedBtn.message);
      expect(toggleOffRes.thrownError).toBeNull();
      expect(toggleOffRes.replied).toBe(true);

      const pollIdA = extractCustomIdSuffixId(
        findComponentCustomId(postedBtn.target, 'gp:poll:close:'),
        'gp:poll:close:',
      );
      const resultsA = await harness.slash('poll results', { poll_id: pollIdA }, harness.member1);
      const resAText = resultAllText(resultsA);
      const tsBlock = extractPollOptionBlock(resAText, 'TypeScript');
      const rustBlock = extractPollOptionBlock(resAText, 'Rust');
      const goBlock = extractPollOptionBlock(resAText, 'Go');
      expect(tsBlock).toMatch(/TypeScript/i);
      expect(tsBlock).toMatch(/\b0\s*votes?\b/i);
      expect(rustBlock).toMatch(/Rust/i);
      expect(rustBlock).toMatch(/\b1\s*votes?\b/i);
      expect(goBlock).toMatch(/Go/i);
      expect(goBlock).toMatch(/\b0\s*votes?\b/i);

      // 2) Select-menu multi_select poll (6+ options): re-selecting with subset removes deselected option
      const createSelPoll = await harness.slash(
        'poll create',
        {
          question: 'Pick frameworks',
          options: 'React | Vue | Svelte | Solid | Angular | Qwik',
          multi_select: true,
        },
        harness.member1,
        harness.channels.general,
      );
      const postedSel = findPostedComponentTarget(
        createSelPoll,
        harness.channels.general,
        'gp:poll:',
      );
      const selectId = findComponentCustomId(postedSel.target, 'gp:poll:sel:');
      const optVals = getSelectOptionValues(postedSel.target);
      const val0 = optVals[0] ?? '0';
      const val1 = optVals[1] ?? '1';

      await harness.selectMenu(selectId, [val0, val1], harness.member2, postedSel.message);
      await harness.selectMenu(selectId, [val1], harness.member2, postedSel.message);

      const pollIdB = extractCustomIdSuffixId(selectId, 'gp:poll:sel:');
      const resultsB = await harness.slash('poll results', { poll_id: pollIdB }, harness.member1);
      const resBText = resultAllText(resultsB);
      const reactBlock = extractPollOptionBlock(resBText, 'React');
      const vueBlock = extractPollOptionBlock(resBText, 'Vue');
      expect(reactBlock).toMatch(/React/i);
      expect(reactBlock).toMatch(/\b0\s*votes?\b/i);
      expect(vueBlock).toMatch(/Vue/i);
      expect(vueBlock).toMatch(/\b1\s*votes?\b/i);
    });

    it('toggles an RSVP OFF when clicking the same status button twice and filters /event list by include_past', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      // Capacity-1 event: clicking Going twice toggles RSVP off and frees the slot
      const evtNear = await harness.slash(
        'event create',
        {
          title: 'Early Workshop',
          when: '30m',
          channel: harness.channels.general,
          max_attendees: 1,
        },
        harness.member1,
        harness.channels.general,
      );
      const posted = findPostedComponentTarget(evtNear, harness.channels.general, 'gp:evt:');
      const rsvpIds = findAllComponentCustomIds(posted.target, 'gp:evt:rsvp:');
      const goingId = rsvpIds.find((id) => id.endsWith(':going'))!;
      const maybeId = rsvpIds.find((id) => id.endsWith(':maybe'))!;

      const r1On = await harness.button(goingId, harness.member1, posted.message);
      expectReplyText(r1On, /going/i);

      // Toggle Going OFF by clicking Going again
      const r1Off = await harness.button(goingId, harness.member1, posted.message);
      expect(r1Off.thrownError).toBeNull();
      expect(r1Off.replied).toBe(true);
      expectReplyText(r1Off, /removed|cleared|toggled|updated|rsvp|off|going/i);

      // Slot is now free for member2
      const r2On = await harness.button(goingId, harness.member2, posted.message);
      expectReplyText(r2On, /going/i);

      // Switch member3 from Maybe -> Going? Capacity full -> try Maybe toggle off
      const r3Maybe = await harness.button(maybeId, harness.member3, posted.message);
      expectReplyText(r3Maybe, /maybe/i);
      const r3MaybeOff = await harness.button(maybeId, harness.member3, posted.message);
      expect(r3MaybeOff.thrownError).toBeNull();
      expect(r3MaybeOff.replied).toBe(true);

      // Create second event further in the future, then advance past Early Workshop (30m)
      await harness.slash(
        'event create',
        {
          title: 'Later Meetup',
          when: '3h',
          channel: harness.channels.general,
        },
        harness.member1,
        harness.channels.general,
      );

      vi.setSystemTime(new Date('2026-12-01T13:30:00.000Z'));

      const futureOnlyList = await harness.slash(
        'event list',
        { include_past: false },
        harness.member1,
      );
      expectReplyText(futureOnlyList, /Later Meetup/);
      expect(resultAllText(futureOnlyList)).not.toContain('Early Workshop');

      const allEventsList = await harness.slash(
        'event list',
        { include_past: true },
        harness.member1,
      );
      expectReplyText(allEventsList, /Later Meetup/);
      expectReplyText(allEventsList, /Early Workshop/);
    });
  });

  describe('F6: Smart Reminders & Announcements', () => {
    it('/remind set in Guild (channel and dm targets) is visible in /remind list and delivers on tickScheduler', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      const chRes = await harness.slash(
        'remind set',
        { when: '10m', message: 'Check build pipeline', target: 'channel' },
        harness.member1,
        harness.channels.general,
      );
      expectEphemeral(chRes, true);

      const dmRes = await harness.slash(
        'remind set',
        { when: '10m', message: 'Drink water now', target: 'dm' },
        harness.member1,
        harness.channels.general,
      );
      expectEphemeral(dmRes, true);

      const listRes = await harness.slash('remind list', {}, harness.member1);
      expectEphemeral(listRes, true);
      expectReplyText(listRes, /Check build pipeline/);
      expectReplyText(listRes, /Drink water now/);

      const tEarly = new Date(t0.getTime() + 5 * 60_000);
      vi.setSystemTime(tEarly);
      await harness.tickScheduler(tEarly);
      expect(harness.member1.user.sentDms.length).toBe(0);

      const tDue = new Date(t0.getTime() + 11 * 60_000);
      vi.setSystemTime(tDue);
      await harness.tickScheduler(tDue);

      expectChannelMessage(harness.channels.general, 'Check build pipeline');
      expectDmReceived(harness.member1.user, 'Drink water now');
    });

    it('/remind set in DM context delivers reminder to user DM on tickScheduler', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      const dmSet = await harness.slash(
        'remind set',
        { when: '15m', message: 'Private DM reminder' },
        harness.member1.user,
        null,
      );
      expectReplyText(dmSet, /Private DM reminder|reminder/i);

      const dmList = await harness.slash('remind list', {}, harness.member1.user, null);
      expectReplyText(dmList, /Private DM reminder/);

      const tDue = new Date(t0.getTime() + 16 * 60_000);
      vi.setSystemTime(tDue);
      await harness.tickScheduler(tDue);

      expectDmReceived(harness.member1.user, 'Private DM reminder');
    });

    it('/remind set with repeat: daily delivers first occurrence and reschedules next occurrence for +1 day', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T09:00:00.000Z');
      vi.setSystemTime(t0);

      await harness.slash(
        'remind set',
        { when: '10m', message: 'Daily standup ping', target: 'dm', repeat: 'daily' },
        harness.member1,
      );

      const t1 = new Date(t0.getTime() + 11 * 60_000);
      vi.setSystemTime(t1);
      await harness.tickScheduler(t1);
      expectDmReceived(harness.member1.user, 'Daily standup ping');
      expect(harness.member1.user.sentDms.length).toBe(1);

      const tMid = new Date(t0.getTime() + 12 * 3_600_000);
      vi.setSystemTime(tMid);
      await harness.tickScheduler(tMid);
      expect(harness.member1.user.sentDms.length).toBe(1);

      const tNextDay = new Date(t0.getTime() + 24 * 3_600_000 + 11 * 60_000);
      vi.setSystemTime(tNextDay);
      await harness.tickScheduler(tNextDay);
      expect(harness.member1.user.sentDms.length).toBe(2);
    });

    it('/remind cancel cancels caller reminder, removes it from /remind list, and prevents delivery', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      const setRes = await harness.slash(
        'remind set',
        { when: '10m', message: 'Cancelable reminder', target: 'dm' },
        harness.member1,
      );
      const listBefore = await harness.slash('remind list', {}, harness.member1);
      const reminderId = extractEntityId(setRes, listBefore, 'Cancelable reminder');

      const cancelRes = await harness.slash(
        'remind cancel',
        { reminder_id: reminderId },
        harness.member1,
      );
      expectReplyText(cancelRes, /cancel/i);

      const listAfter = await harness.slash('remind list', {}, harness.member1);
      expect(resultAllText(listAfter)).not.toContain('Cancelable reminder');

      const tDue = new Date(t0.getTime() + 15 * 60_000);
      vi.setSystemTime(tDue);
      await harness.tickScheduler(tDue);
      expect(harness.member1.user.sentDms.length).toBe(0);
    });

    it('/announce schedule -> /announce list -> tickScheduler delivers embed, and /announce cancel prevents delivery', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T12:00:00.000Z');
      vi.setSystemTime(t0);

      const ann1 = await harness.slash(
        'announce schedule',
        {
          channel: harness.channels.welcome,
          when: '20m',
          title: 'Release v2.0',
          message: 'New features are live!',
        },
        harness.admin,
      );
      const ann2 = await harness.slash(
        'announce schedule',
        {
          channel: harness.channels.welcome,
          when: '20m',
          title: 'Aborted Notice',
          message: 'Should never be delivered',
        },
        harness.admin,
      );

      const listRes = await harness.slash('announce list', {}, harness.admin);
      expectReplyText(listRes, /Release v2\.0/);
      expectReplyText(listRes, /Aborted Notice/);

      const cancelId = extractEntityId(ann2, listRes, 'Aborted Notice');
      const cancelRes = await harness.slash(
        'announce cancel',
        { announcement_id: cancelId },
        harness.admin,
      );
      expectReplyText(cancelRes, /cancel/i);
      expect(ann1.replied).toBe(true);

      const tDue = new Date(t0.getTime() + 25 * 60_000);
      vi.setSystemTime(tDue);
      await harness.tickScheduler(tDue);

      expectChannelMessage(harness.channels.welcome, 'New features are live!');
      const aborted = harness.channels.welcome.messagesList.some(
        (m) =>
          !m.deleted &&
          ((m.content ?? '').includes('Should never be delivered') ||
            m.embeds.some((e) => JSON.stringify(e).includes('Should never be delivered'))),
      );
      expect(aborted).toBe(false);
    });

    it('/remind set supports relative "tomorrow HH:MM" respecting guild timezone', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // 2026-12-01 20:00 UTC == 2026-12-01 15:00 America/New_York (EST, UTC-5)
      const t0 = new Date('2026-12-01T20:00:00.000Z');
      vi.setSystemTime(t0);

      await harness.slash('config timezone', { tz: 'America/New_York' }, harness.admin);
      await harness.slash(
        'remind set',
        { when: 'tomorrow 09:00', message: 'NYC morning check-in', target: 'dm' },
        harness.member1,
      );

      // 2026-12-02 09:00 EST == 14:00 UTC. At 13:30 UTC it must not have fired yet.
      const beforeEst = new Date('2026-12-02T13:30:00.000Z');
      vi.setSystemTime(beforeEst);
      await harness.tickScheduler(beforeEst);
      expect(harness.member1.user.sentDms.length).toBe(0);

      const afterEst = new Date('2026-12-02T14:05:00.000Z');
      vi.setSystemTime(afterEst);
      await harness.tickScheduler(afterEst);
      expectDmReceived(harness.member1.user, 'NYC morning check-in');
    });

    it('/remind set supports repeat: weekly and repeat: monthly with month-end clamping (Jan 31 -> Feb 28)', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      // Jan 31, 2027 (non-leap year, Feb 2027 has 28 days)
      const t0 = new Date('2027-01-31T08:00:00.000Z');
      vi.setSystemTime(t0);

      await harness.slash(
        'remind set',
        { when: '1h', message: 'Weekly check-in', target: 'dm', repeat: 'weekly' },
        harness.member1,
      );
      await harness.slash(
        'remind set',
        { when: '1h', message: 'Monthly closeout', target: 'dm', repeat: 'monthly' },
        harness.member2,
      );

      // 1st occurrence at 2027-01-31 09:05 UTC
      const tFirst = new Date('2027-01-31T09:05:00.000Z');
      vi.setSystemTime(tFirst);
      await harness.tickScheduler(tFirst);
      expect(harness.member1.user.sentDms.length).toBe(1);
      expect(harness.member2.user.sentDms.length).toBe(1);

      // Day +6 (Feb 6): weekly not due yet
      const tDay6 = new Date('2027-02-06T09:05:00.000Z');
      vi.setSystemTime(tDay6);
      await harness.tickScheduler(tDay6);
      expect(harness.member1.user.sentDms.length).toBe(1);

      // Day +7 (Feb 7): weekly 2nd occurrence fires
      const tDay7 = new Date('2027-02-07T09:05:00.000Z');
      vi.setSystemTime(tDay7);
      await harness.tickScheduler(tDay7);
      expect(harness.member1.user.sentDms.length).toBe(2);

      // Feb 27: monthly not due yet
      const tFeb27 = new Date('2027-02-27T09:05:00.000Z');
      vi.setSystemTime(tFeb27);
      await harness.tickScheduler(tFeb27);
      expect(harness.member2.user.sentDms.length).toBe(1);

      // Feb 28 (clamped from Jan 31): monthly 2nd occurrence fires
      const tFeb28 = new Date('2027-02-28T09:05:00.000Z');
      vi.setSystemTime(tFeb28);
      await harness.tickScheduler(tFeb28);
      expect(harness.member2.user.sentDms.length).toBe(2);
    });

    it('/announce schedule with repeat: daily and repeat: weekly fires and reschedules on tickScheduler', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const t0 = new Date('2026-12-01T10:00:00.000Z');
      vi.setSystemTime(t0);

      await harness.slash(
        'announce schedule',
        {
          channel: harness.channels.welcome,
          when: '10m',
          title: 'Daily Standup',
          message: 'Share your daily progress!',
          repeat: 'daily',
        },
        harness.admin,
      );
      await harness.slash(
        'announce schedule',
        {
          channel: harness.channels.general,
          when: '10m',
          title: 'Weekly Digest',
          message: 'Weekly community summary!',
          repeat: 'weekly',
        },
        harness.admin,
      );

      const countInChannel = (ch: MockTextChannel, needle: string): number =>
        ch.messagesList.filter(
          (m) =>
            !m.deleted &&
            ((m.content ?? '').includes(needle) ||
              m.embeds.some((e) => JSON.stringify(e).includes(needle))),
        ).length;

      // 1st occurrence at 2026-12-01 10:11 UTC
      const t1 = new Date('2026-12-01T10:11:00.000Z');
      vi.setSystemTime(t1);
      await harness.tickScheduler(t1);
      expect(countInChannel(harness.channels.welcome, 'Share your daily progress!')).toBe(1);
      expect(countInChannel(harness.channels.general, 'Weekly community summary!')).toBe(1);

      // Same day later: no extra fire
      const tSameDay = new Date('2026-12-01T20:00:00.000Z');
      vi.setSystemTime(tSameDay);
      await harness.tickScheduler(tSameDay);
      expect(countInChannel(harness.channels.welcome, 'Share your daily progress!')).toBe(1);
      expect(countInChannel(harness.channels.general, 'Weekly community summary!')).toBe(1);

      // Next day (Dec 2): daily fires 2nd time, weekly still at 1
      const tNextDay = new Date('2026-12-02T10:11:00.000Z');
      vi.setSystemTime(tNextDay);
      await harness.tickScheduler(tNextDay);
      expect(countInChannel(harness.channels.welcome, 'Share your daily progress!')).toBe(2);
      expect(countInChannel(harness.channels.general, 'Weekly community summary!')).toBe(1);

      // +7 days (Dec 8): weekly fires 2nd time
      const tNextWeek = new Date('2026-12-08T10:11:00.000Z');
      vi.setSystemTime(tNextWeek);
      await harness.tickScheduler(tNextWeek);
      expect(countInChannel(harness.channels.general, 'Weekly community summary!')).toBe(2);
    });
  });
});
