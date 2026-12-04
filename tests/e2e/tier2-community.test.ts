import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createE2EHarness,
  expectErrorReply,
  expectMemberHasRole,
  expectMemberLacksRole,
  expectModalShown,
  expectReplyText,
  findAllComponentCustomIds,
  findComponentCustomId,
  MockMember,
  MockPermissions,
  type E2EHarness,
  type InteractionResult,
  type MockMessage,
  type MockTextChannel,
  type MockThread,
} from './harness/index.js';

function extractPanelId(result: InteractionResult): string | number {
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
  const text = parts.join('\n');
  const sanitized = text.replace(
    /<#[0-9]+>|<@!?[0-9]+>|<@&[0-9]+>|<t:[0-9]+(?::[A-Za-z])?>/g,
    '',
  );
  const explicitMatch =
    /\b(?:panel\s*id|id)[*_]*\s*[:#][*_`\s#]*([A-Za-z0-9_-]+)/i.exec(sanitized) ??
    /\bpanel\s*#\s*([A-Za-z0-9_-]+)/i.exec(sanitized) ??
    /#([A-Za-z0-9_-]*\d[A-Za-z0-9_-]*)\b/.exec(sanitized);
  if (!explicitMatch?.[1]) {
    throw new Error(
      `Could not extract panel ID from /roles panel-create reply: ${text}`,
    );
  }
  const raw = explicitMatch[1];
  return /^\d+$/.test(raw) ? Number(raw) : raw;
}

function findLatestMessageWithComponent(
  channel: MockTextChannel | MockThread,
  prefix: string,
): MockMessage {
  const msgs = [...channel.messagesList].reverse();
  const found = msgs.find(
    (m) => !m.deleted && findAllComponentCustomIds(m, prefix).length > 0,
  );
  if (!found) {
    throw new Error(
      `No active message in #${channel.name} contains a component with prefix "${prefix}"`,
    );
  }
  return found;
}

function makeDiscordHttpError(message: string, code: number, status = 403): Error {
  return Object.assign(new Error(message), { code, status });
}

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

function expectDomainError(result: InteractionResult, matcher?: string | RegExp): void {
  expectErrorReply(result, matcher);
  const text = getCombinedReplyText(result);
  expect(text).not.toContain('UNKNOWN_COMMAND');
  expect(text).not.toContain('UNKNOWN_COMPONENT');
}

describe('Tier 2 — Community Utilities Boundary & Error Cases (F7, F8, F9, F10)', () => {
  let harness: E2EHarness;

  beforeEach(async () => {
    harness = await createE2EHarness();
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  // =========================================================================
  // F7: Role Picker Panels — Boundary & Error Cases
  // =========================================================================
  describe('F7: Role Picker Panels Boundary & Error Cases', () => {
    it('rejects publishing an empty panel and rejects adding more than 10 roles', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Empty Panel',
          channel: harness.channels.general,
        },
        harness.admin,
      );
      expect(createRes.thrownError).toBeNull();
      const panelId = extractPanelId(createRes);

      const emptyPub = await harness.slash(
        'roles panel-publish',
        { panel_id: panelId },
        harness.admin,
      );
      expectErrorReply(emptyPub, /empty|no roles|at least|add/i);

      for (let i = 1; i <= 10; i++) {
        const r = harness.guild.createRole({ name: `OptRole-${i}`, position: 1 });
        const addRes = await harness.slash(
          'roles panel-add',
          { panel_id: panelId, role: r, label: `Role ${i}` },
          harness.admin,
        );
        expect(addRes.thrownError).toBeNull();
        expectReplyText(addRes, /added|role/i);
      }

      const role11 = harness.guild.createRole({ name: 'OptRole-11', position: 1 });
      const add11Res = await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: role11, label: 'Role 11' },
        harness.admin,
      );
      expectErrorReply(add11Res, /limit|max|10|exceed/i);
    });

    it('rejects @everyone, managed roles, roles >= bot highest, and roles >= actor highest', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Hierarchy Checks',
          channel: harness.channels.general,
        },
        harness.admin,
      );
      const panelId = extractPanelId(createRes);

      const everyoneRes = await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.everyone },
        harness.admin,
      );
      expectErrorReply(everyoneRes, /everyone|cannot|assign/i);

      const managedRole = harness.guild.createRole({
        name: 'IntegrationRole',
        position: 2,
        managed: true,
      });
      const managedRes = await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: managedRole },
        harness.admin,
      );
      expectErrorReply(managedRes, /managed|integration|cannot/i);

      const aboveBotRes = await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.higherThanBot },
        harness.admin,
      );
      expectErrorReply(aboveBotRes, /above|equal|highest|hierarchy/i);

      const juniorAdminRole = harness.guild.createRole({
        name: 'JuniorRoleManager',
        position: 6,
        permissions: ['ManageGuild', 'ManageRoles'],
      });
      const juniorUser = harness.world.createUser({ username: 'junior_mgr' });
      const juniorMgr = harness.guild.addMember(juniorUser, { roles: [juniorAdminRole] });

      const peerOrAboveActorRole = harness.guild.createRole({
        name: 'Position8Role',
        position: 8,
      });
      const aboveActorRes = await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: peerOrAboveActorRole },
        juniorMgr,
      );
      expectErrorReply(aboveActorRes, /above|equal|highest|hierarchy/i);
    });

    it('rejects /roles commands in DM and without ManageGuild/ManageRoles', async () => {
      const dmRes = await harness.slash(
        'roles panel-create',
        { title: 'DM Panel' },
        harness.admin,
        null,
      );
      expectErrorReply(dmRes, /server|guild/i);

      const memberRes = await harness.slash(
        'roles panel-create',
        { title: 'Unauthorized Panel' },
        harness.member1,
      );
      expectErrorReply(memberRes, /permission|manage/i);

      const modRes = await harness.slash(
        'roles panel-create',
        { title: 'Mod Without ManageGuild' },
        harness.moderator,
      );
      expectErrorReply(modRes, /permission|manage/i);
    });

    it('handles Forbidden on gp:role button click via failNextAddRole without crashing', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Fault Test Panel',
          channel: harness.channels.general,
        },
        harness.admin,
      );
      const panelId = extractPanelId(createRes);

      await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.vip, label: 'VIP' },
        harness.admin,
      );
      await harness.slash(
        'roles panel-publish',
        { panel_id: panelId },
        harness.admin,
      );

      const panelMsg = findLatestMessageWithComponent(
        harness.channels.general,
        'gp:role:',
      );
      const btnId = findComponentCustomId(panelMsg, 'gp:role:');

      harness.faults.failNextAddRole(
        makeDiscordHttpError('Missing Permissions', 50013, 403),
      );
      const failedClick = await harness.button(btnId, harness.member1, panelMsg);
      expectErrorReply(failedClick, /permission|failed|unable|error|role/i);
      expectMemberLacksRole(harness.member1, harness.roles.vip.id);

      const retryClick = await harness.button(btnId, harness.member1, panelMsg);
      expect(retryClick.thrownError).toBeNull();
      expectMemberHasRole(harness.member1, harness.roles.vip.id);
    });

    it('handles Forbidden on gp:role removal toggle via failNextRemoveRole without crashing', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Remove Fault Panel',
          channel: harness.channels.general,
          mode: 'button',
        },
        harness.admin,
      );
      expectReplyText(createRes, /created|panel/i);
      const panelId = extractPanelId(createRes);

      const addRes = await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.vip, label: 'VIP' },
        harness.admin,
      );
      expectReplyText(addRes, /added|vip/i);

      const pubRes = await harness.slash(
        'roles panel-publish',
        { panel_id: panelId },
        harness.admin,
      );
      expect(pubRes.thrownError).toBeNull();

      const panelMsg = findLatestMessageWithComponent(
        harness.channels.general,
        'gp:role:',
      );
      const btnId = findComponentCustomId(panelMsg, 'gp:role:');

      const addClick = await harness.button(btnId, harness.member1, panelMsg);
      expect(addClick.thrownError).toBeNull();
      expectReplyText(addClick, /added|assigned|vip/i);
      expectMemberHasRole(harness.member1, harness.roles.vip.id);

      harness.faults.failNextRemoveRole(
        makeDiscordHttpError('Missing Permissions', 50013, 403),
      );
      const failedRemove = await harness.button(btnId, harness.member1, panelMsg);
      expectDomainError(failedRemove, /permission|failed|unable|error|role/i);
      expectMemberHasRole(harness.member1, harness.roles.vip.id);

      const recoveryRemove = await harness.button(btnId, harness.member1, panelMsg);
      expect(recoveryRemove.thrownError).toBeNull();
      expectReplyText(recoveryRemove, /removed|vip/i);
      expectMemberLacksRole(harness.member1, harness.roles.vip.id);
    });

    it('preserves non-panel roles during exclusive gp:rolesel: swap and handles empty/non-panel selection safely', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Exclusive Select Isolation',
          channel: harness.channels.general,
          mode: 'select',
          exclusive: true,
        },
        harness.admin,
      );
      expectReplyText(createRes, /created|panel/i);
      const panelId = extractPanelId(createRes);

      await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.vip, label: 'VIP' },
        harness.admin,
      );
      await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.level5, label: 'Level 5' },
        harness.admin,
      );
      const pubRes = await harness.slash(
        'roles panel-publish',
        { panel_id: panelId },
        harness.admin,
      );
      expect(pubRes.thrownError).toBeNull();

      const panelMsg = findLatestMessageWithComponent(
        harness.channels.general,
        'gp:rolesel:',
      );
      const selectCustomId = findComponentCustomId(panelMsg, 'gp:rolesel:');

      expectMemberHasRole(harness.staff, harness.roles.staff.id);

      const pickVip = await harness.selectMenu(
        selectCustomId,
        [harness.roles.vip.id],
        harness.staff,
        panelMsg,
      );
      expect(pickVip.thrownError).toBeNull();
      expect(pickVip.ephemeral).toBe(true);
      expectMemberHasRole(harness.staff, harness.roles.vip.id);
      expectMemberHasRole(harness.staff, harness.roles.staff.id);

      const pickLvl5 = await harness.selectMenu(
        selectCustomId,
        [harness.roles.level5.id],
        harness.staff,
        panelMsg,
      );
      expect(pickLvl5.thrownError).toBeNull();
      expect(pickLvl5.ephemeral).toBe(true);
      expectMemberHasRole(harness.staff, harness.roles.level5.id);
      expectMemberLacksRole(harness.staff, harness.roles.vip.id);
      expectMemberHasRole(harness.staff, harness.roles.staff.id);

      const memberPickVip = await harness.selectMenu(
        selectCustomId,
        [harness.roles.vip.id],
        harness.member1,
        panelMsg,
      );
      expect(memberPickVip.thrownError).toBeNull();
      expect(memberPickVip.ephemeral).toBe(true);
      expectMemberHasRole(harness.member1, harness.roles.vip.id);
      expectMemberLacksRole(harness.member1, harness.roles.admin.id);

      const emptySel = await harness.selectMenu(
        selectCustomId,
        [],
        harness.member1,
        panelMsg,
      );
      expect(emptySel.thrownError).toBeNull();
      expect(emptySel.replied).toBe(true);
      expect(emptySel.ephemeral).toBe(true);
      expect(getCombinedReplyText(emptySel)).not.toContain('UNKNOWN_COMPONENT');
      expectMemberLacksRole(harness.member1, harness.roles.admin.id);
      expectMemberHasRole(harness.member1, harness.roles.vip.id);

      const nonPanelSel = await harness.selectMenu(
        selectCustomId,
        [harness.roles.admin.id],
        harness.member1,
        panelMsg,
      );
      expect(nonPanelSel.thrownError).toBeNull();
      expect(nonPanelSel.replied).toBe(true);
      expect(nonPanelSel.ephemeral).toBe(true);
      expect(getCombinedReplyText(nonPanelSel)).not.toContain('UNKNOWN_COMPONENT');
      expectMemberLacksRole(harness.member1, harness.roles.admin.id);
      expectMemberHasRole(harness.member1, harness.roles.vip.id);
    });

    it('returns clean error when removing a non-existent role or panel', async () => {
      const missingPanelRes = await harness.slash(
        'roles panel-remove',
        { panel_id: 999999, role: harness.roles.vip },
        harness.admin,
      );
      expectErrorReply(missingPanelRes, /not found|panel/i);

      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Valid Panel',
          channel: harness.channels.general,
        },
        harness.admin,
      );
      const panelId = extractPanelId(createRes);

      const missingRoleRes = await harness.slash(
        'roles panel-remove',
        { panel_id: panelId, role: harness.roles.vip },
        harness.admin,
      );
      expectErrorReply(missingRoleRes, /not found|not in|role/i);
    });
  });

  // =========================================================================
  // F8: Starboard Highlights — Boundary & Error Cases
  // =========================================================================
  describe('F8: Starboard Highlights Boundary & Error Cases', () => {
    it('rejects invalid thresholds (0, 51), missing ManageGuild, and DM usage', async () => {
      const zeroRes = await harness.slash(
        'starboard config',
        { channel: harness.channels.starboard, threshold: 0 },
        harness.admin,
      );
      expectErrorReply(zeroRes, /threshold|between|1|invalid/i);

      const overRes = await harness.slash(
        'starboard config',
        { channel: harness.channels.starboard, threshold: 51 },
        harness.admin,
      );
      expectErrorReply(overRes, /threshold|between|50|invalid/i);

      const unauthRes = await harness.slash(
        'starboard config',
        { channel: harness.channels.starboard, threshold: 2 },
        harness.member1,
      );
      expectErrorReply(unauthRes, /permission|manage/i);

      const dmRes = await harness.slash(
        'starboard top',
        {},
        harness.admin,
        null,
      );
      expectErrorReply(dmRes, /server|guild/i);
    });

    it('ignores non-matching emojis and bot reactions', async () => {
      const cfgRes = await harness.slash(
        'starboard config',
        {
          channel: harness.channels.starboard,
          threshold: 1,
          emoji: '⭐',
          allow_self_star: false,
        },
        harness.admin,
      );
      expect(cfgRes.thrownError).toBeNull();
      expectReplyText(cfgRes, /configured|updated|saved|set\b/i);

      const msg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Non-star and bot reaction test',
      );

      await harness.addReaction(msg, harness.member2, '👍');
      await harness.addReaction(msg, harness.member3, '🔥');
      await harness.addReaction(msg, harness.botMember, '⭐');

      const otherBot = harness.world.createUser({ username: 'anotherbot', bot: true });
      await harness.addReaction(msg, otherBot, '⭐');

      expect(
        harness.channels.starboard.messagesList.filter((m) => !m.deleted).length,
      ).toBe(0);
    });

    it('ignores reactions inside #starboard channel itself to prevent recursive loops', async () => {
      const cfgRes = await harness.slash(
        'starboard config',
        {
          channel: harness.channels.starboard,
          threshold: 1,
          emoji: '⭐',
          allow_self_star: false,
        },
        harness.admin,
      );
      expectReplyText(cfgRes, /configured|updated|saved|set\b/i);

      const srcMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Original starred message',
      );
      await harness.addReaction(srcMsg, harness.member2, '⭐');

      const starPosts = harness.channels.starboard.messagesList.filter(
        (m) => !m.deleted,
      );
      expect(starPosts.length).toBe(1);
      const starPost = starPosts[0]!;

      await harness.addReaction(starPost, harness.member2, '⭐');
      await harness.addReaction(starPost, harness.member3, '⭐');

      expect(
        harness.channels.starboard.messagesList.filter((m) => !m.deleted).length,
      ).toBe(1);
    });

    it('handles reaction on deleted message and starboard send failure without crashing', async () => {
      const cfgRes = await harness.slash(
        'starboard config',
        {
          channel: harness.channels.starboard,
          threshold: 1,
          emoji: '⭐',
          allow_self_star: false,
        },
        harness.admin,
      );
      expectReplyText(cfgRes, /configured|updated|saved|set\b/i);

      const deletedMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Deleted before reaction',
      );
      await deletedMsg.delete();
      await harness.addReaction(deletedMsg, harness.member2, '⭐');
      expect(
        harness.channels.starboard.messagesList.filter((m) => !m.deleted).length,
      ).toBe(0);

      const failMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Starboard send fault test',
      );
      harness.faults.failNextSend(
        harness.channels.starboard.id,
        makeDiscordHttpError('Missing Access', 50001, 403),
      );
      await harness.addReaction(failMsg, harness.member2, '⭐');
      expect(
        harness.channels.starboard.messagesList.filter((m) => !m.deleted).length,
      ).toBe(0);

      const okMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Recovery after fault',
      );
      await harness.addReaction(okMsg, harness.member2, '⭐');
      expect(
        harness.channels.starboard.messagesList.filter((m) => !m.deleted).length,
      ).toBe(1);
    });

    it('handles reaction count dropping below threshold cleanly without crashing', async () => {
      const cfgRes = await harness.slash(
        'starboard config',
        {
          channel: harness.channels.starboard,
          threshold: 2,
          emoji: '⭐',
          allow_self_star: false,
        },
        harness.admin,
      );
      expectReplyText(cfgRes, /configured|updated|saved|set\b/i);

      const msg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Threshold drop check',
      );
      await harness.addReaction(msg, harness.member2, '⭐');
      await harness.addReaction(msg, harness.member3, '⭐');
      expect(
        harness.channels.starboard.messagesList.filter((m) => !m.deleted).length,
      ).toBe(1);

      await harness.removeReaction(msg, harness.member3, '⭐');
      await harness.removeReaction(msg, harness.member2, '⭐');

      const remaining = harness.channels.starboard.messagesList.filter(
        (m) => !m.deleted,
      );
      if (remaining.length > 0) {
        const serialized = JSON.stringify({
          content: remaining[0]!.content,
          embeds: remaining[0]!.embeds,
        });
        expect(serialized).toMatch(/\b0\b|\b1\b|removed|below/i);
      }

      const topRes = await harness.slash('starboard top', {}, harness.member1);
      expect(topRes.thrownError).toBeNull();
      expect(topRes.replied).toBe(true);
    });
  });

  // =========================================================================
  // F9: Welcome & Goodbye Onboarding — Boundary & Error Cases
  // =========================================================================
  describe('F9: Welcome & Goodbye Onboarding Boundary & Error Cases', () => {
    it('rejects auto_role >= botMember.roles.highest and >= actor.roles.highest', async () => {
      const aboveBotRes = await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          auto_role: harness.roles.higherThanBot,
        },
        harness.admin,
      );
      expectErrorReply(aboveBotRes, /above|equal|highest|hierarchy/i);

      const juniorGuildMgrRole = harness.guild.createRole({
        name: 'WelcomeManager',
        position: 6,
        permissions: ['ManageGuild'],
      });
      const juniorUser = harness.world.createUser({ username: 'welcome_mgr' });
      const juniorMgr = harness.guild.addMember(juniorUser, {
        roles: [juniorGuildMgrRole],
      });
      const aboveActorRole = harness.guild.createRole({
        name: 'HigherThanManager',
        position: 8,
      });

      const aboveActorRes = await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          auto_role: aboveActorRole,
        },
        juniorMgr,
      );
      expectErrorReply(aboveActorRes, /above|equal|highest|hierarchy/i);
    });

    it('rejects /welcome commands in DM and without ManageGuild', async () => {
      const dmCfg = await harness.slash(
        'welcome config',
        { channel: harness.channels.welcome },
        harness.admin,
        null,
      );
      expectErrorReply(dmCfg, /server|guild/i);

      const dmTest = await harness.slash('welcome test', {}, harness.admin, null);
      expectErrorReply(dmTest, /server|guild/i);

      const unauthCfg = await harness.slash(
        'welcome config',
        { channel: harness.channels.welcome },
        harness.member1,
      );
      expectErrorReply(unauthCfg, /permission|manage/i);

      const unauthDisable = await harness.slash(
        'welcome disable',
        {},
        harness.moderator,
      );
      expectErrorReply(unauthDisable, /permission|manage/i);

      const unauthTest = await harness.slash('welcome test', {}, harness.member1);
      expectErrorReply(unauthTest, /permission|manage/i);
    });

    it('rejects target channel lacking bot SendMessages and rejects empty or overlong templates', async () => {
      const noSendChannel = harness.guild.createChannel({
        name: 'restricted-welcome',
      });
      noSendChannel.permissionsFor = () => new MockPermissions(['ViewChannel']);

      const noPermRes = await harness.slash(
        'welcome config',
        {
          channel: noSendChannel,
          message: 'Welcome {user}!',
        },
        harness.admin,
      );
      expectErrorReply(noPermRes, /permission|send/i);

      const emptyTemplateRes = await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          message: '   ',
        },
        harness.admin,
      );
      expectErrorReply(emptyTemplateRes, /empty|template|message|invalid/i);

      const overlongTemplateRes = await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          message: 'x'.repeat(2500),
        },
        harness.admin,
      );
      expectErrorReply(overlongTemplateRes, /length|long|max|character|template|message/i);
    });

    it('handles Forbidden on auto_role during joinMember without crashing guildMemberAdd', async () => {
      const cfgRes = await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          message: 'Welcome {username}!',
          auto_role: harness.roles.vip,
        },
        harness.admin,
      );
      expect(cfgRes.thrownError).toBeNull();
      expectReplyText(cfgRes, /configured|updated|saved|set\b/i);

      harness.faults.failNextAddRole(
        makeDiscordHttpError('Missing Permissions', 50013, 403),
      );

      const newUser = harness.world.createUser({ username: 'role_fault_user' });
      const newMember = new MockMember(
        { user: newUser, guild: harness.guild },
        harness.faults,
      );

      await expect(harness.joinMember(newMember)).resolves.toBeUndefined();
      expectMemberLacksRole(newMember, harness.roles.vip.id);

      const healthRes = await harness.slash('welcome test', {}, harness.admin);
      expect(healthRes.thrownError).toBeNull();
      expectReplyText(healthRes, new RegExp(harness.admin.user.username, 'i'));
    });

    it('handles joinMember/removeMember gracefully when module is disabled or channel is deleted', async () => {
      const cfgRes = await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          message: 'Hi {username}',
          goodbye_channel: harness.channels.logs,
          goodbye_message: 'Bye {username}',
        },
        harness.admin,
      );
      expect(cfgRes.thrownError).toBeNull();
      expectReplyText(cfgRes, /configured|updated|saved|set\b/i);

      await harness.slash(
        'config module',
        { name: 'welcome', enabled: false },
        harness.admin,
      );

      const disabledUser = harness.world.createUser({ username: 'mod_disabled_user' });
      const disabledMember = new MockMember(
        { user: disabledUser, guild: harness.guild },
        harness.faults,
      );
      await expect(harness.joinMember(disabledMember)).resolves.toBeUndefined();
      await expect(harness.removeMember(harness.member3)).resolves.toBeUndefined();
      expect(harness.channels.welcome.messagesList.length).toBe(0);
      expect(harness.channels.logs.messagesList.length).toBe(0);

      await harness.slash(
        'config module',
        { name: 'welcome', enabled: true },
        harness.admin,
      );
      harness.guild.channelsMap.delete(harness.channels.welcome.id);
      harness.guild.channelsMap.delete(harness.channels.logs.id);

      const orphanUser = harness.world.createUser({ username: 'orphan_ch_user' });
      const orphanMember = new MockMember(
        { user: orphanUser, guild: harness.guild },
        harness.faults,
      );
      await expect(harness.joinMember(orphanMember)).resolves.toBeUndefined();
      await expect(harness.removeMember(harness.member2)).resolves.toBeUndefined();

      const helpRes = await harness.slash('help', {}, harness.member1);
      expect(helpRes.thrownError).toBeNull();
      expect(helpRes.replied).toBe(true);
    });
  });

  // =========================================================================
  // F10: Thread Support Tickets — Boundary & Error Cases
  // =========================================================================
  describe('F10: Thread Support Tickets Boundary & Error Cases', () => {
    it('rejects /ticket setup without ManageGuild or in DM, and rejects invalid/too-short subjects', async () => {
      const unauthSetup = await harness.slash(
        'ticket setup',
        { channel: harness.channels.tickets },
        harness.member1,
      );
      expectErrorReply(unauthSetup, /permission|manage/i);

      const dmSetup = await harness.slash(
        'ticket setup',
        { channel: harness.channels.tickets },
        harness.admin,
        null,
      );
      expectErrorReply(dmSetup, /server|guild/i);

      const setupRes = await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
        },
        harness.admin,
      );
      expectReplyText(setupRes, /setup|configured|panel|created\b/i);

      const shortSlash = await harness.slash(
        'ticket open',
        {
          subject: 'a',
          details: 'Valid long enough ticket description text.',
          description: 'Valid long enough ticket description text.',
        },
        harness.member1,
        harness.channels.tickets,
      );
      expectErrorReply(shortSlash, /subject|length|char|short|invalid/i);

      const emptySlash = await harness.slash(
        'ticket open',
        {
          subject: '   ',
          details: 'Valid long enough ticket description text.',
          description: 'Valid long enough ticket description text.',
        },
        harness.member1,
        harness.channels.tickets,
      );
      expectErrorReply(emptySlash, /subject|empty|length|char|short|invalid/i);

      const panelMsg = findLatestMessageWithComponent(
        harness.channels.tickets,
        'gp:ticket:open',
      );
      const openBtnId = findComponentCustomId(panelMsg, 'gp:ticket:open');
      const modalRes = await harness.button(openBtnId, harness.member1, panelMsg);
      const modal = expectModalShown(modalRes, 'gp:ticket:modal');

      const badFields: Record<string, string> = {};
      for (const f of modal.fields) {
        badFields[f.customId] =
          /subject|title/i.test(f.customId) || /subject|title/i.test(f.label)
            ? ' '
            : 'Short';
      }
      const badModalSubmit = await harness.modalSubmit(
        modal.customId,
        badFields,
        harness.member1,
        harness.channels.tickets,
        panelMsg,
      );
      expectErrorReply(badModalSubmit, /subject|description|details|length|empty|short|invalid/i);
    });

    it('prevents non-creator regular member without staff_role/ManageThreads/ManageGuild from closing ticket', async () => {
      await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
        },
        harness.admin,
      );

      await harness.slash(
        'ticket open',
        {
          subject: 'Private Support Request',
          details: 'Only opener or staff should close this ticket.',
          description: 'Only opener or staff should close this ticket.',
        },
        harness.member1,
        harness.channels.tickets,
      );

      expect(harness.channels.tickets.threadsList.length).toBe(1);
      const thread = harness.channels.tickets.threadsList[0]!;
      const cardMsg = findLatestMessageWithComponent(thread, 'gp:ticket:close:');
      const closeBtnId = findComponentCustomId(cardMsg, 'gp:ticket:close:');

      const unauthBtnClose = await harness.button(
        closeBtnId,
        harness.member2,
        cardMsg,
        thread,
      );
      expectErrorReply(unauthBtnClose, /permission|creator|staff|close|allowed/i);
      expect(thread.archived).toBe(false);
      expect(thread.locked).toBe(false);

      const unauthSlashClose = await harness.slash(
        'ticket close',
        { reason: 'Trying to close another user ticket' },
        harness.member2,
        thread,
      );
      expectErrorReply(unauthSlashClose, /permission|creator|staff|close|allowed/i);
      expect(thread.archived).toBe(false);
      expect(thread.locked).toBe(false);
    });

    it('rejects closing an already-closed ticket via /ticket close and gp:ticket:close', async () => {
      await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
        },
        harness.admin,
      );

      await harness.slash(
        'ticket open',
        {
          subject: 'Double Close Guard Test',
          details: 'Ensure closing twice returns StateError.',
          description: 'Ensure closing twice returns StateError.',
        },
        harness.member1,
        harness.channels.tickets,
      );

      expect(harness.channels.tickets.threadsList.length).toBe(1);
      const thread = harness.channels.tickets.threadsList[0]!;
      const cardMsg = findLatestMessageWithComponent(thread, 'gp:ticket:close:');
      const closeBtnId = findComponentCustomId(cardMsg, 'gp:ticket:close:');

      const firstClose = await harness.button(
        closeBtnId,
        harness.staff,
        cardMsg,
        thread,
      );
      expect(firstClose.thrownError).toBeNull();
      expect(thread.archived).toBe(true);

      const secondBtnClose = await harness.button(
        closeBtnId,
        harness.staff,
        cardMsg,
        thread,
      );
      expectErrorReply(secondBtnClose, /already|closed/i);

      const secondSlashClose = await harness.slash(
        'ticket close',
        { reason: 'Duplicate close' },
        harness.staff,
        thread,
      );
      expectErrorReply(secondSlashClose, /already|closed/i);
    });

    it('returns clean ephemeral error when thread creation fails via fault injection', async () => {
      const setupRes = await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
        },
        harness.admin,
      );
      expectReplyText(setupRes, /setup|configured|panel|created\b/i);

      harness.faults.failNextThreadCreate(
        makeDiscordHttpError('Missing Permissions', 50013, 403),
      );

      const failedOpen = await harness.slash(
        'ticket open',
        {
          subject: 'Thread Create Fault',
          details: 'Testing fault handling when creating thread fails.',
          description: 'Testing fault handling when creating thread fails.',
        },
        harness.member1,
        harness.channels.tickets,
      );
      expectErrorReply(failedOpen, /thread|permission|failed|error|create/i);
      expect(harness.channels.tickets.threadsList.length).toBe(0);

      const recoveryOpen = await harness.slash(
        'ticket open',
        {
          subject: 'Thread Recovery Test',
          details: 'Opening ticket works once fault is cleared.',
          description: 'Opening ticket works once fault is cleared.',
        },
        harness.member1,
        harness.channels.tickets,
      );
      expect(recoveryOpen.thrownError).toBeNull();
      expect(harness.channels.tickets.threadsList.length).toBe(1);
    });

    it('falls back to public thread or reports clean permission error when missing CreatePrivateThreads', async () => {
      const publicOnlyChannel = harness.guild.createChannel({
        name: 'public-only-tickets',
      });
      publicOnlyChannel.permissionsFor = () =>
        new MockPermissions([
          'ViewChannel',
          'SendMessages',
          'EmbedLinks',
          'CreatePublicThreads',
          'SendMessagesInThreads',
          'ManageThreads',
        ]);

      const setupRes = await harness.slash(
        'ticket setup',
        {
          channel: publicOnlyChannel,
          staff_role: harness.roles.staff,
        },
        harness.admin,
      );
      expectReplyText(setupRes, /setup|configured|panel|created\b/i);

      const openRes = await harness.slash(
        'ticket open',
        {
          subject: 'Public Fallback Check',
          details: 'Bot lacks CreatePrivateThreads in this channel.',
          description: 'Bot lacks CreatePrivateThreads in this channel.',
        },
        harness.member1,
        publicOnlyChannel,
      );

      expect(openRes.thrownError).toBeNull();
      expect(openRes.replied).toBe(true);

      if (publicOnlyChannel.threadsList.length > 0) {
        expect(publicOnlyChannel.threadsList[0]!.private).toBe(false);
      } else {
        expectErrorReply(openRes, /permission|thread|private/i);
      }
    });

    it('rejects duplicate gp:ticket:claim: click on an already-claimed ticket', async () => {
      const setupRes = await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
        },
        harness.admin,
      );
      expectReplyText(setupRes, /setup|configured|panel|created\b/i);

      const openRes = await harness.slash(
        'ticket open',
        {
          subject: 'Duplicate Claim Guard',
          details: 'Verify second claim click on claimed ticket is rejected.',
          description: 'Verify second claim click on claimed ticket is rejected.',
        },
        harness.member1,
        harness.channels.tickets,
      );
      expectReplyText(openRes, /ticket|created|opened/i);

      expect(harness.channels.tickets.threadsList.length).toBe(1);
      const thread = harness.channels.tickets.threadsList[0]!;
      const cardMsg = findLatestMessageWithComponent(thread, 'gp:ticket:claim:');
      const claimBtnId = findComponentCustomId(cardMsg, 'gp:ticket:claim:');

      const firstClaim = await harness.button(claimBtnId, harness.staff, cardMsg, thread);
      expect(firstClaim.thrownError).toBeNull();
      expect(firstClaim.replied).toBe(true);
      const claimedText = JSON.stringify({
        replies: firstClaim.replies,
        content: cardMsg.content,
        embeds: cardMsg.embeds,
      });
      expect(claimedText).toMatch(
        new RegExp(`claimed|${harness.staff.id}|${harness.staff.user.username}`, 'i'),
      );

      const staff2User = harness.world.createUser({ username: 'staff2' });
      const staff2 = harness.guild.addMember(staff2User, {
        roles: [harness.roles.staff, harness.roles.member],
      });

      const dupClaimOther = await harness.button(claimBtnId, staff2, cardMsg, thread);
      expectDomainError(dupClaimOther, /already|claimed|assigned/i);

      const dupClaimSame = await harness.button(claimBtnId, harness.staff, cardMsg, thread);
      expectDomainError(dupClaimSame, /already|claimed|assigned/i);

      expect(thread.archived).toBe(false);
      expect(thread.locked).toBe(false);
    });

    it('allows opener to close unclaimed ticket via /ticket close, rejects duplicate staff close, and rejects /ticket close outside ticket thread', async () => {
      const setupRes = await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
        },
        harness.admin,
      );
      expectReplyText(setupRes, /setup|configured|panel|created\b/i);

      const outsideClose = await harness.slash(
        'ticket close',
        { reason: 'Not in a ticket thread' },
        harness.admin,
        harness.channels.general,
      );
      expectDomainError(outsideClose, /ticket|thread|not found|channel/i);

      const openRes = await harness.slash(
        'ticket open',
        {
          subject: 'Opener Self Close Boundary',
          details: 'Opener closes unclaimed ticket, then staff cannot re-close.',
          description: 'Opener closes unclaimed ticket, then staff cannot re-close.',
        },
        harness.member1,
        harness.channels.tickets,
      );
      expectReplyText(openRes, /ticket|created|opened/i);

      expect(harness.channels.tickets.threadsList.length).toBe(1);
      const thread = harness.channels.tickets.threadsList[0]!;
      const cardMsg = findLatestMessageWithComponent(thread, 'gp:ticket:close:');
      const closeBtnId = findComponentCustomId(cardMsg, 'gp:ticket:close:');

      const openerClose = await harness.slash(
        'ticket close',
        { reason: 'Fixed myself' },
        harness.member1,
        thread,
      );
      expect(openerClose.thrownError).toBeNull();
      expect(openerClose.replied).toBe(true);
      expect(thread.archived).toBe(true);
      expect(thread.locked).toBe(true);

      const staffAfterClose = await harness.button(closeBtnId, harness.staff, cardMsg, thread);
      expectDomainError(staffAfterClose, /already|closed/i);
    });
  });
});
