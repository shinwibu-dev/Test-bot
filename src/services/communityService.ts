import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type EmbedBuilder,
} from 'discord.js';
import {
  NotFoundError,
  PermissionDeniedError,
  StateError,
  ValidationError,
} from '../config/errors.js';
import {
  COLORS,
  buildInfoEmbed,
  buildSuccessEmbed,
  createBaseEmbed,
  truncateText,
} from '../core/embeds.js';
import { checkManageableRole, requireBotPerms } from '../core/guards.js';
import type {
  GatewayClient,
  GuildLike,
  MemberLike,
  MessageLike,
  ReactionLike,
  RoleLike,
  TextChannelLike,
  ThreadLike,
  UserLike,
} from '../discord/types.js';
import type {
  CommunityRepo,
  RolePanelItemRecord,
  RolePanelMode,
  RolePanelRecord,
  RolePanelRenderStyle,
  StarboardPostRecord,
  TicketRecord,
} from '../storage/repositories/communityRepo.js';
import type { GuildConfigRepo } from '../storage/repositories/guildConfigRepo.js';
import type { Logger } from '../utils/logger.js';
import { formatDiscordTimestamp } from '../utils/time.js';

const MAX_ROLES_PER_PANEL = 10;

export function renderWelcomeTemplate(
  template: string,
  member: Pick<MemberLike, 'id' | 'displayName' | 'user'>,
  guildName: string,
  memberCount: number,
): string {
  const username = member.user.username || member.displayName || member.id;
  const replacements: Record<string, string> = {
    '{user}': `<@${member.id}>`,
    '{username}': username,
    '{server}': guildName,
    '{member_count}': String(memberCount),
  };
  return template.replace(
    /\{(?:user|username|server|member_count)\}/g,
    (token) => replacements[token] ?? token,
  );
}

function reactionEmojiMatches(
  emoji: ReactionLike['emoji'],
  configured: string,
): boolean {
  const target = configured.trim();
  if (!target) return false;
  if (emoji.toString() === target || emoji.name === target) {
    return true;
  }
  const customMatch = /^<a?:([^:>]+):(\d+)>$/.exec(target);
  if (customMatch) {
    return emoji.id === customMatch[2];
  }
  return emoji.id === target;
}

function isValidEmojiInput(emoji: string): boolean {
  if (!emoji || emoji.length > 64) return false;
  if (/^<a?:[A-Za-z0-9_]{1,32}:\d{15,22}>$/.test(emoji)) return true;
  if (/^\d{15,22}$/.test(emoji)) return true;
  return /\p{Extended_Pictographic}/u.test(emoji);
}

export class CommunityService {
  constructor(
    private readonly communityRepo: CommunityRepo,
    private readonly guildConfigRepo: GuildConfigRepo,
    private readonly logger: Logger,
  ) {}

  // ==================== F7: Role Picker Panels ====================

  createRolePanel(input: {
    guildId: string;
    title: string;
    description?: string | null;
    channelId?: string | null;
    mode?: RolePanelMode;
    renderStyle?: RolePanelRenderStyle;
  }): RolePanelRecord {
    const title = input.title.trim();
    if (title.length === 0 || title.length > 100) {
      throw new ValidationError(
        'Panel title must be between 1 and 100 characters.',
      );
    }
    const description = input.description?.trim() || null;
    if (description && description.length > 1000) {
      throw new ValidationError(
        'Panel description cannot exceed 1000 characters.',
      );
    }
    return this.communityRepo.createRolePanel({
      guildId: input.guildId,
      title,
      description,
      channelId: input.channelId ?? null,
      mode: input.mode ?? 'multiple',
      renderStyle: input.renderStyle ?? 'buttons',
    });
  }

  addRoleToPanel(input: {
    guildId: string;
    panelId: string;
    role: RoleLike;
    botMember: MemberLike | null;
    actor: MemberLike | null;
    guildOwnerId: string;
    label?: string | null;
    emoji?: string | null;
    description?: string | null;
  }): RolePanelItemRecord {
    const panel = this.communityRepo.getRolePanel(input.panelId);
    if (!panel || panel.guildId !== input.guildId) {
      throw new NotFoundError(
        `Role panel "${input.panelId}" was not found.`,
        'PANEL_NOT_FOUND',
      );
    }

    checkManageableRole(
      input.role,
      input.botMember,
      input.actor,
      input.guildOwnerId,
      input.guildId,
    );

    const label = (input.label?.trim() || input.role.name).slice(0, 80);
    if (label.length === 0) {
      throw new ValidationError('Role button/option label cannot be empty.');
    }
    const emoji = input.emoji?.trim() || null;
    if (emoji && !isValidEmojiInput(emoji)) {
      throw new ValidationError(
        'Invalid emoji format. Use a standard Unicode emoji or custom Discord emoji.',
      );
    }
    const description = input.description?.trim() || null;
    if (description && description.length > 100) {
      throw new ValidationError(
        'Role option description cannot exceed 100 characters.',
      );
    }

    return this.communityRepo.addRolePanelItem({
      panelId: panel.id,
      roleId: input.role.id,
      label,
      emoji,
      description,
      maxItems: MAX_ROLES_PER_PANEL,
    });
  }

  removeRoleFromPanel(
    guildId: string,
    panelId: string,
    roleId: string,
  ): void {
    const panel = this.communityRepo.getRolePanel(panelId);
    if (!panel || panel.guildId !== guildId) {
      throw new NotFoundError(
        `Role panel "${panelId}" was not found.`,
        'PANEL_NOT_FOUND',
      );
    }
    const removed = this.communityRepo.removeRolePanelItem(panel.id, roleId);
    if (!removed) {
      throw new NotFoundError(
        `Role <@&${roleId}> is not in panel "${panel.id}".`,
        'PANEL_ROLE_NOT_FOUND',
      );
    }
  }

  buildRolePanelPayload(
    panel: RolePanelRecord,
    items: readonly RolePanelItemRecord[],
  ): {
    embeds: [EmbedBuilder];
    components: Array<
      ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>
    >;
  } {
    const roleLines = items.map(
      (item, idx) =>
        `${idx + 1}. ${item.emoji ? `${item.emoji} ` : ''}<@&${item.roleId}> — **${item.label}**${item.description ? ` (${item.description})` : ''}`,
    );
    const modeLabel =
      panel.mode === 'exclusive'
        ? 'Single-choice (exclusive)'
        : 'Multi-select';
    const descParts = [
      panel.description ?? 'Select a role below to toggle it on or off.',
      '',
      roleLines.join('\n'),
    ];
    const embed = createBaseEmbed({
      title: panel.title,
      description: truncateText(descParts.join('\n'), 4096),
      color: COLORS.primary,
      footer: `Panel ID: ${panel.id} • Mode: ${modeLabel}`,
    });

    const components: Array<
      ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<StringSelectMenuBuilder>
    > = [];

    if (panel.renderStyle === 'select') {
      const select = new StringSelectMenuBuilder()
        .setCustomId(`gp:rolesel:${panel.id}`)
        .setPlaceholder('Choose role(s) to toggle...')
        .setMinValues(1)
        .setMaxValues(panel.mode === 'exclusive' ? 1 : items.length)
        .addOptions(
          items.map((item) => {
            const opt = new StringSelectMenuOptionBuilder()
              .setLabel(item.label.slice(0, 100))
              .setValue(item.roleId);
            if (item.description) {
              opt.setDescription(item.description.slice(0, 100));
            }
            if (item.emoji) {
              opt.setEmoji(item.emoji);
            }
            return opt;
          }),
        );
      components.push(
        new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
      );
    } else {
      for (let i = 0; i < items.length; i += 5) {
        const chunk = items.slice(i, i + 5);
        const row = new ActionRowBuilder<ButtonBuilder>();
        for (const item of chunk) {
          const btn = new ButtonBuilder()
            .setCustomId(`gp:role:${panel.id}:${item.roleId}`)
            .setLabel(item.label.slice(0, 80))
            .setStyle(ButtonStyle.Secondary);
          if (item.emoji) {
            btn.setEmoji(item.emoji);
          }
          row.addComponents(btn);
        }
        components.push(row);
      }
    }

    return { embeds: [embed], components };
  }

  async publishRolePanel(input: {
    guild: GuildLike;
    panelId: string;
    channel: TextChannelLike;
  }): Promise<{ panel: RolePanelRecord; messageId: string }> {
    const panel = this.communityRepo.getRolePanel(input.panelId);
    if (!panel || panel.guildId !== input.guild.id) {
      throw new NotFoundError(
        `Role panel "${input.panelId}" was not found.`,
        'PANEL_NOT_FOUND',
      );
    }
    const items = this.communityRepo.getRolePanelItems(panel.id);
    if (items.length === 0) {
      throw new StateError(
        'Cannot publish an empty role panel. Add at least one role with `/roles panel-add` first.',
        'EMPTY_ROLE_PANEL',
      );
    }

    requireBotPerms(
      input.guild,
      input.channel,
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.ManageRoles,
      ],
      'View Channel, Send Messages, Embed Links, Manage Roles',
    );

    const payload = this.buildRolePanelPayload(panel, items);
    let messageId = panel.messageId;

    if (panel.channelId === input.channel.id && panel.messageId && input.channel.messages) {
      try {
        const existingMsg = await input.channel.messages.fetch(panel.messageId);
        if (existingMsg) {
          await existingMsg.edit(payload);
          return { panel, messageId: existingMsg.id };
        }
      } catch {
        // Fall through to post fresh message
      }
    }

    const sent = await input.channel.send(payload);
    messageId = sent.id;
    this.communityRepo.setRolePanelMessage(panel.id, input.channel.id, messageId);
    return {
      panel: this.communityRepo.getRolePanel(panel.id) ?? panel,
      messageId,
    };
  }

  async togglePanelRole(input: {
    guild: GuildLike;
    member: MemberLike;
    panelId: string;
    roleIds: readonly string[];
  }): Promise<{ added: string[]; removed: string[] }> {
    const panel = this.communityRepo.getRolePanel(input.panelId);
    if (!panel || panel.guildId !== input.guild.id) {
      throw new NotFoundError(
        `Role panel "${input.panelId}" was not found.`,
        'PANEL_NOT_FOUND',
      );
    }

    const items = this.communityRepo.getRolePanelItems(panel.id);
    const allowedRoleIds = new Set(items.map((i) => i.roleId));
    for (const rid of input.roleIds) {
      if (!allowedRoleIds.has(rid)) {
        throw new NotFoundError(
          'That role is no longer part of this panel.',
          'PANEL_ROLE_NOT_FOUND',
        );
      }
    }

    const botMember =
      input.guild.members.me ??
      (input.guild.members.fetchMe ? await input.guild.members.fetchMe() : null);

    const resolvedRoles = new Map<string, RoleLike>();
    for (const rid of input.roleIds) {
      const role =
        input.guild.roles.cache.get(rid) ?? (await input.guild.roles.fetch(rid));
      if (!role) {
        throw new NotFoundError(
          `Role <@&${rid}> no longer exists in this server.`,
          'ROLE_NOT_FOUND',
        );
      }
      checkManageableRole(
        role,
        botMember,
        null,
        input.guild.ownerId,
        input.guild.id,
      );
      resolvedRoles.set(rid, role);
    }

    const added: string[] = [];
    const removed: string[] = [];
    const targetIds =
      panel.mode === 'exclusive' ? input.roleIds.slice(0, 1) : input.roleIds;

    for (const rid of targetIds) {
      const hasRole = Boolean(input.member.roles.cache?.has(rid));
      if (hasRole) {
        await input.member.roles.remove(rid, `Role panel ${panel.id}`);
        removed.push(rid);
      } else {
        if (panel.mode === 'exclusive') {
          for (const item of items) {
            if (
              item.roleId !== rid &&
              input.member.roles.cache?.has(item.roleId)
            ) {
              const otherRole =
                input.guild.roles.cache.get(item.roleId) ??
                (await input.guild.roles.fetch(item.roleId));
              if (otherRole) {
                checkManageableRole(
                  otherRole,
                  botMember,
                  null,
                  input.guild.ownerId,
                  input.guild.id,
                );
              }
              await input.member.roles.remove(
                item.roleId,
                `Role panel ${panel.id} (exclusive)`,
              );
              removed.push(item.roleId);
            }
          }
        }
        await input.member.roles.add(rid, `Role panel ${panel.id}`);
        added.push(rid);
      }
    }

    return { added, removed };
  }

  // ==================== F8: Starboard Highlights ====================

  configureStarboard(input: {
    guild: GuildLike;
    channel: TextChannelLike;
    threshold?: number | null;
    emoji?: string | null;
    allowSelfStar?: boolean | null;
  }) {
    requireBotPerms(
      input.guild,
      input.channel,
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ],
      'View Channel, Send Messages, Embed Links',
    );

    const existing = this.guildConfigRepo.ensure(input.guild.id);
    const threshold = input.threshold ?? existing.starboardThreshold;
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > 50) {
      throw new ValidationError(
        'Starboard threshold must be an integer between 1 and 50.',
      );
    }

    const emoji = input.emoji?.trim() || existing.starboardEmoji || '⭐';
    if (!isValidEmojiInput(emoji)) {
      throw new ValidationError(
        'Invalid starboard emoji. Provide a standard Unicode emoji or custom Discord emoji.',
      );
    }

    return this.guildConfigRepo.updateGuildConfig(input.guild.id, {
      starboardChannelId: input.channel.id,
      starboardThreshold: threshold,
      starboardEmoji: emoji,
      starboardSelfStar:
        input.allowSelfStar !== undefined && input.allowSelfStar !== null
          ? input.allowSelfStar
          : existing.starboardSelfStar,
    });
  }

  disableStarboard(guildId: string) {
    return this.guildConfigRepo.updateGuildConfig(guildId, {
      starboardChannelId: null,
    });
  }

  getTopStarboardPosts(guildId: string, limit = 10): StarboardPostRecord[] {
    const safeLimit = Math.min(15, Math.max(1, Math.floor(limit)));
    return this.communityRepo.getTopStarboardPosts(guildId, safeLimit);
  }

  private buildStarboardEmbed(
    message: MessageLike,
    starCount: number,
    emoji: string,
  ): EmbedBuilder {
    const content = message.content?.trim()
      ? truncateText(message.content.trim(), 2000)
      : '_[Attachment / Embed only]_';
    const jumpLink = message.url
      ? `\n\n[Jump to message](${message.url})`
      : '';
    const embed = createBaseEmbed({
      title: `${emoji} Starred Message`,
      description: `${content}${jumpLink}`,
      color: COLORS.warning,
      footer: `Message ID: ${message.id} • ${starCount} stars`,
    }).addFields(
      { name: 'Author', value: `<@${message.author.id}>`, inline: true },
      { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
      { name: 'Stars', value: `${emoji} **${starCount}**`, inline: true },
    );

    if (message.attachments && message.attachments.size > 0 && message.attachments.map) {
      const urls = message.attachments.map((a) => a.url).filter(Boolean);
      const imageUrl = urls.find((u) =>
        /\.(png|jpe?g|gif|webp)(\?.*)?$/i.test(u),
      );
      if (imageUrl) {
        embed.setImage(imageUrl);
      } else if (urls[0]) {
        embed.addFields({ name: 'Attachment', value: urls[0], inline: false });
      }
    }
    return embed;
  }

  async handleReactionChange(
    reactionInput: ReactionLike,
    user: UserLike,
    client: GatewayClient,
  ): Promise<void> {
    if (user.bot) return;

    let reaction = reactionInput;
    if (reaction.partial && reaction.fetch) {
      try {
        reaction = await reaction.fetch();
      } catch (err) {
        this.logger.warn('Failed to fetch partial reaction', { err });
        return;
      }
    }

    let message = reaction.message;
    if (message.partial && message.fetch) {
      try {
        message = await message.fetch();
      } catch (err) {
        this.logger.warn('Failed to fetch partial starboard message', {
          messageId: message.id,
          err,
        });
        return;
      }
    }

    const guildId = message.guildId;
    if (!guildId) return;
    if (!this.guildConfigRepo.isModuleEnabled(guildId, 'starboard')) return;

    const cfg = this.guildConfigRepo.getById(guildId);
    if (!cfg?.starboardChannelId) return;
    if (message.channelId === cfg.starboardChannelId) return;
    if (!reactionEmojiMatches(reaction.emoji, cfg.starboardEmoji)) return;

    let starCount = Math.max(0, reaction.count ?? 0);
    if (reaction.users?.fetch) {
      try {
        const users = await reaction.users.fetch();
        let valid = 0;
        for (const u of users.values()) {
          if (u.bot) continue;
          if (!cfg.starboardSelfStar && u.id === message.author.id) continue;
          valid += 1;
        }
        starCount = valid;
      } catch (err) {
        this.logger.warn('Failed to fetch reaction users; using reaction.count fallback', {
          messageId: message.id,
          err,
        });
      }
    }

    const starboardChannel = await this.resolveChannel(
      client,
      guildId,
      cfg.starboardChannelId,
      message.guild ?? null,
    );
    if (!starboardChannel) {
      this.logger.warn('Configured starboard channel not found', {
        guildId,
        starboardChannelId: cfg.starboardChannelId,
      });
      return;
    }

    const existing = this.communityRepo.getStarboardPost(guildId, message.id);

    if (starCount >= cfg.starboardThreshold) {
      const embed = this.buildStarboardEmbed(
        message,
        starCount,
        cfg.starboardEmoji,
      );
      const headerContent = `${cfg.starboardEmoji} **${starCount}** | <#${message.channelId}>`;

      if (existing) {
        let updatedExisting = false;
        if (starboardChannel.messages) {
          try {
            const sbMsg = await starboardChannel.messages.fetch(
              existing.starboardMessageId,
            );
            if (sbMsg) {
              await sbMsg.edit({ content: headerContent, embeds: [embed] });
              updatedExisting = true;
            }
          } catch (err) {
            this.logger.warn('Failed to update existing starboard message', {
              guildId,
              starboardMessageId: existing.starboardMessageId,
              err,
            });
          }
        }
        if (updatedExisting) {
          this.communityRepo.upsertStarboardPost({
            guildId,
            sourceChannelId: message.channelId,
            sourceMessageId: message.id,
            starboardChannelId: cfg.starboardChannelId,
            starboardMessageId: existing.starboardMessageId,
            authorId: message.author.id,
            starCount,
          });
          return;
        }
      }

      try {
        const posted = await starboardChannel.send({
          content: headerContent,
          embeds: [embed],
        });
        this.communityRepo.upsertStarboardPost({
          guildId,
          sourceChannelId: message.channelId,
          sourceMessageId: message.id,
          starboardChannelId: cfg.starboardChannelId,
          starboardMessageId: posted.id,
          authorId: message.author.id,
          starCount,
        });
      } catch (err) {
        this.logger.warn('Failed to post starboard message', {
          guildId,
          messageId: message.id,
          err,
        });
      }
      return;
    }

    if (existing) {
      try {
        if (starboardChannel.messages?.delete) {
          await starboardChannel.messages.delete(existing.starboardMessageId);
        } else if (starboardChannel.messages) {
          const sbMsg = await starboardChannel.messages.fetch(
            existing.starboardMessageId,
          );
          if (sbMsg) {
            await sbMsg.delete();
          }
        }
      } catch (err) {
        this.logger.warn('Failed to remove starboard message below threshold', {
          guildId,
          starboardMessageId: existing.starboardMessageId,
          err,
        });
      }
      this.communityRepo.deleteStarboardPost(guildId, message.id);
    }
  }

  // ==================== F9: Welcome & Goodbye Onboarding ====================

  configureWelcome(input: {
    guild: GuildLike;
    channel: TextChannelLike;
    message?: string | null;
    autoRole?: RoleLike | null;
    goodbyeChannel?: TextChannelLike | null;
    goodbyeMessage?: string | null;
    actor: MemberLike | null;
  }) {
    requireBotPerms(
      input.guild,
      input.channel,
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ],
      'View Channel, Send Messages, Embed Links',
    );

    if (input.goodbyeChannel) {
      requireBotPerms(
        input.guild,
        input.goodbyeChannel,
        [
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
          PermissionFlagsBits.EmbedLinks,
        ],
        'View Channel, Send Messages, Embed Links',
      );
    }

    if (input.autoRole) {
      checkManageableRole(
        input.autoRole,
        input.guild.members.me,
        input.actor,
        input.guild.ownerId,
        input.guild.id,
      );
      requireBotPerms(
        input.guild,
        null,
        [PermissionFlagsBits.ManageRoles],
        'Manage Roles',
      );
    }

    const welcomeMessage = input.message?.trim() || null;
    if (welcomeMessage && welcomeMessage.length > 1500) {
      throw new ValidationError(
        'Welcome message template cannot exceed 1500 characters.',
      );
    }
    const goodbyeMessage = input.goodbyeMessage?.trim() || null;
    if (goodbyeMessage && goodbyeMessage.length > 1500) {
      throw new ValidationError(
        'Goodbye message template cannot exceed 1500 characters.',
      );
    }

    const current = this.guildConfigRepo.ensure(input.guild.id);
    return this.guildConfigRepo.updateGuildConfig(input.guild.id, {
      welcomeChannelId: input.channel.id,
      welcomeMessage:
        input.message !== undefined ? welcomeMessage : current.welcomeMessage,
      welcomeAutoRoleId:
        input.autoRole !== undefined
          ? (input.autoRole?.id ?? null)
          : current.welcomeAutoRoleId,
      goodbyeChannelId:
        input.goodbyeChannel !== undefined
          ? (input.goodbyeChannel?.id ?? null)
          : current.goodbyeChannelId,
      goodbyeMessage:
        input.goodbyeMessage !== undefined
          ? goodbyeMessage
          : current.goodbyeMessage,
    });
  }

  disableWelcome(guildId: string) {
    return this.guildConfigRepo.updateGuildConfig(guildId, {
      welcomeChannelId: null,
      goodbyeChannelId: null,
      welcomeAutoRoleId: null,
    });
  }

  buildWelcomePreview(
    guild: GuildLike,
    member: MemberLike,
  ): { welcomeEmbed: EmbedBuilder; goodbyeEmbed?: EmbedBuilder } {
    const cfg = this.guildConfigRepo.ensure(guild.id);
    const welcomeTemplate =
      cfg.welcomeMessage ??
      'Welcome to **{server}**, {user}! You are member #{member_count}.';
    const welcomeText = renderWelcomeTemplate(
      welcomeTemplate,
      member,
      guild.name,
      guild.memberCount,
    );
    const welcomeEmbed = buildSuccessEmbed(
      `Welcome to ${guild.name}!`,
      welcomeText,
      `Member #${guild.memberCount}`,
    );

    if (!cfg.goodbyeChannelId && !cfg.goodbyeMessage) {
      return { welcomeEmbed };
    }
    const goodbyeTemplate =
      cfg.goodbyeMessage ??
      'Goodbye **{username}**! **{server}** now has {member_count} members.';
    const goodbyeText = renderWelcomeTemplate(
      goodbyeTemplate,
      member,
      guild.name,
      guild.memberCount,
    );
    const goodbyeEmbed = buildInfoEmbed(
      `Member Left ${guild.name}`,
      goodbyeText,
    );
    return { welcomeEmbed, goodbyeEmbed };
  }

  async handleMemberJoin(
    member: MemberLike,
    client: GatewayClient,
  ): Promise<void> {
    const guildId = member.guildId ?? member.guild?.id;
    if (!guildId) return;
    if (!this.guildConfigRepo.isModuleEnabled(guildId, 'welcome')) return;

    const cfg = this.guildConfigRepo.getById(guildId);
    if (!cfg) return;

    const guild =
      member.guild ??
      client.guilds.cache.get(guildId) ??
      (client.guilds.fetch ? await client.guilds.fetch(guildId) : null);

    if (cfg.welcomeChannelId) {
      try {
        const channel = await this.resolveChannel(
          client,
          guildId,
          cfg.welcomeChannelId,
          guild,
        );
        if (channel) {
          const template =
            cfg.welcomeMessage ??
            'Welcome to **{server}**, {user}! You are member #{member_count}.';
          const text = renderWelcomeTemplate(
            template,
            member,
            guild?.name ?? 'this server',
            guild?.memberCount ?? 1,
          );
          const embed = buildSuccessEmbed(
            `Welcome${guild ? ` to ${guild.name}` : ''}!`,
            text,
            guild ? `Member #${guild.memberCount}` : undefined,
          );
          await channel.send({
            content: `<@${member.id}>`,
            embeds: [embed],
            allowedMentions: { users: [member.id] },
          });
        }
      } catch (err) {
        this.logger.warn('Failed to post welcome message', {
          guildId,
          userId: member.id,
          err,
        });
      }
    }

    if (cfg.welcomeAutoRoleId && !member.user.bot) {
      try {
        if (guild) {
          const role =
            guild.roles.cache.get(cfg.welcomeAutoRoleId) ??
            (await guild.roles.fetch(cfg.welcomeAutoRoleId));
          if (role) {
            checkManageableRole(
              role,
              guild.members.me,
              null,
              guild.ownerId,
              guildId,
            );
          }
        }
        await member.roles.add(cfg.welcomeAutoRoleId, 'Welcome auto-role');
      } catch (err) {
        this.logger.warn('Failed to assign welcome auto-role', {
          guildId,
          userId: member.id,
          roleId: cfg.welcomeAutoRoleId,
          err,
        });
      }
    }
  }

  async handleMemberRemove(
    member: MemberLike,
    client: GatewayClient,
  ): Promise<void> {
    const guildId = member.guildId ?? member.guild?.id;
    if (!guildId) return;
    if (!this.guildConfigRepo.isModuleEnabled(guildId, 'welcome')) return;

    const cfg = this.guildConfigRepo.getById(guildId);
    if (!cfg?.goodbyeChannelId) return;

    const guild =
      member.guild ??
      client.guilds.cache.get(guildId) ??
      (client.guilds.fetch ? await client.guilds.fetch(guildId) : null);

    try {
      const channel = await this.resolveChannel(
        client,
        guildId,
        cfg.goodbyeChannelId,
        guild,
      );
      if (!channel) return;

      const template =
        cfg.goodbyeMessage ??
        'Goodbye **{username}**! **{server}** now has {member_count} members.';
      const text = renderWelcomeTemplate(
        template,
        member,
        guild?.name ?? 'this server',
        guild?.memberCount ?? 0,
      );
      const embed = buildInfoEmbed('Member Left', text);
      await channel.send({ embeds: [embed] });
    } catch (err) {
      this.logger.warn('Failed to post goodbye message', {
        guildId,
        userId: member.id,
        err,
      });
    }
  }

  // ==================== F10: Thread Support Tickets ====================

  async setupTicketPanel(input: {
    guild: GuildLike;
    channel: TextChannelLike;
    staffRole?: RoleLike | null;
    title?: string | null;
    description?: string | null;
  }): Promise<{ messageId: string }> {
    requireBotPerms(
      input.guild,
      input.channel,
      [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.EmbedLinks,
      ],
      'View Channel, Send Messages, Embed Links',
    );

    const title = input.title?.trim() || 'Support Tickets';
    if (title.length > 100) {
      throw new ValidationError('Ticket panel title cannot exceed 100 characters.');
    }
    const description =
      input.description?.trim() ||
      'Need help from the team? Click **Open Ticket** below to create a private support thread.';

    this.guildConfigRepo.updateGuildConfig(input.guild.id, {
      ticketChannelId: input.channel.id,
      ticketStaffRoleId: input.staffRole?.id ?? null,
    });

    const embed = buildInfoEmbed(
      title,
      description,
      input.staffRole
        ? `Staff Role: @${input.staffRole.name}`
        : 'Staff: Moderators',
    );
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId('gp:ticket:open')
        .setLabel('Open Ticket')
        .setStyle(ButtonStyle.Primary),
    );

    const msg = await input.channel.send({
      embeds: [embed],
      components: [row],
    });
    return { messageId: msg.id };
  }

  buildTicketCardPayload(
    ticket: TicketRecord,
    note?: string,
  ): {
    embeds: [EmbedBuilder];
    components: [ActionRowBuilder<ButtonBuilder>];
  } {
    const isClosed = ticket.status === 'closed';
    const statusLabel =
      ticket.status === 'closed'
        ? `Closed by <@${ticket.closedBy ?? ticket.openerId}>`
        : ticket.status === 'claimed' && ticket.claimerId
          ? `Claimed by <@${ticket.claimerId}>`
          : 'Open (Unclaimed)';

    const descParts = [
      `**Subject:** ${ticket.subject}`,
      ticket.description ? `\n${ticket.description}` : '',
      note ? `\n_${note}_` : '',
    ].filter(Boolean);

    const embed = createBaseEmbed({
      title: `Ticket #${ticket.ticketNumber} — ${ticket.subject}`,
      description: truncateText(descParts.join('\n'), 4096),
      color: isClosed
        ? COLORS.neutral
        : ticket.status === 'claimed'
          ? COLORS.success
          : COLORS.primary,
      footer: `Ticket ID: ${ticket.id}`,
    }).addFields(
      { name: 'Opener', value: `<@${ticket.openerId}>`, inline: true },
      { name: 'Status', value: statusLabel, inline: true },
    );

    if (ticket.closeReason) {
      embed.addFields({
        name: 'Close Reason',
        value: truncateText(ticket.closeReason, 512),
        inline: false,
      });
    }

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`gp:ticket:claim:${ticket.id}`)
        .setLabel(ticket.status === 'claimed' ? 'Claimed' : 'Claim')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(isClosed || ticket.status === 'claimed'),
      new ButtonBuilder()
        .setCustomId(`gp:ticket:close:${ticket.id}`)
        .setLabel('Close Ticket')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(isClosed),
    );

    return { embeds: [embed], components: [row] };
  }

  async openTicket(input: {
    guild: GuildLike;
    parentChannel: TextChannelLike;
    openerId: string;
    subject: string;
    details?: string | null;
  }): Promise<{ ticket: TicketRecord; thread: ThreadLike }> {
    const subject = input.subject.trim();
    if (subject.length < 3 || subject.length > 100) {
      throw new ValidationError(
        'Ticket subject must be between 3 and 100 characters.',
      );
    }
    const details = input.details?.trim() || null;
    if (details && details.length > 1000) {
      throw new ValidationError(
        'Ticket details cannot exceed 1000 characters.',
      );
    }

    const cfg = this.guildConfigRepo.ensure(input.guild.id);
    const me = input.guild.members.me;
    const perms = input.parentChannel.permissionsFor
      ? (me ? input.parentChannel.permissionsFor(me) : null)
      : me?.permissions ?? null;

    if (!me || !perms) {
      throw new PermissionDeniedError(
        'Bot permissions are unavailable in this channel.',
      );
    }

    const canPrivate = perms.has([PermissionFlagsBits.CreatePrivateThreads], true);
    const canPublic = perms.has([PermissionFlagsBits.CreatePublicThreads], true);
    if (!canPrivate && !canPublic) {
      throw new PermissionDeniedError(
        'I am missing required permission(s): Create Private Threads or Create Public Threads.',
      );
    }
    if (!perms.has([PermissionFlagsBits.SendMessagesInThreads], true) &&
        !perms.has([PermissionFlagsBits.SendMessages], true)) {
      throw new PermissionDeniedError(
        'I am missing required permission(s): Send Messages in Threads.',
      );
    }
    if (!input.parentChannel.threads) {
      throw new ValidationError(
        'Tickets must be opened from a standard text channel that supports threads.',
      );
    }

    const ticketNumber = this.guildConfigRepo.incrementTicketCounter(input.guild.id);
    const safeSlug = subject
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
    const threadName = `ticket-${ticketNumber}${safeSlug ? `-${safeSlug}` : ''}`;

    let thread: ThreadLike;
    let fallbackNote: string | undefined;
    if (canPrivate) {
      try {
        thread = await input.parentChannel.threads.create({
          name: threadName,
          type: ChannelType.PrivateThread,
          invitable: false,
          reason: `Support ticket #${ticketNumber} by ${input.openerId}`,
        });
      } catch (err) {
        if (!canPublic) {
          throw new PermissionDeniedError(
            'Failed to create a private support thread and public threads are not permitted.',
          );
        }
        this.logger.warn('Private thread creation failed, falling back to public thread', {
          guildId: input.guild.id,
          err,
        });
        thread = await input.parentChannel.threads.create({
          name: threadName,
          type: ChannelType.PublicThread,
          reason: `Support ticket #${ticketNumber} by ${input.openerId}`,
        });
        fallbackNote =
          'Opened as a public thread because private threads are unavailable.';
      }
    } else {
      thread = await input.parentChannel.threads.create({
        name: threadName,
        type: ChannelType.PublicThread,
        reason: `Support ticket #${ticketNumber} by ${input.openerId}`,
      });
      fallbackNote =
        'Opened as a public thread because the bot lacks Create Private Threads.';
    }

    const ticket = this.communityRepo.createTicket({
      guildId: input.guild.id,
      ticketNumber,
      channelId: input.parentChannel.id,
      threadId: thread.id,
      openerId: input.openerId,
      subject,
      description: details,
    });

    try {
      await thread.members?.add(input.openerId);
    } catch (err) {
      this.logger.warn('Failed to add ticket opener to thread', {
        ticketId: ticket.id,
        err,
      });
    }

    const cardPayload = this.buildTicketCardPayload(ticket, fallbackNote);
    const mentions = [`<@${input.openerId}>`];
    const allowedUsers = [input.openerId];
    const allowedRoles: string[] = [];
    if (cfg.ticketStaffRoleId) {
      mentions.push(`<@&${cfg.ticketStaffRoleId}>`);
      allowedRoles.push(cfg.ticketStaffRoleId);
    }

    const starterMsg = await thread.send({
      content: mentions.join(' '),
      embeds: cardPayload.embeds,
      components: cardPayload.components,
      allowedMentions: {
        users: allowedUsers,
        roles: allowedRoles,
      },
    });
    this.communityRepo.setTicketMessageId(ticket.id, starterMsg.id);
    const updatedTicket = this.communityRepo.getTicketById(ticket.id) ?? ticket;
    return { ticket: updatedTicket, thread };
  }

  async claimTicket(input: {
    guild: GuildLike;
    actor: MemberLike;
    ticketId: string;
  }): Promise<{
    ticket: TicketRecord;
    payload: ReturnType<CommunityService['buildTicketCardPayload']>;
  }> {
    const existing = this.communityRepo.getTicketById(input.ticketId);
    if (!existing || existing.guildId !== input.guild.id) {
      throw new NotFoundError(
        `Ticket "${input.ticketId}" was not found.`,
        'TICKET_NOT_FOUND',
      );
    }
    if (existing.status === 'closed') {
      throw new StateError(
        'Cannot claim a ticket that is already closed.',
        'TICKET_CLOSED',
      );
    }

    const cfg = this.guildConfigRepo.ensure(input.guild.id);
    const isStaff =
      (cfg.ticketStaffRoleId &&
        Boolean(input.actor.roles.cache?.has(cfg.ticketStaffRoleId))) ||
      input.actor.permissions.has([PermissionFlagsBits.ManageThreads], true) ||
      input.actor.permissions.has([PermissionFlagsBits.ManageGuild], true);

    if (!isStaff) {
      throw new PermissionDeniedError(
        'Only staff members or moderators with Manage Threads can claim tickets.',
      );
    }

    const claimed = this.communityRepo.claimTicket(existing.id, input.actor.id);
    if (!claimed) {
      throw new StateError(
        'This ticket could not be claimed because it is already closed.',
        'TICKET_CLOSED',
      );
    }
    return {
      ticket: claimed,
      payload: this.buildTicketCardPayload(claimed),
    };
  }

  private async resolveTicketThread(
    guild: GuildLike,
    ticket: TicketRecord,
    currentChannel: TextChannelLike | null,
  ): Promise<ThreadLike | null> {
    if (currentChannel && currentChannel.id === ticket.threadId && currentChannel.isThread?.()) {
      return {
        id: currentChannel.id,
        name: currentChannel.name,
        parentId: ticket.channelId,
        guildId: guild.id,
        archived: false,
        locked: false,
        send: (opts) => currentChannel.send(opts),
        members: currentChannel.members,
        setArchived: currentChannel.setArchived,
        setLocked: currentChannel.setLocked,
        edit: currentChannel.edit,
        messages: currentChannel.messages
          ? {
              fetch: (opts) =>
                typeof opts === 'string'
                  ? currentChannel.messages!.fetch(opts)
                  : Promise.resolve(new Map()),
              fetchMany: currentChannel.messages.fetchMany,
            }
          : undefined,
      };
    }

    const parent =
      guild.channels.cache.get(ticket.channelId) ??
      (await guild.channels.fetch(ticket.channelId));
    if (parent?.threads?.fetch) {
      const thread = await parent.threads.fetch(ticket.threadId);
      if (thread) return thread;
    }
    return null;
  }

  async closeTicket(input: {
    guild: GuildLike;
    actor: MemberLike;
    ticketId?: string;
    threadId?: string;
    currentChannel?: TextChannelLike | null;
    reason?: string | null;
    client: GatewayClient;
    beforeThreadArchive?: (
      payload: ReturnType<CommunityService['buildTicketCardPayload']>,
    ) => Promise<void>;
  }): Promise<{
    ticket: TicketRecord;
    payload: ReturnType<CommunityService['buildTicketCardPayload']>;
  }> {
    const existing = input.ticketId
      ? this.communityRepo.getTicketById(input.ticketId)
      : input.threadId
        ? this.communityRepo.getTicketByThreadId(input.threadId)
        : undefined;

    if (!existing || existing.guildId !== input.guild.id) {
      throw new NotFoundError(
        'Support ticket was not found. Run `/ticket close` inside a ticket thread or supply a valid ticket ID.',
        'TICKET_NOT_FOUND',
      );
    }
    if (existing.status === 'closed') {
      throw new StateError(
        'This ticket is already closed.',
        'TICKET_ALREADY_CLOSED',
      );
    }

    const cfg = this.guildConfigRepo.ensure(input.guild.id);
    const canClose =
      input.actor.id === existing.openerId ||
      (cfg.ticketStaffRoleId &&
        Boolean(input.actor.roles.cache?.has(cfg.ticketStaffRoleId))) ||
      input.actor.permissions.has([PermissionFlagsBits.ManageThreads], true) ||
      input.actor.permissions.has([PermissionFlagsBits.ManageGuild], true);

    if (!canClose) {
      throw new PermissionDeniedError(
        'Only the ticket opener, configured staff role, or a moderator with Manage Threads can close this ticket.',
      );
    }

    const reason = input.reason?.trim() || null;
    if (reason && reason.length > 500) {
      throw new ValidationError('Close reason cannot exceed 500 characters.');
    }

    const thread = await this.resolveTicketThread(
      input.guild,
      existing,
      input.currentChannel ?? null,
    );

    let transcriptMessages: MessageLike[] = [];
    if (thread?.messages?.fetchMany) {
      try {
        transcriptMessages = await thread.messages.fetchMany({ limit: 50 });
      } catch (err) {
        this.logger.warn('Failed to fetch ticket thread messages for transcript', {
          ticketId: existing.id,
          err,
        });
      }
    }

    const closed = this.communityRepo.closeTicket(
      existing.id,
      input.actor.id,
      reason,
    );
    if (!closed) {
      throw new StateError(
        'This ticket is already closed.',
        'TICKET_ALREADY_CLOSED',
      );
    }

    const payload = this.buildTicketCardPayload(closed);

    if (closed.messageId && thread?.messages) {
      try {
        const msg = await thread.messages.fetch(closed.messageId);
        if (msg && typeof msg === 'object' && 'edit' in msg) {
          await (msg as MessageLike).edit(payload);
        }
      } catch (err) {
        this.logger.warn('Failed to update ticket card message on close', {
          ticketId: closed.id,
          err,
        });
      }
    }

    if (cfg.logChannelId) {
      try {
        const logChannel = await this.resolveChannel(
          input.client,
          input.guild.id,
          cfg.logChannelId,
          input.guild,
        );
        if (logChannel) {
          const ordered = [...transcriptMessages].sort(
            (a, b) => a.createdTimestamp - b.createdTimestamp,
          );
          const previewLines = ordered
            .filter((m) => m.content.trim().length > 0)
            .slice(-10)
            .map(
              (m) =>
                `**${m.author.username}**: ${truncateText(m.content.trim(), 120)}`,
            );
          const transcriptBody = [
            `**Ticket #${closed.ticketNumber}** (\`${closed.id}\`)`,
            `**Subject:** ${closed.subject}`,
            `**Opener:** <@${closed.openerId}>`,
            `**Claimer:** ${closed.claimerId ? `<@${closed.claimerId}>` : 'Unclaimed'}`,
            `**Closed By:** <@${input.actor.id}>`,
            `**Reason:** ${closed.closeReason ?? 'No reason provided'}`,
            `**Opened:** ${formatDiscordTimestamp(new Date(closed.createdAt), 'f')}`,
            `**Messages Captured:** ${ordered.length}`,
            previewLines.length > 0
              ? `\n**Recent Messages:**\n${previewLines.join('\n')}`
              : '',
          ]
            .filter(Boolean)
            .join('\n');

          await logChannel.send({
            embeds: [
              buildInfoEmbed(
                `Ticket #${closed.ticketNumber} Transcript`,
                truncateText(transcriptBody, 4096),
                `Thread ID: ${closed.threadId}`,
              ),
            ],
          });
        }
      } catch (err) {
        this.logger.warn('Failed to post ticket transcript to log channel', {
          ticketId: closed.id,
          logChannelId: cfg.logChannelId,
          err,
        });
      }
    }

    try {
      if (input.beforeThreadArchive) {
        await input.beforeThreadArchive(payload);
      }
    } finally {
      if (thread) {
        try {
          await thread.setLocked?.(true, reason ?? 'Ticket closed');
          await thread.setArchived?.(true, reason ?? 'Ticket closed');
        } catch (err) {
          this.logger.warn('Failed to lock/archive closed ticket thread', {
            ticketId: closed.id,
            threadId: closed.threadId,
            err,
          });
        }
      }
    }

    return { ticket: closed, payload };
  }

  private async resolveChannel(
    client: GatewayClient,
    guildId: string,
    channelId: string,
    guildHint?: GuildLike | null,
  ): Promise<TextChannelLike | null> {
    const fromHint =
      guildHint?.channels.cache.get(channelId) ??
      (guildHint ? await guildHint.channels.fetch(channelId) : null);
    if (fromHint) return fromHint;

    const fromClient =
      client.channels.cache.get(channelId) ??
      (await client.channels.fetch(channelId));
    if (fromClient) return fromClient;

    const guild =
      client.guilds.cache.get(guildId) ??
      (client.guilds.fetch ? await client.guilds.fetch(guildId) : null);
    if (!guild) return null;

    return (
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId))
    );
  }
}
