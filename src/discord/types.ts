import type {
  APIEmbed,
  SlashCommandBuilder,
  SlashCommandOptionsOnlyBuilder,
  SlashCommandSubcommandsOnlyBuilder,
} from 'discord.js';
import type { BotConfig } from '../config/env.js';
import type { CommunityService } from '../services/communityService.js';
import type { EventService } from '../services/eventService.js';
import type { LevelingService } from '../services/levelingService.js';
import type { ModService } from '../services/modService.js';
import type { PollService } from '../services/pollService.js';
import type { ReminderService } from '../services/reminderService.js';
import type { UtilityService } from '../services/utilityService.js';
import type { AppDatabase } from '../storage/database.js';
import type { GuildConfigRepo } from '../storage/repositories/guildConfigRepo.js';
import type { Logger } from '../utils/logger.js';

export const ALL_MODULE_IDS = [
  'core',
  'leveling',
  'polls',
  'events',
  'reminders',
  'roles',
  'starboard',
  'welcome',
  'tickets',
  'moderation',
  'tags',
  'notes',
] as const;

export type ModuleId = (typeof ALL_MODULE_IDS)[number];

export type EmbedInput = APIEmbed | { toJSON(): APIEmbed };

export interface AllowedMentionsLike {
  parse?: readonly ('users' | 'roles' | 'everyone')[];
  users?: readonly string[];
  roles?: readonly string[];
  repliedUser?: boolean;
}

export interface BotMessageSendOptions {
  content?: string;
  embeds?: readonly EmbedInput[];
  components?: readonly unknown[];
  allowedMentions?: AllowedMentionsLike;
}

export interface BotReplyOptions extends BotMessageSendOptions {
  ephemeral?: boolean;
}

export interface BotEditOptions {
  content?: string | null;
  embeds?: readonly EmbedInput[];
  components?: readonly unknown[];
  allowedMentions?: AllowedMentionsLike;
}

export type BotModalInput =
  | {
      customId: string;
      title: string;
      components: readonly unknown[];
    }
  | {
      toJSON(): unknown;
    };

export interface PermissionsLike {
  bitfield?: bigint;
  has(
    permission: bigint | string | readonly (bigint | string)[],
    checkAdmin?: boolean,
  ): boolean;
  missing?(
    permissions: readonly (bigint | string)[],
    checkAdmin?: boolean,
  ): string[];
}

export interface UserLike {
  id: string;
  username: string;
  globalName?: string | null;
  bot: boolean;
  tag?: string;
  displayAvatarURL?(options?: { size?: number }): string;
  send?(options: string | BotMessageSendOptions): Promise<MessageLike>;
}

export interface RoleLike {
  id: string;
  name: string;
  position: number;
  managed: boolean;
  editable?: boolean;
  color?: number;
  hexColor?: string;
  mentionable?: boolean;
}

export interface MemberRoleManagerLike {
  highest: { id: string; position: number; name?: string };
  cache?: {
    has(id: string): boolean;
    get(id: string): RoleLike | undefined;
    map?<T>(fn: (role: RoleLike) => T): T[];
  };
  add(roleId: string | readonly string[], reason?: string): Promise<unknown>;
  remove(roleId: string | readonly string[], reason?: string): Promise<unknown>;
}

export interface MemberLike {
  id: string;
  guildId?: string;
  guild?: GuildLike | null;
  user: UserLike;
  displayName: string;
  nickname?: string | null;
  joinedAt?: Date | null;
  permissions: PermissionsLike;
  roles: MemberRoleManagerLike;
  manageable?: boolean;
  moderatable?: boolean;
  kickable?: boolean;
  bannable?: boolean;
  communicationDisabledUntilTimestamp?: number | null;
  timeout?(durationMs: number | null, reason?: string): Promise<unknown>;
  kick?(reason?: string): Promise<unknown>;
  ban?(options?: { reason?: string; deleteMessageSeconds?: number }): Promise<unknown>;
  voice?: { channelId: string | null };
}

export interface ThreadLike {
  id: string;
  name: string;
  parentId: string | null;
  guildId: string;
  archived: boolean;
  locked: boolean;
  ownerId?: string | null;
  send(options: string | BotMessageSendOptions): Promise<MessageLike>;
  members?: {
    add(userId: string): Promise<unknown>;
    remove?(userId: string): Promise<unknown>;
  };
  setArchived?(archived: boolean, reason?: string): Promise<unknown>;
  setLocked?(locked: boolean, reason?: string): Promise<unknown>;
  edit?(options: {
    name?: string;
    archived?: boolean;
    locked?: boolean;
    reason?: string;
  }): Promise<unknown>;
  messages?: {
    fetch(options?: string | { limit?: number }): Promise<unknown>;
    fetchMany?(options?: { limit?: number }): Promise<MessageLike[]>;
  };
}

export interface TextChannelLike {
  id: string;
  name: string;
  type: number;
  guildId?: string;
  isTextBased(): boolean;
  isDMBased?(): boolean;
  isThread?(): boolean;
  isSendable?(): boolean;
  send(options: string | BotMessageSendOptions): Promise<MessageLike>;
  messages?: {
    fetch(id: string): Promise<MessageLike | null>;
    fetchMany?(options?: {
      limit?: number;
      before?: string;
    }): Promise<MessageLike[]>;
    delete?(id: string): Promise<unknown>;
  };
  bulkDelete?(
    messages: number | readonly string[],
    filterOld?: boolean,
  ): Promise<{ size: number }>;
  threads?: {
    create(options: {
      name: string;
      type?: number;
      autoArchiveDuration?: number;
      invitable?: boolean;
      reason?: string;
    }): Promise<ThreadLike>;
    fetch?(id: string): Promise<ThreadLike | null>;
  };
  members?: {
    add(userId: string): Promise<unknown>;
    remove?(userId: string): Promise<unknown>;
  };
  setArchived?(archived: boolean, reason?: string): Promise<unknown>;
  setLocked?(locked: boolean, reason?: string): Promise<unknown>;
  edit?(options: {
    name?: string;
    archived?: boolean;
    locked?: boolean;
    reason?: string;
  }): Promise<unknown>;
  permissionsFor?(member: MemberLike | string): PermissionsLike | null;
}

export interface MessageLike {
  id: string;
  channelId: string;
  guildId: string | null;
  content: string;
  author: UserLike;
  member: MemberLike | null;
  createdTimestamp: number;
  partial?: boolean;
  fetch?(): Promise<MessageLike>;
  url?: string;
  attachments?: {
    size: number;
    map?<T>(fn: (a: { url: string; name?: string | null }) => T): T[];
  };
  mentions?: {
    users?: { size: number };
    roles?: { size: number };
    everyone?: boolean;
  };
  embeds?: readonly unknown[];
  components?: readonly unknown[];
  channel: TextChannelLike;
  guild?: GuildLike | null;
  edit(options: string | BotEditOptions): Promise<MessageLike>;
  delete(reason?: string): Promise<unknown>;
  reply?(options: string | BotMessageSendOptions): Promise<MessageLike>;
}

export interface GuildLike {
  id: string;
  name: string;
  ownerId: string;
  memberCount: number;
  createdTimestamp?: number;
  preferredLocale?: string;
  afkChannelId?: string | null;
  iconURL?(options?: { size?: number }): string | null;
  channels: {
    cache: {
      get(id: string): TextChannelLike | undefined;
      has(id: string): boolean;
      size?: number;
    };
    fetch(id: string): Promise<TextChannelLike | null>;
  };
  roles: {
    cache: {
      get(id: string): RoleLike | undefined;
      has(id: string): boolean;
      size?: number;
    };
    fetch(id: string): Promise<RoleLike | null>;
    highest?: RoleLike;
  };
  members: {
    me: MemberLike | null;
    cache: {
      get(id: string): MemberLike | undefined;
    };
    fetch(userId: string): Promise<MemberLike | null>;
    fetchMe?(): Promise<MemberLike>;
  };
}

export interface ReactionLike {
  emoji: {
    id: string | null;
    name: string | null;
    toString(): string;
  };
  count: number | null;
  partial?: boolean;
  message: MessageLike;
  fetch?(): Promise<ReactionLike>;
  users?: {
    fetch(): Promise<ReadonlyMap<string, UserLike>>;
  };
}

export interface VoiceStateLike {
  guild: GuildLike;
  id: string;
  channelId: string | null;
  member: MemberLike | null;
  selfMute?: boolean | null;
  selfDeaf?: boolean | null;
  serverMute?: boolean | null;
  serverDeaf?: boolean | null;
}

export interface InteractionBase {
  id: string;
  user: UserLike;
  guildId: string | null;
  guild: GuildLike | null;
  channelId: string | null;
  channel: TextChannelLike | null;
  member: MemberLike | null;
  appPermissions?: PermissionsLike | null;
  memberPermissions?: PermissionsLike | null;
  replied: boolean;
  deferred: boolean;
  reply(options: string | BotReplyOptions): Promise<MessageLike | void>;
  followUp(options: string | BotReplyOptions): Promise<MessageLike | void>;
  editReply(options: string | BotEditOptions): Promise<MessageLike | void>;
  deferReply(options?: { ephemeral?: boolean }): Promise<void>;
}

export interface ChatInputOptionResolverLike {
  getSubcommand(required: true): string;
  getSubcommand(required?: boolean): string | null;
  getSubcommandGroup(required: true): string;
  getSubcommandGroup(required?: boolean): string | null;
  getString(name: string, required: true): string;
  getString(name: string, required?: boolean): string | null;
  getInteger(name: string, required: true): number;
  getInteger(name: string, required?: boolean): number | null;
  getNumber(name: string, required: true): number;
  getNumber(name: string, required?: boolean): number | null;
  getBoolean(name: string, required: true): boolean;
  getBoolean(name: string, required?: boolean): boolean | null;
  getUser(name: string, required: true): UserLike;
  getUser(name: string, required?: boolean): UserLike | null;
  getMember(name: string): MemberLike | null;
  getRole(name: string, required: true): RoleLike;
  getRole(name: string, required?: boolean): RoleLike | null;
  getChannel(name: string, required: true): TextChannelLike;
  getChannel(name: string, required?: boolean): TextChannelLike | null;
}

export interface ChatInputInteractionLike extends InteractionBase {
  kind: 'chatInput';
  commandName: string;
  options: ChatInputOptionResolverLike;
  showModal?(modal: BotModalInput): Promise<void>;
}

export interface ButtonInteractionLike extends InteractionBase {
  kind: 'button';
  customId: string;
  message: MessageLike;
  update(options: string | BotEditOptions): Promise<MessageLike | void>;
  deferUpdate(): Promise<void>;
  showModal?(modal: BotModalInput): Promise<void>;
}

export interface SelectInteractionLike extends InteractionBase {
  kind: 'select';
  customId: string;
  values: readonly string[];
  message: MessageLike;
  update(options: string | BotEditOptions): Promise<MessageLike | void>;
  deferUpdate(): Promise<void>;
  showModal?(modal: BotModalInput): Promise<void>;
}

export interface ModalInteractionLike extends InteractionBase {
  kind: 'modal';
  customId: string;
  message?: MessageLike | null;
  fields: {
    getTextInputValue(customId: string): string;
  };
}

export type BotInteraction =
  | ChatInputInteractionLike
  | ButtonInteractionLike
  | SelectInteractionLike
  | ModalInteractionLike;

export interface GatewayClient {
  user: { id: string; username: string; tag?: string } | null;
  guilds: {
    cache: {
      size: number;
      get(id: string): GuildLike | undefined;
      values(): Iterable<GuildLike>;
    };
    fetch?(id: string): Promise<GuildLike | null>;
  };
  channels: {
    cache: {
      get(id: string): TextChannelLike | undefined;
    };
    fetch(id: string): Promise<TextChannelLike | null>;
  };
  users: {
    cache: {
      get(id: string): UserLike | undefined;
    };
    fetch(id: string): Promise<UserLike | null>;
  };
  isReady(): boolean;
  uptime: number | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on(event: string, listener: (...args: any[]) => void): unknown;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  once(event: string, listener: (...args: any[]) => void): unknown;
  login(token: string): Promise<string>;
  destroy(): Promise<void>;
}

export type SlashCommandBuilderLike =
  | SlashCommandBuilder
  | SlashCommandOptionsOnlyBuilder
  | SlashCommandSubcommandsOnlyBuilder
  | { name: string; description: string; toJSON(): unknown };

export interface CommandRegistryLike {
  register(def: SlashCommandDefinition): void;
  registerModule(mod: FeatureModule): void;
  get(name: string): SlashCommandDefinition | undefined;
  list(): SlashCommandDefinition[];
  listByModule(moduleId: ModuleId): SlashCommandDefinition[];
  toJSON(): unknown[];
}

export interface SchedulerDomainCounts {
  polls_closed: number;
  events_reminded: number;
  reminders_sent: number;
  announcements_sent: number;
}

export interface SchedulerTickResult extends SchedulerDomainCounts {
  ran: number;
  errors: Array<{ job: string; error: unknown }>;
}

export type ScheduledJobHandler = (
  now: Date,
) =>
  | Promise<void | number | Partial<SchedulerDomainCounts>>
  | void
  | number
  | Partial<SchedulerDomainCounts>;

export interface SchedulerLike {
  registerJob(name: string, handler: ScheduledJobHandler): void;
  runOnce(now?: Date): Promise<SchedulerTickResult>;
  start(intervalMs?: number): void;
  stop(): void;
  isRunning(): boolean;
  getRegisteredJobs(): string[];
}

export interface EventDispatcherLike {
  on(
    eventName: string,
    handlerName: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handler: (...args: any[]) => Promise<void> | void,
  ): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dispatch(eventName: string, ...args: any[]): Promise<void>;
  attachToClient(client: GatewayClient, options?: { onReady?: () => void }): void;
}

export interface BotServices {
  leveling?: LevelingService;
  poll?: PollService;
  event?: EventService;
  reminder?: ReminderService;
  community?: CommunityService;
  moderation?: ModService;
  utility?: UtilityService;
  [key: string]: unknown;
}

export interface BotContext {
  config: BotConfig;
  logger: Logger;
  database: AppDatabase;
  guildConfigRepo: GuildConfigRepo;
  commandRegistry: CommandRegistryLike;
  modules: readonly FeatureModule[];
  scheduler: SchedulerLike;
  client: () => GatewayClient;
  startedAt: Date;
  services: BotServices;
}

export interface SlashCommandDefinition {
  data: SlashCommandBuilderLike;
  module: ModuleId;
  execute(interaction: ChatInputInteractionLike, ctx: BotContext): Promise<void>;
}

export interface ComponentHandler {
  prefix: string;
  module?: ModuleId;
  kinds?: readonly ('button' | 'select' | 'modal')[];
  execute(
    interaction:
      | ButtonInteractionLike
      | SelectInteractionLike
      | ModalInteractionLike,
    ctx: BotContext,
  ): Promise<void>;
}

export interface FeatureModule {
  id: ModuleId;
  name: string;
  description: string;
  alwaysEnabled?: boolean;
  commands: readonly SlashCommandDefinition[];
  componentHandlers?: readonly ComponentHandler[];
  registerEvents?(dispatcher: EventDispatcherLike, ctx: BotContext): void;
  registerJobs?(scheduler: SchedulerLike, ctx: BotContext): void;
}
