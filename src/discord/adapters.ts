import {
  MessageFlags,
  PermissionsBitField,
  type APIEmbed,
  type APIInteractionDataResolvedGuildMember,
  type APIRole,
  type AnySelectMenuInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type Guild,
  type GuildMember,
  type Interaction,
  type InteractionEditReplyOptions,
  type InteractionReplyOptions,
  type InteractionUpdateOptions,
  type Message,
  type MessageCreateOptions,
  type MessageEditOptions,
  type MessageReaction,
  type ModalSubmitInteraction,
  type PartialGuildMember,
  type PartialMessage,
  type PartialMessageReaction,
  type PartialUser,
  type Role,
  type ThreadChannel,
  type User,
  type VoiceState,
} from 'discord.js';
import type {
  BotEditOptions,
  BotInteraction,
  BotMessageSendOptions,
  BotModalInput,
  BotReplyOptions,
  ButtonInteractionLike,
  ChatInputInteractionLike,
  ChatInputOptionResolverLike,
  EmbedInput,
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
} from './types.js';

function normalizeEmbed(embed: EmbedInput): APIEmbed {
  if ('toJSON' in embed && typeof embed.toJSON === 'function') {
    return embed.toJSON();
  }
  return embed as APIEmbed;
}

export function toDiscordMessageOptions(
  opts: string | BotMessageSendOptions,
): MessageCreateOptions {
  if (typeof opts === 'string') {
    return { content: opts };
  }
  return {
    ...(opts.content !== undefined ? { content: opts.content } : {}),
    ...(opts.embeds !== undefined
      ? { embeds: opts.embeds.map(normalizeEmbed) }
      : {}),
    ...(opts.components !== undefined
      ? { components: opts.components as MessageCreateOptions['components'] }
      : {}),
    ...(opts.allowedMentions !== undefined
      ? {
          allowedMentions:
            opts.allowedMentions as MessageCreateOptions['allowedMentions'],
        }
      : {}),
  };
}

export function toDiscordReplyOptions(
  opts: string | BotReplyOptions,
): InteractionReplyOptions {
  if (typeof opts === 'string') {
    return { content: opts };
  }
  return {
    ...(opts.content !== undefined ? { content: opts.content } : {}),
    ...(opts.embeds !== undefined
      ? { embeds: opts.embeds.map(normalizeEmbed) }
      : {}),
    ...(opts.components !== undefined
      ? { components: opts.components as InteractionReplyOptions['components'] }
      : {}),
    ...(opts.allowedMentions !== undefined
      ? {
          allowedMentions:
            opts.allowedMentions as InteractionReplyOptions['allowedMentions'],
        }
      : {}),
    ...(opts.ephemeral === true ? { flags: MessageFlags.Ephemeral } : {}),
  };
}

export function toDiscordEditOptions(
  opts: string | BotEditOptions,
): InteractionEditReplyOptions {
  if (typeof opts === 'string') {
    return { content: opts };
  }
  return {
    ...(opts.content !== undefined ? { content: opts.content } : {}),
    ...(opts.embeds !== undefined
      ? { embeds: opts.embeds.map(normalizeEmbed) }
      : {}),
    ...(opts.components !== undefined
      ? {
          components:
            opts.components as InteractionEditReplyOptions['components'],
        }
      : {}),
    ...(opts.allowedMentions !== undefined
      ? {
          allowedMentions:
            opts.allowedMentions as InteractionEditReplyOptions['allowedMentions'],
        }
      : {}),
  };
}

function toDiscordMessageEditOptions(
  opts: string | BotEditOptions,
): MessageEditOptions {
  if (typeof opts === 'string') {
    return { content: opts };
  }
  return {
    ...(opts.content !== undefined ? { content: opts.content } : {}),
    ...(opts.embeds !== undefined
      ? { embeds: opts.embeds.map(normalizeEmbed) }
      : {}),
    ...(opts.components !== undefined
      ? { components: opts.components as MessageEditOptions['components'] }
      : {}),
    ...(opts.allowedMentions !== undefined
      ? {
          allowedMentions:
            opts.allowedMentions as MessageEditOptions['allowedMentions'],
        }
      : {}),
  };
}

function toDiscordUpdateOptions(
  opts: string | BotEditOptions,
): InteractionUpdateOptions {
  if (typeof opts === 'string') {
    return { content: opts };
  }
  return {
    ...(opts.content !== undefined ? { content: opts.content } : {}),
    ...(opts.embeds !== undefined
      ? { embeds: opts.embeds.map(normalizeEmbed) }
      : {}),
    ...(opts.components !== undefined
      ? {
          components: opts.components as InteractionUpdateOptions['components'],
        }
      : {}),
    ...(opts.allowedMentions !== undefined
      ? {
          allowedMentions:
            opts.allowedMentions as InteractionUpdateOptions['allowedMentions'],
        }
      : {}),
  };
}

export function adaptPermissions(
  perms: Readonly<PermissionsBitField> | string | bigint | null | undefined,
): PermissionsLike {
  if (!perms) {
    const empty = new PermissionsBitField(0n);
    return {
      bitfield: empty.bitfield,
      has: (p, checkAdmin = true) =>
        empty.has(p as Parameters<PermissionsBitField['has']>[0], checkAdmin),
      missing: (p, checkAdmin = true) =>
        empty.missing(
          p as Parameters<PermissionsBitField['missing']>[0],
          checkAdmin,
        ),
    };
  }

  const bitfield =
    perms instanceof PermissionsBitField
      ? perms
      : new PermissionsBitField(
          typeof perms === 'string' ? BigInt(perms) : perms,
        );

  return {
    bitfield: bitfield.bitfield,
    has: (p, checkAdmin = true) =>
      bitfield.has(p as Parameters<PermissionsBitField['has']>[0], checkAdmin),
    missing: (p, checkAdmin = true) =>
      bitfield.missing(
        p as Parameters<PermissionsBitField['missing']>[0],
        checkAdmin,
      ),
  };
}

export function adaptUser(user: User | PartialUser): UserLike {
  return {
    id: user.id,
    username: user.username ?? 'unknown',
    globalName: user.globalName ?? null,
    bot: Boolean(user.bot),
    tag: user.tag ?? undefined,
    displayAvatarURL: (options) =>
      user.displayAvatarURL(options as { size?: 16 | 32 | 64 | 128 | 256 | 512 | 1024 | 2048 | 4096 }),
    send: async (options) => {
      const sent = await user.send(toDiscordMessageOptions(options));
      return adaptMessage(sent);
    },
  };
}

export function adaptRole(role: Role | APIRole): RoleLike {
  let position = 0;
  try {
    position = role.position;
  } catch {
    position = 'rawPosition' in role && typeof role.rawPosition === 'number' ? role.rawPosition : 0;
  }
  let editable: boolean | undefined;
  if ('editable' in role) {
    try {
      editable = role.editable;
    } catch {
      editable = undefined;
    }
  }
  let color: number | undefined;
  if ('color' in role) {
    try {
      color = role.color;
    } catch {
      color = undefined;
    }
  }
  let hexColor: string | undefined;
  if ('hexColor' in role) {
    try {
      hexColor = role.hexColor;
    } catch {
      hexColor = undefined;
    }
  }
  return {
    id: role.id,
    name: role.name,
    position,
    managed: role.managed,
    editable,
    color,
    hexColor,
    mentionable: role.mentionable,
  };
}

function safeReadBool(fn: () => boolean | undefined): boolean | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

export function adaptMember(
  member: GuildMember | PartialGuildMember | APIInteractionDataResolvedGuildMember,
  fallbackUser?: UserLike,
  includeGuild = true,
): MemberLike {
  if ('guild' in member && 'roles' in member && typeof member.roles === 'object' && 'highest' in member.roles) {
    const gm = member as GuildMember | PartialGuildMember;
    const user = gm.user
      ? adaptUser(gm.user)
      : (fallbackUser ?? {
          id: (() => {
            try {
              return gm.id ?? 'unknown';
            } catch {
              return 'unknown';
            }
          })(),
          username: 'unknown',
          bot: false,
        });
    let displayName = user.globalName ?? user.username ?? user.id;
    try {
      if (gm.displayName) {
        displayName = gm.displayName;
      }
    } catch {
      if (gm.nickname) {
        displayName = gm.nickname;
      }
    }
    let permissions: PermissionsLike;
    try {
      permissions = adaptPermissions(gm.permissions);
    } catch {
      permissions = adaptPermissions(null);
    }
    let highestRole: { id: string; position: number; name?: string } = {
      id: user.id,
      position: 0,
      name: '@everyone',
    };
    try {
      highestRole = {
        id: gm.roles.highest.id,
        position: gm.roles.highest.position,
        name: gm.roles.highest.name,
      };
    } catch {
      // Partial member may lack guild role cache or user ID
    }
    let voiceChannelId: string | null = null;
    try {
      voiceChannelId = gm.voice?.channelId ?? null;
    } catch {
      voiceChannelId = null;
    }

    return {
      id: user.id,
      guildId: gm.guild?.id,
      guild: includeGuild && gm.guild ? adaptGuild(gm.guild) : undefined,
      user,
      displayName,
      nickname: gm.nickname ?? null,
      joinedAt: gm.joinedAt ?? null,
      permissions,
      roles: {
        highest: highestRole,
        cache: {
          has: (id) => {
            try {
              return gm.roles.cache.has(id);
            } catch {
              return false;
            }
          },
          get: (id) => {
            try {
              const r = gm.roles.cache.get(id);
              return r ? adaptRole(r) : undefined;
            } catch {
              return undefined;
            }
          },
          map: (fn) => {
            try {
              return gm.roles.cache.map((r) => fn(adaptRole(r)));
            } catch {
              return [];
            }
          },
        },
        add: (roleId, reason) =>
          gm.roles.add(
            roleId as string | string[],
            reason,
          ),
        remove: (roleId, reason) =>
          gm.roles.remove(
            roleId as string | string[],
            reason,
          ),
      },
      manageable: safeReadBool(() => gm.manageable),
      moderatable: safeReadBool(() => gm.moderatable),
      kickable: safeReadBool(() => gm.kickable),
      bannable: safeReadBool(() => gm.bannable),
      communicationDisabledUntilTimestamp:
        gm.communicationDisabledUntilTimestamp ?? null,
      timeout: (durationMs, reason) => gm.timeout(durationMs, reason),
      kick: (reason) => gm.kick(reason),
      ban: (options) => gm.ban(options),
      voice: { channelId: voiceChannelId },
    };
  }

  const apiMember = member as APIInteractionDataResolvedGuildMember & {
    user?: {
      id: string;
      username: string;
      global_name?: string | null;
      bot?: boolean;
    };
  };
  const userObj: UserLike = apiMember.user
    ? {
        id: apiMember.user.id,
        username: apiMember.user.username,
        globalName: apiMember.user.global_name ?? null,
        bot: Boolean(apiMember.user.bot),
      }
    : (fallbackUser ?? { id: 'unknown', username: 'unknown', bot: false });

  return {
    id: userObj.id,
    user: userObj,
    displayName: apiMember.nick ?? userObj.globalName ?? userObj.username,
    nickname: apiMember.nick ?? null,
    joinedAt: apiMember.joined_at ? new Date(apiMember.joined_at) : null,
    permissions: adaptPermissions(apiMember.permissions),
    roles: {
      highest: { id: userObj.id, position: 0 },
      cache: {
        has: (id) => apiMember.roles.includes(id),
        get: () => undefined,
      },
      add: async () => {
        throw new Error('Cannot modify roles on uncached API member.');
      },
      remove: async () => {
        throw new Error('Cannot modify roles on uncached API member.');
      },
    },
  };
}

export function adaptThread(thread: ThreadChannel): ThreadLike {
  return {
    id: thread.id,
    name: thread.name,
    parentId: thread.parentId,
    guildId: thread.guildId,
    archived: Boolean(thread.archived),
    locked: Boolean(thread.locked),
    ownerId: thread.ownerId,
    send: async (options) => {
      const sent = await thread.send(toDiscordMessageOptions(options));
      return adaptMessage(sent);
    },
    members: {
      add: (userId) => thread.members.add(userId),
      remove: (userId) => thread.members.remove(userId),
    },
    setArchived: (archived, reason) => thread.setArchived(archived, reason),
    setLocked: (locked, reason) => thread.setLocked(locked, reason),
    edit: (options) => thread.edit(options),
    messages: {
      fetch: (options) =>
        typeof options === 'string'
          ? thread.messages.fetch(options)
          : thread.messages.fetch(options),
      fetchMany: async (options) => {
        const col = await thread.messages.fetch(options ?? { limit: 50 });
        return Array.from(col.values()).map((m) => adaptMessage(m));
      },
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function adaptTextChannel(channel: any): TextChannelLike {
  const isTextBasedFn =
    typeof channel?.isTextBased === 'function'
      ? () => Boolean(channel.isTextBased())
      : () => true;
  const isSendableFn =
    typeof channel?.isSendable === 'function'
      ? () => Boolean(channel.isSendable())
      : isTextBasedFn;
  const isThread =
    typeof channel?.isThread === 'function' && Boolean(channel.isThread());

  return {
    id: String(channel?.id ?? ''),
    name: String(channel?.name ?? 'dm'),
    type: Number(channel?.type ?? 0),
    guildId: typeof channel?.guildId === 'string' ? channel.guildId : undefined,
    isTextBased: isTextBasedFn,
    isDMBased:
      typeof channel?.isDMBased === 'function'
        ? () => Boolean(channel.isDMBased())
        : undefined,
    isThread:
      typeof channel?.isThread === 'function'
        ? () => Boolean(channel.isThread())
        : undefined,
    isSendable: isSendableFn,
    send: async (options) => {
      if (typeof channel?.send !== 'function') {
        throw new Error(`Channel ${channel?.id ?? 'unknown'} is not sendable.`);
      }
      const sent = await channel.send(toDiscordMessageOptions(options));
      return adaptMessage(sent);
    },
    messages: channel?.messages
      ? {
          fetch: async (id: string) => {
            try {
              const msg = await channel.messages.fetch(id);
              return msg ? adaptMessage(msg) : null;
            } catch {
              return null;
            }
          },
          fetchMany: async (options?: { limit?: number; before?: string }) => {
            const col = await channel.messages.fetch(options ?? { limit: 50 });
            return Array.from(col.values()).map((m) =>
              adaptMessage(m as Message),
            );
          },
          delete:
            typeof channel.messages.delete === 'function'
              ? (id: string) => channel.messages.delete(id)
              : undefined,
        }
      : undefined,
    bulkDelete:
      typeof channel?.bulkDelete === 'function'
        ? async (messages, filterOld = true) => {
            const deleted = await channel.bulkDelete(messages, filterOld);
            return { size: Number(deleted?.size ?? 0) };
          }
        : undefined,
    threads: channel?.threads
      ? {
          create: async (options) => {
            const thread = await channel.threads.create(options);
            return adaptThread(thread);
          },
          fetch: async (id: string) => {
            try {
              const thread = await channel.threads.fetch(id);
              return thread ? adaptThread(thread) : null;
            } catch {
              return null;
            }
          },
        }
      : undefined,
    ...(isThread
      ? {
          members: channel?.members
            ? {
                add: (userId: string) => channel.members.add(userId),
                remove:
                  typeof channel.members.remove === 'function'
                    ? (userId: string) => channel.members.remove(userId)
                    : undefined,
              }
            : undefined,
          setArchived:
            typeof channel?.setArchived === 'function'
              ? (archived: boolean, reason?: string) =>
                  channel.setArchived(archived, reason)
              : undefined,
          setLocked:
            typeof channel?.setLocked === 'function'
              ? (locked: boolean, reason?: string) =>
                  channel.setLocked(locked, reason)
              : undefined,
          edit:
            typeof channel?.edit === 'function'
              ? (options: {
                  name?: string;
                  archived?: boolean;
                  locked?: boolean;
                  reason?: string;
                }) => channel.edit(options)
              : undefined,
        }
      : {}),
    permissionsFor:
      typeof channel?.permissionsFor === 'function'
        ? (member) => {
            const targetId = typeof member === 'string' ? member : member.id;
            const perms = channel.permissionsFor(targetId);
            return perms ? adaptPermissions(perms) : null;
          }
        : undefined,
  };
}

export function adaptMessage(message: Message | PartialMessage): MessageLike {
  const author = message.author
    ? adaptUser(message.author)
    : { id: 'unknown', username: 'unknown', bot: false };
  return {
    id: message.id,
    channelId: message.channelId,
    guildId: message.guildId,
    content: message.content ?? '',
    author,
    member: message.member ? adaptMember(message.member, undefined, false) : null,
    createdTimestamp: message.createdTimestamp,
    partial: message.partial,
    fetch: async () => adaptMessage(await message.fetch()),
    url: message.url,
    attachments: message.attachments
      ? {
          size: message.attachments.size,
          map: (fn) =>
            message.attachments.map((a) => fn({ url: a.url, name: a.name })),
        }
      : undefined,
    mentions: message.mentions
      ? {
          users: { size: message.mentions.users.size },
          roles: { size: message.mentions.roles.size },
          everyone: message.mentions.everyone,
        }
      : undefined,
    embeds: message.embeds,
    components: message.components,
    channel: adaptTextChannel(message.channel),
    guild: message.guild ? adaptGuild(message.guild) : null,
    edit: async (options) => {
      const updated = await message.edit(toDiscordMessageEditOptions(options));
      return adaptMessage(updated);
    },
    delete: () => message.delete(),
    reply: async (options) => {
      const replied = await message.reply(toDiscordMessageOptions(options));
      return adaptMessage(replied);
    },
  };
}

export function adaptGuild(guild: Guild): GuildLike {
  return {
    id: guild.id,
    name: guild.name,
    ownerId: guild.ownerId,
    memberCount: guild.memberCount,
    createdTimestamp: guild.createdTimestamp,
    preferredLocale: guild.preferredLocale,
    afkChannelId: guild.afkChannelId,
    iconURL: (options) =>
      guild.iconURL(
        options as { size?: 16 | 32 | 64 | 128 | 256 | 512 | 1024 | 2048 | 4096 },
      ),
    channels: {
      cache: {
        get: (id) => {
          const ch = guild.channels.cache.get(id);
          return ch ? adaptTextChannel(ch) : undefined;
        },
        has: (id) => guild.channels.cache.has(id),
        size: guild.channels.cache.size,
      },
      fetch: async (id) => {
        try {
          const ch = await guild.channels.fetch(id);
          return ch ? adaptTextChannel(ch) : null;
        } catch {
          return null;
        }
      },
    },
    roles: {
      cache: {
        get: (id) => {
          const r = guild.roles.cache.get(id);
          return r ? adaptRole(r) : undefined;
        },
        has: (id) => guild.roles.cache.has(id),
        size: guild.roles.cache.size,
      },
      fetch: async (id) => {
        try {
          const r = await guild.roles.fetch(id);
          return r ? adaptRole(r) : null;
        } catch {
          return null;
        }
      },
      highest: (() => {
        try {
          return guild.roles.highest ? adaptRole(guild.roles.highest) : undefined;
        } catch {
          return undefined;
        }
      })(),
    },
    members: {
      me: (() => {
        try {
          return guild.members.me ? adaptMember(guild.members.me, undefined, false) : null;
        } catch {
          return null;
        }
      })(),
      cache: {
        get: (id) => {
          const m = guild.members.cache.get(id);
          return m ? adaptMember(m, undefined, false) : undefined;
        },
      },
      fetch: async (userId) => {
        try {
          const m = await guild.members.fetch(userId);
          return m ? adaptMember(m, undefined, false) : null;
        } catch {
          return null;
        }
      },
      fetchMe: async () => {
        const me = await guild.members.fetchMe();
        return adaptMember(me, undefined, false);
      },
    },
  };
}

export function adaptReaction(
  reaction: MessageReaction | PartialMessageReaction,
): ReactionLike {
  return {
    emoji: {
      id: reaction.emoji.id,
      name: reaction.emoji.name,
      toString: () => reaction.emoji.toString(),
    },
    count: reaction.count,
    partial: reaction.partial,
    message: adaptMessage(reaction.message),
    fetch: async () => {
      const full = await reaction.fetch();
      return adaptReaction(full);
    },
    users: {
      fetch: async () => {
        const col = await reaction.users.fetch();
        const map = new Map<string, UserLike>();
        for (const [id, u] of col.entries()) {
          map.set(id, adaptUser(u));
        }
        return map;
      },
    },
  };
}

export function adaptVoiceState(vs: VoiceState): VoiceStateLike {
  return {
    guild: adaptGuild(vs.guild),
    id: vs.id,
    channelId: vs.channelId,
    member: vs.member ? adaptMember(vs.member, undefined, false) : null,
    selfMute: vs.selfMute,
    selfDeaf: vs.selfDeaf,
    serverMute: vs.serverMute,
    serverDeaf: vs.serverDeaf,
  };
}

function adaptChatInputOptions(
  interaction: ChatInputCommandInteraction,
): ChatInputOptionResolverLike {
  const opts = interaction.options;
  return {
    getSubcommand: ((required?: boolean) =>
      opts.getSubcommand(required as false)) as ChatInputOptionResolverLike['getSubcommand'],
    getSubcommandGroup: ((required?: boolean) =>
      opts.getSubcommandGroup(required as false)) as ChatInputOptionResolverLike['getSubcommandGroup'],
    getString: ((name: string, required?: boolean) =>
      opts.getString(name, required as false)) as ChatInputOptionResolverLike['getString'],
    getInteger: ((name: string, required?: boolean) =>
      opts.getInteger(name, required as false)) as ChatInputOptionResolverLike['getInteger'],
    getNumber: ((name: string, required?: boolean) =>
      opts.getNumber(name, required as false)) as ChatInputOptionResolverLike['getNumber'],
    getBoolean: ((name: string, required?: boolean) =>
      opts.getBoolean(name, required as false)) as ChatInputOptionResolverLike['getBoolean'],
    getUser: ((name: string, required?: boolean) => {
      const u = opts.getUser(name, required as false);
      return u ? adaptUser(u) : null;
    }) as ChatInputOptionResolverLike['getUser'],
    getMember: (name: string) => {
      const m = opts.getMember(name);
      return m ? adaptMember(m as GuildMember | APIInteractionDataResolvedGuildMember) : null;
    },
    getRole: ((name: string, required?: boolean) => {
      const r = opts.getRole(name, required as false);
      return r ? adaptRole(r) : null;
    }) as ChatInputOptionResolverLike['getRole'],
    getChannel: ((name: string, required?: boolean) => {
      const c = opts.getChannel(name, required as false);
      return c ? adaptTextChannel(c) : null;
    }) as ChatInputOptionResolverLike['getChannel'],
  };
}

function adaptBaseInteraction(
  interaction:
    | ChatInputCommandInteraction
    | ButtonInteraction
    | AnySelectMenuInteraction
    | ModalSubmitInteraction,
) {
  return {
    id: interaction.id,
    user: adaptUser(interaction.user),
    guildId: interaction.guildId,
    guild: interaction.guild ? adaptGuild(interaction.guild) : null,
    channelId: interaction.channelId,
    channel: interaction.channel ? adaptTextChannel(interaction.channel) : null,
    member: interaction.member
      ? adaptMember(
          interaction.member as GuildMember | APIInteractionDataResolvedGuildMember,
          adaptUser(interaction.user),
          false,
        )
      : null,
    appPermissions: interaction.appPermissions
      ? adaptPermissions(interaction.appPermissions)
      : null,
    memberPermissions: interaction.memberPermissions
      ? adaptPermissions(interaction.memberPermissions)
      : null,
    get replied() {
      return interaction.replied;
    },
    get deferred() {
      return interaction.deferred;
    },
    reply: async (options: string | BotReplyOptions) => {
      await interaction.reply(toDiscordReplyOptions(options));
    },
    followUp: async (options: string | BotReplyOptions) => {
      const msg = await interaction.followUp(toDiscordReplyOptions(options));
      return adaptMessage(msg);
    },
    editReply: async (options: string | BotEditOptions) => {
      const msg = await interaction.editReply(toDiscordEditOptions(options));
      return adaptMessage(msg);
    },
    deferReply: async (options?: { ephemeral?: boolean }) => {
      await interaction.deferReply(
        options?.ephemeral ? { flags: MessageFlags.Ephemeral } : undefined,
      );
    },
  };
}

function normalizeModalInput(modal: BotModalInput) {
  if ('toJSON' in modal && typeof modal.toJSON === 'function') {
    return modal as Parameters<ChatInputCommandInteraction['showModal']>[0];
  }
  return modal as unknown as Parameters<
    ChatInputCommandInteraction['showModal']
  >[0];
}

export function adaptInteraction(
  interaction: Interaction,
): BotInteraction | null {
  if (interaction.isChatInputCommand()) {
    const base = adaptBaseInteraction(interaction);
    const adapted: ChatInputInteractionLike = {
      ...base,
      kind: 'chatInput',
      commandName: interaction.commandName,
      options: adaptChatInputOptions(interaction),
      showModal: async (modal) => {
        await interaction.showModal(normalizeModalInput(modal));
      },
    };
    return adapted;
  }

  if (interaction.isButton()) {
    const base = adaptBaseInteraction(interaction);
    const adapted: ButtonInteractionLike = {
      ...base,
      kind: 'button',
      customId: interaction.customId,
      message: adaptMessage(interaction.message),
      update: async (options) => {
        await interaction.update(toDiscordUpdateOptions(options));
      },
      deferUpdate: async () => {
        await interaction.deferUpdate();
      },
      showModal: async (modal) => {
        await interaction.showModal(normalizeModalInput(modal));
      },
    };
    return adapted;
  }

  if (interaction.isAnySelectMenu()) {
    const base = adaptBaseInteraction(interaction);
    const adapted: SelectInteractionLike = {
      ...base,
      kind: 'select',
      customId: interaction.customId,
      values: interaction.values,
      message: adaptMessage(interaction.message),
      update: async (options) => {
        await interaction.update(toDiscordUpdateOptions(options));
      },
      deferUpdate: async () => {
        await interaction.deferUpdate();
      },
      showModal: async (modal) => {
        await interaction.showModal(normalizeModalInput(modal));
      },
    };
    return adapted;
  }

  if (interaction.isModalSubmit()) {
    const base = adaptBaseInteraction(interaction);
    const adapted: ModalInteractionLike = {
      ...base,
      kind: 'modal',
      customId: interaction.customId,
      message: interaction.message ? adaptMessage(interaction.message) : null,
      fields: {
        getTextInputValue: (customId: string) =>
          interaction.fields.getTextInputValue(customId),
      },
    };
    return adapted;
  }

  return null;
}

export function adaptClient(client: Client): GatewayClient {
  return {
    get user() {
      if (!client.user) return null;
      return {
        id: client.user.id,
        username: client.user.username,
        tag: client.user.tag,
      };
    },
    guilds: {
      cache: {
        get size() {
          return client.guilds.cache.size;
        },
        get: (id: string) => {
          const g = client.guilds.cache.get(id);
          return g ? adaptGuild(g) : undefined;
        },
        *values() {
          for (const g of client.guilds.cache.values()) {
            yield adaptGuild(g);
          }
        },
      },
      fetch: async (id: string) => {
        try {
          const g = await client.guilds.fetch(id);
          return g ? adaptGuild(g) : null;
        } catch {
          return null;
        }
      },
    },
    channels: {
      cache: {
        get: (id: string) => {
          const ch = client.channels.cache.get(id);
          return ch ? adaptTextChannel(ch) : undefined;
        },
      },
      fetch: async (id: string) => {
        try {
          const ch = await client.channels.fetch(id);
          return ch ? adaptTextChannel(ch) : null;
        } catch {
          return null;
        }
      },
    },
    users: {
      cache: {
        get: (id: string) => {
          const u = client.users.cache.get(id);
          return u ? adaptUser(u) : undefined;
        },
      },
      fetch: async (id: string) => {
        try {
          const u = await client.users.fetch(id);
          return u ? adaptUser(u) : null;
        } catch {
          return null;
        }
      },
    },
    isReady: () => client.isReady(),
    get uptime() {
      return client.uptime;
    },
    on: (event, listener) => client.on(event, listener),
    once: (event, listener) => client.once(event, listener),
    login: (token) => client.login(token),
    destroy: () => client.destroy(),
  };
}

export function ensureBotInteraction(
  input: Interaction | BotInteraction,
): BotInteraction | null {
  if ('kind' in input) {
    return input;
  }
  return adaptInteraction(input);
}

export function ensureMessageLike(
  input: Message | PartialMessage | MessageLike,
): MessageLike {
  if ('author' in input && 'edit' in input && !('cleanContent' in input)) {
    return input as MessageLike;
  }
  return adaptMessage(input as Message | PartialMessage);
}

export function ensureMemberLike(
  input: GuildMember | PartialGuildMember | MemberLike,
): MemberLike {
  if ('client' in input) {
    return adaptMember(input as GuildMember | PartialGuildMember);
  }
  return input as MemberLike;
}

export function ensureReactionLike(
  input: MessageReaction | PartialMessageReaction | ReactionLike,
): ReactionLike {
  if ('client' in input) {
    return adaptReaction(input as MessageReaction | PartialMessageReaction);
  }
  return input as ReactionLike;
}

export function ensureUserLike(
  input: User | PartialUser | UserLike,
): UserLike {
  if ('client' in input) {
    return adaptUser(input as User | PartialUser);
  }
  return input as UserLike;
}

export function ensureVoiceStateLike(
  input: VoiceState | VoiceStateLike,
): VoiceStateLike {
  if ('client' in input) {
    return adaptVoiceState(input as VoiceState);
  }
  return input as VoiceStateLike;
}
