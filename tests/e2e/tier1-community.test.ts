import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createE2EHarness,
  expectChannelMessage,
  expectEphemeral,
  expectMemberHasRole,
  expectMemberLacksRole,
  expectModalShown,
  expectReplyText,
  findAllComponentCustomIds,
  findComponentCustomId,
  MockMember,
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

function findButtonForRole(
  message: MockMessage,
  roleId: string,
): string {
  const ids = findAllComponentCustomIds(message, 'gp:role:');
  const match = ids.find((id) => id.endsWith(`:${roleId}`));
  if (!match) {
    throw new Error(
      `No gp:role button found for role ${roleId}. Found: ${JSON.stringify(ids)}`,
    );
  }
  return match;
}

function buildTicketModalFields(
  fields: ReadonlyArray<{ customId: string; label: string }>,
  subject: string,
  description: string,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const f of fields) {
    if (/subject|title/i.test(f.customId) || /subject|title/i.test(f.label)) {
      values[f.customId] = subject;
    } else {
      values[f.customId] = description;
    }
  }
  if (Object.keys(values).length === 0) {
    values['subject'] = subject;
    values['description'] = description;
  }
  return values;
}

describe('Tier 1 — Community Utilities (F7, F8, F9, F10)', () => {
  let harness: E2EHarness;

  beforeEach(async () => {
    harness = await createE2EHarness();
  });

  afterEach(async () => {
    await harness.cleanup();
  });

  // =========================================================================
  // F7: Role Picker Panels
  // =========================================================================
  describe('F7: Role Picker Panels', () => {
    it('creates a panel, adds roles, and publishes persistent gp:role buttons', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Community Roles',
          description: 'Pick your interests below.',
          channel: harness.channels.general,
          mode: 'button',
        },
        harness.admin,
      );
      expect(createRes.thrownError).toBeNull();
      expectReplyText(createRes, /created|panel/i);

      const panelId = extractPanelId(createRes);

      const addVip = await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.vip, label: 'VIP' },
        harness.admin,
      );
      expect(addVip.thrownError).toBeNull();
      expectReplyText(addVip, /added|vip/i);

      const addLvl5 = await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.level5, label: 'Level 5' },
        harness.admin,
      );
      expect(addLvl5.thrownError).toBeNull();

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
      const customIds = findAllComponentCustomIds(panelMsg, 'gp:role:');
      expect(customIds.length).toBe(2);
      expect(customIds.some((id) => id.endsWith(`:${harness.roles.vip.id}`))).toBe(true);
      expect(customIds.some((id) => id.endsWith(`:${harness.roles.level5.id}`))).toBe(true);
      expectChannelMessage(harness.channels.general, /Community Roles/i);
    });

    it('toggles role on and off when clicking gp:role button with ephemeral feedback', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Toggle Panel',
          channel: harness.channels.general,
          mode: 'button',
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
      const vipBtnId = findButtonForRole(panelMsg, harness.roles.vip.id);

      expectMemberLacksRole(harness.member1, harness.roles.vip.id);

      const clickOn = await harness.button(vipBtnId, harness.member1, panelMsg);
      expectEphemeral(clickOn, true);
      expectReplyText(clickOn, /added|assigned|vip/i);
      expectMemberHasRole(harness.member1, harness.roles.vip.id);

      const clickOff = await harness.button(vipBtnId, harness.member1, panelMsg);
      expectEphemeral(clickOff, true);
      expectReplyText(clickOff, /removed|vip/i);
      expectMemberLacksRole(harness.member1, harness.roles.vip.id);
    });

    it('publishes select menu gp:rolesel in select mode and assigns selected roles', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Select Roles',
          channel: harness.channels.general,
          mode: 'select',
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
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.level5, label: 'Level 5' },
        harness.admin,
      );
      await harness.slash(
        'roles panel-publish',
        { panel_id: panelId },
        harness.admin,
      );

      const panelMsg = findLatestMessageWithComponent(
        harness.channels.general,
        'gp:rolesel:',
      );
      const selectCustomId = findComponentCustomId(panelMsg, 'gp:rolesel:');

      const selVip = await harness.selectMenu(
        selectCustomId,
        [harness.roles.vip.id],
        harness.member1,
        panelMsg,
      );
      expectEphemeral(selVip, true);
      expectMemberHasRole(harness.member1, harness.roles.vip.id);

      const selLvl5 = await harness.selectMenu(
        selectCustomId,
        [harness.roles.level5.id],
        harness.member1,
        panelMsg,
      );
      expectEphemeral(selLvl5, true);
      expectMemberHasRole(harness.member1, harness.roles.level5.id);
    });

    it('swaps previous panel role for newly picked role in exclusive mode', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Faction Picker',
          channel: harness.channels.general,
          mode: 'button',
          exclusive: true,
        },
        harness.admin,
      );
      const panelId = extractPanelId(createRes);

      await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.vip, label: 'Faction A' },
        harness.admin,
      );
      await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.level5, label: 'Faction B' },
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
      const btnA = findButtonForRole(panelMsg, harness.roles.vip.id);
      const btnB = findButtonForRole(panelMsg, harness.roles.level5.id);

      await harness.button(btnA, harness.member1, panelMsg);
      expectMemberHasRole(harness.member1, harness.roles.vip.id);

      const pickB = await harness.button(btnB, harness.member1, panelMsg);
      expectEphemeral(pickB, true);
      expectMemberHasRole(harness.member1, harness.roles.level5.id);
      expectMemberLacksRole(harness.member1, harness.roles.vip.id);
    });

    it('swaps previous panel role for newly picked role in exclusive select mode (gp:rolesel:)', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Exclusive Select Factions',
          channel: harness.channels.general,
          mode: 'select',
          exclusive: true,
        },
        harness.admin,
      );
      expect(createRes.thrownError).toBeNull();
      const panelId = extractPanelId(createRes);

      await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.vip, label: 'Guild Alpha' },
        harness.admin,
      );
      await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.level5, label: 'Guild Beta' },
        harness.admin,
      );
      await harness.slash(
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.level10, label: 'Guild Gamma' },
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

      const pickVip = await harness.selectMenu(
        selectCustomId,
        [harness.roles.vip.id],
        harness.member1,
        panelMsg,
      );
      expectEphemeral(pickVip, true);
      expectMemberHasRole(harness.member1, harness.roles.vip.id);

      const pickLevel5 = await harness.selectMenu(
        selectCustomId,
        [harness.roles.level5.id],
        harness.member1,
        panelMsg,
      );
      expectEphemeral(pickLevel5, true);
      expectMemberHasRole(harness.member1, harness.roles.level5.id);
      expectMemberLacksRole(harness.member1, harness.roles.vip.id);

      const pickLevel10 = await harness.selectMenu(
        selectCustomId,
        [harness.roles.level10.id],
        harness.member1,
        panelMsg,
      );
      expectEphemeral(pickLevel10, true);
      expectMemberHasRole(harness.member1, harness.roles.level10.id);
      expectMemberLacksRole(harness.member1, harness.roles.level5.id);
      expectMemberLacksRole(harness.member1, harness.roles.vip.id);
    });

    it('removes a role via /roles panel-remove and updates components on republish', async () => {
      const createRes = await harness.slash(
        'roles panel-create',
        {
          title: 'Editable Panel',
          channel: harness.channels.general,
          mode: 'button',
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
        'roles panel-add',
        { panel_id: panelId, role: harness.roles.level5, label: 'Level 5' },
        harness.admin,
      );
      await harness.slash(
        'roles panel-publish',
        { panel_id: panelId },
        harness.admin,
      );

      const removeRes = await harness.slash(
        'roles panel-remove',
        { panel_id: panelId, role: harness.roles.vip },
        harness.admin,
      );
      expect(removeRes.thrownError).toBeNull();
      expectReplyText(removeRes, /removed|vip/i);

      await harness.slash(
        'roles panel-publish',
        { panel_id: panelId },
        harness.admin,
      );

      const updatedMsg = findLatestMessageWithComponent(
        harness.channels.general,
        'gp:role:',
      );
      const remainingIds = findAllComponentCustomIds(updatedMsg, 'gp:role:');
      expect(remainingIds.length).toBe(1);
      expect(remainingIds.some((id) => id.endsWith(`:${harness.roles.vip.id}`))).toBe(false);
      expect(remainingIds.some((id) => id.endsWith(`:${harness.roles.level5.id}`))).toBe(true);
    });
  });

  // =========================================================================
  // F8: Starboard Highlights
  // =========================================================================
  describe('F8: Starboard Highlights', () => {
    it('configures #starboard with threshold 2 and creates 1 post on reaching threshold', async () => {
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
      expect(cfgRes.thrownError).toBeNull();
      expectReplyText(cfgRes, /configured|updated|saved|set\b/i);

      const srcMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Legendary debugging tip!',
      );

      await harness.addReaction(srcMsg, harness.member2, '⭐');
      expect(
        harness.channels.starboard.messagesList.filter((m) => !m.deleted).length,
      ).toBe(0);

      await harness.addReaction(srcMsg, harness.member3, '⭐');
      const starMsgs = harness.channels.starboard.messagesList.filter(
        (m) => !m.deleted,
      );
      expect(starMsgs.length).toBe(1);
      const starPost = expectChannelMessage(
        harness.channels.starboard,
        /Legendary debugging tip!/i,
      );
      const serialized = JSON.stringify({
        content: starPost.content,
        embeds: starPost.embeds,
      });
      expect(serialized).toMatch(/\b2\b/);
    });

    it('edits existing starboard post on 3rd star reaction without duplicating', async () => {
      await harness.slash(
        'starboard config',
        {
          channel: harness.channels.starboard,
          threshold: 2,
          emoji: '⭐',
          allow_self_star: false,
        },
        harness.admin,
      );

      const srcMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Pin-worthy architecture insight',
      );

      await harness.addReaction(srcMsg, harness.member2, '⭐');
      await harness.addReaction(srcMsg, harness.member3, '⭐');
      await harness.addReaction(srcMsg, harness.staff, '⭐');

      const starMsgs = harness.channels.starboard.messagesList.filter(
        (m) => !m.deleted,
      );
      expect(starMsgs.length).toBe(1);
      const post = starMsgs[0]!;
      expect(post.editedAt).not.toBeNull();
      const serialized = JSON.stringify({
        content: post.content,
        embeds: post.embeds,
      });
      expect(serialized).toMatch(/\b3\b/);
    });

    it('updates star count cleanly when a reaction is removed', async () => {
      await harness.slash(
        'starboard config',
        {
          channel: harness.channels.starboard,
          threshold: 2,
          emoji: '⭐',
          allow_self_star: false,
        },
        harness.admin,
      );

      const srcMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Helpful SQLite migration note',
      );

      await harness.addReaction(srcMsg, harness.member2, '⭐');
      await harness.addReaction(srcMsg, harness.member3, '⭐');
      await harness.addReaction(srcMsg, harness.staff, '⭐');

      await harness.removeReaction(srcMsg, harness.staff, '⭐');

      const starMsgs = harness.channels.starboard.messagesList.filter(
        (m) => !m.deleted,
      );
      expect(starMsgs.length).toBe(1);
      const serialized = JSON.stringify({
        content: starMsgs[0]!.content,
        embeds: starMsgs[0]!.embeds,
      });
      expect(serialized).toMatch(/\b2\b/);
    });

    it('respects allow_self_star: false vs allow_self_star: true', async () => {
      await harness.slash(
        'starboard config',
        {
          channel: harness.channels.starboard,
          threshold: 2,
          emoji: '⭐',
          allow_self_star: false,
        },
        harness.admin,
      );

      const msgNoSelf = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Self-star blocked message',
      );
      await harness.addReaction(msgNoSelf, harness.member1, '⭐');
      await harness.addReaction(msgNoSelf, harness.member2, '⭐');
      expect(
        harness.channels.starboard.messagesList.filter((m) => !m.deleted).length,
      ).toBe(0);

      await harness.addReaction(msgNoSelf, harness.member3, '⭐');
      expect(
        harness.channels.starboard.messagesList.filter((m) => !m.deleted).length,
      ).toBe(1);

      await harness.slash(
        'starboard config',
        {
          channel: harness.channels.starboard,
          threshold: 2,
          emoji: '⭐',
          allow_self_star: true,
        },
        harness.admin,
      );

      const msgAllowSelf = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Self-star allowed message',
      );
      await harness.addReaction(msgAllowSelf, harness.member1, '⭐');
      await harness.addReaction(msgAllowSelf, harness.member2, '⭐');

      expectChannelMessage(
        harness.channels.starboard,
        /Self-star allowed message/i,
      );
    });

    it('lists top starred messages with /starboard top and stops posting after /starboard disable', async () => {
      await harness.slash(
        'starboard config',
        {
          channel: harness.channels.starboard,
          threshold: 1,
          emoji: '⭐',
          allow_self_star: false,
        },
        harness.admin,
      );

      const topMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Hall of fame post',
      );
      await harness.addReaction(topMsg, harness.member2, '⭐');
      await harness.addReaction(topMsg, harness.member3, '⭐');

      const topRes = await harness.slash('starboard top', { limit: 5 }, harness.member1);
      expect(topRes.thrownError).toBeNull();
      expectReplyText(topRes, /2|Hall of fame|star/i);

      const disableRes = await harness.slash('starboard disable', {}, harness.admin);
      expect(disableRes.thrownError).toBeNull();
      expectReplyText(disableRes, /disabled/i);

      const countBefore = harness.channels.starboard.messagesList.length;
      const ignoredMsg = await harness.sendMessage(
        harness.channels.general,
        harness.member1,
        'Posted while starboard disabled',
      );
      await harness.addReaction(ignoredMsg, harness.member2, '⭐');
      await harness.addReaction(ignoredMsg, harness.member3, '⭐');

      expect(harness.channels.starboard.messagesList.length).toBe(countBefore);
    });
  });

  // =========================================================================
  // F9: Welcome & Goodbye Onboarding
  // =========================================================================
  describe('F9: Welcome & Goodbye Onboarding', () => {
    it('renders welcome template variables and posts welcome card on joinMember', async () => {
      const cfgRes = await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          message: 'Welcome {user} ({username}) to {server}! You are member #{member_count}.',
        },
        harness.admin,
      );
      expect(cfgRes.thrownError).toBeNull();
      expectReplyText(cfgRes, /configured|updated|saved|set\b/i);

      const newUser = harness.world.createUser({ username: 'alice_onboard' });
      const newMember = new MockMember(
        { user: newUser, guild: harness.guild },
        harness.faults,
      );

      await harness.joinMember(newMember);

      const msg = expectChannelMessage(
        harness.channels.welcome,
        /alice_onboard/i,
      );
      const rendered = JSON.stringify({ content: msg.content, embeds: msg.embeds });
      expect(rendered).toContain(harness.guild.name);
      expect(rendered).toContain(String(harness.guild.memberCount));
    });

    it('assigns configured auto_role when a new member joins', async () => {
      await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          message: 'Hello {user}!',
          auto_role: harness.roles.vip,
        },
        harness.admin,
      );

      const newUser = harness.world.createUser({ username: 'bob_autorole' });
      const newMember = new MockMember(
        { user: newUser, guild: harness.guild },
        harness.faults,
      );

      await harness.joinMember(newMember);

      expectMemberHasRole(newMember, harness.roles.vip.id);
      expectChannelMessage(harness.channels.welcome, /bob_autorole|<@/i);
    });

    it('posts rendered goodbye card to goodbye_channel on removeMember', async () => {
      await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          goodbye_channel: harness.channels.logs,
          goodbye_message: 'Farewell {username} from {server}.',
        },
        harness.admin,
      );

      const leavingName = harness.member3.user.username;
      await harness.removeMember(harness.member3);

      const msg = expectChannelMessage(
        harness.channels.logs,
        new RegExp(leavingName, 'i'),
      );
      const rendered = JSON.stringify({ content: msg.content, embeds: msg.embeds });
      expect(rendered).toContain(harness.guild.name);
    });

    it('replies ephemerally with live preview for invoking member on /welcome test', async () => {
      await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          message: 'Preview for {username} in {server} ({member_count})',
        },
        harness.admin,
      );

      const beforeCount = harness.channels.welcome.messagesList.length;
      const testRes = await harness.slash('welcome test', {}, harness.admin);

      expectEphemeral(testRes, true);
      expectReplyText(testRes, new RegExp(harness.admin.user.username, 'i'));
      expectReplyText(testRes, new RegExp(harness.guild.name, 'i'));
      expect(harness.channels.welcome.messagesList.length).toBe(beforeCount);
    });

    it('suppresses welcome, goodbye, and auto_role after /welcome disable', async () => {
      await harness.slash(
        'welcome config',
        {
          channel: harness.channels.welcome,
          message: 'Hi {username}',
          auto_role: harness.roles.vip,
          goodbye_channel: harness.channels.logs,
          goodbye_message: 'Bye {username}',
        },
        harness.admin,
      );

      const disableRes = await harness.slash('welcome disable', {}, harness.admin);
      expect(disableRes.thrownError).toBeNull();
      expectReplyText(disableRes, /disabled/i);

      const newUser = harness.world.createUser({ username: 'charlie_disabled' });
      const newMember = new MockMember(
        { user: newUser, guild: harness.guild },
        harness.faults,
      );
      await harness.joinMember(newMember);
      await harness.removeMember(harness.member3);

      expect(harness.channels.welcome.messagesList.length).toBe(0);
      expect(harness.channels.logs.messagesList.length).toBe(0);
      expectMemberLacksRole(newMember, harness.roles.vip.id);
    });
  });

  // =========================================================================
  // F10: Thread Support Tickets
  // =========================================================================
  describe('F10: Thread Support Tickets', () => {
    it('/ticket setup posts panel with gp:ticket:open and clicking it shows gp:ticket:modal', async () => {
      const setupRes = await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
          title: 'Support Desk',
        },
        harness.admin,
      );
      expect(setupRes.thrownError).toBeNull();

      const panelMsg = findLatestMessageWithComponent(
        harness.channels.tickets,
        'gp:ticket:open',
      );
      const openBtnId = findComponentCustomId(panelMsg, 'gp:ticket:open');

      const clickRes = await harness.button(openBtnId, harness.member1, panelMsg);
      const modal = expectModalShown(clickRes, 'gp:ticket:modal');
      expect(modal.fields.length).toBeGreaterThanOrEqual(1);
    });

    it('submitting gp:ticket:modal creates ticket thread, adds opener, pings staff_role, and posts ticket card', async () => {
      await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
          title: 'Support Desk',
        },
        harness.admin,
      );
      const panelMsg = findLatestMessageWithComponent(
        harness.channels.tickets,
        'gp:ticket:open',
      );
      const openBtnId = findComponentCustomId(panelMsg, 'gp:ticket:open');
      const clickRes = await harness.button(openBtnId, harness.member1, panelMsg);
      const modal = expectModalShown(clickRes, 'gp:ticket:modal');

      const fields = buildTicketModalFields(
        modal.fields,
        'Account Recovery',
        'I lost access to my linked email address.',
      );
      const submitRes = await harness.modalSubmit(
        modal.customId,
        fields,
        harness.member1,
        harness.channels.tickets,
        panelMsg,
      );
      expectEphemeral(submitRes, true);
      expectReplyText(submitRes, /ticket|created|thread/i);

      expect(harness.channels.tickets.threadsList.length).toBe(1);
      const thread = harness.channels.tickets.threadsList[0]!;
      expect(thread.memberIds.has(harness.member1.id)).toBe(true);

      expectChannelMessage(thread, new RegExp(`<@&${harness.roles.staff.id}>`));
      const cardMsg = findLatestMessageWithComponent(thread, 'gp:ticket:claim:');
      findComponentCustomId(cardMsg, 'gp:ticket:close:');
    });

    it('/ticket open creates ticket thread directly via slash command', async () => {
      await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
        },
        harness.admin,
      );

      const openRes = await harness.slash(
        'ticket open',
        {
          subject: 'Permission Sync Issue',
          details: 'My subscriber role is missing after rejoining.',
          description: 'My subscriber role is missing after rejoining.',
        },
        harness.member1,
        harness.channels.tickets,
      );
      expectEphemeral(openRes, true);
      expectReplyText(openRes, /ticket|created|opened/i);

      expect(harness.channels.tickets.threadsList.length).toBe(1);
      const thread = harness.channels.tickets.threadsList[0]!;
      expect(thread.memberIds.has(harness.member1.id)).toBe(true);
      findLatestMessageWithComponent(thread, 'gp:ticket:claim:');
      findLatestMessageWithComponent(thread, 'gp:ticket:close:');
    });

    it('clicking gp:ticket:claim by staff marks ticket claimed and updates ticket card', async () => {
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
          subject: 'Need billing help',
          details: 'Invoice question for October.',
          description: 'Invoice question for October.',
        },
        harness.member1,
        harness.channels.tickets,
      );

      expect(harness.channels.tickets.threadsList.length).toBe(1);
      const thread = harness.channels.tickets.threadsList[0]!;
      const cardMsg = findLatestMessageWithComponent(thread, 'gp:ticket:claim:');
      const claimBtnId = findComponentCustomId(cardMsg, 'gp:ticket:claim:');

      const claimRes = await harness.button(claimBtnId, harness.staff, cardMsg, thread);
      expect(claimRes.thrownError).toBeNull();
      expect(claimRes.replied).toBe(true);

      const combined = JSON.stringify({
        replies: claimRes.replies,
        cardContent: cardMsg.content,
        cardEmbeds: cardMsg.embeds,
      });
      expect(combined).toMatch(
        new RegExp(`claimed|${harness.staff.id}|${harness.staff.user.username}`, 'i'),
      );
    });

    it('closing a ticket archives/locks the thread and posts transcript summary to log_channel', async () => {
      await harness.slash(
        'config log_channel',
        { channel: harness.channels.logs },
        harness.admin,
      );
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
          subject: 'Webhook Bug Report',
          details: 'Alerts stopped arriving at 14:00 UTC.',
          description: 'Alerts stopped arriving at 14:00 UTC.',
        },
        harness.member1,
        harness.channels.tickets,
      );

      expect(harness.channels.tickets.threadsList.length).toBe(1);
      const thread = harness.channels.tickets.threadsList[0]!;
      await harness.sendMessage(thread, harness.member1, 'Here are the details from today.');

      const cardMsg = findLatestMessageWithComponent(thread, 'gp:ticket:close:');
      const claimBtnId = findComponentCustomId(cardMsg, 'gp:ticket:claim:');
      await harness.button(claimBtnId, harness.staff, cardMsg, thread);

      const closeBtnId = findComponentCustomId(cardMsg, 'gp:ticket:close:');
      const closeRes = await harness.button(closeBtnId, harness.staff, cardMsg, thread);
      expect(closeRes.thrownError).toBeNull();
      expect(closeRes.replied).toBe(true);

      expect(thread.archived).toBe(true);
      expect(thread.locked).toBe(true);

      const logMsg = expectChannelMessage(harness.channels.logs, /Webhook Bug Report|ticket/i);
      const logSerialized = JSON.stringify({
        content: logMsg.content,
        embeds: logMsg.embeds,
      });
      expect(logSerialized).toMatch(
        new RegExp(`${harness.member1.id}|${harness.member1.user.username}`, 'i'),
      );
    });

    it('allows ticket opener to close their own ticket via gp:ticket:close: and /ticket close', async () => {
      await harness.slash(
        'config log_channel',
        { channel: harness.channels.logs },
        harness.admin,
      );
      await harness.slash(
        'ticket setup',
        {
          channel: harness.channels.tickets,
          staff_role: harness.roles.staff,
        },
        harness.admin,
      );

      // Opener closes Ticket 1 via gp:ticket:close: button
      await harness.slash(
        'ticket open',
        {
          subject: 'Opener Button Close',
          details: 'I figured out the configuration step on my own.',
          description: 'I figured out the configuration step on my own.',
        },
        harness.member1,
        harness.channels.tickets,
      );
      expect(harness.channels.tickets.threadsList.length).toBe(1);
      const thread1 = harness.channels.tickets.threadsList[0]!;
      const card1 = findLatestMessageWithComponent(thread1, 'gp:ticket:close:');
      const closeBtnId = findComponentCustomId(card1, 'gp:ticket:close:');

      const btnCloseRes = await harness.button(closeBtnId, harness.member1, card1, thread1);
      expect(btnCloseRes.thrownError).toBeNull();
      expect(btnCloseRes.replied).toBe(true);
      expect(thread1.archived).toBe(true);
      expect(thread1.locked).toBe(true);
      expectChannelMessage(harness.channels.logs, /Opener Button Close|ticket/i);

      // Opener closes Ticket 2 via /ticket close slash command
      await harness.slash(
        'ticket open',
        {
          subject: 'Opener Slash Close',
          details: 'Resolved my own question before staff arrived.',
          description: 'Resolved my own question before staff arrived.',
        },
        harness.member1,
        harness.channels.tickets,
      );
      expect(harness.channels.tickets.threadsList.length).toBe(2);
      const thread2 = harness.channels.tickets.threadsList[1]!;

      const slashCloseRes = await harness.slash(
        'ticket close',
        { reason: 'Self-resolved by opener' },
        harness.member1,
        thread2,
      );
      expect(slashCloseRes.thrownError).toBeNull();
      expect(slashCloseRes.replied).toBe(true);
      expect(thread2.archived).toBe(true);
      expect(thread2.locked).toBe(true);
      expectChannelMessage(harness.channels.logs, /Opener Slash Close|Self-resolved by opener|ticket/i);
    });
  });
});
