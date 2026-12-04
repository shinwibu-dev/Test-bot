import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createE2EHarness,
  expectChannelMessage,
  expectDmReceived,
  expectEmbed,
  expectEphemeral,
  expectErrorReply,
  expectReplyText,
  type E2EHarness,
  type InteractionResult,
} from './harness/index.js';

function getCombinedReplyText(result: InteractionResult): string {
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

function extractEntityId(
  result: InteractionResult,
  kind: 'case' | 'note',
): string | number {
  const text = getCombinedReplyText(result);
  const sanitized = text.replace(
    /<#[0-9]+>|<@!?[0-9]+>|<@&[0-9]+>|<t:[0-9]+(?::[A-Za-z])?>/g,
    '',
  );
  const specific = new RegExp(
    `\\b(?:${kind}\\s*id|id)[*_]*\\s*[:#][*_\\s\`#]*([A-Za-z0-9_-]+)`,
    'i',
  ).exec(sanitized);
  if (specific?.[1]) {
    const raw = specific[1];
    return /^\d+$/.test(raw) ? Number(raw) : raw;
  }
  const kindHash = new RegExp(`\\b${kind}\\s*#\\s*([A-Za-z0-9_-]+)`, 'i').exec(
    sanitized,
  );
  if (kindHash?.[1]) {
    const raw = kindHash[1];
    return /^\d+$/.test(raw) ? Number(raw) : raw;
  }
  const hashMatch = /#([A-Za-z0-9_-]*\d[A-Za-z0-9_-]*)\b/.exec(sanitized);
  if (hashMatch?.[1]) {
    const raw = hashMatch[1];
    return /^\d+$/.test(raw) ? Number(raw) : raw;
  }
  throw new Error(`Could not extract ${kind} ID from reply:\n${text}`);
}

describe('Tier 1 — F11: Auto-Moderation & Active Moderation', () => {
  let harness: E2EHarness;

  beforeEach(async () => {
    harness = await createE2EHarness();
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('blocks words on messageCreate and messageUpdate, records mod case, and allows word-remove', async () => {
    const logRes = await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );
    expectReplyText(logRes, /log channel/i);

    const addRes = await harness.slash(
      'automod word-add',
      { word: 'badword' },
      harness.admin,
    );
    expectReplyText(addRes, /badword/i);

    const toggleRes = await harness.slash(
      'automod toggle',
      { rule: 'words', enabled: true },
      harness.admin,
    );
    expectReplyText(toggleRes, /words/i);

    const cleanMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Hello community, great day today!',
    );
    expect(cleanMsg.deleted).toBe(false);

    const blockedMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'This message contains BADWORD inside it',
    );
    expect(blockedMsg.deleted).toBe(true);

    await harness.editMessage(
      harness.channels.general,
      cleanMsg,
      'Edited to include badword now',
    );
    expect(cleanMsg.deleted).toBe(true);

    expectChannelMessage(harness.channels.logs, /automod|word|badword/i);

    const modlogRes = await harness.slash(
      'modlog',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(modlogRes, /automod/i);

    const removeRes = await harness.slash(
      'automod word-remove',
      { word: 'badword' },
      harness.admin,
    );
    expectReplyText(removeRes, /badword/i);

    const afterRemoveMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Now badword is no longer blocked',
    );
    expect(afterRemoveMsg.deleted).toBe(false);
  });

  it('detects rapid spam bursts within configured window, deletes trigger message, and records mod case', async () => {
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );
    const toggleRes = await harness.slash(
      'automod toggle',
      { rule: 'spam', enabled: true },
      harness.admin,
    );
    expectReplyText(toggleRes, /spam/i);

    const spamCfgRes = await harness.slash(
      'automod spam',
      { max_messages: 3, window_seconds: 10 },
      harness.admin,
    );
    expectReplyText(spamCfgRes, /3/);

    const baseTs = Date.now();
    const m1 = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'spam burst 1',
      { createdTimestamp: baseTs },
    );
    const m2 = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'spam burst 2',
      { createdTimestamp: baseTs + 500 },
    );
    const m3 = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'spam burst 3',
      { createdTimestamp: baseTs + 1000 },
    );
    const m4 = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'spam burst 4',
      { createdTimestamp: baseTs + 1500 },
    );

    expect(m1.deleted).toBe(false);
    expect([m2, m3, m4].some((m) => m.deleted)).toBe(true);

    expectChannelMessage(harness.channels.logs, /automod|spam/i);

    const modlogRes = await harness.slash(
      'modlog',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(modlogRes, /automod|spam/i);
  });

  it('displays active rules in /automod status and enforces invites, caps, mentions, and exempt-channel', async () => {
    await harness.slash('automod toggle', { rule: 'invites', enabled: true }, harness.admin);
    await harness.slash('automod toggle', { rule: 'caps', enabled: true }, harness.admin);
    await harness.slash('automod toggle', { rule: 'mentions', enabled: true }, harness.admin);
    await harness.slash(
      'automod exempt-channel',
      { channel: harness.channels.exemptMod, exempt: true },
      harness.admin,
    );

    const statusRes = await harness.slash('automod status', {}, harness.admin);
    expectEmbed(statusRes, { title: /automod/i });
    const statusText = getCombinedReplyText(statusRes);
    expect(statusText).toMatch(/invites/i);
    expect(statusText).toMatch(/caps/i);
    expect(statusText).toMatch(/mentions/i);
    expect(statusText).toContain(harness.channels.exemptMod.id);

    const inviteMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Come join https://discord.gg/guildpulse123 right now!',
    );
    expect(inviteMsg.deleted).toBe(true);

    const capsMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'WHY IS EVERYONE SHOUTING RIGHT NOW IN GENERAL CHAT',
    );
    expect(capsMsg.deleted).toBe(true);

    const mentionsMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      '<@101> <@102> <@103> <@104> <@105> <@106> look here',
    );
    expect(mentionsMsg.deleted).toBe(true);

    const exemptInvite = await harness.sendMessage(
      harness.channels.exemptMod,
      harness.member1,
      'Partner invite https://discord.gg/partner999',
    );
    expect(exemptInvite.deleted).toBe(false);
  });

  it('issues warning via /warn, DMs target, logs to #logs, lists in /warnings, and clears via /clearwarn', async () => {
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );

    const warnRes = await harness.slash(
      'warn',
      { member: harness.member1, reason: 'Off-topic spam after reminder' },
      harness.moderator,
    );
    expectReplyText(warnRes, /warn/i);
    expectReplyText(warnRes, /Off-topic spam after reminder/i);
    const caseId = extractEntityId(warnRes, 'case');

    expectDmReceived(harness.member1.user, /Off-topic spam after reminder/i);
    expectChannelMessage(harness.channels.logs, /Off-topic spam after reminder/i);

    const listRes = await harness.slash(
      'warnings',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(listRes, /Off-topic spam after reminder/i);
    expectReplyText(listRes, String(caseId));

    const clearRes = await harness.slash(
      'clearwarn',
      { case_id: caseId },
      harness.moderator,
    );
    expectReplyText(clearRes, new RegExp(`cleared|removed|${caseId}`, 'i'));

    const afterClearRes = await harness.slash(
      'warnings',
      { member: harness.member1 },
      harness.moderator,
    );
    const afterText = getCombinedReplyText(afterClearRes);
    if (!/cleared/i.test(afterText)) {
      expect(afterText).not.toContain('Off-topic spam after reminder');
    }
    expect(afterText).toMatch(/no (?:active )?warnings|none|0|cleared/i);
  });

  it('applies timeout on target member via /timeout, logs to #logs, and records audit history in /modlog', async () => {
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );

    const beforeMs = Date.now();
    const timeoutRes = await harness.slash(
      'timeout',
      {
        member: harness.member1,
        duration: '15m',
        reason: 'Repeated heated arguments',
      },
      harness.moderator,
    );
    expectReplyText(timeoutRes, /timed out|timeout/i);
    expectReplyText(timeoutRes, /Repeated heated arguments/i);

    expect(harness.member1.communicationDisabledUntil).not.toBeNull();
    const untilMs = harness.member1.communicationDisabledUntil!.getTime();
    expect(untilMs).toBeGreaterThan(beforeMs + 14 * 60_000);
    expect(untilMs).toBeLessThan(beforeMs + 16 * 60_000);

    expectChannelMessage(harness.channels.logs, /Repeated heated arguments/i);

    const modlogRes = await harness.slash(
      'modlog',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(modlogRes, /timeout/i);
    expectReplyText(modlogRes, /Repeated heated arguments/i);
  });

  it('purges requested messages with and without member filter and returns ephemeral deleted count', async () => {
    const m1a = await harness.sendMessage(harness.channels.general, harness.member1, 'm1 first');
    const m2a = await harness.sendMessage(harness.channels.general, harness.member2, 'm2 first');
    const m1b = await harness.sendMessage(harness.channels.general, harness.member1, 'm1 second');
    const m2b = await harness.sendMessage(harness.channels.general, harness.member2, 'm2 second');
    const m1c = await harness.sendMessage(harness.channels.general, harness.member1, 'm1 third');

    const filteredRes = await harness.slash(
      'purge',
      { count: 5, member: harness.member1 },
      harness.moderator,
      harness.channels.general,
    );
    expectEphemeral(filteredRes, true);
    expectReplyText(filteredRes, /\b3\b/);
    expect(m1a.deleted).toBe(true);
    expect(m1b.deleted).toBe(true);
    expect(m1c.deleted).toBe(true);
    expect(m2a.deleted).toBe(false);
    expect(m2b.deleted).toBe(false);

    const m1d = await harness.sendMessage(harness.channels.general, harness.member1, 'm1 fourth');
    const m1e = await harness.sendMessage(harness.channels.general, harness.member1, 'm1 fifth');

    const bulkRes = await harness.slash(
      'purge',
      { count: 2 },
      harness.moderator,
      harness.channels.general,
    );
    expectEphemeral(bulkRes, true);
    expectReplyText(bulkRes, /\b2\b/);
    expect(m1d.deleted).toBe(true);
    expect(m1e.deleted).toBe(true);
    expect(m2a.deleted).toBe(false);
    expect(m2b.deleted).toBe(false);
  });

  it('enforces AutoMod links rule on messageCreate and messageUpdate while allowing safe non-link text', async () => {
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );
    const toggleOn = await harness.slash(
      'automod toggle',
      { rule: 'links', enabled: true },
      harness.admin,
    );
    expectReplyText(toggleOn, /links/i);

    const statusRes = await harness.slash('automod status', {}, harness.admin);
    expectEmbed(statusRes, { title: /automod/i });
    expect(getCombinedReplyText(statusRes)).toMatch(/links/i);

    const safeMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Check out the release notes for version 2.4 in the announcements channel.',
    );
    expect(safeMsg.deleted).toBe(false);

    const blockedUrlMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Claim free rewards at https://example.com/claim-now before midnight!',
    );
    expect(blockedUrlMsg.deleted).toBe(true);

    await harness.editMessage(
      harness.channels.general,
      safeMsg,
      'Updated message with external link http://promo.example.org/deal',
    );
    expect(safeMsg.deleted).toBe(true);

    expectChannelMessage(harness.channels.logs, /automod|link/i);
    const modlogRes = await harness.slash(
      'modlog',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(modlogRes, /automod|link/i);

    const toggleOff = await harness.slash(
      'automod toggle',
      { rule: 'links', enabled: false },
      harness.admin,
    );
    expectReplyText(toggleOff, /links/i);

    const allowedAfterDisable = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Allowed link now: https://example.com/docs',
    );
    expect(allowedAfterDisable.deleted).toBe(false);
  });

  it('escalates repeated AutoMod violations to auto-timeout when auto_timeout_threshold is reached', async () => {
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );
    const addRes = await harness.slash(
      'automod word-add',
      { word: 'escalationterm' },
      harness.admin,
    );
    expectReplyText(addRes, /escalationterm/i);
    const toggleRes = await harness.slash(
      'automod toggle',
      { rule: 'words', enabled: true },
      harness.admin,
    );
    expectReplyText(toggleRes, /words/i);

    const statusRes = await harness.slash('automod status', {}, harness.admin);
    expectEmbed(statusRes, { title: /automod/i });
    const statusText = getCombinedReplyText(statusRes);
    const thresholdMatch =
      /(?:auto[-_\s]?timeout(?:\s*threshold)?|escalation(?:\s*threshold)?|timeout\s*threshold)\D{0,20}(\d+)/i.exec(
        statusText,
      );
    const parsedThreshold = thresholdMatch?.[1] ? Number(thresholdMatch[1]) : 5;
    const maxAttempts = Math.min(Math.max(parsedThreshold, 5), 15);

    expect(harness.member1.isCommunicationDisabled()).toBe(false);

    const baseTs = Date.now();
    for (let i = 1; i <= maxAttempts; i += 1) {
      const badMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        `Violation ${i} containing escalationterm`,
        { createdTimestamp: baseTs + i * 30_000 },
      );
      expect(badMsg.deleted).toBe(true);
      if (harness.member1.isCommunicationDisabled()) {
        break;
      }
    }

    expect(harness.member1.isCommunicationDisabled()).toBe(true);
    expect(harness.member1.communicationDisabledUntil).not.toBeNull();
    expect(harness.member1.communicationDisabledUntil!.getTime()).toBeGreaterThan(Date.now());

    expectChannelMessage(harness.channels.logs, /timeout|escalat|automod/i);
    const modlogRes = await harness.slash(
      'modlog',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(modlogRes, /automod|timeout/i);
  });

  it('paginates /modlog cleanly across more than 10 cases', async () => {
    const labels: string[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const label = `ModlogPageCase-${String(i).padStart(2, '0')}`;
      labels.push(label);
      const warnRes = await harness.slash(
        'warn',
        { member: harness.member1, reason: label },
        harness.moderator,
      );
      expectReplyText(warnRes, new RegExp(label));
    }

    const page1Res = await harness.slash(
      'modlog',
      { member: harness.member1, page: 1 },
      harness.moderator,
    );
    expect(page1Res.thrownError).toBeNull();
    expect(page1Res.replied).toBe(true);
    const page1Text = getCombinedReplyText(page1Res);

    const page2Res = await harness.slash(
      'modlog',
      { member: harness.member1, page: 2 },
      harness.moderator,
    );
    expect(page2Res.thrownError).toBeNull();
    expect(page2Res.replied).toBe(true);
    const page2Text = getCombinedReplyText(page2Res);

    expect(page2Text).not.toBe(page1Text);

    const inPage1 = labels.filter((l) => page1Text.includes(l));
    const inPage2 = labels.filter((l) => page2Text.includes(l));

    expect(inPage1.length).toBeGreaterThanOrEqual(5);
    expect(inPage1.length).toBeLessThanOrEqual(10);
    expect(inPage2.length).toBeGreaterThanOrEqual(2);
    expect(inPage1.some((l) => inPage2.includes(l))).toBe(false);
    expect(page1Text).toMatch(/page\s*1|\b1\s*\/\s*[23]\b/i);
    expect(page2Text).toMatch(/page\s*2|\b2\s*\/\s*[23]\b/i);
  });
});

describe('Tier 1 — F12: Server FAQ Tags & Personal Notes', () => {
  let harness: E2EHarness;

  beforeEach(async () => {
    harness = await createE2EHarness();
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('creates an FAQ tag via /tag create and posts content while incrementing usage on /tag get', async () => {
    const createRes = await harness.slash(
      'tag create',
      {
        name: 'rules',
        content: 'Be kind, keep discussions constructive, and follow Discord ToS.',
      },
      harness.moderator,
    );
    expectReplyText(createRes, /rules/i);

    const getRes1 = await harness.slash(
      'tag get',
      { name: 'rules' },
      harness.member1,
    );
    expectEphemeral(getRes1, false);
    expectReplyText(getRes1, /Be kind, keep discussions constructive, and follow Discord ToS\./);

    const getRes2 = await harness.slash(
      'tag get',
      { name: 'rules' },
      harness.member2,
    );
    expectReplyText(getRes2, /Be kind, keep discussions constructive/);

    const infoRes = await harness.slash(
      'tag info',
      { name: 'rules' },
      harness.member1,
    );
    expectReplyText(infoRes, /\b2\b/);
  });

  it('lists guild tags via /tag list and shows author, created timestamp, and uses via /tag info', async () => {
    await harness.slash(
      'tag create',
      { name: 'getting-started', content: 'Check #welcome and pick your roles!' },
      harness.moderator,
    );
    await harness.slash(
      'tag create',
      { name: 'support', content: 'Open a ticket in #tickets for help.' },
      harness.admin,
    );

    await harness.slash('tag get', { name: 'getting-started' }, harness.member1);
    await harness.slash('tag get', { name: 'getting-started' }, harness.member2);
    await harness.slash('tag get', { name: 'getting-started' }, harness.member3);

    const listRes = await harness.slash('tag list', {}, harness.member1);
    const listText = getCombinedReplyText(listRes);
    expect(listText).toContain('getting-started');
    expect(listText).toContain('support');

    const infoRes = await harness.slash(
      'tag info',
      { name: 'getting-started' },
      harness.member1,
    );
    const infoText = getCombinedReplyText(infoRes);
    expect(infoText).toMatch(
      new RegExp(`${harness.moderator.id}|${harness.moderator.user.username}`, 'i'),
    );
    expect(infoText).toMatch(/<t:\d+[:>]|20\d{2}-|created/i);
    expect(infoText).toMatch(/\b3\b/);
  });

  it('deletes a tag by creator or ManageMessages user so subsequent /tag get returns NotFound', async () => {
    await harness.slash(
      'tag create',
      { name: 'temp-faq', content: 'Temporary FAQ entry.' },
      harness.moderator,
    );
    const delByCreator = await harness.slash(
      'tag delete',
      { name: 'temp-faq' },
      harness.moderator,
    );
    expectReplyText(delByCreator, /deleted|removed/i);

    const missingAfterCreatorDel = await harness.slash(
      'tag get',
      { name: 'temp-faq' },
      harness.member1,
    );
    expectErrorReply(missingAfterCreatorDel, /not found|does not exist|no tag/i);

    await harness.slash(
      'tag create',
      { name: 'mod-faq', content: 'Created by moderator.' },
      harness.moderator,
    );
    const delByAdmin = await harness.slash(
      'tag delete',
      { name: 'mod-faq' },
      harness.admin,
    );
    expectReplyText(delByAdmin, /deleted|removed/i);

    const missingAfterAdminDel = await harness.slash(
      'tag get',
      { name: 'mod-faq' },
      harness.member1,
    );
    expectErrorReply(missingAfterAdminDel, /not found|does not exist|no tag/i);
  });

  it('saves personal note ephemerally in a guild via /note add without posting publicly', async () => {
    const beforeCount = harness.channels.general.messagesList.length;

    const addRes = await harness.slash(
      'note add',
      {
        title: 'Release Checklist',
        content: 'Verify migrations and run E2E suite before tagging release.',
      },
      harness.member1,
      harness.channels.general,
    );

    expectEphemeral(addRes, true);
    expectReplyText(addRes, /Release Checklist/i);
    expect(harness.channels.general.messagesList.length).toBe(beforeCount);
  });

  it('retrieves personal notes via /note list and /note get in both Guild and DM contexts', async () => {
    const addRes = await harness.slash(
      'note add',
      {
        title: 'Server Bookmark',
        content: 'Deploy command runs via npm run deploy-commands.',
      },
      harness.member1,
      harness.channels.general,
    );
    expectEphemeral(addRes, true);
    const noteId = extractEntityId(addRes, 'note');

    const guildListRes = await harness.slash(
      'note list',
      {},
      harness.member1,
      harness.channels.general,
    );
    expectEphemeral(guildListRes, true);
    expectReplyText(guildListRes, /Server Bookmark/i);

    const guildGetRes = await harness.slash(
      'note get',
      { query: String(noteId) },
      harness.member1,
      harness.channels.general,
    );
    expectEphemeral(guildGetRes, true);
    expectReplyText(guildGetRes, /npm run deploy-commands/i);

    const dmListRes = await harness.slash(
      'note list',
      {},
      harness.member1.user,
      null,
    );
    expectReplyText(dmListRes, /Server Bookmark/i);

    const dmGetRes = await harness.slash(
      'note get',
      { query: 'Server Bookmark' },
      harness.member1.user,
      null,
    );
    expectReplyText(dmGetRes, /npm run deploy-commands/i);
  });

  it('deletes caller note via /note delete so /note list and /note get no longer return it', async () => {
    const addRes = await harness.slash(
      'note add',
      {
        title: 'Groceries',
        content: 'Coffee beans, oat milk, and sourdough.',
      },
      harness.member1,
    );
    expectEphemeral(addRes, true);
    const noteId = extractEntityId(addRes, 'note');

    const delRes = await harness.slash(
      'note delete',
      { note_id: noteId },
      harness.member1,
    );
    expectEphemeral(delRes, true);
    expectReplyText(delRes, /deleted|removed/i);

    const listRes = await harness.slash('note list', {}, harness.member1);
    expectEphemeral(listRes, true);
    expect(getCombinedReplyText(listRes)).not.toContain('Groceries');

    const getRes = await harness.slash(
      'note get',
      { query: 'Groceries' },
      harness.member1,
    );
    expectErrorReply(getRes, /not found|no note/i);
  });
});
