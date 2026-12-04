import { randomUUID } from 'node:crypto';
import { GuildPulseError, NotFoundError } from '../config/errors.js';
import { buildErrorEmbed } from '../core/embeds.js';
import { requireModuleEnabled } from '../core/guards.js';
import type {
  BotContext,
  BotInteraction,
  ComponentHandler,
  FeatureModule,
} from './types.js';

export class InteractionRouter {
  private readonly componentHandlers: ComponentHandler[] = [];

  constructor(private readonly ctx: BotContext) {}

  registerComponentHandler(handler: ComponentHandler): void {
    this.componentHandlers.push(handler);
    // Longest prefix first so more specific prefixes (e.g. gp:rolesel:) beat shorter ones (gp:role:)
    this.componentHandlers.sort((a, b) => b.prefix.length - a.prefix.length);
  }

  registerModule(mod: FeatureModule): void {
    this.ctx.commandRegistry.registerModule(mod);
    if (mod.componentHandlers) {
      for (const handler of mod.componentHandlers) {
        this.registerComponentHandler(handler);
      }
    }
  }

  getComponentPrefixes(): string[] {
    return this.componentHandlers.map((h) => h.prefix);
  }

  async route(interaction: BotInteraction): Promise<void> {
    const ref = randomUUID().slice(0, 8);

    try {
      if (interaction.kind === 'chatInput') {
        const cmd = this.ctx.commandRegistry.get(interaction.commandName);
        if (!cmd) {
          throw new NotFoundError(
            `Unknown command: /${interaction.commandName}`,
            'UNKNOWN_COMMAND',
          );
        }
        if (interaction.guildId && cmd.module !== 'core') {
          requireModuleEnabled(
            this.ctx.guildConfigRepo,
            interaction.guildId,
            cmd.module,
          );
        }
        await cmd.execute(interaction, this.ctx);
        return;
      }

      const handler = this.componentHandlers.find(
        (h) =>
          interaction.customId.startsWith(h.prefix) &&
          (!h.kinds || h.kinds.includes(interaction.kind)),
      );
      if (!handler) {
        throw new NotFoundError(
          'This component interaction is unrecognized or expired.',
          'UNKNOWN_COMPONENT',
        );
      }
      if (
        interaction.guildId &&
        handler.module &&
        handler.module !== 'core'
      ) {
        requireModuleEnabled(
          this.ctx.guildConfigRepo,
          interaction.guildId,
          handler.module,
        );
      }
      await handler.execute(interaction, this.ctx);
    } catch (err) {
      if (err instanceof GuildPulseError) {
        this.ctx.logger.warn('Interaction domain error', {
          ref,
          code: err.code,
          kind: interaction.kind,
          guildId: interaction.guildId,
          userId: interaction.user.id,
        });
        await this.sendSafeErrorReply(
          interaction,
          buildErrorEmbed(err.userMessage, { code: err.code }),
        );
        return;
      }

      this.ctx.logger.error('Unhandled interaction error', {
        ref,
        err,
        kind: interaction.kind,
        guildId: interaction.guildId,
        userId: interaction.user.id,
      });
      await this.sendSafeErrorReply(
        interaction,
        buildErrorEmbed(
          `An unexpected error occurred. Please share reference **${ref}** with a server administrator.`,
          { title: 'Unexpected Error', ref },
        ),
      );
    }
  }

  private async sendSafeErrorReply(
    interaction: BotInteraction,
    embed: ReturnType<typeof buildErrorEmbed>,
  ): Promise<void> {
    try {
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp({ embeds: [embed], ephemeral: true });
      } else {
        await interaction.reply({ embeds: [embed], ephemeral: true });
      }
    } catch (replyErr) {
      this.ctx.logger.warn('Failed to send interaction error reply', {
        replyErr,
        interactionId: interaction.id,
      });
    }
  }
}
