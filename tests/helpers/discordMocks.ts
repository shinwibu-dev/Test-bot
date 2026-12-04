import { EventEmitter } from 'node:events';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import type {
  BotEditOptions,
  BotMessageSendOptions,
  BotModalInput,
  BotReplyOptions,
  ButtonInteractionLike,
  ChatInputInteractionLike,
  ChatInputOptionResolverLike,
  GatewayClient,
  GuildLike,
  MemberLike,
  MessageLike,
  ModalInteractionLike,
  PermissionsLike,
  ReactionLike,
  RoleLike,
  SelectInteractionLike,
  TextChannelLike,
  ThreadLike,
  UserLike,
  VoiceStateLike,
} from '../../src/discord/types.js';

export type PermissionInput =
  | bigint
  | string
  | readonly (bigint | string)[]
  | PermissionsLike;

function resolvePermissionBit(p: bigint | string): bigint {
  if (typeof p === 'bigint') return p;
  if (/^\d+$/.test(p)) return BigInt(p);
  const key = p as keyof typeof PermissionFlagsBits;
  const bit = PermissionFlagsBits[key];
  return typeof bit === 'bigint' ? bit : 0n;
}

export function createMockPermissions(
  input: PermissionInput = 0n,
): PermissionsLike {
  if (typeof input === 'object' && input !== null && !Array.isArray(input) && 'has' in input) {
    return input as PermissionsLike;
  }
  const items = Array.isArray(input) ? input : [input as bigint | string];
  let bitfield = 0n;
  for (const item of items) {
    bitfield |= resolvePermissionBit(item);
  }
  const has = (
    perm: bigint | string | readonly (bigint | string)[],
    checkAdmin = true,
  ): boolean => {
    if (
      checkAdmin &&
      (bitfield & PermissionFlagsBits.Administrator) ===
        PermissionFlagsBits.Administrator
    ) {
      return true;
    }
    const required = Array.isArray(perm) ? perm : [perm as bigint | string];
    return required.every((r) => {
      const bit = resolvePermissionBit(r);
      return bit !== 0n && (bitfield & bit) === bit;
    });
  };

  return {
    bitfield,
    has,
    missing: (perms, checkAdmin = true) =>
      perms
        .filter((p) => !has(p, checkAdmin))
        .map((p) => String(p)),
  };
}

export interface MockUser extends UserLike {
  sentMessages: Array<string | BotMessageSendOptions>;
}

export function createMockUser(
  overrides: Partial<UserLike> = {},
): MockUser {
  const sentMessages: Array<string | BotMessageSendOptions> = [];
  const id = overrides.id ?? 'user-1';
  const username = overrides.username ?? 'testuser';

  return {
    id,
    username,
    globalName: overrides.globalName ?? username,
    bot: overrides.bot ?? false,
    tag: overrides.tag ?? `${username}#0001`,
    displayAvatarURL:
      overrides.displayAvatarURL ??
      (() => `https://cdn.discordapp.com/avatars/${id}/avatar.png`),
    sentMessages,
    send:
      overrides.send ??
      (async (options) => {
        sentMessages.push(options);
        return createMockMessage({
          id: `dm-${sentMessages.length}`,
          channelId: `dm-chan-${id}`,
          guildId: null,
          content: typeof options === 'string' ? options : (options.content ?? ''),
          embeds: typeof options === 'string' ? [] : (options.embeds ?? []),
          author: { id: 'bot-1', username: 'GuildPulse', bot: true },
        });
      }),
  };
}

export function createMockRole(overrides: Partial<RoleLike> = {}): RoleLike {
  return {
    id: overrides.id ?? 'role-1',
    name: overrides.name ?? 'Member',
    position: overrides.position ?? 1,
    managed: overrides.managed ?? false,
    editable: overrides.editable ?? true,
    color: overrides.color ?? 0,
    hexColor: overrides.hexColor ?? '#000000',
    mentionable: overrides.mentionable ?? false,
  };
}

export interface MockMember extends MemberLike {
  addedRoles: Array<{ roles: string[]; reason?: string }>;
  removedRoles: Array<{ roles: string[]; reason?: string }>;
  timeouts: Array<{ durationMs: number | null; reason?: string }>;
  kicks: Array<{ reason?: string }>;
  bans: Array<{ reason?: string; deleteMessageSeconds?: number }>;
  roleMap: Map<string, RoleLike>;
}

export function createMockMember(
  overrides: Partial<Omit<MemberLike, 'permissions' | 'roles'>> & {
    permissions?: PermissionInput;
    rolesList?: RoleLike[];
    highestPosition?: number;
  } = {},
): MockMember {
  const user = overrides.user ?? createMockUser({ id: overrides.id ?? 'user-1' });
  const roleMap = new Map<string, RoleLike>();
  for (const r of overrides.rolesList ?? []) {
    roleMap.set(r.id, r);
  }
  const highestRole = (): { id: string; position: number; name?: string } => {
    if (overrides.highestPosition !== undefined) {
      return { id: 'highest-override', position: overrides.highestPosition };
    }
    let best: RoleLike = { id: 'everyone', name: '@everyone', position: 0, managed: false };
    for (const r of roleMap.values()) {
      if (r.position > best.position) best = r;
    }
    return { id: best.id, position: best.position, name: best.name };
  };

  const addedRoles: Array<{ roles: string[]; reason?: string }> = [];
  const removedRoles: Array<{ roles: string[]; reason?: string }> = [];
  const timeouts: Array<{ durationMs: number | null; reason?: string }> = [];
  const kicks: Array<{ reason?: string }> = [];
  const bans: Array<{ reason?: string; deleteMessageSeconds?: number }> = [];

  const member: MockMember = {
    id: overrides.id ?? user.id,
    guildId: overrides.guildId ?? overrides.guild?.id,
    guild: overrides.guild,
    user,
    displayName: overrides.displayName ?? user.username,
    nickname: overrides.nickname ?? null,
    joinedAt: overrides.joinedAt ?? new Date(),
    permissions: createMockPermissions(overrides.permissions ?? 0n),
    roleMap,
    roles: {
      get highest() {
        return highestRole();
      },
      cache: {
        has: (id) => roleMap.has(id),
        get: (id) => roleMap.get(id),
        map: (fn) => Array.from(roleMap.values()).map(fn),
      },
      add: async (roleId, reason) => {
        const list = Array.isArray(roleId) ? [...roleId] : [roleId as string];
        addedRoles.push({ roles: list, reason });
        for (const id of list) {
          if (!roleMap.has(id)) {
            roleMap.set(id, createMockRole({ id, name: id }));
          }
        }
      },
      remove: async (roleId, reason) => {
        const list = Array.isArray(roleId) ? [...roleId] : [roleId as string];
        removedRoles.push({ roles: list, reason });
        for (const id of list) {
          roleMap.delete(id);
        }
      },
    },
    manageable: overrides.manageable ?? true,
    moderatable: overrides.moderatable ?? true,
    kickable: overrides.kickable ?? true,
    bannable: overrides.bannable ?? true,
    communicationDisabledUntilTimestamp:
      overrides.communicationDisabledUntilTimestamp ?? null,
    timeout: async (durationMs, reason) => {
      timeouts.push({ durationMs, reason });
      member.communicationDisabledUntilTimestamp =
        durationMs === null ? null : Date.now() + durationMs;
    },
    kick: async (reason) => {
      kicks.push({ reason });
    },
    ban: async (options) => {
      bans.push(options ?? {});
    },
    voice: overrides.voice ?? { channelId: null },
    addedRoles,
    removedRoles,
    timeouts,
    kicks,
    bans,
  };

  return member;
}

export interface MockThread extends ThreadLike {
  sentMessages: Array<string | BotMessageSendOptions>;
  messageStore: MockMessage[];
  addedMembers: string[];
  removedMembers: string[];
}

export function createMockThread(
  overrides: Partial<ThreadLike> = {},
): MockThread {
  const sentMessages: Array<string | BotMessageSendOptions> = [];
  const messageStore: MockMessage[] = [];
  const addedMembers: string[] = [];
  const removedMembers: string[] = [];
  const thread: MockThread = {
    id: overrides.id ?? 'thread-1',
    name: overrides.name ?? 'ticket-1',
    parentId: overrides.parentId ?? 'chan-1',
    guildId: overrides.guildId ?? 'guild-1',
    archived: overrides.archived ?? false,
    locked: overrides.locked ?? false,
    ownerId: overrides.ownerId ?? null,
    sentMessages,
    messageStore,
    addedMembers,
    removedMembers,
    send: async (options) => {
      sentMessages.push(options);
      const msg = createMockMessage({
        id: `tmsg-${sentMessages.length}`,
        channelId: thread.id,
        guildId: thread.guildId,
        content: typeof options === 'string' ? options : (options.content ?? ''),
        embeds: typeof options === 'string' ? [] : (options.embeds ?? []),
      });
      messageStore.push(msg);
      return msg;
    },
    members: {
      add: async (userId) => {
        addedMembers.push(userId);
      },
      remove: async (userId) => {
        removedMembers.push(userId);
      },
    },
    setArchived: async (archived) => {
      thread.archived = archived;
    },
    setLocked: async (locked) => {
      thread.locked = locked;
    },
    edit: async (options) => {
      if (options.name !== undefined) thread.name = options.name;
      if (options.archived !== undefined) thread.archived = options.archived;
      if (options.locked !== undefined) thread.locked = options.locked;
    },
    messages: {
      fetch: async (options) => {
        if (typeof options === 'string') {
          return messageStore.find((m) => m.id === options) ?? null;
        }
        const limit = options?.limit ?? 50;
        const sliced = messageStore.slice(-limit);
        return new Map(sliced.map((m) => [m.id, m]));
      },
      fetchMany: async (options) => {
        const limit = options?.limit ?? 50;
        return messageStore.slice(-limit);
      },
    },
  };
  return thread;
}

export interface MockTextChannel extends TextChannelLike {
  sentMessages: MockMessage[];
  deletedMessageIds: string[];
  bulkDeletes: Array<{ arg: number | readonly string[]; filterOld?: boolean }>;
  createdThreads: MockThread[];
  messageStore: Map<string, MockMessage>;
}

export function createMockTextChannel(
  overrides: Partial<TextChannelLike> & {
    channelPermissions?: Map<string, PermissionsLike>;
  } = {},
): MockTextChannel {
  const sentMessages: MockMessage[] = [];
  const deletedMessageIds: string[] = [];
  const bulkDeletes: Array<{
    arg: number | readonly string[];
    filterOld?: boolean;
  }> = [];
  const createdThreads: MockThread[] = [];
  const messageStore = new Map<string, MockMessage>();
  const threadStore = new Map<string, MockThread>();

  const channel: MockTextChannel = {
    id: overrides.id ?? 'chan-1',
    name: overrides.name ?? 'general',
    type: overrides.type ?? ChannelType.GuildText,
    guildId: overrides.guildId ?? 'guild-1',
    isTextBased: overrides.isTextBased ?? (() => true),
    isDMBased: overrides.isDMBased ?? (() => false),
    isThread: overrides.isThread ?? (() => false),
    isSendable: overrides.isSendable ?? (() => true),
    sentMessages,
    deletedMessageIds,
    bulkDeletes,
    createdThreads,
    messageStore,
    send:
      overrides.send !== undefined
        ? (overrides.send as TextChannelLike['send'])
        : async (options) => {
            const msg = createMockMessage({
              id: `msg-${sentMessages.length + 1}`,
              channelId: channel.id,
              guildId: channel.guildId ?? null,
              content:
                typeof options === 'string' ? options : (options.content ?? ''),
              embeds:
                typeof options === 'string' ? [] : (options.embeds ?? []),
              components:
                typeof options === 'string' ? [] : (options.components ?? []),
              channel,
            });
            sentMessages.push(msg);
            messageStore.set(msg.id, msg);
            return msg;
          },
    messages: {
      fetch: async (id) => messageStore.get(id) ?? null,
      fetchMany: async (options) => {
        const all = Array.from(messageStore.values()).reverse();
        let filtered = all;
        if (options?.before) {
          const idx = all.findIndex((m) => m.id === options.before);
          if (idx >= 0) {
            filtered = all.slice(idx + 1);
          }
        }
        const limit = options?.limit ?? 50;
        return filtered.slice(0, limit);
      },
      delete: async (id) => {
        deletedMessageIds.push(id);
        messageStore.delete(id);
      },
    },
    bulkDelete: async (arg, filterOld) => {
      bulkDeletes.push({ arg, filterOld });
      if (messageStore.size === 0) {
        const size = typeof arg === 'number' ? arg : arg.length;
        return { size };
      }
      if (typeof arg === 'number') {
        const keys = Array.from(messageStore.keys()).slice(-arg);
        let deleted = 0;
        for (const k of keys) {
          if (messageStore.delete(k)) {
            deleted += 1;
          }
        }
        return { size: deleted };
      }
      let deleted = 0;
      for (const id of arg) {
        if (messageStore.delete(id)) {
          deleted += 1;
        }
      }
      return { size: deleted };
    },
    threads: {
      create: async (options) => {
        const th = createMockThread({
          id: `thread-${createdThreads.length + 1}`,
          name: options.name,
          parentId: channel.id,
          guildId: channel.guildId ?? 'guild-1',
        });
        createdThreads.push(th);
        threadStore.set(th.id, th);
        return th;
      },
      fetch: async (id) => threadStore.get(id) ?? null,
    },
    permissionsFor:
      overrides.permissionsFor ??
      ((member) => {
        const id = typeof member === 'string' ? member : member.id;
        if (overrides.channelPermissions?.has(id)) {
          return overrides.channelPermissions.get(id) ?? null;
        }
        return typeof member === 'string' ? null : member.permissions;
      }),
  };

  return channel;
}

export interface MockMessage extends MessageLike {
  edits: Array<string | BotEditOptions>;
  deleted: boolean;
  replies: Array<string | BotMessageSendOptions>;
}

export function createMockMessage(
  overrides: Partial<MessageLike> = {},
): MockMessage {
  const edits: Array<string | BotEditOptions> = [];
  const replies: Array<string | BotMessageSendOptions> = [];
  const author = overrides.author ?? createMockUser();
  const channel = overrides.channel ?? createMockTextChannel();

  const message: MockMessage = {
    id: overrides.id ?? 'msg-1',
    channelId: overrides.channelId ?? channel.id,
    guildId:
      overrides.guildId !== undefined
        ? overrides.guildId
        : (channel.guildId ?? 'guild-1'),
    content: overrides.content ?? '',
    author,
    member: overrides.member !== undefined ? overrides.member : null,
    createdTimestamp: overrides.createdTimestamp ?? Date.now(),
    partial: overrides.partial ?? false,
    fetch:
      overrides.fetch ??
      (async () => {
        message.partial = false;
        return message;
      }),
    url:
      overrides.url ??
      `https://discord.com/channels/${overrides.guildId ?? 'guild-1'}/${channel.id}/${overrides.id ?? 'msg-1'}`,
    attachments: overrides.attachments,
    mentions: overrides.mentions ?? {
      users: { size: 0 },
      roles: { size: 0 },
      everyone: false,
    },
    embeds: overrides.embeds ?? [],
    components: overrides.components ?? [],
    channel,
    guild: overrides.guild ?? null,
    edits,
    deleted: false,
    replies,
    edit: async (options) => {
      edits.push(options);
      if (typeof options === 'string') {
        message.content = options;
      } else {
        if (options.content !== undefined && options.content !== null) {
          message.content = options.content;
        }
        if (options.embeds !== undefined) {
          message.embeds = [...options.embeds];
        }
        if (options.components !== undefined) {
          message.components = [...options.components];
        }
      }
      return message;
    },
    delete: async () => {
      message.deleted = true;
    },
    reply: async (options) => {
      replies.push(options);
      return createMockMessage({
        id: `reply-${replies.length}`,
        channelId: channel.id,
        guildId: message.guildId,
        content: typeof options === 'string' ? options : (options.content ?? ''),
        channel,
      });
    },
  };

  return message;
}

export interface MockGuild extends GuildLike {
  channelMap: Map<string, TextChannelLike>;
  roleMap: Map<string, RoleLike>;
  memberMap: Map<string, MemberLike>;
}

export function createMockGuild(
  overrides: Partial<Omit<GuildLike, 'channels' | 'roles' | 'members'>> & {
    channels?: TextChannelLike[];
    roles?: RoleLike[];
    members?: MemberLike[];
    me?: MemberLike | null;
  } = {},
): MockGuild {
  const channelMap = new Map<string, TextChannelLike>();
  for (const c of overrides.channels ?? [createMockTextChannel()]) {
    channelMap.set(c.id, c);
  }
  const roleMap = new Map<string, RoleLike>();
  for (const r of overrides.roles ?? [createMockRole()]) {
    roleMap.set(r.id, r);
  }
  const memberMap = new Map<string, MemberLike>();
  for (const m of overrides.members ?? []) {
    memberMap.set(m.id, m);
  }
  const botMe =
    overrides.me !== undefined
      ? overrides.me
      : createMockMember({
          id: 'bot-1',
          user: createMockUser({ id: 'bot-1', username: 'GuildPulse', bot: true }),
          permissions: PermissionFlagsBits.Administrator,
          highestPosition: 50,
        });
  if (botMe) {
    memberMap.set(botMe.id, botMe);
  }

  return {
    id: overrides.id ?? 'guild-1',
    name: overrides.name ?? 'GuildPulse Test Server',
    ownerId: overrides.ownerId ?? 'owner-1',
    memberCount: overrides.memberCount ?? Math.max(1, memberMap.size),
    createdTimestamp: overrides.createdTimestamp ?? Date.now() - 86_400_000,
    preferredLocale: overrides.preferredLocale ?? 'en-US',
    afkChannelId: overrides.afkChannelId ?? null,
    iconURL: overrides.iconURL ?? (() => null),
    channelMap,
    roleMap,
    memberMap,
    channels: {
      cache: {
        get: (id) => channelMap.get(id),
        has: (id) => channelMap.has(id),
        get size() {
          return channelMap.size;
        },
      },
      fetch: async (id) => channelMap.get(id) ?? null,
    },
    roles: {
      cache: {
        get: (id) => roleMap.get(id),
        has: (id) => roleMap.has(id),
        get size() {
          return roleMap.size;
        },
      },
      fetch: async (id) => roleMap.get(id) ?? null,
    },
    members: {
      me: botMe,
      cache: {
        get: (id) => memberMap.get(id),
      },
      fetch: async (id) => memberMap.get(id) ?? null,
      fetchMe: async () => {
        if (!botMe) throw new Error('Bot member not cached');
        return botMe;
      },
    },
  };
}

export interface InteractionResponseLog {
  replies: Array<string | BotReplyOptions>;
  followUps: Array<string | BotReplyOptions>;
  edits: Array<string | BotEditOptions>;
  updates: Array<string | BotEditOptions>;
  modals: BotModalInput[];
}

export interface MockChatInputOptions {
  commandName: string;
  subcommand?: string | null;
  subcommandGroup?: string | null;
  options?: Record<string, unknown>;
  user?: UserLike;
  member?: MemberLike | null;
  guild?: GuildLike | null;
  guildId?: string | null;
  channel?: TextChannelLike | null;
  channelId?: string | null;
  memberPermissions?: PermissionsLike | null;
  replied?: boolean;
  deferred?: boolean;
}

export function createMockChatInputInteraction(
  opts: MockChatInputOptions,
): ChatInputInteractionLike & InteractionResponseLog {
  const user = opts.user ?? createMockUser();
  const guild = opts.guild !== undefined ? opts.guild : createMockGuild();
  const guildId =
    opts.guildId !== undefined ? opts.guildId : (guild ? guild.id : null);
  const channel =
    opts.channel !== undefined
      ? opts.channel
      : createMockTextChannel({ guildId: guildId ?? undefined });
  const channelId =
    opts.channelId !== undefined ? opts.channelId : (channel ? channel.id : null);
  const member =
    opts.member !== undefined
      ? opts.member
      : guild
        ? createMockMember({ id: user.id, user })
        : null;

  const replies: Array<string | BotReplyOptions> = [];
  const followUps: Array<string | BotReplyOptions> = [];
  const edits: Array<string | BotEditOptions> = [];
  const updates: Array<string | BotEditOptions> = [];
  const modals: BotModalInput[] = [];
  const optMap = opts.options ?? {};

  const getRaw = (name: string, required?: boolean) => {
    const val = optMap[name];
    if (val === undefined || val === null) {
      if (required) {
        throw new Error(`Missing required mock option "${name}"`);
      }
      return null;
    }
    return val;
  };

  const optionResolver: ChatInputOptionResolverLike = {
    getSubcommand: ((required?: boolean) => {
      if (!opts.subcommand && required) {
        throw new Error('Missing mock subcommand');
      }
      return opts.subcommand ?? null;
    }) as ChatInputOptionResolverLike['getSubcommand'],
    getSubcommandGroup: ((required?: boolean) => {
      if (!opts.subcommandGroup && required) {
        throw new Error('Missing mock subcommandGroup');
      }
      return opts.subcommandGroup ?? null;
    }) as ChatInputOptionResolverLike['getSubcommandGroup'],
    getString: ((name: string, required?: boolean) =>
      getRaw(name, required) as string | null) as ChatInputOptionResolverLike['getString'],
    getInteger: ((name: string, required?: boolean) =>
      getRaw(name, required) as number | null) as ChatInputOptionResolverLike['getInteger'],
    getNumber: ((name: string, required?: boolean) =>
      getRaw(name, required) as number | null) as ChatInputOptionResolverLike['getNumber'],
    getBoolean: ((name: string, required?: boolean) =>
      getRaw(name, required) as boolean | null) as ChatInputOptionResolverLike['getBoolean'],
    getUser: ((name: string, required?: boolean) =>
      getRaw(name, required) as UserLike | null) as ChatInputOptionResolverLike['getUser'],
    getMember: (name: string) =>
      (optMap[name] as MemberLike | undefined) ?? null,
    getRole: ((name: string, required?: boolean) =>
      getRaw(name, required) as RoleLike | null) as ChatInputOptionResolverLike['getRole'],
    getChannel: ((name: string, required?: boolean) =>
      getRaw(name, required) as TextChannelLike | null) as ChatInputOptionResolverLike['getChannel'],
  };

  const interaction: ChatInputInteractionLike & InteractionResponseLog = {
    kind: 'chatInput',
    id: `int-${Math.random().toString(36).slice(2, 10)}`,
    commandName: opts.commandName,
    options: optionResolver,
    user,
    guildId,
    guild,
    channelId,
    channel,
    member,
    memberPermissions:
      opts.memberPermissions !== undefined
        ? opts.memberPermissions
        : (member?.permissions ?? null),
    replied: opts.replied ?? false,
    deferred: opts.deferred ?? false,
    replies,
    followUps,
    edits,
    updates,
    modals,
    reply: async (options) => {
      replies.push(options);
      interaction.replied = true;
    },
    followUp: async (options) => {
      followUps.push(options);
    },
    editReply: async (options) => {
      edits.push(options);
    },
    deferReply: async () => {
      interaction.deferred = true;
    },
    showModal: async (modal) => {
      modals.push(modal);
    },
  };

  return interaction;
}

export function createMockButtonInteraction(opts: {
  customId: string;
  user?: UserLike;
  member?: MemberLike | null;
  guild?: GuildLike | null;
  guildId?: string | null;
  channel?: TextChannelLike | null;
  message?: MessageLike;
  replied?: boolean;
  deferred?: boolean;
}): ButtonInteractionLike & InteractionResponseLog {
  const user = opts.user ?? createMockUser();
  const guild = opts.guild !== undefined ? opts.guild : createMockGuild();
  const guildId =
    opts.guildId !== undefined ? opts.guildId : (guild ? guild.id : null);
  const channel = opts.channel ?? createMockTextChannel({ guildId: guildId ?? undefined });
  const message = opts.message ?? createMockMessage({ channel, guildId });
  const member =
    opts.member !== undefined
      ? opts.member
      : guild
        ? createMockMember({ id: user.id, user })
        : null;

  const replies: Array<string | BotReplyOptions> = [];
  const followUps: Array<string | BotReplyOptions> = [];
  const edits: Array<string | BotEditOptions> = [];
  const updates: Array<string | BotEditOptions> = [];
  const modals: BotModalInput[] = [];

  const interaction: ButtonInteractionLike & InteractionResponseLog = {
    kind: 'button',
    id: `btn-${Math.random().toString(36).slice(2, 10)}`,
    customId: opts.customId,
    message,
    user,
    guildId,
    guild,
    channelId: channel.id,
    channel,
    member,
    memberPermissions: member?.permissions ?? null,
    replied: opts.replied ?? false,
    deferred: opts.deferred ?? false,
    replies,
    followUps,
    edits,
    updates,
    modals,
    reply: async (options) => {
      replies.push(options);
      interaction.replied = true;
    },
    followUp: async (options) => {
      followUps.push(options);
    },
    editReply: async (options) => {
      edits.push(options);
    },
    deferReply: async () => {
      interaction.deferred = true;
    },
    update: async (options) => {
      updates.push(options);
      interaction.replied = true;
      if (typeof options === 'string') {
        message.content = options;
      } else {
        if (options.content !== undefined && options.content !== null) {
          message.content = options.content;
        }
        if (options.embeds !== undefined) {
          message.embeds = [...options.embeds];
        }
        if (options.components !== undefined) {
          message.components = [...options.components];
        }
      }
    },
    deferUpdate: async () => {
      interaction.deferred = true;
    },
    showModal: async (modal) => {
      modals.push(modal);
    },
  };

  return interaction;
}

export function createMockSelectInteraction(opts: {
  customId: string;
  values: readonly string[];
  user?: UserLike;
  member?: MemberLike | null;
  guild?: GuildLike | null;
  guildId?: string | null;
  channel?: TextChannelLike | null;
  message?: MessageLike;
  replied?: boolean;
  deferred?: boolean;
}): SelectInteractionLike & InteractionResponseLog {
  const user = opts.user ?? createMockUser();
  const guild = opts.guild !== undefined ? opts.guild : createMockGuild();
  const guildId =
    opts.guildId !== undefined ? opts.guildId : (guild ? guild.id : null);
  const channel = opts.channel ?? createMockTextChannel({ guildId: guildId ?? undefined });
  const message = opts.message ?? createMockMessage({ channel, guildId });
  const member =
    opts.member !== undefined
      ? opts.member
      : guild
        ? createMockMember({ id: user.id, user })
        : null;

  const replies: Array<string | BotReplyOptions> = [];
  const followUps: Array<string | BotReplyOptions> = [];
  const edits: Array<string | BotEditOptions> = [];
  const updates: Array<string | BotEditOptions> = [];
  const modals: BotModalInput[] = [];

  const interaction: SelectInteractionLike & InteractionResponseLog = {
    kind: 'select',
    id: `sel-${Math.random().toString(36).slice(2, 10)}`,
    customId: opts.customId,
    values: opts.values,
    message,
    user,
    guildId,
    guild,
    channelId: channel.id,
    channel,
    member,
    memberPermissions: member?.permissions ?? null,
    replied: opts.replied ?? false,
    deferred: opts.deferred ?? false,
    replies,
    followUps,
    edits,
    updates,
    modals,
    reply: async (options) => {
      replies.push(options);
      interaction.replied = true;
    },
    followUp: async (options) => {
      followUps.push(options);
    },
    editReply: async (options) => {
      edits.push(options);
    },
    deferReply: async () => {
      interaction.deferred = true;
    },
    update: async (options) => {
      updates.push(options);
      interaction.replied = true;
      if (typeof options === 'string') {
        message.content = options;
      } else {
        if (options.content !== undefined && options.content !== null) {
          message.content = options.content;
        }
        if (options.embeds !== undefined) {
          message.embeds = [...options.embeds];
        }
        if (options.components !== undefined) {
          message.components = [...options.components];
        }
      }
    },
    deferUpdate: async () => {
      interaction.deferred = true;
    },
    showModal: async (modal) => {
      modals.push(modal);
    },
  };

  return interaction;
}

export function createMockModalInteraction(opts: {
  customId: string;
  fields: Record<string, string>;
  user?: UserLike;
  member?: MemberLike | null;
  guild?: GuildLike | null;
  guildId?: string | null;
  channel?: TextChannelLike | null;
  message?: MessageLike | null;
  replied?: boolean;
  deferred?: boolean;
}): ModalInteractionLike & InteractionResponseLog {
  const user = opts.user ?? createMockUser();
  const guild = opts.guild !== undefined ? opts.guild : createMockGuild();
  const guildId =
    opts.guildId !== undefined ? opts.guildId : (guild ? guild.id : null);
  const channel = opts.channel ?? createMockTextChannel({ guildId: guildId ?? undefined });
  const member =
    opts.member !== undefined
      ? opts.member
      : guild
        ? createMockMember({ id: user.id, user })
        : null;

  const replies: Array<string | BotReplyOptions> = [];
  const followUps: Array<string | BotReplyOptions> = [];
  const edits: Array<string | BotEditOptions> = [];
  const updates: Array<string | BotEditOptions> = [];
  const modals: BotModalInput[] = [];

  const interaction: ModalInteractionLike & InteractionResponseLog = {
    kind: 'modal',
    id: `mod-${Math.random().toString(36).slice(2, 10)}`,
    customId: opts.customId,
    message: opts.message ?? null,
    fields: {
      getTextInputValue: (id: string) => opts.fields[id] ?? '',
    },
    user,
    guildId,
    guild,
    channelId: channel.id,
    channel,
    member,
    memberPermissions: member?.permissions ?? null,
    replied: opts.replied ?? false,
    deferred: opts.deferred ?? false,
    replies,
    followUps,
    edits,
    updates,
    modals,
    reply: async (options) => {
      replies.push(options);
      interaction.replied = true;
    },
    followUp: async (options) => {
      followUps.push(options);
    },
    editReply: async (options) => {
      edits.push(options);
    },
    deferReply: async () => {
      interaction.deferred = true;
    },
  };

  return interaction;
}

export interface MockGatewayClient extends GatewayClient {
  guildMap: Map<string, GuildLike>;
  channelMap: Map<string, TextChannelLike>;
  userMap: Map<string, UserLike>;
  loginTokens: string[];
  destroyed: boolean;
  ready: boolean;
  emitEvent(event: string, ...args: unknown[]): void;
}

export function createMockClient(
  guilds: GuildLike[] = [],
): MockGatewayClient {
  const emitter = new EventEmitter();
  const guildMap = new Map<string, GuildLike>();
  const channelMap = new Map<string, TextChannelLike>();
  const userMap = new Map<string, UserLike>();
  const loginTokens: string[] = [];

  for (const g of guilds) {
    guildMap.set(g.id, g);
  }

  const client: MockGatewayClient = {
    user: { id: 'bot-1', username: 'GuildPulse', tag: 'GuildPulse#0001' },
    guildMap,
    channelMap,
    userMap,
    loginTokens,
    destroyed: false,
    ready: false,
    guilds: {
      cache: {
        get size() {
          return guildMap.size;
        },
        get: (id) => guildMap.get(id),
        values: () => guildMap.values(),
      },
      fetch: async (id) => guildMap.get(id) ?? null,
    },
    channels: {
      cache: {
        get: (id) => {
          const direct = channelMap.get(id);
          if (direct) return direct;
          for (const g of guildMap.values()) {
            const found = g.channels.cache.get(id);
            if (found) return found;
          }
          return undefined;
        },
      },
      fetch: async (id) => {
        const direct = channelMap.get(id);
        if (direct) return direct;
        for (const g of guildMap.values()) {
          const found = g.channels.cache.get(id) ?? (await g.channels.fetch(id));
          if (found) return found;
        }
        return null;
      },
    },
    users: {
      cache: {
        get: (id) => {
          const direct = userMap.get(id);
          if (direct) return direct;
          for (const g of guildMap.values()) {
            const member = g.members.cache.get(id);
            if (member) return member.user;
          }
          return undefined;
        },
      },
      fetch: async (id) => {
        const direct = userMap.get(id);
        if (direct) return direct;
        for (const g of guildMap.values()) {
          const member = g.members.cache.get(id) ?? (await g.members.fetch(id));
          if (member) return member.user;
        }
        return null;
      },
    },
    isReady: () => client.ready,
    uptime: 12_345,
    on: (event, listener) => emitter.on(event, listener),
    once: (event, listener) => emitter.once(event, listener),
    login: async (token) => {
      loginTokens.push(token);
      client.ready = true;
      return token;
    },
    destroy: async () => {
      client.destroyed = true;
      client.ready = false;
    },
    emitEvent: (event, ...args) => {
      emitter.emit(event, ...args);
    },
  };

  return client;
}

export interface MockReaction extends ReactionLike {
  userMap: Map<string, UserLike>;
}

export function createMockReaction(
  overrides: {
    emoji?: string | { id?: string | null; name?: string | null };
    count?: number | null;
    partial?: boolean;
    message?: MessageLike;
    users?: UserLike[];
  } = {},
): MockReaction {
  const emojiSpec = overrides.emoji ?? '⭐';
  const emojiObj =
    typeof emojiSpec === 'string'
      ? { id: null, name: emojiSpec, toString: () => emojiSpec }
      : {
          id: emojiSpec.id ?? null,
          name: emojiSpec.name ?? null,
          toString: () =>
            emojiSpec.id
              ? `<:${emojiSpec.name ?? 'emoji'}:${emojiSpec.id}>`
              : (emojiSpec.name ?? '⭐'),
        };

  const userMap = new Map<string, UserLike>();
  for (const u of overrides.users ?? []) {
    userMap.set(u.id, u);
  }

  const message = overrides.message ?? createMockMessage();

  const reaction: MockReaction = {
    emoji: emojiObj,
    count:
      overrides.count !== undefined
        ? overrides.count
        : (overrides.users?.length ?? 0),
    partial: overrides.partial ?? false,
    message,
    userMap,
    fetch: async () => {
      reaction.partial = false;
      return reaction;
    },
    users: {
      fetch: async () => userMap,
    },
  };

  return reaction;
}

export function createMockVoiceState(
  overrides: Partial<VoiceStateLike> = {},
): VoiceStateLike {
  const guild = overrides.guild ?? createMockGuild();
  const member =
    overrides.member !== undefined
      ? overrides.member
      : createMockMember({ id: overrides.id ?? 'user-1' });
  return {
    guild,
    id: overrides.id ?? member?.id ?? 'user-1',
    channelId: overrides.channelId !== undefined ? overrides.channelId : null,
    member,
    selfMute: overrides.selfMute ?? false,
    selfDeaf: overrides.selfDeaf ?? false,
    serverMute: overrides.serverMute ?? false,
    serverDeaf: overrides.serverDeaf ?? false,
  };
}
