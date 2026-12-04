import { EventEmitter } from 'node:events';
import {
  ChannelType,
  PermissionsBitField,
  type APIEmbed,
  type PermissionResolvable,
} from 'discord.js';
import type {
  AllowedMentionsLike,
  BotEditOptions,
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
  MemberRoleManagerLike,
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
} from '../../../src/discord/types.js';

let idCounter = 100_000_000_000_000_000n;

export function nextSnowflake(): string {
  idCounter += 1n;
  return idCounter.toString();
}

export class MockCollection<K, V> extends Map<K, V> {
  find(predicate: (value: V, key: K, collection: this) => boolean): V | undefined {
    for (const [k, v] of this.entries()) {
      if (predicate(v, k, this)) {
        return v;
      }
    }
    return undefined;
  }

  filter(predicate: (value: V, key: K, collection: this) => boolean): MockCollection<K, V> {
    const out = new MockCollection<K, V>();
    for (const [k, v] of this.entries()) {
      if (predicate(v, k, this)) {
        out.set(k, v);
      }
    }
    return out;
  }

  map<T>(fn: (value: V, key: K, collection: this) => T): T[] {
    const out: T[] = [];
    for (const [k, v] of this.entries()) {
      out.push(fn(v, k, this));
    }
    return out;
  }

  some(predicate: (value: V, key: K, collection: this) => boolean): boolean {
    for (const [k, v] of this.entries()) {
      if (predicate(v, k, this)) return true;
    }
    return false;
  }

  every(predicate: (value: V, key: K, collection: this) => boolean): boolean {
    for (const [k, v] of this.entries()) {
      if (!predicate(v, k, this)) return false;
    }
    return true;
  }

  first(): V | undefined {
    for (const v of this.values()) {
      return v;
    }
    return undefined;
  }

  array(): V[] {
    return Array.from(this.values());
  }

  sort(compareFn: (a: V, b: V) => number): MockCollection<K, V> {
    const entries = Array.from(this.entries()).sort(([, a], [, b]) => compareFn(a, b));
    return new MockCollection<K, V>(entries);
  }
}

export class MockPermissions implements PermissionsLike {
  readonly bitfield: bigint;

  constructor(bits: PermissionResolvable = 0n) {
    this.bitfield = new PermissionsBitField(bits).bitfield;
  }

  has(
    permission: bigint | string | readonly (bigint | string)[],
    checkAdmin = true,
  ): boolean {
    const field = new PermissionsBitField(this.bitfield);
    if (Array.isArray(permission)) {
      return field.has(permission as PermissionResolvable, checkAdmin);
    }
    return field.has(permission as PermissionResolvable, checkAdmin);
  }

  missing(permissions: readonly (bigint | string)[], checkAdmin = true): string[] {
    const field = new PermissionsBitField(this.bitfield);
    return field.missing(permissions as PermissionResolvable, checkAdmin);
  }

  toArray(): string[] {
    return new PermissionsBitField(this.bitfield).toArray();
  }
}

export function normalizeEmbed(embed: EmbedInput): APIEmbed {
  if (typeof (embed as { toJSON?: unknown }).toJSON === 'function') {
    return structuredClone((embed as { toJSON(): APIEmbed }).toJSON());
  }
  return structuredClone(embed as APIEmbed);
}

export function normalizeComponent(component: unknown): Record<string, unknown> {
  if (
    component !== null &&
    typeof component === 'object' &&
    typeof (component as { toJSON?: unknown }).toJSON === 'function'
  ) {
    return structuredClone((component as { toJSON(): Record<string, unknown> }).toJSON());
  }
  return structuredClone(component as Record<string, unknown>);
}

function normalizeSendPayload(
  options: string | BotMessageSendOptions | BotReplyOptions | BotEditOptions,
): {
  content: string | undefined;
  embeds: APIEmbed[];
  components: Record<string, unknown>[];
  allowedMentions?: AllowedMentionsLike;
  ephemeral: boolean;
} {
  if (typeof options === 'string') {
    return {
      content: options,
      embeds: [],
      components: [],
      ephemeral: false,
    };
  }
  const embeds = (options.embeds ?? []).map(normalizeEmbed);
  const components = (options.components ?? []).map(normalizeComponent);
  const rawContent = options.content === null ? '' : options.content;
  return {
    content: rawContent,
    embeds,
    components,
    allowedMentions: options.allowedMentions,
    ephemeral: Boolean((options as BotReplyOptions).ephemeral),
  };
}

export interface CapturedPayload {
  kind: 'reply' | 'editReply' | 'followUp' | 'update';
  content: string | undefined;
  embeds: APIEmbed[];
  components: Record<string, unknown>[];
  ephemeral: boolean;
}

export interface CapturedModal {
  customId: string;
  title: string;
  components: Record<string, unknown>[];
  fields: Array<{ customId: string; label: string }>;
}

export interface InteractionResult {
  interactionId: string;
  replied: boolean;
  deferred: boolean;
  ephemeral: boolean;
  replies: CapturedPayload[];
  readonly latestReply: CapturedPayload | null;
  modalShown: CapturedModal | null;
  thrownError: unknown | null;
}

export class FaultInjector {
  private sendFaults: Array<{ targetId?: string; error: Error }> = [];
  private deleteFaults: Error[] = [];
  private addRoleFaults: Error[] = [];
  private removeRoleFaults: Error[] = [];
  private threadCreateFaults: Error[] = [];
  private readonly dmBlockedUsers = new Set<string>();

  failNextSend(targetId?: string, error?: Error): void {
    this.sendFaults.push({
      targetId,
      error: error ?? new Error(`Injected send failure${targetId ? ` for ${targetId}` : ''}`),
    });
  }

  failNextDelete(error?: Error): void {
    this.deleteFaults.push(error ?? new Error('Injected message delete failure'));
  }

  failNextAddRole(error?: Error): void {
    this.addRoleFaults.push(error ?? new Error('Injected role add failure'));
  }

  failNextRemoveRole(error?: Error): void {
    this.removeRoleFaults.push(error ?? new Error('Injected role remove failure'));
  }

  failNextThreadCreate(error?: Error): void {
    this.threadCreateFaults.push(error ?? new Error('Injected thread create failure'));
  }

  setDmBlocked(userId: string, blocked: boolean): void {
    if (blocked) {
      this.dmBlockedUsers.add(userId);
    } else {
      this.dmBlockedUsers.delete(userId);
    }
  }

  isDmBlocked(userId: string): boolean {
    return this.dmBlockedUsers.has(userId);
  }

  consumeSendFault(targetId?: string): Error | null {
    const idx = this.sendFaults.findIndex(
      (f) => f.targetId === undefined || f.targetId === targetId,
    );
    if (idx === -1) return null;
    const [fault] = this.sendFaults.splice(idx, 1);
    return fault?.error ?? null;
  }

  consumeDeleteFault(): Error | null {
    return this.deleteFaults.shift() ?? null;
  }

  consumeAddRoleFault(): Error | null {
    return this.addRoleFaults.shift() ?? null;
  }

  consumeRemoveRoleFault(): Error | null {
    return this.removeRoleFaults.shift() ?? null;
  }

  consumeThreadCreateFault(): Error | null {
    return this.threadCreateFaults.shift() ?? null;
  }

  resetFaults(): void {
    this.sendFaults = [];
    this.deleteFaults = [];
    this.addRoleFaults = [];
    this.removeRoleFaults = [];
    this.threadCreateFaults = [];
    this.dmBlockedUsers.clear();
  }
}

export interface MockRoleOptions {
  id?: string;
  name: string;
  position?: number;
  permissions?: PermissionResolvable;
  managed?: boolean;
  editable?: boolean;
  color?: number;
  hoist?: boolean;
  mentionable?: boolean;
  guildId?: string;
}

export class MockRole implements RoleLike {
  readonly id: string;
  name: string;
  position: number;
  permissions: MockPermissions;
  managed: boolean;
  editable: boolean;
  color: number;
  hexColor: string;
  hoist: boolean;
  mentionable: boolean;
  readonly guildId: string;

  constructor(opts: MockRoleOptions) {
    this.id = opts.id ?? nextSnowflake();
    this.name = opts.name;
    this.position = opts.position ?? 1;
    this.permissions = new MockPermissions(opts.permissions ?? 0n);
    this.managed = opts.managed ?? false;
    this.editable = opts.editable ?? !this.managed;
    this.color = opts.color ?? 0;
    this.hexColor = `#${this.color.toString(16).padStart(6, '0')}`;
    this.hoist = opts.hoist ?? false;
    this.mentionable = opts.mentionable ?? false;
    this.guildId = opts.guildId ?? 'guild-1';
  }

  toString(): string {
    return `<@&${this.id}>`;
  }
}

export interface MockUserOptions {
  id?: string;
  username: string;
  globalName?: string | null;
  bot?: boolean;
  discriminator?: string;
}

export class MockUser implements UserLike {
  readonly id: string;
  username: string;
  globalName: string | null;
  bot: boolean;
  readonly tag: string;
  readonly dmChannel: MockTextChannel;
  readonly sentDms: MockMessage[] = [];
  private readonly faults: FaultInjector;

  constructor(opts: MockUserOptions, faults: FaultInjector) {
    this.id = opts.id ?? nextSnowflake();
    this.username = opts.username;
    this.globalName = opts.globalName ?? opts.username;
    this.bot = opts.bot ?? false;
    this.tag = opts.discriminator ? `${opts.username}#${opts.discriminator}` : opts.username;
    this.faults = faults;
    this.dmChannel = new MockTextChannel(
      {
        id: `dm-${this.id}`,
        name: `dm-${this.username}`,
        type: ChannelType.DM,
        isDM: true,
      },
      null,
      faults,
      this,
    );
  }

  displayAvatarURL(): string {
    return `https://cdn.discordapp.com/avatars/${this.id}/mock.png`;
  }

  async send(options: string | BotMessageSendOptions): Promise<MockMessage> {
    if (this.faults.isDmBlocked(this.id)) {
      const err = new Error('Cannot send messages to this user') as Error & { code?: number };
      err.code = 50007;
      throw err;
    }
    const fault = this.faults.consumeSendFault(this.id);
    if (fault) {
      throw fault;
    }
    const msg = await this.dmChannel.send(options);
    this.sentDms.push(msg);
    return msg;
  }

  toString(): string {
    return `<@${this.id}>`;
  }
}

function parseEmojiKey(emoji: string): { id: string | null; name: string | null; key: string } {
  const customMatch = /^<a?:([^:>]+):(\d+)>$/.exec(emoji);
  if (customMatch) {
    return {
      name: customMatch[1] ?? null,
      id: customMatch[2] ?? null,
      key: customMatch[2] ?? emoji,
    };
  }
  return { id: null, name: emoji, key: emoji };
}

export class MockMessageReaction implements ReactionLike {
  readonly emoji: { id: string | null; name: string | null; toString(): string };
  readonly userIds = new Set<string>();
  readonly partial = false;
  readonly message: MockMessage;
  private readonly rawEmoji: string;

  constructor(message: MockMessage, rawEmoji: string) {
    this.message = message;
    this.rawEmoji = rawEmoji;
    const parsed = parseEmojiKey(rawEmoji);
    this.emoji = {
      id: parsed.id,
      name: parsed.name,
      toString: () => this.rawEmoji,
    };
  }

  get count(): number {
    return this.userIds.size;
  }

  async fetch(): Promise<MockMessageReaction> {
    return this;
  }

  get users(): {
    cache: MockCollection<string, MockUser>;
    fetch: () => Promise<MockCollection<string, MockUser>>;
  } {
    const col = new MockCollection<string, MockUser>();
    const guild = this.message.guild;
    if (guild) {
      for (const uid of this.userIds) {
        const m = guild.membersMap.get(uid);
        if (m) col.set(uid, m.user);
      }
    }
    return {
      cache: col,
      fetch: async () => col,
    };
  }
}

export interface MockMessageOptions {
  id?: string;
  channel: MockTextChannel | MockThread;
  guild: MockGuild | null;
  author: MockUser;
  member: MockMember | null;
  content?: string;
  embeds?: APIEmbed[];
  components?: Record<string, unknown>[];
  attachments?: Array<{ url: string; name?: string | null }>;
  createdTimestamp?: number;
}

export class MockMessage implements MessageLike {
  readonly id: string;
  readonly channelId: string;
  readonly guildId: string | null;
  content: string;
  readonly author: MockUser;
  readonly member: MockMember | null;
  readonly createdTimestamp: number;
  readonly url: string;
  embeds: APIEmbed[];
  components: Record<string, unknown>[];
  readonly channel: MockTextChannel | MockThread;
  readonly guild: MockGuild | null;
  readonly attachments: {
    size: number;
    map<T>(fn: (a: { url: string; name?: string | null }) => T): T[];
  };
  readonly reactions = new Map<string, MockMessageReaction>();
  deleted = false;
  editedAt: number | null = null;
  thread: MockThread | null = null;
  private readonly faults: FaultInjector;

  constructor(opts: MockMessageOptions, faults: FaultInjector) {
    this.id = opts.id ?? nextSnowflake();
    this.channel = opts.channel;
    this.channelId = opts.channel.id;
    this.guild = opts.guild;
    this.guildId = opts.guild?.id ?? null;
    this.content = opts.content ?? '';
    this.author = opts.author;
    this.member = opts.member;
    this.createdTimestamp = opts.createdTimestamp ?? Date.now();
    this.url = `https://discord.com/channels/${this.guildId ?? '@me'}/${this.channelId}/${this.id}`;
    this.embeds = opts.embeds ?? [];
    this.components = opts.components ?? [];
    this.faults = faults;
    const attachmentList = opts.attachments ?? [];
    this.attachments = {
      size: attachmentList.length,
      map: <T>(fn: (a: { url: string; name?: string | null }) => T): T[] =>
        attachmentList.map(fn),
    };
  }

  async edit(options: string | BotEditOptions): Promise<MockMessage> {
    const normalized = normalizeSendPayload(options);
    if (normalized.content !== undefined) {
      this.content = normalized.content;
    }
    if (typeof options !== 'string') {
      if (options.embeds !== undefined) {
        this.embeds = normalized.embeds;
      }
      if (options.components !== undefined) {
        this.components = normalized.components;
      }
    }
    this.editedAt = Date.now();
    return this;
  }

  async delete(_reason?: string): Promise<MockMessage> {
    const fault = this.faults.consumeDeleteFault();
    if (fault) {
      throw fault;
    }
    this.deleted = true;
    return this;
  }

  async reply(options: string | BotMessageSendOptions): Promise<MockMessage> {
    return this.channel.send(options);
  }

  async startThread(options: {
    name: string;
    autoArchiveDuration?: number;
    reason?: string;
  }): Promise<MockThread> {
    if (this.channel instanceof MockThread) {
      throw new Error('Cannot start a thread inside another thread');
    }
    const thread = await this.channel.threads.create({
      name: options.name,
      type: ChannelType.PublicThread,
      autoArchiveDuration: options.autoArchiveDuration,
      reason: options.reason,
    });
    this.thread = thread;
    return thread;
  }

  addReaction(user: MockUser, emoji: string): MockMessageReaction {
    const parsed = parseEmojiKey(emoji);
    let reaction = this.reactions.get(parsed.key);
    if (!reaction) {
      reaction = new MockMessageReaction(this, emoji);
      this.reactions.set(parsed.key, reaction);
    }
    reaction.userIds.add(user.id);
    return reaction;
  }

  removeReaction(user: MockUser, emoji: string): MockMessageReaction {
    const parsed = parseEmojiKey(emoji);
    let reaction = this.reactions.get(parsed.key);
    if (!reaction) {
      reaction = new MockMessageReaction(this, emoji);
      this.reactions.set(parsed.key, reaction);
    }
    reaction.userIds.delete(user.id);
    return reaction;
  }

  cloneSnapshot(): MockMessage {
    const copy = new MockMessage(
      {
        id: this.id,
        channel: this.channel,
        guild: this.guild,
        author: this.author,
        member: this.member,
        content: this.content,
        embeds: structuredClone(this.embeds),
        components: structuredClone(this.components),
        createdTimestamp: this.createdTimestamp,
      },
      this.faults,
    );
    copy.deleted = this.deleted;
    copy.editedAt = this.editedAt;
    return copy;
  }
}

export interface MockThreadOptions {
  id?: string;
  name: string;
  parentId: string;
  guild: MockGuild;
  private?: boolean;
  ownerId?: string | null;
}

export class MockThread implements ThreadLike, TextChannelLike {
  readonly id: string;
  name: string;
  readonly type: number;
  readonly parentId: string;
  readonly guildId: string;
  readonly private: boolean;
  archived = false;
  locked = false;
  ownerId: string | null;
  readonly memberIds = new Set<string>();
  readonly messagesList: MockMessage[] = [];
  readonly guild: MockGuild;
  private readonly faults: FaultInjector;
  private readonly defaultSender: MockUser;

  constructor(opts: MockThreadOptions, faults: FaultInjector, defaultSender: MockUser) {
    this.id = opts.id ?? nextSnowflake();
    this.name = opts.name;
    this.parentId = opts.parentId;
    this.guild = opts.guild;
    this.guildId = opts.guild.id;
    this.private = opts.private ?? false;
    this.type = this.private ? ChannelType.PrivateThread : ChannelType.PublicThread;
    this.ownerId = opts.ownerId ?? null;
    this.faults = faults;
    this.defaultSender = defaultSender;
    if (this.ownerId) {
      this.memberIds.add(this.ownerId);
    }
  }

  isTextBased(): boolean {
    return true;
  }

  isDMBased(): boolean {
    return false;
  }

  isThread(): boolean {
    return true;
  }

  isSendable(): boolean {
    return !this.archived && !this.locked;
  }

  async send(options: string | BotMessageSendOptions): Promise<MockMessage> {
    const fault = this.faults.consumeSendFault(this.id);
    if (fault) {
      throw fault;
    }
    const normalized = normalizeSendPayload(options);
    const botMember = this.guild.botMember;
    const msg = new MockMessage(
      {
        channel: this,
        guild: this.guild,
        author: botMember?.user ?? this.defaultSender,
        member: botMember,
        content: normalized.content ?? '',
        embeds: normalized.embeds,
        components: normalized.components,
      },
      this.faults,
    );
    this.messagesList.push(msg);
    return msg;
  }

  recordUserMessage(
    author: MockUser,
    member: MockMember | null,
    content: string,
    opts?: {
      embeds?: APIEmbed[];
      components?: Record<string, unknown>[];
      attachments?: Array<{ url: string; name?: string | null }>;
      createdTimestamp?: number;
    },
  ): MockMessage {
    const msg = new MockMessage(
      {
        channel: this,
        guild: this.guild,
        author,
        member,
        content,
        embeds: opts?.embeds,
        components: opts?.components,
        attachments: opts?.attachments,
        createdTimestamp: opts?.createdTimestamp,
      },
      this.faults,
    );
    this.messagesList.push(msg);
    return msg;
  }

  async addMember(userId: string): Promise<void> {
    this.memberIds.add(userId);
  }

  async setArchived(archived: boolean, _reason?: string): Promise<MockThread> {
    this.archived = archived;
    return this;
  }

  async setLocked(locked: boolean, _reason?: string): Promise<MockThread> {
    this.locked = locked;
    return this;
  }

  async edit(options: {
    name?: string;
    archived?: boolean;
    locked?: boolean;
    reason?: string;
  }): Promise<MockThread> {
    if (options.name !== undefined) this.name = options.name;
    if (options.archived !== undefined) this.archived = options.archived;
    if (options.locked !== undefined) this.locked = options.locked;
    return this;
  }

  get members(): {
    add: (userId: string) => Promise<void>;
    remove: (userId: string) => Promise<void>;
    has: (userId: string) => boolean;
  } {
    return {
      add: async (userId: string) => {
        this.memberIds.add(userId);
      },
      remove: async (userId: string) => {
        this.memberIds.delete(userId);
      },
      has: (userId: string) => this.memberIds.has(userId),
    };
  }

  get messages(): {
    cache: MockCollection<string, MockMessage>;
    fetch: {
      (id: string): Promise<MockMessage | null>;
      (options?: { limit?: number }): Promise<MockCollection<string, MockMessage>>;
    };
    delete: (id: string) => Promise<void>;
  } {
    const cache = new MockCollection<string, MockMessage>();
    for (const m of this.messagesList) {
      if (!m.deleted) cache.set(m.id, m);
    }
    const fetchFn = async (
      options?: string | { limit?: number },
    ): Promise<MockMessage | MockCollection<string, MockMessage> | null> => {
      if (typeof options === 'string') {
        return this.messagesList.find((m) => m.id === options && !m.deleted) ?? null;
      }
      const limit = options?.limit ?? 50;
      const active = this.messagesList.filter((m) => !m.deleted).slice(-limit);
      const col = new MockCollection<string, MockMessage>();
      for (const m of active) col.set(m.id, m);
      return col;
    };
    return {
      cache,
      fetch: fetchFn as {
        (id: string): Promise<MockMessage | null>;
        (options?: { limit?: number }): Promise<MockCollection<string, MockMessage>>;
      },
      delete: async (id: string) => {
        const msg = this.messagesList.find((m) => m.id === id && !m.deleted);
        if (msg) await msg.delete();
      },
    };
  }

  permissionsFor(memberOrId: MemberLike | string): PermissionsLike | null {
    const id = typeof memberOrId === 'string' ? memberOrId : memberOrId.id;
    const member = this.guild.membersMap.get(id);
    return member ? member.permissions : null;
  }

  toString(): string {
    return `<#${this.id}>`;
  }
}

export interface MockTextChannelOptions {
  id?: string;
  name: string;
  type?: number;
  isDM?: boolean;
}

export class MockTextChannel implements TextChannelLike {
  readonly id: string;
  name: string;
  readonly type: number;
  readonly guildId: string | undefined;
  readonly isDM: boolean;
  readonly guild: MockGuild | null;
  readonly messagesList: MockMessage[] = [];
  readonly threadsList: MockThread[] = [];
  private readonly faults: FaultInjector;
  private readonly defaultSender: MockUser;

  constructor(
    opts: MockTextChannelOptions,
    guild: MockGuild | null,
    faults: FaultInjector,
    defaultSender: MockUser,
  ) {
    this.id = opts.id ?? nextSnowflake();
    this.name = opts.name;
    this.isDM = opts.isDM ?? false;
    this.type = opts.type ?? (this.isDM ? ChannelType.DM : ChannelType.GuildText);
    this.guild = guild;
    this.guildId = guild?.id;
    this.faults = faults;
    this.defaultSender = defaultSender;
  }

  isTextBased(): boolean {
    return true;
  }

  isDMBased(): boolean {
    return this.isDM;
  }

  isThread(): boolean {
    return false;
  }

  isSendable(): boolean {
    return true;
  }

  async send(options: string | BotMessageSendOptions): Promise<MockMessage> {
    const fault = this.faults.consumeSendFault(this.id);
    if (fault) {
      throw fault;
    }
    const normalized = normalizeSendPayload(options);
    const botMember = this.guild?.botMember ?? null;
    const msg = new MockMessage(
      {
        channel: this,
        guild: this.guild,
        author: botMember?.user ?? this.defaultSender,
        member: botMember,
        content: normalized.content ?? '',
        embeds: normalized.embeds,
        components: normalized.components,
      },
      this.faults,
    );
    this.messagesList.push(msg);
    return msg;
  }

  recordUserMessage(
    author: MockUser,
    member: MockMember | null,
    content: string,
    opts?: {
      embeds?: APIEmbed[];
      components?: Record<string, unknown>[];
      attachments?: Array<{ url: string; name?: string | null }>;
      createdTimestamp?: number;
    },
  ): MockMessage {
    const msg = new MockMessage(
      {
        channel: this,
        guild: this.guild,
        author,
        member,
        content,
        embeds: opts?.embeds,
        components: opts?.components,
        attachments: opts?.attachments,
        createdTimestamp: opts?.createdTimestamp,
      },
      this.faults,
    );
    this.messagesList.push(msg);
    return msg;
  }

  async fetchMessage(id: string): Promise<MockMessage | null> {
    return this.messagesList.find((m) => m.id === id && !m.deleted) ?? null;
  }

  async bulkDelete(
    messages: number | readonly string[],
    filterOld = true,
  ): Promise<{ size: number }> {
    const fault = this.faults.consumeDeleteFault();
    if (fault) {
      throw fault;
    }
    const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const candidates = this.messagesList.filter((m) => !m.deleted);
    let targets: MockMessage[];
    if (typeof messages === 'number') {
      const count = Math.max(0, Math.min(messages, 100));
      targets = candidates.slice(-count);
    } else {
      const idSet = new Set(messages);
      targets = candidates.filter((m) => idSet.has(m.id));
    }

    let deletedCount = 0;
    for (const msg of targets) {
      if (filterOld && now - msg.createdTimestamp > fourteenDaysMs) {
        continue;
      }
      msg.deleted = true;
      deletedCount += 1;
    }
    return { size: deletedCount };
  }

  get messages(): {
    cache: MockCollection<string, MockMessage>;
    fetch: {
      (id: string): Promise<MockMessage | null>;
      (options?: { limit?: number }): Promise<MockCollection<string, MockMessage>>;
    };
    delete: (id: string) => Promise<void>;
  } {
    const cache = new MockCollection<string, MockMessage>();
    for (const m of this.messagesList) {
      if (!m.deleted) cache.set(m.id, m);
    }
    const fetchFn = async (
      options?: string | { limit?: number },
    ): Promise<MockMessage | MockCollection<string, MockMessage> | null> => {
      if (typeof options === 'string') {
        return this.fetchMessage(options);
      }
      const limit = options?.limit ?? 50;
      const filtered = this.messagesList.filter((m) => !m.deleted);
      const active = limit <= 0 ? [] : filtered.slice(-limit);
      const col = new MockCollection<string, MockMessage>();
      for (const m of active) col.set(m.id, m);
      return col;
    };
    return {
      cache,
      fetch: fetchFn as {
        (id: string): Promise<MockMessage | null>;
        (options?: { limit?: number }): Promise<MockCollection<string, MockMessage>>;
      },
      delete: async (id: string) => {
        const msg = await this.fetchMessage(id);
        if (msg) await msg.delete();
      },
    };
  }

  get threads(): {
    cache: MockCollection<string, MockThread>;
    create: (options: {
      name: string;
      type?: number;
      autoArchiveDuration?: number;
      invitable?: boolean;
      reason?: string;
    }) => Promise<MockThread>;
    fetch: (id: string) => Promise<MockThread | null>;
  } {
    const cache = new MockCollection<string, MockThread>();
    for (const t of this.threadsList) {
      cache.set(t.id, t);
    }
    return {
      cache,
      create: async (options) => {
        const fault = this.faults.consumeThreadCreateFault();
        if (fault) {
          throw fault;
        }
        if (!this.guild) {
          throw new Error('Cannot create thread in a DM channel');
        }
        const isPrivate =
          options.type === ChannelType.PrivateThread ||
          options.invitable === false;
        const thread = new MockThread(
          {
            name: options.name,
            parentId: this.id,
            guild: this.guild,
            private: isPrivate,
            ownerId: this.guild.botMember.id,
          },
          this.faults,
          this.defaultSender,
        );
        this.threadsList.push(thread);
        this.guild.threadsMap.set(thread.id, thread);
        return thread;
      },
      fetch: async (id: string) =>
        this.threadsList.find((t) => t.id === id) ?? null,
    };
  }

  permissionsFor(memberOrId: MemberLike | string): PermissionsLike | null {
    if (!this.guild) return null;
    const id = typeof memberOrId === 'string' ? memberOrId : memberOrId.id;
    const member = this.guild.membersMap.get(id);
    return member ? member.permissions : null;
  }

  toString(): string {
    return `<#${this.id}>`;
  }
}

export class MockMemberRoleManager implements MemberRoleManagerLike {
  constructor(
    private readonly member: MockMember,
    private readonly faults: FaultInjector,
  ) {}

  get cache(): MockCollection<string, MockRole> {
    const col = new MockCollection<string, MockRole>();
    for (const roleId of this.member.roleIds) {
      const role = this.member.guild.rolesMap.get(roleId);
      if (role) {
        col.set(role.id, role);
      }
    }
    return col;
  }

  get highest(): MockRole {
    let best = this.member.guild.everyoneRole;
    for (const role of this.cache.values()) {
      if (role.position > best.position) {
        best = role;
      }
    }
    return best;
  }

  has(roleOrId: string | MockRole): boolean {
    const id = typeof roleOrId === 'string' ? roleOrId : roleOrId.id;
    return this.member.roleIds.has(id);
  }

  async add(
    roleOrIds: string | readonly string[] | RoleLike | readonly RoleLike[],
    _reason?: string,
  ): Promise<MockMember> {
    const fault = this.faults.consumeAddRoleFault();
    if (fault) {
      throw fault;
    }
    const items = Array.isArray(roleOrIds) ? roleOrIds : [roleOrIds];
    for (const item of items) {
      const id = typeof item === 'string' ? item : item.id;
      if (this.member.guild.rolesMap.has(id)) {
        this.member.roleIds.add(id);
      }
    }
    return this.member;
  }

  async remove(
    roleOrIds: string | readonly string[] | RoleLike | readonly RoleLike[],
    _reason?: string,
  ): Promise<MockMember> {
    const fault = this.faults.consumeRemoveRoleFault();
    if (fault) {
      throw fault;
    }
    const items = Array.isArray(roleOrIds) ? roleOrIds : [roleOrIds];
    for (const item of items) {
      const id = typeof item === 'string' ? item : item.id;
      if (id !== this.member.guild.id) {
        this.member.roleIds.delete(id);
      }
    }
    return this.member;
  }
}

export interface MockMemberOptions {
  user: MockUser;
  guild: MockGuild;
  nickname?: string | null;
  roles?: Array<MockRole | string>;
  permissions?: PermissionResolvable;
  joinedAt?: Date;
}

export class MockMember implements MemberLike {
  readonly id: string;
  readonly user: MockUser;
  readonly guild: MockGuild;
  nickname: string | null;
  readonly joinedAt: Date;
  readonly roleIds = new Set<string>();
  readonly roles: MockMemberRoleManager;
  communicationDisabledUntil: Date | null = null;
  readonly voice: VoiceStateLike & {
    channelId: string | null;
    selfMute: boolean;
    selfDeaf: boolean;
    serverMute: boolean;
    serverDeaf: boolean;
  };
  private readonly explicitPermissions: bigint | null;

  constructor(opts: MockMemberOptions, faults: FaultInjector) {
    this.id = opts.user.id;
    this.user = opts.user;
    this.guild = opts.guild;
    this.nickname = opts.nickname ?? null;
    this.joinedAt = opts.joinedAt ?? new Date();
    this.roleIds.add(opts.guild.id); // always has @everyone
    for (const r of opts.roles ?? []) {
      this.roleIds.add(typeof r === 'string' ? r : r.id);
    }
    this.explicitPermissions =
      opts.permissions !== undefined
        ? new PermissionsBitField(opts.permissions).bitfield
        : null;
    this.roles = new MockMemberRoleManager(this, faults);
    this.voice = {
      guild: opts.guild,
      id: this.id,
      channelId: null,
      member: this,
      selfMute: false,
      selfDeaf: false,
      serverMute: false,
      serverDeaf: false,
    };
  }

  get displayName(): string {
    return this.nickname ?? this.user.globalName ?? this.user.username;
  }

  get permissions(): MockPermissions {
    let bits = this.explicitPermissions ?? 0n;
    for (const roleId of this.roleIds) {
      const role = this.guild.rolesMap.get(roleId);
      if (role) {
        bits |= role.permissions.bitfield;
      }
    }
    if (this.id === this.guild.ownerId) {
      bits |= PermissionsBitField.Flags.Administrator;
    }
    return new MockPermissions(bits);
  }

  get communicationDisabledUntilTimestamp(): number | null {
    return this.communicationDisabledUntil ? this.communicationDisabledUntil.getTime() : null;
  }

  get manageable(): boolean {
    if (this.id === this.guild.ownerId) return false;
    const bot = this.guild.botMember;
    if (this.id === bot.id) return false;
    return bot.roles.highest.position > this.roles.highest.position;
  }

  get moderatable(): boolean {
    if (this.id === this.guild.ownerId) return false;
    if (this.permissions.has(PermissionsBitField.Flags.Administrator)) return false;
    return this.manageable;
  }

  get kickable(): boolean {
    return this.manageable;
  }

  get bannable(): boolean {
    return this.manageable;
  }

  isCommunicationDisabled(): boolean {
    return (
      this.communicationDisabledUntil !== null &&
      this.communicationDisabledUntil.getTime() > Date.now()
    );
  }

  async timeout(durationMs: number | Date | null, _reason?: string): Promise<MockMember> {
    if (durationMs === null) {
      this.communicationDisabledUntil = null;
    } else if (durationMs instanceof Date) {
      this.communicationDisabledUntil = durationMs;
    } else {
      this.communicationDisabledUntil = new Date(Date.now() + durationMs);
    }
    return this;
  }

  async kick(_reason?: string): Promise<MockMember> {
    this.guild.removeMember(this.id);
    return this;
  }

  async ban(_options?: { reason?: string; deleteMessageSeconds?: number }): Promise<MockMember> {
    this.guild.removeMember(this.id);
    return this;
  }

  toString(): string {
    return `<@${this.id}>`;
  }
}

export interface MockGuildOptions {
  id?: string;
  name?: string;
  ownerUser: MockUser;
  botUser: MockUser;
}

export class MockGuild implements GuildLike {
  readonly id: string;
  name: string;
  ownerId: string;
  readonly createdTimestamp: number;
  preferredLocale = 'en-US';
  readonly everyoneRole: MockRole;
  readonly rolesMap = new MockCollection<string, MockRole>();
  readonly channelsMap = new MockCollection<string, MockTextChannel>();
  readonly threadsMap = new MockCollection<string, MockThread>();
  readonly membersMap = new MockCollection<string, MockMember>();
  readonly botMember: MockMember;
  private readonly faults: FaultInjector;
  private readonly botUser: MockUser;

  constructor(opts: MockGuildOptions, faults: FaultInjector) {
    this.id = opts.id ?? nextSnowflake();
    this.name = opts.name ?? 'GuildPulse Test Guild';
    this.ownerId = opts.ownerUser.id;
    this.createdTimestamp = Date.now() - 30 * 24 * 60 * 60 * 1000;
    this.faults = faults;
    this.botUser = opts.botUser;

    this.everyoneRole = new MockRole({
      id: this.id,
      name: '@everyone',
      position: 0,
      permissions: [
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.SendMessages,
        PermissionsBitField.Flags.ReadMessageHistory,
        PermissionsBitField.Flags.AddReactions,
      ],
      guildId: this.id,
    });
    this.rolesMap.set(this.everyoneRole.id, this.everyoneRole);

    this.botMember = new MockMember(
      {
        user: opts.botUser,
        guild: this,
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
      },
      faults,
    );
    this.membersMap.set(this.botMember.id, this.botMember);
  }

  get memberCount(): number {
    return this.membersMap.size;
  }

  iconURL(): string | null {
    return null;
  }

  createRole(opts: Omit<MockRoleOptions, 'guildId'>): MockRole {
    const role = new MockRole({ ...opts, guildId: this.id });
    this.rolesMap.set(role.id, role);
    return role;
  }

  createChannel(opts: MockTextChannelOptions): MockTextChannel {
    const ch = new MockTextChannel(opts, this, this.faults, this.botUser);
    this.channelsMap.set(ch.id, ch);
    return ch;
  }

  addMember(user: MockUser, opts?: Omit<MockMemberOptions, 'user' | 'guild'>): MockMember {
    const existing = this.membersMap.get(user.id);
    if (existing) return existing;
    const member = new MockMember({ ...opts, user, guild: this }, this.faults);
    this.membersMap.set(member.id, member);
    return member;
  }

  removeMember(userId: string): boolean {
    return this.membersMap.delete(userId);
  }

  get roles(): {
    cache: MockCollection<string, MockRole>;
    fetch: (id: string) => Promise<MockRole | null>;
    highest: MockRole;
  } {
    let highest = this.everyoneRole;
    for (const r of this.rolesMap.values()) {
      if (r.position > highest.position) highest = r;
    }
    return {
      cache: this.rolesMap,
      fetch: async (id: string) => this.rolesMap.get(id) ?? null,
      highest,
    };
  }

  get channels(): {
    cache: MockCollection<string, TextChannelLike>;
    fetch: (id: string) => Promise<TextChannelLike | null>;
  } {
    const combined = new MockCollection<string, TextChannelLike>();
    for (const [id, ch] of this.channelsMap) combined.set(id, ch);
    for (const [id, th] of this.threadsMap) combined.set(id, th);
    return {
      cache: combined,
      fetch: async (id: string) => combined.get(id) ?? null,
    };
  }

  get members(): {
    me: MockMember;
    cache: MockCollection<string, MockMember>;
    fetch: (userId: string) => Promise<MockMember | null>;
    fetchMe: () => Promise<MockMember>;
  } {
    return {
      me: this.botMember,
      cache: this.membersMap,
      fetch: async (userId: string) => this.membersMap.get(userId) ?? null,
      fetchMe: async () => this.botMember,
    };
  }
}

export class MockGatewayClient extends EventEmitter implements GatewayClient {
  user: { id: string; username: string; tag?: string } | null = null;
  private ready = false;
  private startedAtMs: number | null = null;

  constructor(private readonly world: MockDiscordWorld) {
    super();
  }

  get guilds(): {
    cache: MockCollection<string, MockGuild>;
    fetch: (id: string) => Promise<MockGuild | null>;
  } {
    return {
      cache: this.world.guilds,
      fetch: async (id: string) => this.world.guilds.get(id) ?? null,
    };
  }

  get channels(): {
    cache: MockCollection<string, TextChannelLike>;
    fetch: (id: string) => Promise<TextChannelLike | null>;
  } {
    const col = new MockCollection<string, TextChannelLike>();
    for (const g of this.world.guilds.values()) {
      for (const [id, ch] of g.channelsMap) col.set(id, ch);
      for (const [id, th] of g.threadsMap) col.set(id, th);
    }
    for (const u of this.world.users.values()) {
      col.set(u.dmChannel.id, u.dmChannel);
    }
    return {
      cache: col,
      fetch: async (id: string) => {
        const cached = col.get(id);
        if (cached) return cached;
        for (const g of this.world.guilds.values()) {
          const ch = g.channelsMap.get(id) ?? g.threadsMap.get(id);
          if (ch) return ch;
        }
        return null;
      },
    };
  }

  get users(): {
    cache: MockCollection<string, MockUser>;
    fetch: (id: string) => Promise<MockUser | null>;
  } {
    return {
      cache: this.world.users,
      fetch: async (id: string) => this.world.users.get(id) ?? null,
    };
  }

  isReady(): boolean {
    return this.ready;
  }

  get uptime(): number | null {
    return this.startedAtMs !== null ? Date.now() - this.startedAtMs : null;
  }

  setReady(ready: boolean): void {
    this.ready = ready;
    if (ready) {
      this.startedAtMs = Date.now();
      this.user = {
        id: this.world.botUser.id,
        username: this.world.botUser.username,
        tag: this.world.botUser.tag,
      };
    } else {
      this.startedAtMs = null;
    }
  }

  async login(_token: string): Promise<string> {
    this.setReady(true);
    return 'mock-token';
  }

  async destroy(): Promise<void> {
    this.setReady(false);
  }
}

export type SlashOptionValue =
  | string
  | number
  | boolean
  | MockUser
  | MockMember
  | MockRole
  | MockTextChannel
  | MockThread
  | null
  | undefined;

export type SlashOptionsInput = Record<string, SlashOptionValue>;

function createInteractionResult(interactionId: string): {
  result: InteractionResult;
  recordPayload: (
    kind: CapturedPayload['kind'],
    options: string | BotReplyOptions | BotEditOptions,
  ) => void;
  recordModal: (modal: BotModalInput) => void;
} {
  const replies: CapturedPayload[] = [];
  const result: InteractionResult = {
    interactionId,
    replied: false,
    deferred: false,
    ephemeral: false,
    replies,
    get latestReply(): CapturedPayload | null {
      return replies.length > 0 ? (replies[replies.length - 1] ?? null) : null;
    },
    modalShown: null,
    thrownError: null,
  };

  const recordPayload = (
    kind: CapturedPayload['kind'],
    options: string | BotReplyOptions | BotEditOptions,
  ): void => {
    const normalized = normalizeSendPayload(options);
    const effectiveEphemeral =
      kind === 'editReply'
        ? result.ephemeral
        : normalized.ephemeral;
    if (kind === 'reply') {
      result.replied = true;
      result.ephemeral = normalized.ephemeral;
    } else if (kind === 'editReply') {
      result.replied = true;
    } else if (kind === 'followUp') {
      if (!result.replied) {
        result.replied = true;
        result.ephemeral = normalized.ephemeral;
      }
    } else if (kind === 'update') {
      result.replied = true;
    }

    replies.push({
      kind,
      content: normalized.content,
      embeds: normalized.embeds,
      components: normalized.components,
      ephemeral: effectiveEphemeral,
    });
  };

  const recordModal = (modal: BotModalInput): void => {
    const raw =
      typeof (modal as { toJSON?: unknown }).toJSON === 'function'
        ? ((modal as { toJSON(): Record<string, unknown> }).toJSON())
        : (modal as { customId: string; title: string; components: readonly unknown[] });

    const customId = String(
      (raw as { custom_id?: string; customId?: string }).custom_id ??
        (raw as { customId?: string }).customId ??
        '',
    );
    const title = String((raw as { title?: string }).title ?? '');
    const components = ((raw as { components?: unknown[] }).components ?? []).map(
      normalizeComponent,
    );

    const fields: Array<{ customId: string; label: string }> = [];
    for (const row of components) {
      const inner = Array.isArray(row.components) ? row.components : [];
      for (const comp of inner) {
        if (comp && typeof comp === 'object') {
          const c = comp as Record<string, unknown>;
          const cid = String(c.custom_id ?? c.customId ?? '');
          const label = String(c.label ?? '');
          if (cid) fields.push({ customId: cid, label });
        }
      }
    }

    result.replied = true;
    result.modalShown = { customId, title, components, fields };
  };

  return { result, recordPayload, recordModal };
}

function buildOptionResolver(
  subcommandGroup: string | null,
  subcommand: string | null,
  options: SlashOptionsInput,
): ChatInputOptionResolverLike {
  const requireVal = <T>(val: T | null, name: string): T => {
    if (val === null || val === undefined) {
      throw new Error(`Missing required slash option "${name}"`);
    }
    return val;
  };

  return {
    getSubcommand: ((required?: boolean) => {
      if (required && subcommand === null) {
        throw new Error('Missing required subcommand');
      }
      return subcommand;
    }) as ChatInputOptionResolverLike['getSubcommand'],
    getSubcommandGroup: ((required?: boolean) => {
      if (required && subcommandGroup === null) {
        throw new Error('Missing required subcommandGroup');
      }
      return subcommandGroup;
    }) as ChatInputOptionResolverLike['getSubcommandGroup'],
    getString: ((name: string, required?: boolean) => {
      const raw = options[name];
      const val = raw === undefined || raw === null ? null : String(raw);
      return required ? requireVal(val, name) : val;
    }) as ChatInputOptionResolverLike['getString'],
    getInteger: ((name: string, required?: boolean) => {
      const raw = options[name];
      const val =
        typeof raw === 'number' && Number.isInteger(raw)
          ? raw
          : typeof raw === 'number'
            ? Math.trunc(raw)
            : null;
      return required ? requireVal(val, name) : val;
    }) as ChatInputOptionResolverLike['getInteger'],
    getNumber: ((name: string, required?: boolean) => {
      const raw = options[name];
      const val = typeof raw === 'number' ? raw : null;
      return required ? requireVal(val, name) : val;
    }) as ChatInputOptionResolverLike['getNumber'],
    getBoolean: ((name: string, required?: boolean) => {
      const raw = options[name];
      const val = typeof raw === 'boolean' ? raw : null;
      return required ? requireVal(val, name) : val;
    }) as ChatInputOptionResolverLike['getBoolean'],
    getUser: ((name: string, required?: boolean) => {
      const raw = options[name];
      let val: UserLike | null = null;
      if (raw instanceof MockUser) val = raw;
      else if (raw instanceof MockMember) val = raw.user;
      return required ? requireVal(val, name) : val;
    }) as ChatInputOptionResolverLike['getUser'],
    getMember: (name: string) => {
      const raw = options[name];
      if (raw instanceof MockMember) return raw;
      return null;
    },
    getRole: ((name: string, required?: boolean) => {
      const raw = options[name];
      const val = raw instanceof MockRole ? raw : null;
      return required ? requireVal(val, name) : val;
    }) as ChatInputOptionResolverLike['getRole'],
    getChannel: ((name: string, required?: boolean) => {
      const raw = options[name];
      const val =
        raw instanceof MockTextChannel || raw instanceof MockThread ? raw : null;
      return required ? requireVal(val, name) : val;
    }) as ChatInputOptionResolverLike['getChannel'],
  };
}

export function createSlashInteraction(params: {
  commandName: string;
  subcommandGroup?: string | null;
  subcommand?: string | null;
  options?: SlashOptionsInput;
  actor: MockMember | MockUser;
  guild?: MockGuild | null;
  channel?: MockTextChannel | MockThread | null;
}): { interaction: ChatInputInteractionLike; result: InteractionResult } {
  const id = nextSnowflake();
  const { result, recordPayload, recordModal } = createInteractionResult(id);

  const member = params.actor instanceof MockMember ? params.actor : null;
  const user = member ? member.user : (params.actor as MockUser);
  const guild =
    params.guild !== undefined
      ? params.guild
      : member
        ? member.guild
        : null;
  const channel =
    params.channel !== undefined
      ? params.channel
      : guild
        ? (guild.channelsMap.first() ?? null)
        : user.dmChannel;

  const interaction: ChatInputInteractionLike = {
    kind: 'chatInput',
    id,
    commandName: params.commandName,
    user,
    guildId: guild?.id ?? null,
    guild,
    channelId: channel?.id ?? null,
    channel,
    member,
    appPermissions: guild?.botMember.permissions ?? null,
    memberPermissions: member?.permissions ?? null,
    get replied() {
      return result.replied;
    },
    get deferred() {
      return result.deferred;
    },
    options: buildOptionResolver(
      params.subcommandGroup ?? null,
      params.subcommand ?? null,
      params.options ?? {},
    ),
    async reply(opts) {
      recordPayload('reply', opts);
    },
    async followUp(opts) {
      recordPayload('followUp', opts);
    },
    async editReply(opts) {
      recordPayload('editReply', opts);
    },
    async deferReply(opts) {
      result.deferred = true;
      result.ephemeral = Boolean(opts?.ephemeral);
    },
    async showModal(modal) {
      recordModal(modal);
    },
  };

  return { interaction, result };
}

export function createButtonInteraction(params: {
  customId: string;
  actor: MockMember | MockUser;
  message: MockMessage;
  guild?: MockGuild | null;
  channel?: MockTextChannel | MockThread | null;
}): { interaction: ButtonInteractionLike; result: InteractionResult } {
  const id = nextSnowflake();
  const { result, recordPayload, recordModal } = createInteractionResult(id);
  let deferredUpdate = false;

  const member = params.actor instanceof MockMember ? params.actor : null;
  const user = member ? member.user : (params.actor as MockUser);
  const guild =
    params.guild !== undefined
      ? params.guild
      : member
        ? member.guild
        : params.message.guild;
  const channel = params.channel !== undefined ? params.channel : params.message.channel;

  const interaction: ButtonInteractionLike = {
    kind: 'button',
    id,
    customId: params.customId,
    message: params.message,
    user,
    guildId: guild?.id ?? null,
    guild,
    channelId: channel?.id ?? null,
    channel,
    member,
    appPermissions: guild?.botMember.permissions ?? null,
    memberPermissions: member?.permissions ?? null,
    get replied() {
      return result.replied;
    },
    get deferred() {
      return result.deferred;
    },
    async reply(opts) {
      recordPayload('reply', opts);
    },
    async followUp(opts) {
      recordPayload('followUp', opts);
    },
    async editReply(opts) {
      recordPayload('editReply', opts);
      if (deferredUpdate) {
        await params.message.edit(opts);
      }
    },
    async deferReply(opts) {
      deferredUpdate = false;
      result.deferred = true;
      result.ephemeral = Boolean(opts?.ephemeral);
    },
    async update(opts) {
      recordPayload('update', opts);
      await params.message.edit(opts);
    },
    async deferUpdate() {
      deferredUpdate = true;
      result.deferred = true;
    },
    async showModal(modal) {
      recordModal(modal);
    },
  };

  return { interaction, result };
}

export function createSelectInteraction(params: {
  customId: string;
  values: readonly string[];
  actor: MockMember | MockUser;
  message: MockMessage;
  guild?: MockGuild | null;
  channel?: MockTextChannel | MockThread | null;
}): { interaction: SelectInteractionLike; result: InteractionResult } {
  const id = nextSnowflake();
  const { result, recordPayload, recordModal } = createInteractionResult(id);
  let deferredUpdate = false;

  const member = params.actor instanceof MockMember ? params.actor : null;
  const user = member ? member.user : (params.actor as MockUser);
  const guild =
    params.guild !== undefined
      ? params.guild
      : member
        ? member.guild
        : params.message.guild;
  const channel = params.channel !== undefined ? params.channel : params.message.channel;

  const interaction: SelectInteractionLike = {
    kind: 'select',
    id,
    customId: params.customId,
    values: [...params.values],
    message: params.message,
    user,
    guildId: guild?.id ?? null,
    guild,
    channelId: channel?.id ?? null,
    channel,
    member,
    appPermissions: guild?.botMember.permissions ?? null,
    memberPermissions: member?.permissions ?? null,
    get replied() {
      return result.replied;
    },
    get deferred() {
      return result.deferred;
    },
    async reply(opts) {
      recordPayload('reply', opts);
    },
    async followUp(opts) {
      recordPayload('followUp', opts);
    },
    async editReply(opts) {
      recordPayload('editReply', opts);
      if (deferredUpdate) {
        await params.message.edit(opts);
      }
    },
    async deferReply(opts) {
      deferredUpdate = false;
      result.deferred = true;
      result.ephemeral = Boolean(opts?.ephemeral);
    },
    async update(opts) {
      recordPayload('update', opts);
      await params.message.edit(opts);
    },
    async deferUpdate() {
      deferredUpdate = true;
      result.deferred = true;
    },
    async showModal(modal) {
      recordModal(modal);
    },
  };

  return { interaction, result };
}

export function createModalSubmitInteraction(params: {
  customId: string;
  fields: Record<string, string>;
  actor: MockMember | MockUser;
  message?: MockMessage | null;
  guild?: MockGuild | null;
  channel?: MockTextChannel | MockThread | null;
}): { interaction: ModalInteractionLike; result: InteractionResult } {
  const id = nextSnowflake();
  const { result, recordPayload } = createInteractionResult(id);

  const member = params.actor instanceof MockMember ? params.actor : null;
  const user = member ? member.user : (params.actor as MockUser);
  const guild =
    params.guild !== undefined
      ? params.guild
      : member
        ? member.guild
        : (params.message?.guild ?? null);
  const channel =
    params.channel !== undefined
      ? params.channel
      : (params.message?.channel ??
        (guild ? (guild.channelsMap.first() ?? null) : user.dmChannel));

  const interaction: ModalInteractionLike = {
    kind: 'modal',
    id,
    customId: params.customId,
    message: params.message ?? null,
    user,
    guildId: guild?.id ?? null,
    guild,
    channelId: channel?.id ?? null,
    channel,
    member,
    appPermissions: guild?.botMember.permissions ?? null,
    memberPermissions: member?.permissions ?? null,
    get replied() {
      return result.replied;
    },
    get deferred() {
      return result.deferred;
    },
    fields: {
      getTextInputValue: (fieldId: string) => params.fields[fieldId] ?? '',
    },
    async reply(opts) {
      recordPayload('reply', opts);
    },
    async followUp(opts) {
      recordPayload('followUp', opts);
    },
    async editReply(opts) {
      recordPayload('editReply', opts);
    },
    async deferReply(opts) {
      result.deferred = true;
      result.ephemeral = Boolean(opts?.ephemeral);
    },
  };

  return { interaction, result };
}

export class MockDiscordWorld {
  readonly faults = new FaultInjector();
  readonly users = new MockCollection<string, MockUser>();
  readonly guilds = new MockCollection<string, MockGuild>();
  readonly botUser: MockUser;
  readonly client: MockGatewayClient;

  constructor(options?: { clientId?: string }) {
    this.botUser = new MockUser(
      {
        id: options?.clientId ?? nextSnowflake(),
        username: 'GuildPulse',
        bot: true,
        discriminator: '0001',
      },
      this.faults,
    );
    this.users.set(this.botUser.id, this.botUser);
    this.client = new MockGatewayClient(this);
  }

  createUser(opts: MockUserOptions): MockUser {
    const user = new MockUser(opts, this.faults);
    this.users.set(user.id, user);
    return user;
  }

  createGuild(opts: { id?: string; name?: string; ownerUser?: MockUser }): MockGuild {
    const ownerUser =
      opts.ownerUser ??
      this.createUser({ username: `owner-${this.guilds.size + 1}` });
    const guild = new MockGuild(
      {
        id: opts.id,
        name: opts.name,
        ownerUser,
        botUser: this.botUser,
      },
      this.faults,
    );
    guild.addMember(ownerUser);
    this.guilds.set(guild.id, guild);
    return guild;
  }
}
