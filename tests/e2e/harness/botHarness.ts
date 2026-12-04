import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ChannelType, Events, PermissionsBitField, type APIEmbed } from 'discord.js';
import { createBotApp, type BotApp } from '../../../src/app.js';
import {
  loadConfig,
  validateDiscordToken,
  type BotConfig,
  type LogLevel,
} from '../../../src/config/env.js';
import type { FeatureModule, VoiceStateLike } from '../../../src/discord/types.js';
import {
  createButtonInteraction,
  createModalSubmitInteraction,
  createSelectInteraction,
  createSlashInteraction,
  FaultInjector,
  MockDiscordWorld,
  MockGuild,
  MockMember,
  MockMessage,
  MockMessageReaction,
  MockRole,
  MockTextChannel,
  MockThread,
  MockUser,
  type InteractionResult,
  type SlashOptionsInput,
} from './mockDiscord.js';

export const VALID_TEST_TOKEN =
  'MTIzNDU2Nzg5MDEyMzQ1Njc4.G12345.abcdefghijklmnopqrstuvwxyz012345';

export interface SeededRoles {
  everyone: MockRole;
  member: MockRole;
  vip: MockRole;
  level5: MockRole;
  level10: MockRole;
  staff: MockRole;
  moderator: MockRole;
  admin: MockRole;
  bot: MockRole;
  higherThanBot: MockRole;
}

export interface SeededChannels {
  general: MockTextChannel;
  logs: MockTextChannel;
  starboard: MockTextChannel;
  welcome: MockTextChannel;
  tickets: MockTextChannel;
  ignoredXp: MockTextChannel;
  exemptMod: MockTextChannel;
  voice1: MockTextChannel;
  voice2: MockTextChannel;
}

export interface SeededGuild {
  guild: MockGuild;
  owner: MockMember;
  admin: MockMember;
  moderator: MockMember;
  staff: MockMember;
  member1: MockMember;
  member2: MockMember;
  member3: MockMember;
  botMember: MockMember;
  roles: SeededRoles;
  channels: SeededChannels;
}

export interface E2EHarnessOptions {
  dbPath?: string;
  useTempFileDb?: boolean;
  token?: string;
  clientId?: string;
  guildId?: string;
  defaultTimezone?: string;
  logLevel?: LogLevel;
  seedDefaultGuild?: boolean;
  schedulerIntervalMs?: number;
  modules?: readonly FeatureModule[];
}

export interface E2EHarness {
  app: BotApp;
  config: BotConfig;
  readonly dbPath: string;
  readonly gatewayLogins: string[];
  readonly world: MockDiscordWorld;
  readonly faults: FaultInjector;
  readonly guild: MockGuild;
  readonly owner: MockMember;
  readonly admin: MockMember;
  readonly moderator: MockMember;
  readonly staff: MockMember;
  readonly member1: MockMember;
  readonly member2: MockMember;
  readonly member3: MockMember;
  readonly botMember: MockMember;
  readonly roles: SeededRoles;
  readonly channels: SeededChannels;

  slash(
    commandPath: string,
    options?: SlashOptionsInput,
    actor?: MockMember | MockUser,
    channel?: MockTextChannel | MockThread | null,
  ): Promise<InteractionResult>;

  button(
    customId: string,
    actor?: MockMember | MockUser,
    message?: MockMessage,
    channel?: MockTextChannel | MockThread | null,
  ): Promise<InteractionResult>;

  selectMenu(
    customId: string,
    values: readonly string[],
    actor?: MockMember | MockUser,
    message?: MockMessage,
    channel?: MockTextChannel | MockThread | null,
  ): Promise<InteractionResult>;

  modalSubmit(
    customId: string,
    fields: Record<string, string>,
    actor?: MockMember | MockUser,
    channel?: MockTextChannel | MockThread | null,
    message?: MockMessage | null,
  ): Promise<InteractionResult>;

  sendMessage(
    channel: MockTextChannel | MockThread,
    author: MockMember | MockUser,
    content: string,
    opts?: {
      embeds?: APIEmbed[];
      components?: Record<string, unknown>[];
      attachments?: Array<{ url: string; name?: string | null }>;
      createdTimestamp?: number;
    },
  ): Promise<MockMessage>;

  editMessage(
    channel: MockTextChannel | MockThread,
    message: MockMessage,
    newContent: string,
  ): Promise<{ oldMessage: MockMessage; newMessage: MockMessage }>;

  voiceTransition(
    member: MockMember,
    fromChannelId: string | null,
    toChannelId: string | null,
    opts?: {
      selfMute?: boolean;
      selfDeaf?: boolean;
      serverMute?: boolean;
      serverDeaf?: boolean;
    },
  ): Promise<void>;

  joinMember(member: MockMember): Promise<void>;
  removeMember(member: MockMember): Promise<void>;

  addReaction(
    message: MockMessage,
    actor: MockMember | MockUser,
    emoji: string,
  ): Promise<MockMessageReaction>;

  removeReaction(
    message: MockMessage,
    actor: MockMember | MockUser,
    emoji: string,
  ): Promise<MockMessageReaction>;

  tickScheduler(
    now?: Date | number,
  ): Promise<{ ran: number; errors: Array<{ job: string; error: unknown }> }>;

  createGuild(name?: string, guildId?: string): SeededGuild;

  restart(overrides?: Partial<E2EHarnessOptions>): Promise<void>;
  cleanup(): Promise<void>;
}

function seedGuildEntities(
  world: MockDiscordWorld,
  opts: { id?: string; name?: string; suffix?: string } = {},
): SeededGuild {
  const suffix = opts.suffix ?? '';
  const ownerUser = world.createUser({ username: `owner${suffix}` });
  const guild = world.createGuild({
    id: opts.id,
    name: opts.name ?? `GuildPulse Test Server${suffix}`,
    ownerUser,
  });

  const memberRole = guild.createRole({
    name: 'Member',
    position: 1,
    permissions: [
      PermissionsBitField.Flags.ViewChannel,
      PermissionsBitField.Flags.SendMessages,
      PermissionsBitField.Flags.ReadMessageHistory,
      PermissionsBitField.Flags.AddReactions,
    ],
  });
  const vipRole = guild.createRole({ name: 'VIP', position: 2 });
  const level5Role = guild.createRole({ name: 'Level 5', position: 3 });
  const level10Role = guild.createRole({ name: 'Level 10', position: 4 });
  const staffRole = guild.createRole({ name: 'Support Staff', position: 5 });
  const moderatorRole = guild.createRole({
    name: 'Moderator',
    position: 10,
    permissions: [
      PermissionsBitField.Flags.ManageMessages,
      PermissionsBitField.Flags.ModerateMembers,
      PermissionsBitField.Flags.KickMembers,
      PermissionsBitField.Flags.ManageThreads,
    ],
  });
  const botRole = guild.createRole({
    name: 'GuildPulse Bot',
    position: 15,
    managed: true,
    permissions: [
      PermissionsBitField.Flags.Administrator,
      PermissionsBitField.Flags.ManageGuild,
      PermissionsBitField.Flags.ManageRoles,
      PermissionsBitField.Flags.ManageChannels,
      PermissionsBitField.Flags.ManageMessages,
      PermissionsBitField.Flags.ManageThreads,
      PermissionsBitField.Flags.ModerateMembers,
      PermissionsBitField.Flags.SendMessages,
      PermissionsBitField.Flags.EmbedLinks,
    ],
  });
  const adminRole = guild.createRole({
    name: 'Admin',
    position: 20,
    permissions: [
      PermissionsBitField.Flags.Administrator,
      PermissionsBitField.Flags.ManageGuild,
      PermissionsBitField.Flags.ManageRoles,
      PermissionsBitField.Flags.ManageChannels,
      PermissionsBitField.Flags.ManageMessages,
      PermissionsBitField.Flags.ManageThreads,
      PermissionsBitField.Flags.ModerateMembers,
    ],
  });
  const higherThanBot = guild.createRole({
    name: 'Executive',
    position: 30,
    permissions: [PermissionsBitField.Flags.ManageGuild],
  });

  guild.botMember.roleIds.add(botRole.id);

  const owner = guild.membersMap.get(ownerUser.id)!;
  owner.roleIds.add(adminRole.id);

  const adminUser = world.createUser({ username: `admin${suffix}` });
  const admin = guild.addMember(adminUser, { roles: [adminRole] });

  const modUser = world.createUser({ username: `moderator${suffix}` });
  const moderator = guild.addMember(modUser, { roles: [moderatorRole] });

  const staffUser = world.createUser({ username: `staff${suffix}` });
  const staff = guild.addMember(staffUser, { roles: [staffRole, memberRole] });

  const member1User = world.createUser({ username: `member1${suffix}` });
  const member1 = guild.addMember(member1User, { roles: [memberRole] });

  const member2User = world.createUser({ username: `member2${suffix}` });
  const member2 = guild.addMember(member2User, { roles: [memberRole] });

  const member3User = world.createUser({ username: `member3${suffix}` });
  const member3 = guild.addMember(member3User, { roles: [memberRole] });

  const channels: SeededChannels = {
    general: guild.createChannel({ name: 'general' }),
    logs: guild.createChannel({ name: 'logs' }),
    starboard: guild.createChannel({ name: 'starboard' }),
    welcome: guild.createChannel({ name: 'welcome' }),
    tickets: guild.createChannel({ name: 'tickets' }),
    ignoredXp: guild.createChannel({ name: 'ignored-xp' }),
    exemptMod: guild.createChannel({ name: 'exempt-mod' }),
    voice1: guild.createChannel({ name: 'voice-1', type: ChannelType.GuildVoice }),
    voice2: guild.createChannel({ name: 'voice-2', type: ChannelType.GuildVoice }),
  };

  return {
    guild,
    owner,
    admin,
    moderator,
    staff,
    member1,
    member2,
    member3,
    botMember: guild.botMember,
    roles: {
      everyone: guild.everyoneRole,
      member: memberRole,
      vip: vipRole,
      level5: level5Role,
      level10: level10Role,
      staff: staffRole,
      moderator: moderatorRole,
      admin: adminRole,
      bot: botRole,
      higherThanBot,
    },
    channels,
  };
}

function parseCommandPath(commandPath: string): {
  commandName: string;
  subcommandGroup: string | null;
  subcommand: string | null;
} {
  const parts = commandPath.trim().replace(/^\//, '').split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    throw new Error(`Invalid empty commandPath: "${commandPath}"`);
  }
  if (parts.length === 1) {
    return { commandName: parts[0]!, subcommandGroup: null, subcommand: null };
  }
  if (parts.length === 2) {
    return { commandName: parts[0]!, subcommandGroup: null, subcommand: parts[1]! };
  }
  return {
    commandName: parts[0]!,
    subcommandGroup: parts[1]!,
    subcommand: parts[2]!,
  };
}

export { loadConfig, validateDiscordToken };

export async function createE2EHarness(
  options: E2EHarnessOptions = {},
): Promise<E2EHarness> {
  let tempDir: string | null = null;
  const dbPath =
    options.dbPath ??
    (options.useTempFileDb
      ? (() => {
          tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'guildpulse-e2e-db-'));
          return path.join(tempDir, 'guildpulse.db');
        })()
      : ':memory:');

  const world = new MockDiscordWorld({ clientId: options.clientId });
  const primary = seedGuildEntities(world, {
    id: options.guildId ?? 'guild-1',
    name: 'GuildPulse Test Server',
  });
  if (options.seedDefaultGuild === false) {
    world.guilds.delete(primary.guild.id);
  }

  const gatewayLogins: string[] = [];

  const buildConfig = (overrides: Partial<E2EHarnessOptions> = {}): BotConfig =>
    loadConfig({
      DISCORD_TOKEN: overrides.token ?? options.token ?? VALID_TEST_TOKEN,
      DISCORD_CLIENT_ID: overrides.clientId ?? options.clientId ?? world.botUser.id,
      DISCORD_GUILD_ID: overrides.guildId ?? options.guildId ?? primary.guild.id,
      DATABASE_PATH: overrides.dbPath ?? dbPath,
      DEFAULT_TIMEZONE:
        overrides.defaultTimezone ?? options.defaultTimezone ?? 'UTC',
      LOG_LEVEL: overrides.logLevel ?? options.logLevel ?? 'error',
    });

  const bootApp = async (cfg: BotConfig, overrides: Partial<E2EHarnessOptions> = {}): Promise<BotApp> => {
    const botApp = createBotApp(cfg, {
      client: world.client,
      gatewayLogin: async (_client, token) => {
        gatewayLogins.push(token);
        world.client.setReady(true);
      },
      schedulerIntervalMs:
        overrides.schedulerIntervalMs ?? options.schedulerIntervalMs ?? 3_600_000,
      modules: overrides.modules ?? options.modules,
    });
    await botApp.start();
    return botApp;
  };

  let currentConfig = buildConfig();
  let currentApp = await bootApp(currentConfig);
  let fallbackAnchorMessage: MockMessage | null = null;

  const getFallbackMessage = (
    actor: MockMember | MockUser,
    channel?: MockTextChannel | MockThread | null,
  ): MockMessage => {
    const ch =
      channel ??
      (actor instanceof MockMember
        ? (actor.guild.channelsMap.first() ?? primary.channels.general)
        : actor.dmChannel);
    if (!fallbackAnchorMessage || fallbackAnchorMessage.channelId !== ch.id) {
      fallbackAnchorMessage = new MockMessage(
        {
          channel: ch,
          guild: ch instanceof MockThread ? ch.guild : ch.guild,
          author: world.botUser,
          member: ch.guild?.botMember ?? null,
          content: '',
        },
        world.faults,
      );
    }
    return fallbackAnchorMessage;
  };

  const resolveContext = (
    actor: MockMember | MockUser,
    channel?: MockTextChannel | MockThread | null,
  ): {
    effectiveActor: MockMember | MockUser;
    guild: MockGuild | null;
    channel: MockTextChannel | MockThread | null;
  } => {
    if (channel instanceof MockTextChannel && channel.isDM) {
      const user = actor instanceof MockMember ? actor.user : actor;
      return { effectiveActor: user, guild: null, channel };
    }
    if (channel === null) {
      const user = actor instanceof MockMember ? actor.user : actor;
      return { effectiveActor: user, guild: null, channel: user.dmChannel };
    }
    if (channel !== undefined) {
      const targetGuild = channel.guild;
      const effectiveActor =
        actor instanceof MockMember
          ? actor
          : (targetGuild?.membersMap.get(actor.id) ?? actor);
      return { effectiveActor, guild: targetGuild, channel };
    }
    if (actor instanceof MockMember) {
      const defaultCh =
        actor.guild.id === primary.guild.id
          ? primary.channels.general
          : (actor.guild.channelsMap.first() ?? null);
      return { effectiveActor: actor, guild: actor.guild, channel: defaultCh };
    }
    return { effectiveActor: actor, guild: null, channel: actor.dmChannel };
  };

  let extraGuildCount = 1;

  const harness: E2EHarness = {
    get app() {
      return currentApp;
    },
    set app(next: BotApp) {
      currentApp = next;
    },
    get config() {
      return currentConfig;
    },
    set config(next: BotConfig) {
      currentConfig = next;
    },
    dbPath,
    gatewayLogins,
    world,
    faults: world.faults,
    guild: primary.guild,
    owner: primary.owner,
    admin: primary.admin,
    moderator: primary.moderator,
    staff: primary.staff,
    member1: primary.member1,
    member2: primary.member2,
    member3: primary.member3,
    botMember: primary.botMember,
    roles: primary.roles,
    channels: primary.channels,

    async slash(
      commandPath: string,
      slashOptions: SlashOptionsInput = {},
      actor: MockMember | MockUser = primary.member1,
      channel?: MockTextChannel | MockThread | null,
    ): Promise<InteractionResult> {
      const parsed = parseCommandPath(commandPath);
      const resolved = resolveContext(actor, channel);
      const { interaction, result } = createSlashInteraction({
        commandName: parsed.commandName,
        subcommandGroup: parsed.subcommandGroup,
        subcommand: parsed.subcommand,
        options: slashOptions,
        actor: resolved.effectiveActor,
        guild: resolved.guild,
        channel: resolved.channel,
      });
      try {
        await currentApp.getRouter().route(interaction);
      } catch (err) {
        result.thrownError = err;
      }
      return result;
    },

    async button(
      customId: string,
      actor: MockMember | MockUser = primary.member1,
      message?: MockMessage,
      channel?: MockTextChannel | MockThread | null,
    ): Promise<InteractionResult> {
      const resolved = resolveContext(actor, channel ?? message?.channel);
      const targetMsg = message ?? getFallbackMessage(resolved.effectiveActor, resolved.channel);
      const { interaction, result } = createButtonInteraction({
        customId,
        actor: resolved.effectiveActor,
        message: targetMsg,
        guild: resolved.guild,
        channel: resolved.channel,
      });
      try {
        await currentApp.getRouter().route(interaction);
      } catch (err) {
        result.thrownError = err;
      }
      return result;
    },

    async selectMenu(
      customId: string,
      values: readonly string[],
      actor: MockMember | MockUser = primary.member1,
      message?: MockMessage,
      channel?: MockTextChannel | MockThread | null,
    ): Promise<InteractionResult> {
      const resolved = resolveContext(actor, channel ?? message?.channel);
      const targetMsg = message ?? getFallbackMessage(resolved.effectiveActor, resolved.channel);
      const { interaction, result } = createSelectInteraction({
        customId,
        values,
        actor: resolved.effectiveActor,
        message: targetMsg,
        guild: resolved.guild,
        channel: resolved.channel,
      });
      try {
        await currentApp.getRouter().route(interaction);
      } catch (err) {
        result.thrownError = err;
      }
      return result;
    },

    async modalSubmit(
      customId: string,
      fields: Record<string, string>,
      actor: MockMember | MockUser = primary.member1,
      channel?: MockTextChannel | MockThread | null,
      message?: MockMessage | null,
    ): Promise<InteractionResult> {
      const resolved = resolveContext(actor, channel ?? message?.channel);
      const { interaction, result } = createModalSubmitInteraction({
        customId,
        fields,
        actor: resolved.effectiveActor,
        message: message ?? null,
        guild: resolved.guild,
        channel: resolved.channel,
      });
      try {
        await currentApp.getRouter().route(interaction);
      } catch (err) {
        result.thrownError = err;
      }
      return result;
    },

    async sendMessage(
      channel: MockTextChannel | MockThread,
      author: MockMember | MockUser,
      content: string,
      opts?: {
        embeds?: APIEmbed[];
        components?: Record<string, unknown>[];
        attachments?: Array<{ url: string; name?: string | null }>;
        createdTimestamp?: number;
      },
    ): Promise<MockMessage> {
      const user = author instanceof MockMember ? author.user : author;
      const member =
        author instanceof MockMember
          ? author
          : (channel.guild?.membersMap.get(user.id) ?? null);
      const msg = channel.recordUserMessage(user, member, content, opts);
      await currentApp.getEventDispatcher().dispatch(Events.MessageCreate, msg);
      return msg;
    },

    async editMessage(
      _channel: MockTextChannel | MockThread,
      message: MockMessage,
      newContent: string,
    ): Promise<{ oldMessage: MockMessage; newMessage: MockMessage }> {
      const oldMessage = message.cloneSnapshot();
      message.content = newContent;
      message.editedAt = Date.now();
      await currentApp
        .getEventDispatcher()
        .dispatch(Events.MessageUpdate, oldMessage, message);
      return { oldMessage, newMessage: message };
    },

    async voiceTransition(
      member: MockMember,
      fromChannelId: string | null,
      toChannelId: string | null,
      opts?: {
        selfMute?: boolean;
        selfDeaf?: boolean;
        serverMute?: boolean;
        serverDeaf?: boolean;
      },
    ): Promise<void> {
      const oldState: VoiceStateLike = {
        guild: member.guild,
        id: member.id,
        channelId: fromChannelId,
        member,
        selfMute: member.voice.selfMute,
        selfDeaf: member.voice.selfDeaf,
        serverMute: member.voice.serverMute,
        serverDeaf: member.voice.serverDeaf,
      };
      member.voice.channelId = toChannelId;
      if (opts?.selfMute !== undefined) member.voice.selfMute = opts.selfMute;
      if (opts?.selfDeaf !== undefined) member.voice.selfDeaf = opts.selfDeaf;
      if (opts?.serverMute !== undefined) member.voice.serverMute = opts.serverMute;
      if (opts?.serverDeaf !== undefined) member.voice.serverDeaf = opts.serverDeaf;

      const newState: VoiceStateLike = {
        guild: member.guild,
        id: member.id,
        channelId: toChannelId,
        member,
        selfMute: member.voice.selfMute,
        selfDeaf: member.voice.selfDeaf,
        serverMute: member.voice.serverMute,
        serverDeaf: member.voice.serverDeaf,
      };
      await currentApp
        .getEventDispatcher()
        .dispatch(Events.VoiceStateUpdate, oldState, newState);
    },

    async joinMember(member: MockMember): Promise<void> {
      member.guild.membersMap.set(member.id, member);
      await currentApp.getEventDispatcher().dispatch(Events.GuildMemberAdd, member);
    },

    async removeMember(member: MockMember): Promise<void> {
      await currentApp
        .getEventDispatcher()
        .dispatch(Events.GuildMemberRemove, member);
      member.guild.removeMember(member.id);
    },

    async addReaction(
      message: MockMessage,
      actor: MockMember | MockUser,
      emoji: string,
    ): Promise<MockMessageReaction> {
      const user = actor instanceof MockMember ? actor.user : actor;
      const reaction = message.addReaction(user, emoji);
      await currentApp
        .getEventDispatcher()
        .dispatch(Events.MessageReactionAdd, reaction, user);
      return reaction;
    },

    async removeReaction(
      message: MockMessage,
      actor: MockMember | MockUser,
      emoji: string,
    ): Promise<MockMessageReaction> {
      const user = actor instanceof MockMember ? actor.user : actor;
      const reaction = message.removeReaction(user, emoji);
      await currentApp
        .getEventDispatcher()
        .dispatch(Events.MessageReactionRemove, reaction, user);
      return reaction;
    },

    async tickScheduler(now: Date | number = new Date()) {
      const date = now instanceof Date ? now : new Date(now);
      return currentApp.getScheduler().runOnce(date);
    },

    createGuild(name?: string, guildId?: string): SeededGuild {
      extraGuildCount += 1;
      return seedGuildEntities(world, {
        id: guildId ?? `guild-${extraGuildCount}`,
        name: name ?? `GuildPulse Test Server ${extraGuildCount}`,
        suffix: `-${extraGuildCount}`,
      });
    },

    async restart(overrides: Partial<E2EHarnessOptions> = {}): Promise<void> {
      await currentApp.stop();
      currentConfig = buildConfig(overrides);
      currentApp = await bootApp(currentConfig, overrides);
    },

    async cleanup(): Promise<void> {
      await currentApp.stop();
      if (tempDir) {
        fs.rmSync(tempDir, { recursive: true, force: true });
        tempDir = null;
      }
    },
  };

  return harness;
}
