import { Events, PermissionFlagsBits } from 'discord.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createBotApp, type BotApp } from '../../src/app.js';
import {
  rolesModule,
  starboardModule,
  ticketsModule,
  welcomeModule,
} from '../../src/commands/community.js';
import { CommunityService, renderWelcomeTemplate } from '../../src/services/communityService.js';
import { openDatabase, type AppDatabase } from '../../src/storage/database.js';
import { runMigrations } from '../../src/storage/migrations.js';
import { CommunityRepo } from '../../src/storage/repositories/communityRepo.js';
import { GuildConfigRepo } from '../../src/storage/repositories/guildConfigRepo.js';
import { createLogger } from '../../src/utils/logger.js';
import {
  createMockButtonInteraction,
  createMockChatInputInteraction,
  createMockClient,
  createMockGuild,
  createMockMember,
  createMockMessage,
  createMockModalInteraction,
  createMockPermissions,
  createMockReaction,
  createMockRole,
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

function setupCommunity() {
  const db = openDatabase(':memory:');
  dbsToClose.push(db);
  runMigrations(db);
  const logger = createLogger({ level: 'error', sink: () => undefined });
  const guildConfigRepo = new GuildConfigRepo(db, 'UTC');
  const communityRepo = new CommunityRepo(db, guildConfigRepo);
  const communityService = new CommunityService(
    communityRepo,
    guildConfigRepo,
    logger,
  );

  const generalChan = createMockTextChannel({ id: 'chan-general', name: 'general' });
  const starboardChan = createMockTextChannel({ id: 'chan-starboard', name: 'starboard' });
  const welcomeChan = createMockTextChannel({ id: 'chan-welcome', name: 'welcome' });
  const goodbyeChan = createMockTextChannel({ id: 'chan-goodbye', name: 'goodbye' });
  const logChan = createMockTextChannel({ id: 'chan-logs', name: 'mod-logs' });

  const roleA = createMockRole({ id: 'role-a', name: 'Announcements', position: 5 });
  const roleB = createMockRole({ id: 'role-b', name: 'Gamer', position: 6 });
  const roleHigh = createMockRole({ id: 'role-high', name: 'OverBot', position: 60 });
  const roleManaged = createMockRole({ id: 'role-bot', name: 'BotManaged', position: 3, managed: true });
  const roleEveryone = createMockRole({ id: 'guild-1', name: '@everyone', position: 0 });

  const adminUser = createMockUser({ id: 'admin-1', username: 'Admin' });
  const adminMember = createMockMember({
    id: 'admin-1',
    user: adminUser,
    permissions: [
      PermissionFlagsBits.ManageGuild,
      PermissionFlagsBits.ManageRoles,
      PermissionFlagsBits.ManageThreads,
    ],
    highestPosition: 20,
  });

  const user1 = createMockUser({ id: 'u1', username: 'Alice' });
  const member1 = createMockMember({
    id: 'u1',
    user: user1,
    permissions: 0n,
    highestPosition: 1,
  });

  const botMe = createMockMember({
    id: 'bot-1',
    user: createMockUser({ id: 'bot-1', username: 'GuildPulse', bot: true }),
    permissions: PermissionFlagsBits.Administrator,
    highestPosition: 50,
  });

  const guild = createMockGuild({
    id: 'guild-1',
    ownerId: 'owner-1',
    channels: [generalChan, starboardChan, welcomeChan, goodbyeChan, logChan],
    roles: [roleA, roleB, roleHigh, roleManaged, roleEveryone],
    members: [adminMember, member1],
    me: botMe,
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
      modules: [rolesModule, starboardModule, welcomeModule, ticketsModule],
    },
  );
  app.getContext().services.community = communityService;
  appsToStop.push(app);

  return {
    app,
    db,
    guild,
    client,
    generalChan,
    starboardChan,
    welcomeChan,
    goodbyeChan,
    logChan,
    roleA,
    roleB,
    roleHigh,
    roleManaged,
    roleEveryone,
    adminUser,
    adminMember,
    user1,
    member1,
    botMe,
    guildConfigRepo,
    communityRepo,
    communityService,
  };
}

function getErrorCode(reply: unknown): string | undefined {
  const opts = reply as {
    embeds?: Array<{ toJSON(): { footer?: { text?: string } } }>;
  };
  return opts.embeds?.[0]?.toJSON().footer?.text;
}

describe('F7 Role Picker Panels (/roles)', () => {
  it('creates, validates role hierarchy & 10-role cap, publishes, and toggles exclusive/multiple roles', async () => {
    const h = setupCommunity();
    const router = h.app.getRouter();

    // Create exclusive button panel
    const createRes = createMockChatInputInteraction({
      commandName: 'roles',
      subcommand: 'panel-create',
      options: { title: 'Pick Color', mode: 'exclusive', style: 'buttons' },
      user: h.adminUser,
      member: h.adminMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(createRes);
    const panel = h.communityRepo.listRolePanels('guild-1')[0]!;
    expect(panel.mode).toBe('exclusive');

    // Reject publishing empty panel
    const emptyPub = createMockChatInputInteraction({
      commandName: 'roles',
      subcommand: 'panel-publish',
      options: { panel_id: panel.id },
      user: h.adminUser,
      member: h.adminMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(emptyPub);
    expect(getErrorCode(emptyPub.replies[0])).toContain('EMPTY_ROLE_PANEL');

    // Reject @everyone, managed, and >= bot.top_role
    for (const badRole of [h.roleEveryone, h.roleManaged, h.roleHigh]) {
      const badAdd = createMockChatInputInteraction({
        commandName: 'roles',
        subcommand: 'panel-add',
        options: { panel_id: panel.id, role: badRole },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      });
      await router.route(badAdd);
      expect(badAdd.replies[0]).toBeDefined();
      expect((badAdd.replies[0] as { ephemeral?: boolean }).ephemeral).toBe(true);
    }
    expect(h.communityRepo.getRolePanelItems(panel.id)).toHaveLength(0);

    // Add 2 valid roles & publish
    await router.route(
      createMockChatInputInteraction({
        commandName: 'roles',
        subcommand: 'panel-add',
        options: { panel_id: panel.id, role: h.roleA, label: 'News', emoji: '📣' },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    await router.route(
      createMockChatInputInteraction({
        commandName: 'roles',
        subcommand: 'panel-add',
        options: { panel_id: panel.id, role: h.roleB, label: 'Gamer' },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    await router.route(
      createMockChatInputInteraction({
        commandName: 'roles',
        subcommand: 'panel-publish',
        options: { panel_id: panel.id, channel: h.generalChan },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.generalChan.sentMessages).toHaveLength(1);

    // Exclusive toggle: click roleA -> added; click roleB -> removes roleA, adds roleB; click roleB -> removes roleB
    await router.route(
      createMockButtonInteraction({
        customId: `gp:role:${panel.id}:${h.roleA.id}`,
        user: h.user1,
        member: h.member1,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.member1.roleMap.has(h.roleA.id)).toBe(true);

    await router.route(
      createMockButtonInteraction({
        customId: `gp:role:${panel.id}:${h.roleB.id}`,
        user: h.user1,
        member: h.member1,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.member1.roleMap.has(h.roleA.id)).toBe(false);
    expect(h.member1.roleMap.has(h.roleB.id)).toBe(true);

    await router.route(
      createMockButtonInteraction({
        customId: `gp:role:${panel.id}:${h.roleB.id}`,
        user: h.user1,
        member: h.member1,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.member1.roleMap.has(h.roleB.id)).toBe(false);

    // Enforce max 10 roles/panel and select menu style
    const selPanel = h.communityService.createRolePanel({
      guildId: 'guild-1',
      title: 'Interests',
      mode: 'multiple',
      renderStyle: 'select',
    });
    for (let i = 1; i <= 10; i += 1) {
      const r = createMockRole({ id: `r-${i}`, name: `Role ${i}`, position: i });
      h.guild.roleMap.set(r.id, r);
      h.communityService.addRoleToPanel({
        guildId: 'guild-1',
        panelId: selPanel.id,
        role: r,
        botMember: h.botMe,
        actor: h.adminMember,
        guildOwnerId: h.guild.ownerId,
      });
    }
    const extraRole = createMockRole({ id: 'r-11', name: 'Role 11', position: 11 });
    expect(() =>
      h.communityService.addRoleToPanel({
        guildId: 'guild-1',
        panelId: selPanel.id,
        role: extraRole,
        botMember: h.botMe,
        actor: h.adminMember,
        guildOwnerId: h.guild.ownerId,
      }),
    ).toThrow(/10/);

    await router.route(
      createMockSelectInteraction({
        customId: `gp:rolesel:${selPanel.id}`,
        values: ['r-1', 'r-2'],
        user: h.user1,
        member: h.member1,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.member1.roleMap.has('r-1')).toBe(true);
    expect(h.member1.roleMap.has('r-2')).toBe(true);

    // /roles panel-remove + /roles panel-publish re-publish edits existing message in-place
    await router.route(
      createMockChatInputInteraction({
        commandName: 'roles',
        subcommand: 'panel-remove',
        options: { panel_id: panel.id, role: h.roleB },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.communityRepo.getRolePanelItems(panel.id)).toHaveLength(1);

    await router.route(
      createMockChatInputInteraction({
        commandName: 'roles',
        subcommand: 'panel-publish',
        options: { panel_id: panel.id, channel: h.generalChan },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.generalChan.sentMessages).toHaveLength(1);
    const publishedMsg = h.generalChan.sentMessages[0]!;
    expect(publishedMsg.edits).toHaveLength(1);
    const republishedJson = (publishedMsg.components ?? []).map((c) =>
      (c as { toJSON(): { components: Array<{ custom_id?: string }> } }).toJSON(),
    );
    const customIds = republishedJson.flatMap((row) =>
      row.components.map((btn) => btn.custom_id ?? ''),
    );
    expect(customIds).toContain(`gp:role:${panel.id}:${h.roleA.id}`);
    expect(customIds).not.toContain(`gp:role:${panel.id}:${h.roleB.id}`);
  });
});

describe('F8 Starboard Highlights (/starboard)', () => {
  it('deduplicates starboard posts, excludes bots/self-stars, updates counts, and handles below-threshold cleanup', async () => {
    const h = setupCommunity();
    const router = h.app.getRouter();
    const dispatcher = h.app.getEventDispatcher();

    await router.route(
      createMockChatInputInteraction({
        commandName: 'starboard',
        subcommand: 'config',
        options: {
          channel: h.starboardChan,
          threshold: 2,
          emoji: '⭐',
          allow_self_star: false,
        },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );

    const author = createMockUser({ id: 'author-1', username: 'Author' });
    const r1 = createMockUser({ id: 'reactor-1', username: 'R1' });
    const r2 = createMockUser({ id: 'reactor-2', username: 'R2' });
    const botReactor = createMockUser({ id: 'bot-2', username: 'OtherBot', bot: true });

    const sourceMsg = createMockMessage({
      id: 'src-msg-1',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: 'Great tip!',
      author,
      channel: h.generalChan,
      guild: h.guild,
      partial: true,
    });

    // Self-star + bot reaction -> 0 valid stars -> no starboard post
    const reaction = createMockReaction({
      emoji: '⭐',
      partial: true,
      message: sourceMsg,
      users: [author, botReactor],
    });
    await dispatcher.dispatch(Events.MessageReactionAdd, reaction, author);
    expect(h.starboardChan.sentMessages).toHaveLength(0);

    // Add 1 non-author reactor (count=1 < threshold=2) -> still 0 posts
    reaction.userMap.set(r1.id, r1);
    await dispatcher.dispatch(Events.MessageReactionAdd, reaction, r1);
    expect(h.starboardChan.sentMessages).toHaveLength(0);

    // Add 2nd non-author reactor (count=2 >= threshold=2) -> creates 1 starboard post
    reaction.userMap.set(r2.id, r2);
    await dispatcher.dispatch(Events.MessageReactionAdd, reaction, r2);
    expect(h.starboardChan.sentMessages).toHaveLength(1);
    const sbRow = h.communityRepo.getStarboardPost('guild-1', sourceMsg.id);
    expect(sbRow?.starCount).toBe(2);

    // Add 3rd reactor -> edits existing starboard post, no duplicate message
    const r3 = createMockUser({ id: 'reactor-3', username: 'R3' });
    reaction.userMap.set(r3.id, r3);
    await dispatcher.dispatch(Events.MessageReactionAdd, reaction, r3);
    expect(h.starboardChan.sentMessages).toHaveLength(1);
    expect(h.starboardChan.sentMessages[0]!.edits).toHaveLength(1);
    expect(h.communityRepo.getStarboardPost('guild-1', sourceMsg.id)?.starCount).toBe(3);

    // /starboard top lists the post
    const topRes = createMockChatInputInteraction({
      commandName: 'starboard',
      subcommand: 'top',
      options: { limit: 5 },
      user: h.user1,
      member: h.member1,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(topRes);
    const topDesc = (
      topRes.replies[0] as { embeds: Array<{ toJSON(): { description?: string } }> }
    ).embeds[0]!.toJSON().description ?? '';
    expect(topDesc).toContain('author-1');

    // Drop below threshold -> removes starboard entry cleanly
    reaction.userMap.delete(r2.id);
    reaction.userMap.delete(r3.id);
    await dispatcher.dispatch(Events.MessageReactionRemove, reaction, r2);
    expect(h.communityRepo.getStarboardPost('guild-1', sourceMsg.id)).toBeUndefined();
    expect(h.starboardChan.deletedMessageIds).toHaveLength(1);

    // Reactions inside starboard channel itself are ignored
    const sbSelfMsg = createMockMessage({
      id: 'sb-internal-1',
      channelId: h.starboardChan.id,
      guildId: 'guild-1',
      content: 'Starred post',
      author: r1,
      channel: h.starboardChan,
      guild: h.guild,
    });
    const sbSelfReaction = createMockReaction({
      emoji: '⭐',
      message: sbSelfMsg,
      users: [r2, r3],
    });
    await dispatcher.dispatch(Events.MessageReactionAdd, sbSelfReaction, r2);
    expect(h.starboardChan.sentMessages).toHaveLength(1);

    // /starboard disable clears starboard configuration and stops tracking reactions
    await router.route(
      createMockChatInputInteraction({
        commandName: 'starboard',
        subcommand: 'disable',
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.guildConfigRepo.ensure('guild-1').starboardChannelId).toBeNull();

    const postDisableMsg = createMockMessage({
      id: 'src-msg-2',
      channelId: h.generalChan.id,
      guildId: 'guild-1',
      content: 'After disable',
      author,
      channel: h.generalChan,
      guild: h.guild,
    });
    const postDisableReaction = createMockReaction({
      emoji: '⭐',
      message: postDisableMsg,
      users: [r1, r2, r3],
    });
    await dispatcher.dispatch(Events.MessageReactionAdd, postDisableReaction, r2);
    expect(h.starboardChan.sentMessages).toHaveLength(1);
  });
});

describe('F9 Welcome & Goodbye Onboarding (/welcome)', () => {
  it('renders templates in a single pass, configures auto-role safely, and handles Forbidden on join', async () => {
    const h = setupCommunity();
    const router = h.app.getRouter();
    const dispatcher = h.app.getEventDispatcher();

    // Single-pass template safety when username contains placeholder token
    const trickyMember = createMockMember({
      id: 'u-tricky',
      user: createMockUser({ id: 'u-tricky', username: 'Bob {member_count}' }),
    });
    const rendered = renderWelcomeTemplate(
      'Hi {username} ({user}) in {server} #{member_count}',
      trickyMember,
      'GuildPulse',
      42,
    );
    expect(rendered).toBe('Hi Bob {member_count} (<@u-tricky>) in GuildPulse #42');

    // Reject auto_role above bot top role
    const badCfg = createMockChatInputInteraction({
      commandName: 'welcome',
      subcommand: 'config',
      options: { channel: h.welcomeChan, auto_role: h.roleHigh },
      user: h.adminUser,
      member: h.adminMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(badCfg);
    expect(getErrorCode(badCfg.replies[0])).toContain('HIERARCHY_ERROR');

    // Valid config + /welcome test
    await router.route(
      createMockChatInputInteraction({
        commandName: 'welcome',
        subcommand: 'config',
        options: {
          channel: h.welcomeChan,
          message: 'Welcome {user} to {server}!',
          auto_role: h.roleA,
          goodbye_channel: h.goodbyeChan,
          goodbye_message: 'Bye {username}!',
        },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );

    const testRes = createMockChatInputInteraction({
      commandName: 'welcome',
      subcommand: 'test',
      user: h.adminUser,
      member: h.adminMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(testRes);
    expect((testRes.replies[0] as { ephemeral?: boolean }).ephemeral).toBe(true);

    // Join event sends welcome card and assigns auto-role (and survives Forbidden on roles.add)
    const joiner = createMockMember({
      id: 'new-1',
      user: createMockUser({ id: 'new-1', username: 'Newbie' }),
      guildId: h.guild.id,
      guild: h.guild,
    });
    joiner.roles.add = async () => {
      throw new Error('Missing Permissions (Forbidden)');
    };

    await dispatcher.dispatch(Events.GuildMemberAdd, joiner);
    expect(h.welcomeChan.sentMessages).toHaveLength(1);

    await dispatcher.dispatch(Events.GuildMemberRemove, joiner);
    expect(h.goodbyeChan.sentMessages).toHaveLength(1);

    // /welcome disable clears welcome/goodbye settings and stops join/leave cards
    await router.route(
      createMockChatInputInteraction({
        commandName: 'welcome',
        subcommand: 'disable',
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    const disabledCfg = h.guildConfigRepo.ensure('guild-1');
    expect(disabledCfg.welcomeChannelId).toBeNull();
    expect(disabledCfg.goodbyeChannelId).toBeNull();
    expect(disabledCfg.welcomeAutoRoleId).toBeNull();

    await dispatcher.dispatch(Events.GuildMemberAdd, joiner);
    await dispatcher.dispatch(Events.GuildMemberRemove, joiner);
    expect(h.welcomeChan.sentMessages).toHaveLength(1);
    expect(h.goodbyeChan.sentMessages).toHaveLength(1);
  });
});

describe('F10 Thread Support Tickets (/ticket)', () => {
  it('supports setup -> open modal -> create thread -> claim -> close with transcript & double-close guard', async () => {
    const h = setupCommunity();
    const router = h.app.getRouter();

    h.guildConfigRepo.setLogChannel('guild-1', h.logChan.id);

    // Setup ticket panel
    await router.route(
      createMockChatInputInteraction({
        commandName: 'ticket',
        subcommand: 'setup',
        options: {
          channel: h.generalChan,
          staff_role: h.roleA,
          title: 'Help Desk',
        },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.generalChan.sentMessages).toHaveLength(1);

    // Clicking Open Ticket button shows modal
    const openBtn = createMockButtonInteraction({
      customId: 'gp:ticket:open',
      user: h.user1,
      member: h.member1,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(openBtn);
    expect(openBtn.modals).toHaveLength(1);

    // Submitting modal opens private thread & pings staff_role
    const modal = createMockModalInteraction({
      customId: 'gp:ticket:modal',
      fields: {
        subject: 'Cannot join voice',
        description: 'Voice channel says permission denied whenever I click it.',
      },
      user: h.user1,
      member: h.member1,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(modal);
    expect(h.generalChan.createdThreads).toHaveLength(1);
    const thread = h.generalChan.createdThreads[0]!;
    expect(thread.addedMembers).toContain('u1');
    const ticket = h.communityRepo.getTicketByThreadId(thread.id)!;
    expect(ticket.status).toBe('open');
    expect(ticket.ticketNumber).toBe(1);

    // Add a message inside thread for transcript
    await thread.send({ content: 'Investigating this now!' });

    // Non-staff opener cannot claim ticket
    const badClaim = createMockButtonInteraction({
      customId: `gp:ticket:claim:${ticket.id}`,
      user: h.user1,
      member: h.member1,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(badClaim);
    expect(getErrorCode(badClaim.replies[0])).toContain('PERMISSION_DENIED');

    // Staff claims ticket
    const staffMember = createMockMember({
      id: 'staff-1',
      user: createMockUser({ id: 'staff-1', username: 'Staff' }),
      rolesList: [h.roleA],
      permissions: 0n,
    });
    const goodClaim = createMockButtonInteraction({
      customId: `gp:ticket:claim:${ticket.id}`,
      user: staffMember.user,
      member: staffMember,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(goodClaim);
    expect(h.communityRepo.getTicketById(ticket.id)?.status).toBe('claimed');

    // Close via button -> interaction.update MUST run BEFORE thread.setLocked & thread.setArchived
    const callOrder: string[] = [];
    const origSetLocked = thread.setLocked!;
    const origSetArchived = thread.setArchived!;
    thread.setLocked = async (locked, reason) => {
      callOrder.push('setLocked');
      await origSetLocked(locked, reason);
    };
    thread.setArchived = async (archived, reason) => {
      callOrder.push('setArchived');
      await origSetArchived(archived, reason);
    };
    const closeBtn = createMockButtonInteraction({
      customId: `gp:ticket:close:${ticket.id}`,
      user: h.user1,
      member: h.member1,
      guild: h.guild,
      channel: h.generalChan,
    });
    const origUpdate = closeBtn.update;
    closeBtn.update = async (options) => {
      callOrder.push('interaction.update');
      await origUpdate(options);
    };

    await router.route(closeBtn);
    expect(h.communityRepo.getTicketById(ticket.id)?.status).toBe('closed');
    expect(closeBtn.updates).toHaveLength(1);
    expect(thread.locked).toBe(true);
    expect(thread.archived).toBe(true);
    expect(h.logChan.sentMessages).toHaveLength(1);
    expect(callOrder).toEqual(['interaction.update', 'setLocked', 'setArchived']);

    // Slash /ticket open and /ticket close (inside thread AND by ticket_id from parent channel)
    await router.route(
      createMockChatInputInteraction({
        commandName: 'ticket',
        subcommand: 'open',
        options: { subject: 'Slash ticket 1', details: 'Opened via slash command' },
        user: h.user1,
        member: h.member1,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    const slashThread1 = h.generalChan.createdThreads[1]!;
    const slashTicket1 = h.communityRepo.getTicketByThreadId(slashThread1.id)!;
    expect(slashTicket1.status).toBe('open');

    await router.route(
      createMockChatInputInteraction({
        commandName: 'ticket',
        subcommand: 'close',
        options: { reason: 'Resolved via slash inside thread' },
        user: h.user1,
        member: h.member1,
        guild: h.guild,
        channel: slashThread1 as unknown as typeof h.generalChan,
        channelId: slashThread1.id,
      }),
    );
    expect(h.communityRepo.getTicketById(slashTicket1.id)?.status).toBe('closed');
    expect(slashThread1.locked).toBe(true);
    expect(slashThread1.archived).toBe(true);

    await router.route(
      createMockChatInputInteraction({
        commandName: 'ticket',
        subcommand: 'open',
        options: { subject: 'Slash ticket 2' },
        user: h.user1,
        member: h.member1,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    const slashThread2 = h.generalChan.createdThreads[2]!;
    const slashTicket2 = h.communityRepo.getTicketByThreadId(slashThread2.id)!;
    await router.route(
      createMockChatInputInteraction({
        commandName: 'ticket',
        subcommand: 'close',
        options: { ticket_id: slashTicket2.id, reason: 'Closed from parent channel' },
        user: h.adminUser,
        member: h.adminMember,
        guild: h.guild,
        channel: h.generalChan,
      }),
    );
    expect(h.communityRepo.getTicketById(slashTicket2.id)?.status).toBe('closed');

    // Double-close rejected with StateError
    const doubleClose = createMockButtonInteraction({
      customId: `gp:ticket:close:${ticket.id}`,
      user: h.user1,
      member: h.member1,
      guild: h.guild,
      channel: h.generalChan,
    });
    await router.route(doubleClose);
    expect(getErrorCode(doubleClose.replies[0])).toContain('TICKET_ALREADY_CLOSED');

    // Fallback to public thread when bot lacks CreatePrivateThreads
    const publicOnlyBot = createMockMember({
      id: 'bot-1',
      user: h.botMe.user,
      permissions: [
        PermissionFlagsBits.CreatePublicThreads,
        PermissionFlagsBits.SendMessagesInThreads,
        PermissionFlagsBits.SendMessages,
      ],
      highestPosition: 50,
    });
    const publicGuild = createMockGuild({
      id: 'guild-pub',
      channels: [h.generalChan],
      me: publicOnlyBot,
    });
    const fallbackRes = await h.communityService.openTicket({
      guild: publicGuild,
      parentChannel: h.generalChan,
      openerId: 'u1',
      subject: 'Public fallback test',
    });
    expect(fallbackRes.ticket.ticketNumber).toBe(1);

    // Missing both thread perms -> PermissionDeniedError
    const noThreadBot = createMockMember({
      id: 'bot-1',
      user: h.botMe.user,
      permissions: [PermissionFlagsBits.SendMessages],
      highestPosition: 50,
    });
    const restrictedGuild = createMockGuild({
      id: 'guild-no-threads',
      channels: [createMockTextChannel({ id: 'c-no-th', guildId: 'guild-no-threads' })],
      me: noThreadBot,
    });
    await expect(
      h.communityService.openTicket({
        guild: restrictedGuild,
        parentChannel: restrictedGuild.channelMap.get('c-no-th')!,
        openerId: 'u1',
        subject: 'Should fail',
      }),
    ).rejects.toThrow(/Create Private Threads|Create Public Threads/i);

    // Suppress unused permission helper warning
    expect(createMockPermissions(0n).has(PermissionFlagsBits.ManageGuild)).toBe(false);
  });
});
