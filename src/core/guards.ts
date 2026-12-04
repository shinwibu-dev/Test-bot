import {
  GuildOnlyError,
  HierarchyError,
  PermissionDeniedError,
  StateError,
  ValidationError,
} from '../config/errors.js';
import type {
  GuildLike,
  InteractionBase,
  MemberLike,
  ModuleId,
  RoleLike,
  TextChannelLike,
} from '../discord/types.js';
import type { GuildConfigRepo } from '../storage/repositories/guildConfigRepo.js';

export function requireGuild(
  interaction: Pick<InteractionBase, 'guildId' | 'guild'>,
): { guildId: string; guild: GuildLike } {
  if (!interaction.guildId || !interaction.guild) {
    throw new GuildOnlyError(
      'This command can only be used inside a Discord server.',
    );
  }
  return {
    guildId: interaction.guildId,
    guild: interaction.guild,
  };
}

export function requireModuleEnabled(
  guildConfigRepo: GuildConfigRepo,
  guildId: string,
  moduleId: ModuleId,
): void {
  if (moduleId === 'core') {
    return;
  }
  if (!guildConfigRepo.isModuleEnabled(guildId, moduleId)) {
    throw new StateError(
      `The **${moduleId}** module is disabled in this server.`,
      'MODULE_DISABLED',
    );
  }
}

export function requireUserPerms(
  interaction: Pick<InteractionBase, 'member' | 'memberPermissions'>,
  perms: readonly (bigint | string)[],
  permLabel?: string,
): void {
  const resolved =
    interaction.memberPermissions ?? interaction.member?.permissions;
  if (!resolved || !resolved.has(perms, true)) {
    throw new PermissionDeniedError(
      `You are missing required permission(s): ${permLabel ?? 'Insufficient permissions'}.`,
    );
  }
}

export function requireBotPerms(
  guild: GuildLike,
  channel: TextChannelLike | null,
  perms: readonly (bigint | string)[],
  permLabel?: string,
): void {
  const me = guild.members.me;
  if (!me) {
    throw new PermissionDeniedError(
      'Bot member permissions are unavailable in this server.',
    );
  }
  const resolved = channel?.permissionsFor
    ? channel.permissionsFor(me)
    : me.permissions;
  if (!resolved || !resolved.has(perms, true)) {
    throw new PermissionDeniedError(
      `I am missing required permission(s): ${permLabel ?? 'Insufficient permissions'}.`,
    );
  }
}

export function checkModerationTarget(
  actor: MemberLike,
  target: MemberLike,
  guildOwnerId: string,
  botMember?: MemberLike | null,
): void {
  if (actor.id === target.id) {
    throw new ValidationError('You cannot moderate yourself.');
  }
  if (botMember && target.id === botMember.id) {
    throw new ValidationError('I cannot moderate myself.');
  }
  if (target.id === guildOwnerId) {
    throw new HierarchyError('You cannot moderate the server owner.');
  }
  if (
    actor.id !== guildOwnerId &&
    actor.roles.highest.position <= target.roles.highest.position
  ) {
    throw new HierarchyError(
      'You cannot moderate a member with an equal or higher role than yours.',
    );
  }
  if (
    botMember &&
    botMember.roles.highest.position <= target.roles.highest.position
  ) {
    throw new HierarchyError(
      'I cannot moderate this member because their highest role is equal to or higher than mine.',
    );
  }
  if (target.moderatable === false) {
    throw new HierarchyError(
      'I do not have permission hierarchy to moderate this member.',
    );
  }
}

export function checkManageableRole(
  role: RoleLike,
  botMember: MemberLike | null,
  actor?: MemberLike | null,
  guildOwnerId?: string,
  guildId?: string,
): void {
  if ((guildId && role.id === guildId) || role.name === '@everyone') {
    throw new ValidationError('The @everyone role cannot be assigned.');
  }
  if (role.managed) {
    throw new HierarchyError(
      `Role **${role.name}** is managed by an integration and cannot be modified manually.`,
    );
  }
  if (botMember && botMember.roles.highest.position <= role.position) {
    throw new HierarchyError(
      `Role **${role.name}** is above or equal to my highest role.`,
    );
  }
  if (
    actor &&
    guildOwnerId &&
    actor.id !== guildOwnerId &&
    actor.roles.highest.position <= role.position
  ) {
    throw new HierarchyError(
      `Role **${role.name}** is above or equal to your highest role.`,
    );
  }
  if (role.editable === false) {
    throw new HierarchyError(
      `Role **${role.name}** is not editable by the bot.`,
    );
  }
}
