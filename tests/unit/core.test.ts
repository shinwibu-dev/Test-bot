import { Client, Events, GatewayIntentBits, Partials, PermissionFlagsBits } from 'discord.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBotApp, type BotApp } from '../../src/app.js';
import { adaptGuild, adaptMember } from '../../src/discord/adapters.js';
import {
  GuildOnlyError,
  HierarchyError,
  PermissionDeniedError,
  StateError,
  ValidationError,
} from '../../src/config/errors.js';
import { formatProgressBar, paginate } from '../../src/core/embeds.js';
import {
  checkManageableRole,
  checkModerationTarget,
  requireBotPerms,
  requireGuild,
  requireModuleEnabled,
  requireUserPerms,
} from '../../src/core/guards.js';
import { Scheduler } from '../../src/core/scheduler.js';
import { openDatabase } from '../../src/storage/database.js';
import { runMigrations } from '../../src/storage/migrations.js';
import { GuildConfigRepo } from '../../src/storage/repositories/guildConfigRepo.js';
import { createLogger } from '../../src/utils/logger.js';
import {
  createMockButtonInteraction,
  createMockChatInputInteraction,
  createMockClient,
  createMockGuild,
  createMockMember,
  createMockRole,
  createMockSelectInteraction,
  createMockTextChannel,
  createMockUser,
} from '../helpers/discordMocks.js';

const VALID_SYNTHETIC_TOKEN =
  'MTIzNDU2Nzg5MDEyMzQ1Njc4.GhIjKl.MnOpQrStUvWxYz0123456789_-abcd';

const appsToStop: BotApp[] = [];

afterEach(async () => {
  for (const app of appsToStop.splice(0)) {
    await app.stop();
  }
});

function makeTestApp(extraModules: Parameters<typeof createBotApp>[1] = {}) {
  const guild = createMockGuild({ id: 'guild-1', ownerId: 'owner-1' });
  const client = createMockClient([guild]);
  const app = createBotApp(
    {
      discordToken: VALID_SYNTHETIC_TOKEN,
      databasePath: ':memory:',
      defaultTimezone: 'UTC',
      logLevel: 'error',
    },
    {
      database: openDatabase(':memory:'),
      client,
      gatewayLogin: async () => undefined,
      ...extraModules,
    },
  );
  appsToStop.push(app);
  return { app, guild, client };
}

describe('Guards', () => {
  it('enforces guild-only and module-enabled checks', () => {
    const dmInteraction = createMockChatInputInteraction({
      commandName: 'serverinfo',
      guild: null,
      guildId: null,
    });
    expect(() => requireGuild(dmInteraction)).toThrow(GuildOnlyError);

    const guildInteraction = createMockChatInputInteraction({
      commandName: 'serverinfo',
    });
    expect(requireGuild(guildInteraction).guildId).toBe('guild-1');

    const db = openDatabase(':memory:');
    runMigrations(db);
    const repo = new GuildConfigRepo(db);
    repo.setModuleEnabled('guild-1', 'polls', false);

    expect(() => requireModuleEnabled(repo, 'guild-1', 'core')).not.toThrow();
    expect(() => requireModuleEnabled(repo, 'guild-1', 'polls')).toThrow(
      StateError,
    );
    db.close();
  });

  it('enforces user and bot permissions with Administrator bypass', () => {
    const basicMember = createMockMember({ id: 'u1', permissions: 0n });
    const basicInt = createMockChatInputInteraction({
      commandName: 'config',
      member: basicMember,
    });
    expect(() =>
      requireUserPerms(
        basicInt,
        [PermissionFlagsBits.ManageGuild],
        'Manage Server',
      ),
    ).toThrow(PermissionDeniedError);

    const adminMember = createMockMember({
      id: 'u2',
      permissions: PermissionFlagsBits.Administrator,
    });
    const adminInt = createMockChatInputInteraction({
      commandName: 'config',
      member: adminMember,
    });
    expect(() =>
      requireUserPerms(
        adminInt,
        [PermissionFlagsBits.ManageGuild],
        'Manage Server',
      ),
    ).not.toThrow();

    const weakBot = createMockMember({ id: 'bot-1', permissions: 0n });
    const guildNoBotPerms = createMockGuild({ me: weakBot });
    expect(() =>
      requireBotPerms(
        guildNoBotPerms,
        null,
        [PermissionFlagsBits.ManageRoles],
        'Manage Roles',
      ),
    ).toThrow(PermissionDeniedError);
  });

  it('enforces moderation target and role hierarchy checks', () => {
    const actor = createMockMember({ id: 'mod-1', highestPosition: 10 });
    const bot = createMockMember({ id: 'bot-1', highestPosition: 15 });
    const lowerTarget = createMockMember({ id: 'user-2', highestPosition: 5 });
    const equalTarget = createMockMember({ id: 'user-3', highestPosition: 10 });
    const ownerTarget = createMockMember({ id: 'owner-1', highestPosition: 1 });
    const aboveBotTarget = createMockMember({
      id: 'user-4',
      highestPosition: 20,
    });

    expect(() =>
      checkModerationTarget(actor, actor, 'owner-1', bot),
    ).toThrow(ValidationError);
    expect(() =>
      checkModerationTarget(actor, bot, 'owner-1', bot),
    ).toThrow(ValidationError);
    expect(() =>
      checkModerationTarget(actor, ownerTarget, 'owner-1', bot),
    ).toThrow(HierarchyError);
    expect(() =>
      checkModerationTarget(actor, equalTarget, 'owner-1', bot),
    ).toThrow(HierarchyError);
    expect(() =>
      checkModerationTarget(ownerTarget, aboveBotTarget, 'owner-1', bot),
    ).toThrow(HierarchyError);
    expect(() =>
      checkModerationTarget(actor, lowerTarget, 'owner-1', bot),
    ).not.toThrow();

    const managedRole = createMockRole({
      id: 'r-managed',
      name: 'BotRole',
      position: 2,
      managed: true,
    });
    const highRole = createMockRole({
      id: 'r-high',
      name: 'AdminRole',
      position: 18,
    });
    const okRole = createMockRole({
      id: 'r-ok',
      name: 'MemberRole',
      position: 4,
    });

    expect(() =>
      checkManageableRole(managedRole, bot, actor, 'owner-1', 'guild-1'),
    ).toThrow(HierarchyError);
    expect(() =>
      checkManageableRole(highRole, bot, actor, 'owner-1', 'guild-1'),
    ).toThrow(HierarchyError);
    expect(() =>
      checkManageableRole(okRole, bot, actor, 'owner-1', 'guild-1'),
    ).not.toThrow();
  });
});

describe('Embeds & Scheduler', () => {
  it('formats progress bars and paginates safely', () => {
    expect(formatProgressBar(0, 100, { length: 10 })).toBe('[░░░░░░░░░░] 0%');
    expect(formatProgressBar(50, 100, { length: 10 })).toBe('[█████░░░░░] 50%');
    expect(formatProgressBar(150, 100, { length: 10 })).toBe('[██████████] 100%');
    expect(formatProgressBar(10, 0, { length: 5 })).toBe('[░░░░░] 0%');

    expect(paginate([], 3, 10)).toEqual({
      items: [],
      page: 1,
      totalPages: 1,
      totalItems: 0,
      hasPrev: false,
      hasNext: false,
    });

    expect(paginate([1, 2, 3, 4, 5], 99, 2)).toEqual({
      items: [5],
      page: 3,
      totalPages: 3,
      totalItems: 5,
      hasPrev: true,
      hasNext: false,
    });

    expect(() => paginate([1], 1, 0)).toThrow(ValidationError);
  });

  it('executes scheduled jobs deterministically and isolates errors', async () => {
    const logger = createLogger({ level: 'error', sink: () => undefined });
    const scheduler = new Scheduler(logger);
    const order: string[] = [];

    scheduler.registerJob('first', () => {
      order.push('first');
    });
    scheduler.registerJob('broken', () => {
      order.push('broken');
      throw new Error('Job boom');
    });
    scheduler.registerJob('last', () => {
      order.push('last');
    });

    const result = await scheduler.runOnce(new Date('2026-01-01T00:00:00Z'));
    expect(order).toEqual(['first', 'broken', 'last']);
    expect(result.ran).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.job).toBe('broken');
  });
});

describe('Router, Error Boundary & EventDispatcher', () => {
  it('routes GuildPulseError vs unexpected errors safely across fresh/deferred/replied interactions', async () => {
    const { app } = makeTestApp({
      modules: [
        {
          id: 'tags',
          name: 'Tags',
          description: 'Test module',
          commands: [
            {
              data: {
                name: 'boom',
                description: 'Throws unexpected error',
                toJSON: () => ({ name: 'boom', description: 'Throws' }),
              },
              module: 'tags',
              execute: async () => {
                throw new Error('Secret database crash details');
              },
            },
          ],
          componentHandlers: [
            {
              prefix: 'gp:role:',
              module: 'tags',
              execute: async (i) => {
                await i.reply('matched role');
              },
            },
            {
              prefix: 'gp:rolesel:',
              module: 'tags',
              execute: async (i) => {
                await i.reply('matched rolesel');
              },
            },
          ],
        },
      ],
    });

    const router = app.getRouter();

    // 1. Fresh interaction unexpected error -> ephemeral reply with Ref, no raw stack/message
    const boomInt = createMockChatInputInteraction({ commandName: 'boom' });
    await router.route(boomInt);
    expect(boomInt.replies).toHaveLength(1);
    const replyOpts = boomInt.replies[0] as {
      ephemeral?: boolean;
      embeds?: Array<{ toJSON(): { description?: string; footer?: { text?: string } } }>;
    };
    expect(replyOpts.ephemeral).toBe(true);
    const json = replyOpts.embeds?.[0]?.toJSON();
    expect(json?.description).not.toContain('Secret database crash details');
    expect(json?.footer?.text).toContain('Ref:');

    // 2. Deferred interaction domain error -> followUp
    const unknownDeferred = createMockChatInputInteraction({
      commandName: 'nonexistent',
      deferred: true,
    });
    await router.route(unknownDeferred);
    expect(unknownDeferred.replies).toHaveLength(0);
    expect(unknownDeferred.followUps).toHaveLength(1);

    // 3. Longest-prefix match: gp:rolesel: beats gp:role:
    const selectInt = createMockSelectInteraction({
      customId: 'gp:rolesel:panel-1',
      values: ['r1'],
    });
    await router.route(selectInt);
    expect(selectInt.replies[0]).toBe('matched rolesel');

    const btnInt = createMockButtonInteraction({
      customId: 'gp:role:panel-1:r1',
    });
    await router.route(btnInt);
    expect(btnInt.replies[0]).toBe('matched role');

    // 4. Disabled module blocks command
    app.getContext().guildConfigRepo.setModuleEnabled('guild-1', 'tags', false);
    const blockedInt = createMockChatInputInteraction({ commandName: 'boom' });
    await router.route(blockedInt);
    const blockedEmbed = (
      blockedInt.replies[0] as { embeds: Array<{ toJSON(): { description?: string } }> }
    ).embeds[0]!.toJSON();
    expect(blockedEmbed.description).toContain('disabled');
  });

  it('isolates failing event listeners without aborting sibling listeners', async () => {
    const { app, client } = makeTestApp();
    const dispatcher = app.getEventDispatcher();
    const calls: string[] = [];

    dispatcher.on(Events.MessageCreate, 'failingListener', () => {
      calls.push('failing');
      throw new Error('Listener crashed');
    });
    dispatcher.on(Events.MessageCreate, 'healthyListener', () => {
      calls.push('healthy');
    });

    await dispatcher.dispatch(Events.MessageCreate, {});
    expect(calls).toEqual(['failing', 'healthy']);

    const readyListener = vi.fn();
    dispatcher.on(Events.ClientReady, 'readySpy', readyListener);
    client.emitEvent(Events.ClientReady, client);
    await Promise.resolve();
    expect(readyListener).toHaveBeenCalledTimes(1);
  });
});

describe('Core Slash Commands', () => {
  it('executes /help, /botstatus, /serverinfo, and /config end-to-end', async () => {
    const { app, guild } = makeTestApp();
    const router = app.getRouter();

    const adminMember = createMockMember({
      id: 'admin-1',
      user: createMockUser({ id: 'admin-1', username: 'Admin' }),
      permissions: PermissionFlagsBits.ManageGuild,
    });
    const regularMember = createMockMember({
      id: 'user-2',
      user: createMockUser({ id: 'user-2', username: 'Regular' }),
      permissions: 0n,
    });

    // /help (overview + specific + unknown)
    const helpAll = createMockChatInputInteraction({
      commandName: 'help',
      guild: null,
      guildId: null,
      member: null,
    });
    await router.route(helpAll);
    expect(helpAll.replies).toHaveLength(1);

    const helpCore = createMockChatInputInteraction({
      commandName: 'help',
      options: { module: 'core' },
    });
    await router.route(helpCore);
    expect(helpCore.replies).toHaveLength(1);

    const helpUnknown = createMockChatInputInteraction({
      commandName: 'help',
      options: { module: 'doesnotexist' },
    });
    await router.route(helpUnknown);
    const errEmbed = (
      helpUnknown.replies[0] as { embeds: Array<{ toJSON(): { footer?: { text?: string } } }> }
    ).embeds[0]!.toJSON();
    expect(errEmbed.footer?.text).toContain('MODULE_NOT_FOUND');

    // /botstatus
    const statusInt = createMockChatInputInteraction({
      commandName: 'botstatus',
    });
    await router.route(statusInt);
    expect(statusInt.replies).toHaveLength(1);

    // /serverinfo in guild vs DM
    const serverInfoDm = createMockChatInputInteraction({
      commandName: 'serverinfo',
      guild: null,
      guildId: null,
      member: null,
    });
    await router.route(serverInfoDm);
    expect(
      (
        serverInfoDm.replies[0] as { embeds: Array<{ toJSON(): { footer?: { text?: string } } }> }
      ).embeds[0]!.toJSON().footer?.text,
    ).toContain('GUILD_ONLY');

    const serverInfoGuild = createMockChatInputInteraction({
      commandName: 'serverinfo',
      guild,
    });
    await router.route(serverInfoGuild);
    expect(serverInfoGuild.replies).toHaveLength(1);

    // /config permission denial
    const unauthConfig = createMockChatInputInteraction({
      commandName: 'config',
      subcommand: 'view',
      member: regularMember,
      guild,
    });
    await router.route(unauthConfig);
    expect(
      (
        unauthConfig.replies[0] as { embeds: Array<{ toJSON(): { footer?: { text?: string } } }> }
      ).embeds[0]!.toJSON().footer?.text,
    ).toContain('PERMISSION_DENIED');

    // /config timezone valid & invalid
    const badTz = createMockChatInputInteraction({
      commandName: 'config',
      subcommand: 'timezone',
      options: { tz: 'Not/A_Zone' },
      member: adminMember,
      guild,
    });
    await router.route(badTz);
    expect(
      (
        badTz.replies[0] as { embeds: Array<{ toJSON(): { footer?: { text?: string } } }> }
      ).embeds[0]!.toJSON().footer?.text,
    ).toContain('VALIDATION_ERROR');

    const goodTz = createMockChatInputInteraction({
      commandName: 'config',
      subcommand: 'timezone',
      options: { tz: 'America/Chicago' },
      member: adminMember,
      guild,
    });
    await router.route(goodTz);
    expect(app.getContext().guildConfigRepo.ensure(guild.id).timezone).toBe(
      'America/Chicago',
    );

    // /config module toggle & core disable protection
    const disableCore = createMockChatInputInteraction({
      commandName: 'config',
      subcommand: 'module',
      options: { name: 'core', enabled: false },
      member: adminMember,
      guild,
    });
    await router.route(disableCore);
    expect(
      (
        disableCore.replies[0] as { embeds: Array<{ toJSON(): { footer?: { text?: string } } }> }
      ).embeds[0]!.toJSON().footer?.text,
    ).toContain('VALIDATION_ERROR');

    const disablePolls = createMockChatInputInteraction({
      commandName: 'config',
      subcommand: 'module',
      options: { name: 'polls', enabled: false },
      member: adminMember,
      guild,
    });
    await router.route(disablePolls);
    expect(
      app.getContext().guildConfigRepo.isModuleEnabled(guild.id, 'polls'),
    ).toBe(false);

    // /config log_channel set & clear
    const logChan = createMockTextChannel({ id: 'log-chan-1', name: 'mod-logs' });
    const setLog = createMockChatInputInteraction({
      commandName: 'config',
      subcommand: 'log_channel',
      options: { channel: logChan },
      member: adminMember,
      guild,
    });
    await router.route(setLog);
    expect(app.getContext().guildConfigRepo.ensure(guild.id).logChannelId).toBe(
      'log-chan-1',
    );

    const clearLog = createMockChatInputInteraction({
      commandName: 'config',
      subcommand: 'log_channel',
      options: {},
      member: adminMember,
      guild,
    });
    await router.route(clearLog);
    expect(
      app.getContext().guildConfigRepo.ensure(guild.id).logChannelId,
    ).toBeNull();

    // /config view
    const viewCfg = createMockChatInputInteraction({
      commandName: 'config',
      subcommand: 'view',
      member: adminMember,
      guild,
    });
    await router.route(viewCfg);
    expect(viewCfg.replies).toHaveLength(1);
  });
});

describe('Discord.js Adapter Partial & Uncached-Me Safety', () => {
  it('adapts real discord.js Guild and PartialGuildMember with uncached members.me and nullable user without throwing', async () => {
    const client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
      partials: [Partials.GuildMember],
    });
    try {
      // @ts-expect-error internal discord.js cache population for unit test
      client.user = client.users._add({
        id: 'bot-1',
        username: 'GuildPulse',
        discriminator: '0',
        bot: true,
      });
      // @ts-expect-error internal discord.js cache population for unit test
      const guild = client.guilds._add({
        id: '100000000000000001',
        name: 'Uncached Guild',
        owner_id: '100000000000000002',
        member_count: 1,
        roles: [
          {
            id: '100000000000000001',
            name: '@everyone',
            position: 0,
            permissions: '0',
            colors: { primary_color: 0, secondary_color: null, tertiary_color: null },
            managed: false,
            mentionable: false,
          },
        ],
        channels: [],
      });

      // PartialGuildMember with user present & uncached me (test adaptMember BEFORE adaptGuild accesses guild.members.me)
      expect(guild.members.cache.get('bot-1')).toBeUndefined();
      // @ts-expect-error internal discord.js cache population for unit test
      const partialMember = guild.members._add(
        {
          user: { id: '200000000000000001', username: 'LeavingUser', discriminator: '0', bot: false },
          roles: [],
        },
        false,
      );
      expect(partialMember.partial).toBe(true);
      const adaptedMember = adaptMember(partialMember);
      expect(adaptedMember.id).toBe('200000000000000001');
      expect(adaptedMember.user.username).toBe('LeavingUser');
      expect(adaptedMember.guild?.roles.highest?.editable).toBeUndefined();

      // Fresh guild with uncached members.me via adaptGuild directly
      // @ts-expect-error internal discord.js cache population for unit test
      const guild2 = client.guilds._add({
        id: '100000000000000003',
        name: 'Uncached Guild 2',
        owner_id: '100000000000000004',
        member_count: 1,
        roles: [
          {
            id: '100000000000000003',
            name: '@everyone',
            position: 0,
            permissions: '0',
            colors: { primary_color: 0, secondary_color: null, tertiary_color: null },
            managed: false,
            mentionable: false,
          },
        ],
        channels: [],
      });
      expect(guild2.members.cache.get('bot-1')).toBeUndefined();
      const adaptedGuild = adaptGuild(guild2);
      expect(adaptedGuild.id).toBe('100000000000000003');
      expect(adaptedGuild.roles.highest?.editable).toBeUndefined();

      // PartialGuildMember with user: null
      const nullUserPartial = Object.create(
        Object.getPrototypeOf(partialMember),
      ) as typeof partialMember;
      Object.assign(nullUserPartial, {
        guild,
        client,
        user: null,
        nickname: null,
        joinedTimestamp: null,
        _roles: [],
        communicationDisabledUntilTimestamp: null,
      });
      const adaptedNullUser = adaptMember(nullUserPartial);
      expect(adaptedNullUser.user.username).toBe('unknown');
      expect(adaptedNullUser.user.bot).toBe(false);
    } finally {
      await client.destroy();
    }
  });

  it('returns members.me = null when client.user is null or guild.members.me getter throws', async () => {
    const client = new Client({
      intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
      partials: [Partials.GuildMember],
    });
    try {
      expect(client.user).toBeNull();
      // @ts-expect-error internal discord.js cache population for unit test
      const guild = client.guilds._add({
        id: '100000000000000005',
        name: 'Null Client User Guild',
        owner_id: '100000000000000006',
        member_count: 1,
        roles: [
          {
            id: '100000000000000005',
            name: '@everyone',
            position: 0,
            permissions: '0',
            colors: { primary_color: 0, secondary_color: null, tertiary_color: null },
            managed: false,
            mentionable: false,
          },
        ],
        channels: [],
      });

      const adaptedWithNullUser = adaptGuild(guild);
      expect(adaptedWithNullUser.members.me).toBeNull();

      // @ts-expect-error internal discord.js cache population for unit test
      const partialMember = guild.members._add(
        {
          user: { id: '200000000000000002', username: 'Joiner', discriminator: '0', bot: false },
          roles: [],
        },
        false,
      );
      const adaptedMember = adaptMember(partialMember);
      expect(adaptedMember.guild?.members.me).toBeNull();

      // Explicit getter throw on guild.members.me
      Object.defineProperty(guild.members, 'me', {
        configurable: true,
        get() {
          throw new Error('GuildUncachedMe');
        },
      });
      const adaptedWithThrowingGetter = adaptGuild(guild);
      expect(adaptedWithThrowingGetter.members.me).toBeNull();
    } finally {
      await client.destroy();
    }
  });
});
