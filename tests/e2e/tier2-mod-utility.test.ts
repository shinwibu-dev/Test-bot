import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createE2EHarness,
  expectChannelMessage,
  expectEphemeral,
  expectErrorReply,
  expectReplyText,
  MockPermissions,
  type E2EHarness,
  type InteractionResult,
  type SlashOptionsInput,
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

function expectDomainError(result: InteractionResult, matcher?: string | RegExp): void {
  expectErrorReply(result, matcher);
  const text = getCombinedReplyText(result);
  expect(text).not.toContain('UNKNOWN_COMMAND');
  expect(text).not.toContain('UNKNOWN_COMPONENT');
}

describe('Tier 2 — F11: Moderation Boundary, Error & Resilience Cases', () => {
  let harness: E2EHarness;

  beforeEach(async () => {
    harness = await createE2EHarness();
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('exempts admin, moderator, bot, and exempt-channel messages from AutoMod deletion', async () => {
    await harness.slash('automod word-add', { word: 'forbidden' }, harness.admin);
    await harness.slash('automod toggle', { rule: 'words', enabled: true }, harness.admin);
    await harness.slash(
      'automod exempt-channel',
      { channel: harness.channels.exemptMod, exempt: true },
      harness.admin,
    );

    const adminMsg = await harness.sendMessage(
      harness.channels.general,
      harness.admin,
      'Admin testing forbidden word',
    );
    const modMsg = await harness.sendMessage(
      harness.channels.general,
      harness.moderator,
      'Moderator testing forbidden word',
    );
    const botMsg = await harness.sendMessage(
      harness.channels.general,
      harness.botMember,
      'Bot message mentioning forbidden word',
    );
    const exemptChannelMsg = await harness.sendMessage(
      harness.channels.exemptMod,
      harness.member1,
      'Member in exempt channel using forbidden word',
    );
    const enforcedMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Member in general using forbidden word',
    );

    expect(adminMsg.deleted).toBe(false);
    expect(modMsg.deleted).toBe(false);
    expect(botMsg.deleted).toBe(false);
    expect(exemptChannelMsg.deleted).toBe(false);
    expect(enforcedMsg.deleted).toBe(true);
  });

  it('rejects /warn and /timeout targeting owner, self, botMember, equal role, or higher role (hierarchy error)', async () => {
    const mod2User = harness.world.createUser({ username: 'moderator2' });
    const mod2 = harness.guild.addMember(mod2User, { roles: [harness.roles.moderator] });
    const execUser = harness.world.createUser({ username: 'executive' });
    const execMember = harness.guild.addMember(execUser, {
      roles: [harness.roles.higherThanBot],
    });

    const warnTargets = [
      harness.owner,
      harness.moderator,
      harness.botMember,
      harness.admin,
      mod2,
    ];
    for (const target of warnTargets) {
      const res = await harness.slash(
        'warn',
        { member: target, reason: 'Hierarchy check' },
        harness.moderator,
      );
      expectErrorReply(res, /hierarchy|role|owner|yourself|self|bot|higher|cannot/i);
    }

    const timeoutTargets = [
      harness.owner,
      harness.moderator,
      harness.botMember,
      harness.admin,
      mod2,
    ];
    for (const target of timeoutTargets) {
      const res = await harness.slash(
        'timeout',
        { member: target, duration: '5m', reason: 'Hierarchy timeout check' },
        harness.moderator,
      );
      expectErrorReply(res, /hierarchy|role|owner|yourself|self|bot|higher|cannot/i);
      expect(target.communicationDisabledUntil).toBeNull();
    }

    const adminVsHigherThanBot = await harness.slash(
      'timeout',
      { member: execMember, duration: '5m', reason: 'Above bot role check' },
      harness.admin,
    );
    expectErrorReply(adminVsHigherThanBot, /hierarchy|bot|role|higher|cannot/i);
    expect(execMember.communicationDisabledUntil).toBeNull();
  });

  it('enforces guild-only and permission guards on /warn, /timeout, /purge, /modlog, and /automod', async () => {
    const dmCommands: Array<{ path: string; opts: SlashOptionsInput }> = [
      { path: 'warn', opts: { member: harness.member2, reason: 'dm test' } },
      { path: 'timeout', opts: { member: harness.member2, duration: '5m', reason: 'dm test' } },
      { path: 'purge', opts: { count: 5 } },
      { path: 'modlog', opts: {} },
      { path: 'automod status', opts: {} },
      { path: 'warnings', opts: {} },
      { path: 'clearwarn', opts: { case_id: 1 } },
    ];

    for (const cmd of dmCommands) {
      const dmRes = await harness.slash(cmd.path, cmd.opts, harness.admin.user, null);
      expectErrorReply(dmRes, /server|guild/i);
    }

    const unauthCommands: Array<{ path: string; opts: SlashOptionsInput }> = [
      { path: 'warn', opts: { member: harness.member2, reason: 'no perms' } },
      { path: 'timeout', opts: { member: harness.member2, duration: '5m', reason: 'no perms' } },
      { path: 'purge', opts: { count: 5 } },
      { path: 'modlog', opts: {} },
      { path: 'automod status', opts: {} },
      { path: 'automod toggle', opts: { rule: 'words', enabled: true } },
      { path: 'clearwarn', opts: { case_id: 1 } },
    ];

    for (const cmd of unauthCommands) {
      const permRes = await harness.slash(cmd.path, cmd.opts, harness.member1);
      expectErrorReply(permRes, /permission|allowed|missing|moderate|manage/i);
    }
  });

  it('validates /timeout duration bounds (1m..28d), /purge count bounds (1..100), and non-empty reasons', async () => {
    const tooShortTimeout = await harness.slash(
      'timeout',
      { member: harness.member1, duration: '10s', reason: 'Too short' },
      harness.moderator,
    );
    expectErrorReply(tooShortTimeout, /duration|1m|minute|28d|between|range|invalid/i);
    expect(harness.member1.communicationDisabledUntil).toBeNull();

    const tooLongTimeout = await harness.slash(
      'timeout',
      { member: harness.member1, duration: '30d', reason: 'Too long' },
      harness.moderator,
    );
    expectErrorReply(tooLongTimeout, /duration|1m|28d|day|between|range|invalid/i);
    expect(harness.member1.communicationDisabledUntil).toBeNull();

    const badDuration = await harness.slash(
      'timeout',
      { member: harness.member1, duration: 'forever', reason: 'Invalid duration' },
      harness.moderator,
    );
    expectErrorReply(badDuration, /duration|invalid|parse|format/i);

    const emptyTimeoutReason = await harness.slash(
      'timeout',
      { member: harness.member1, duration: '5m', reason: '   ' },
      harness.moderator,
    );
    expectErrorReply(emptyTimeoutReason, /reason|empty|blank|required/i);
    expect(harness.member1.communicationDisabledUntil).toBeNull();

    const emptyWarnReason = await harness.slash(
      'warn',
      { member: harness.member1, reason: '   ' },
      harness.moderator,
    );
    expectErrorReply(emptyWarnReason, /reason|empty|blank|required/i);

    const purgeZero = await harness.slash(
      'purge',
      { count: 0 },
      harness.moderator,
      harness.channels.general,
    );
    expectErrorReply(purgeZero, /count|1|100|between|range|invalid/i);

    const purgeTooMany = await harness.slash(
      'purge',
      { count: 101 },
      harness.moderator,
      harness.channels.general,
    );
    expectErrorReply(purgeTooMany, /count|1|100|between|range|invalid/i);
  });

  it('rejects /clearwarn on missing or cross-guild case_id and restricts /warnings for other members', async () => {
    const guild2 = harness.createGuild('Other Guild', 'guild-2');
    const g2WarnRes = await harness.slash(
      'warn',
      { member: guild2.member1, reason: 'Guild 2 warning' },
      guild2.moderator,
      guild2.channels.general,
    );
    expectReplyText(g2WarnRes, /warn/i);
    const g2CaseId = extractEntityId(g2WarnRes, 'case');

    const crossGuildClear = await harness.slash(
      'clearwarn',
      { case_id: g2CaseId },
      harness.moderator,
    );
    expectErrorReply(crossGuildClear, /not found|no case|invalid/i);

    const missingClear = await harness.slash(
      'clearwarn',
      { case_id: 999999 },
      harness.moderator,
    );
    expectErrorReply(missingClear, /not found|no case|invalid/i);

    await harness.slash(
      'warn',
      { member: harness.member1, reason: 'Guild 1 self check' },
      harness.moderator,
    );

    const otherWarningsByMember = await harness.slash(
      'warnings',
      { member: harness.member2 },
      harness.member1,
    );
    expectErrorReply(otherWarningsByMember, /permission|own|moderate/i);

    const ownWarnings = await harness.slash('warnings', {}, harness.member1);
    expectReplyText(ownWarnings, /Guild 1 self check/i);
  });

  it('persists mod cases cleanly when message.delete fails or target DMs are blocked', async () => {
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );
    await harness.slash('automod word-add', { word: 'badword' }, harness.admin);
    await harness.slash('automod toggle', { rule: 'words', enabled: true }, harness.admin);

    harness.faults.failNextDelete(new Error('Missing Permissions (50013)'));
    const msg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Message triggering automod while delete fails with badword',
    );
    expect(msg.deleted).toBe(false);

    expectChannelMessage(harness.channels.logs, /automod|badword/i);
    const modlogAfterAutoMod = await harness.slash(
      'modlog',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(modlogAfterAutoMod, /automod/i);

    harness.faults.setDmBlocked(harness.member1.id, true);
    const warnRes = await harness.slash(
      'warn',
      { member: harness.member1, reason: 'Warn while DMs blocked' },
      harness.moderator,
    );
    expect(warnRes.thrownError).toBeNull();
    expect(warnRes.replied).toBe(true);
    expectReplyText(warnRes, /Warn while DMs blocked/i);

    const warningsRes = await harness.slash(
      'warnings',
      { member: harness.member1 },
      harness.moderator,
    );
    expectReplyText(warningsRes, /Warn while DMs blocked/i);
  });

  it('rejects empty/duplicate /automod word-add and invalid /automod spam bounds (max_messages 2..20, window_seconds 2..60)', async () => {
    const emptyWord = await harness.slash(
      'automod word-add',
      { word: '   ' },
      harness.admin,
    );
    expectDomainError(emptyWord, /word|empty|blank|invalid|required/i);

    const firstAdd = await harness.slash(
      'automod word-add',
      { word: 'badterm' },
      harness.admin,
    );
    expectReplyText(firstAdd, /badterm/i);

    const dupAdd = await harness.slash(
      'automod word-add',
      { word: 'badterm' },
      harness.admin,
    );
    expectDomainError(dupAdd, /already|duplicate|exists|listed/i);

    const lowMsgs = await harness.slash(
      'automod spam',
      { max_messages: 1, window_seconds: 10 },
      harness.admin,
    );
    expectDomainError(lowMsgs, /max_messages|messages|2|20|between|range|invalid/i);

    const highMsgs = await harness.slash(
      'automod spam',
      { max_messages: 21, window_seconds: 10 },
      harness.admin,
    );
    expectDomainError(highMsgs, /max_messages|messages|2|20|between|range|invalid/i);

    const lowWindow = await harness.slash(
      'automod spam',
      { max_messages: 5, window_seconds: 1 },
      harness.admin,
    );
    expectDomainError(lowWindow, /window|seconds|2|60|between|range|invalid/i);

    const highWindow = await harness.slash(
      'automod spam',
      { max_messages: 5, window_seconds: 61 },
      harness.admin,
    );
    expectDomainError(highWindow, /window|seconds|2|60|between|range|invalid/i);

    const minBoundary = await harness.slash(
      'automod spam',
      { max_messages: 2, window_seconds: 2 },
      harness.admin,
    );
    expectReplyText(minBoundary, /\b2\b/);

    const maxBoundary = await harness.slash(
      'automod spam',
      { max_messages: 20, window_seconds: 60 },
      harness.admin,
    );
    expectReplyText(maxBoundary, /\b20\b/);
  });

  it('respects AutoMod links exemptions, ignores non-URL dotted text, and never auto-timeouts exempt moderators/channels', async () => {
    const toggleLinks = await harness.slash(
      'automod toggle',
      { rule: 'links', enabled: true },
      harness.admin,
    );
    expectReplyText(toggleLinks, /links/i);

    const exemptRes = await harness.slash(
      'automod exempt-channel',
      { channel: harness.channels.exemptMod, exempt: true },
      harness.admin,
    );
    expectReplyText(exemptRes, /exempt/i);

    const dottedVersionMsg = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Updated to Node v24.22.3 and schema 1.2.0 today.',
    );
    expect(dottedVersionMsg.deleted).toBe(false);

    const exemptChannelLink = await harness.sendMessage(
      harness.channels.exemptMod,
      harness.member1,
      'Approved resource https://example.com/guide',
    );
    expect(exemptChannelLink.deleted).toBe(false);

    // Repeated messages in exempt channel should not trigger auto_timeout_threshold
    for (let i = 1; i <= 6; i += 1) {
      const m = await harness.sendMessage(
        harness.channels.exemptMod,
        harness.member1,
        `Safe exempt link ${i}: https://example.com/item/${i}`,
      );
      expect(m.deleted).toBe(false);
    }
    expect(harness.member1.isCommunicationDisabled()).toBe(false);

    for (let i = 1; i <= 6; i += 1) {
      const modLink = await harness.sendMessage(
        harness.channels.general,
        harness.moderator,
        `Mod sharing link ${i}: https://example.com/mod/${i}`,
      );
      expect(modLink.deleted).toBe(false);
    }
    expect(harness.moderator.isCommunicationDisabled()).toBe(false);

    const blockedMemberLink = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Unauthorized external URL https://phish.example.net/steal',
    );
    expect(blockedMemberLink.deleted).toBe(true);
  });

  it('rejects /purge when bot lacks ManageMessages and honors 14-day message age filter (filterOld)', async () => {
    const restrictedChannel = harness.guild.createChannel({ name: 'bot-no-manage-msgs' });
    const origPermsFor = restrictedChannel.permissionsFor.bind(restrictedChannel);
    restrictedChannel.permissionsFor = (memberOrId) => {
      const id = typeof memberOrId === 'string' ? memberOrId : memberOrId.id;
      if (id === harness.botMember.id) {
        return new MockPermissions(['ViewChannel', 'SendMessages', 'EmbedLinks']);
      }
      return origPermsFor(memberOrId);
    };

    const protectedMsg = await harness.sendMessage(
      restrictedChannel,
      harness.member1,
      'Bot cannot purge here without ManageMessages',
    );
    const noBotPermRes = await harness.slash(
      'purge',
      { count: 5 },
      harness.moderator,
      restrictedChannel,
    );
    expectDomainError(noBotPermRes, /permission|manage\s*messages|bot|missing/i);
    expect(protectedMsg.deleted).toBe(false);

    const nowMs = Date.now();
    const fifteenDaysMs = 15 * 24 * 60 * 60 * 1000;
    const twentyDaysMs = 20 * 24 * 60 * 60 * 1000;

    const oldMsg1 = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Old message 1 (>14 days)',
      { createdTimestamp: nowMs - twentyDaysMs },
    );
    const oldMsg2 = await harness.sendMessage(
      harness.channels.general,
      harness.member2,
      'Old message 2 (>14 days)',
      { createdTimestamp: nowMs - fifteenDaysMs },
    );
    const recentMsg1 = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Recent message 1',
      { createdTimestamp: nowMs - 60_000 },
    );
    const recentMsg2 = await harness.sendMessage(
      harness.channels.general,
      harness.member2,
      'Recent message 2',
      { createdTimestamp: nowMs - 30_000 },
    );

    const mixedPurgeRes = await harness.slash(
      'purge',
      { count: 4 },
      harness.moderator,
      harness.channels.general,
    );
    expectEphemeral(mixedPurgeRes, true);
    expectReplyText(mixedPurgeRes, /\b2\b/);
    expect(recentMsg1.deleted).toBe(true);
    expect(recentMsg2.deleted).toBe(true);
    expect(oldMsg1.deleted).toBe(false);
    expect(oldMsg2.deleted).toBe(false);

    const onlyOldPurgeRes = await harness.slash(
      'purge',
      { count: 2 },
      harness.moderator,
      harness.channels.general,
    );
    expect(onlyOldPurgeRes.thrownError).toBeNull();
    expectEphemeral(onlyOldPurgeRes, true);
    expectReplyText(onlyOldPurgeRes, /\b0\b|none|no messages|14\s*day/i);
    expect(oldMsg1.deleted).toBe(false);
    expect(oldMsg2.deleted).toBe(false);
  });

  it('handles /modlog pagination across >10 cases and invalid/out-of-range page numbers cleanly', async () => {
    const labels: string[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const label = `Tier2ModlogCase-${String(i).padStart(2, '0')}`;
      labels.push(label);
      const warnRes = await harness.slash(
        'warn',
        { member: harness.member1, reason: label },
        harness.moderator,
      );
      expectReplyText(warnRes, new RegExp(label));
    }

    const page2Res = await harness.slash(
      'modlog',
      { member: harness.member1, page: 2 },
      harness.moderator,
    );
    expect(page2Res.thrownError).toBeNull();
    expect(page2Res.replied).toBe(true);
    const page2Text = getCombinedReplyText(page2Res);
    expect(labels.some((l) => page2Text.includes(l))).toBe(true);

    const pageZeroRes = await harness.slash(
      'modlog',
      { member: harness.member1, page: 0 },
      harness.moderator,
    );
    expect(pageZeroRes.thrownError).toBeNull();
    expect(pageZeroRes.replied).toBe(true);
    expect(getCombinedReplyText(pageZeroRes)).not.toContain('UNKNOWN_COMMAND');

    const pageOutOfRangeRes = await harness.slash(
      'modlog',
      { member: harness.member1, page: 99 },
      harness.moderator,
    );
    expect(pageOutOfRangeRes.thrownError).toBeNull();
    expect(pageOutOfRangeRes.replied).toBe(true);
    expect(getCombinedReplyText(pageOutOfRangeRes)).not.toContain('UNKNOWN_COMMAND');
  });
});

describe('Tier 2 — F12: Tags & Notes Boundary, Error & Isolation Cases', () => {
  let harness: E2EHarness;

  beforeEach(async () => {
    harness = await createE2EHarness();
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  it('validates /tag create name characters, duplicate names, and empty/overlong content', async () => {
    const badName = await harness.slash(
      'tag create',
      { name: 'my tag!', content: 'Valid body' },
      harness.moderator,
    );
    expectErrorReply(badName, /name|character|invalid|alphanumeric|format/i);

    const emptyName = await harness.slash(
      'tag create',
      { name: '   ', content: 'Valid body' },
      harness.moderator,
    );
    expectErrorReply(emptyName, /name|empty|blank|invalid|character/i);

    const emptyContent = await harness.slash(
      'tag create',
      { name: 'valid-tag', content: '   ' },
      harness.moderator,
    );
    expectErrorReply(emptyContent, /content|empty|blank|required/i);

    const overlongContent = await harness.slash(
      'tag create',
      { name: 'too-long', content: 'x'.repeat(1801) },
      harness.moderator,
    );
    expectErrorReply(overlongContent, /content|1800|length|long|exceed|max/i);

    const firstCreate = await harness.slash(
      'tag create',
      { name: 'faq-one', content: 'Original FAQ content' },
      harness.moderator,
    );
    expectReplyText(firstCreate, /faq-one/i);

    const duplicateCreate = await harness.slash(
      'tag create',
      { name: 'faq-one', content: 'Conflicting duplicate content' },
      harness.admin,
    );
    expectErrorReply(duplicateCreate, /already exists|duplicate|taken/i);

    const getRes = await harness.slash('tag get', { name: 'faq-one' }, harness.member1);
    expectReplyText(getRes, /Original FAQ content/);
  });

  it('rejects /tag create from a regular member lacking ManageMessages', async () => {
    const unauthCreate = await harness.slash(
      'tag create',
      { name: 'member-forbidden-tag', content: 'Regular members cannot create FAQ tags.' },
      harness.member1,
    );
    expectDomainError(unauthCreate, /permission|manage\s*messages|allowed|missing/i);

    const listRes = await harness.slash('tag list', {}, harness.moderator);
    expect(listRes.thrownError).toBeNull();
    expect(listRes.replied).toBe(true);
    const listText = getCombinedReplyText(listRes);
    expect(listText).not.toContain('UNKNOWN_COMMAND');
    expect(listText).not.toContain('member-forbidden-tag');
  });

  it('rejects /tag delete by unauthorized non-creator and returns NotFound for missing tags', async () => {
    await harness.slash(
      'tag create',
      { name: 'protected-faq', content: 'Only mod or ManageMessages can delete.' },
      harness.moderator,
    );

    const unauthDel = await harness.slash(
      'tag delete',
      { name: 'protected-faq' },
      harness.member1,
    );
    expectErrorReply(unauthDel, /permission|creator|manage/i);

    const stillExists = await harness.slash(
      'tag get',
      { name: 'protected-faq' },
      harness.member1,
    );
    expectReplyText(stillExists, /Only mod or ManageMessages can delete\./);

    const missingGet = await harness.slash(
      'tag get',
      { name: 'nonexistent-tag' },
      harness.member1,
    );
    expectErrorReply(missingGet, /not found|does not exist|no tag/i);

    const missingInfo = await harness.slash(
      'tag info',
      { name: 'nonexistent-tag' },
      harness.member1,
    );
    expectErrorReply(missingInfo, /not found|does not exist|no tag/i);
  });

  it('rejects /tag commands in DM and isolates /tag namespaces across guild-1 and guild-2', async () => {
    const dmPaths: Array<{ path: string; opts: SlashOptionsInput }> = [
      { path: 'tag create', opts: { name: 'dm-tag', content: 'Not allowed' } },
      { path: 'tag get', opts: { name: 'dm-tag' } },
      { path: 'tag list', opts: {} },
      { path: 'tag info', opts: { name: 'dm-tag' } },
      { path: 'tag delete', opts: { name: 'dm-tag' } },
    ];
    for (const cmd of dmPaths) {
      const res = await harness.slash(cmd.path, cmd.opts, harness.moderator.user, null);
      expectErrorReply(res, /server|guild/i);
    }

    const guild2 = harness.createGuild('Second Community', 'guild-2');

    await harness.slash(
      'tag create',
      { name: 'welcome', content: 'Welcome to Guild One!' },
      harness.moderator,
    );

    const missingInG2 = await harness.slash(
      'tag get',
      { name: 'welcome' },
      guild2.member1,
      guild2.channels.general,
    );
    expectErrorReply(missingInG2, /not found|does not exist|no tag/i);

    const createInG2 = await harness.slash(
      'tag create',
      { name: 'welcome', content: 'Welcome to Guild Two!' },
      guild2.moderator,
      guild2.channels.general,
    );
    expectReplyText(createInG2, /welcome/i);

    const getInG1 = await harness.slash('tag get', { name: 'welcome' }, harness.member1);
    expectReplyText(getInG1, /Welcome to Guild One!/);

    const getInG2 = await harness.slash(
      'tag get',
      { name: 'welcome' },
      guild2.member1,
      guild2.channels.general,
    );
    expectReplyText(getInG2, /Welcome to Guild Two!/);
  });

  it('enforces strict user isolation on /note without leaking another user note content', async () => {
    const addRes = await harness.slash(
      'note add',
      { title: 'Private Vault', content: 'TOP-SECRET-TOKEN-8472' },
      harness.member1,
    );
    expectEphemeral(addRes, true);
    const noteId = extractEntityId(addRes, 'note');

    const m2List = await harness.slash('note list', {}, harness.member2);
    expectEphemeral(m2List, true);
    const listText = getCombinedReplyText(m2List);
    expect(listText).not.toContain('Private Vault');
    expect(listText).not.toContain('TOP-SECRET-TOKEN-8472');

    const m2GetById = await harness.slash(
      'note get',
      { query: String(noteId) },
      harness.member2,
    );
    expectErrorReply(m2GetById, /not found|no note/i);
    expect(getCombinedReplyText(m2GetById)).not.toContain('Private Vault');
    expect(getCombinedReplyText(m2GetById)).not.toContain('TOP-SECRET-TOKEN-8472');

    const m2GetByTitle = await harness.slash(
      'note get',
      { query: 'Private Vault' },
      harness.member2,
    );
    expectErrorReply(m2GetByTitle, /not found|no note/i);
    expect(getCombinedReplyText(m2GetByTitle)).not.toContain('TOP-SECRET-TOKEN-8472');

    const m2Delete = await harness.slash(
      'note delete',
      { note_id: noteId },
      harness.member2,
    );
    expectErrorReply(m2Delete, /not found|no note/i);
    expect(getCombinedReplyText(m2Delete)).not.toContain('Private Vault');

    const m1StillHas = await harness.slash(
      'note get',
      { query: 'Private Vault' },
      harness.member1,
    );
    expectEphemeral(m1StillHas, true);
    expectReplyText(m1StillHas, /TOP-SECRET-TOKEN-8472/);
  });

  it('enforces the 50-note per-user quota and frees a slot upon deletion', async () => {
    let firstNoteId: string | number = 0;
    for (let i = 1; i <= 50; i += 1) {
      const res = await harness.slash(
        'note add',
        { title: `Note ${i}`, content: `Body content ${i}` },
        harness.member1,
      );
      expectEphemeral(res, true);
      expectReplyText(res, new RegExp(`Note ${i}\\b`));
      if (i === 1) {
        firstNoteId = extractEntityId(res, 'note');
      }
    }

    const overQuota = await harness.slash(
      'note add',
      { title: 'Note 51', content: 'Should exceed quota' },
      harness.member1,
    );
    expectErrorReply(overQuota, /limit|50|maximum|quota/i);

    const otherUserNote = await harness.slash(
      'note add',
      { title: 'Member2 Note', content: 'Independent quota' },
      harness.member2,
    );
    expectEphemeral(otherUserNote, true);
    expectReplyText(otherUserNote, /Member2 Note/);

    const delRes = await harness.slash(
      'note delete',
      { note_id: firstNoteId },
      harness.member1,
    );
    expectEphemeral(delRes, true);

    const retry51 = await harness.slash(
      'note add',
      { title: 'Note 51', content: 'Now fits after deletion' },
      harness.member1,
    );
    expectEphemeral(retry51, true);
    expectReplyText(retry51, /Note 51/);
  });

  it('rejects empty or overlong /note add title (>60 chars) and content (>1800 chars)', async () => {
    const emptyTitle = await harness.slash(
      'note add',
      { title: '   ', content: 'Valid content' },
      harness.member1,
    );
    expectErrorReply(emptyTitle, /title|empty|blank|required/i);

    const longTitle = await harness.slash(
      'note add',
      { title: 't'.repeat(61), content: 'Valid content' },
      harness.member1,
    );
    expectErrorReply(longTitle, /title|60|length|long|exceed|max/i);

    const emptyContent = await harness.slash(
      'note add',
      { title: 'Valid Title', content: '   ' },
      harness.member1,
    );
    expectErrorReply(emptyContent, /content|empty|blank|required/i);

    const longContent = await harness.slash(
      'note add',
      { title: 'Valid Title', content: 'c'.repeat(1801) },
      harness.member1,
    );
    expectErrorReply(longContent, /content|1800|length|long|exceed|max/i);

    const exactBoundary = await harness.slash(
      'note add',
      { title: 't'.repeat(60), content: 'c'.repeat(1800) },
      harness.member1,
    );
    expectEphemeral(exactBoundary, true);
    expectReplyText(exactBoundary, /t{60}/);
  });
});
