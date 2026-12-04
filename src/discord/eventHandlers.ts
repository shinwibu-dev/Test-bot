import { randomUUID } from 'node:crypto';
import { Events, type Interaction } from 'discord.js';
import type { Logger } from '../utils/logger.js';
import {
  ensureBotInteraction,
  ensureMemberLike,
  ensureMessageLike,
  ensureReactionLike,
  ensureUserLike,
  ensureVoiceStateLike,
} from './adapters.js';
import type {
  BotInteraction,
  EventDispatcherLike,
  GatewayClient,
} from './types.js';

interface RegisteredListener {
  handlerName: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  handler: (...args: any[]) => Promise<void> | void;
}

export class EventDispatcher implements EventDispatcherLike {
  private readonly listeners = new Map<string, RegisteredListener[]>();

  constructor(private readonly logger: Logger) {}

  on(
    eventName: string,
    handlerName: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    handler: (...args: any[]) => Promise<void> | void,
  ): void {
    const list = this.listeners.get(eventName) ?? [];
    list.push({ handlerName, handler });
    this.listeners.set(eventName, list);
  }

  getHandlerCount(eventName: string): number {
    return this.listeners.get(eventName)?.length ?? 0;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async dispatch(eventName: string, ...args: any[]): Promise<void> {
    const list = this.listeners.get(eventName);
    if (!list || list.length === 0) return;

    for (const entry of list) {
      try {
        await entry.handler(...args);
      } catch (err) {
        const ref = randomUUID().slice(0, 8);
        this.logger.error('Event handler failed', {
          ref,
          eventName,
          handlerName: entry.handlerName,
          err,
        });
      }
    }
  }

  attachToClient(
    client: GatewayClient,
    options?: { onReady?: () => void },
  ): void {
    client.once(Events.ClientReady, () => {
      const identity =
        client.user?.tag ?? client.user?.username ?? client.user?.id ?? 'unknown';
      this.logger.info(`Discord gateway client ready as ${identity}`);
      try {
        options?.onReady?.();
      } catch (err) {
        this.logger.error('onReady callback failed', { err });
      }
      void this.dispatch(Events.ClientReady, client);
    });

    client.on(
      Events.InteractionCreate,
      (raw: Interaction | BotInteraction) => {
        try {
          const adapted = ensureBotInteraction(raw);
          if (adapted) {
            void this.dispatch(Events.InteractionCreate, adapted);
          }
        } catch (err) {
          this.logger.error('Failed to adapt incoming interaction', { err });
        }
      },
    );

    client.on(Events.MessageCreate, (raw) => {
      try {
        void this.dispatch(Events.MessageCreate, ensureMessageLike(raw));
      } catch (err) {
        this.logger.error('Failed to adapt MessageCreate event', { err });
      }
    });

    client.on(Events.MessageUpdate, (oldRaw, newRaw) => {
      try {
        void this.dispatch(
          Events.MessageUpdate,
          ensureMessageLike(oldRaw),
          ensureMessageLike(newRaw),
        );
      } catch (err) {
        this.logger.error('Failed to adapt MessageUpdate event', { err });
      }
    });

    client.on(Events.VoiceStateUpdate, (oldRaw, newRaw) => {
      try {
        void this.dispatch(
          Events.VoiceStateUpdate,
          ensureVoiceStateLike(oldRaw),
          ensureVoiceStateLike(newRaw),
        );
      } catch (err) {
        this.logger.error('Failed to adapt VoiceStateUpdate event', { err });
      }
    });

    client.on(Events.GuildMemberAdd, (raw) => {
      try {
        void this.dispatch(Events.GuildMemberAdd, ensureMemberLike(raw));
      } catch (err) {
        this.logger.error('Failed to adapt GuildMemberAdd event', { err });
      }
    });

    client.on(Events.GuildMemberRemove, (raw) => {
      try {
        void this.dispatch(Events.GuildMemberRemove, ensureMemberLike(raw));
      } catch (err) {
        this.logger.error('Failed to adapt GuildMemberRemove event', { err });
      }
    });

    client.on(Events.MessageReactionAdd, (reactionRaw, userRaw) => {
      try {
        void this.dispatch(
          Events.MessageReactionAdd,
          ensureReactionLike(reactionRaw),
          ensureUserLike(userRaw),
        );
      } catch (err) {
        this.logger.error('Failed to adapt MessageReactionAdd event', { err });
      }
    });

    client.on(Events.MessageReactionRemove, (reactionRaw, userRaw) => {
      try {
        void this.dispatch(
          Events.MessageReactionRemove,
          ensureReactionLike(reactionRaw),
          ensureUserLike(userRaw),
        );
      } catch (err) {
        this.logger.error('Failed to adapt MessageReactionRemove event', {
          err,
        });
      }
    });

    client.on(Events.Error, (err) => {
      this.logger.error('Discord client error', { err });
    });

    client.on(Events.Warn, (msg) => {
      this.logger.warn('Discord client warning', { msg });
    });
  }
}
