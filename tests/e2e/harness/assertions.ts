import type { APIEmbed } from 'discord.js';
import { expect } from 'vitest';
import type {
  CapturedModal,
  CapturedPayload,
  InteractionResult,
  MockMember,
  MockMessage,
  MockTextChannel,
  MockThread,
  MockUser,
} from './mockDiscord.js';

function embedToText(embed: APIEmbed): string {
  const parts: string[] = [];
  if (embed.title) parts.push(embed.title);
  if (embed.description) parts.push(embed.description);
  if (embed.author?.name) parts.push(embed.author.name);
  if (embed.footer?.text) parts.push(embed.footer.text);
  for (const f of embed.fields ?? []) {
    parts.push(`${f.name} ${f.value}`);
  }
  return parts.join('\n');
}

function payloadToText(payload: CapturedPayload): string {
  const parts: string[] = [];
  if (payload.content) parts.push(payload.content);
  for (const embed of payload.embeds) {
    parts.push(embedToText(embed));
  }
  return parts.join('\n');
}

function messageToText(msg: MockMessage): string {
  const parts: string[] = [];
  if (msg.content) parts.push(msg.content);
  for (const embed of msg.embeds) {
    parts.push(embedToText(embed));
  }
  return parts.join('\n');
}

function matchesText(haystack: string, matcher: string | RegExp): boolean {
  if (typeof matcher === 'string') {
    return haystack.toLowerCase().includes(matcher.toLowerCase());
  }
  return matcher.test(haystack);
}

export function expectReplyText(
  result: InteractionResult,
  matcher: string | RegExp,
): void {
  expect(result.thrownError).toBeNull();
  expect(result.replied).toBe(true);
  const combined = result.replies.map(payloadToText).join('\n');
  if (!matchesText(combined, matcher)) {
    expect(combined).toMatch(
      typeof matcher === 'string'
        ? new RegExp(matcher.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
        : matcher,
    );
  }
}

export function expectEphemeral(
  result: InteractionResult,
  expected = true,
): void {
  expect(result.thrownError).toBeNull();
  expect(result.replied).toBe(true);
  expect(result.ephemeral).toBe(expected);
}

export function expectEmbed(
  result: InteractionResult,
  match: {
    title?: string | RegExp;
    description?: string | RegExp;
    field?: string | RegExp;
    footer?: string | RegExp;
    color?: number;
  },
): APIEmbed {
  expect(result.thrownError).toBeNull();
  const embeds = result.replies.flatMap((r) => r.embeds);
  expect(embeds.length).toBeGreaterThan(0);

  const found = embeds.find((e) => {
    if (match.title !== undefined && !matchesText(e.title ?? '', match.title)) {
      return false;
    }
    if (
      match.description !== undefined &&
      !matchesText(e.description ?? '', match.description)
    ) {
      return false;
    }
    if (match.field !== undefined) {
      const fieldsText = (e.fields ?? [])
        .map((f) => `${f.name} ${f.value}`)
        .join('\n');
      if (!matchesText(fieldsText, match.field)) return false;
    }
    if (
      match.footer !== undefined &&
      !matchesText(e.footer?.text ?? '', match.footer)
    ) {
      return false;
    }
    if (match.color !== undefined && e.color !== match.color) {
      return false;
    }
    return true;
  });

  if (!found) {
    throw new Error(
      `No embed matched criteria ${JSON.stringify(match)}. Found embeds: ${JSON.stringify(embeds)}`,
    );
  }
  return found;
}

export function expectErrorReply(
  result: InteractionResult,
  matcher?: string | RegExp,
): void {
  expect(result.thrownError).toBeNull();
  expect(result.replied).toBe(true);
  expect(result.ephemeral).toBe(true);
  if (matcher !== undefined) {
    expectReplyText(result, matcher);
  }
}

export function expectModalShown(
  result: InteractionResult,
  customId?: string | RegExp,
): CapturedModal {
  expect(result.thrownError).toBeNull();
  expect(result.modalShown).not.toBeNull();
  const modal = result.modalShown!;
  if (customId !== undefined) {
    if (typeof customId === 'string') {
      expect(modal.customId).toBe(customId);
    } else {
      expect(modal.customId).toMatch(customId);
    }
  }
  return modal;
}

function collectCustomIds(components: readonly Record<string, unknown>[]): string[] {
  const ids: string[] = [];
  for (const row of components) {
    const children = Array.isArray(row.components)
      ? (row.components as Record<string, unknown>[])
      : [row];
    for (const child of children) {
      if (child && typeof child === 'object') {
        const cid = child.custom_id ?? child.customId;
        if (typeof cid === 'string' && cid.length > 0) {
          ids.push(cid);
        }
      }
    }
  }
  return ids;
}

export function findAllComponentCustomIds(
  target: InteractionResult | MockMessage,
  prefix = '',
): string[] {
  const rows: Record<string, unknown>[] =
    'replies' in target
      ? target.replies.flatMap((r) => r.components)
      : target.components;
  const all = collectCustomIds(rows);
  return prefix ? all.filter((id) => id.startsWith(prefix)) : all;
}

export function findComponentCustomId(
  target: InteractionResult | MockMessage,
  prefix: string,
): string {
  const matches = findAllComponentCustomIds(target, prefix);
  if (matches.length === 0) {
    const available = findAllComponentCustomIds(target, '');
    throw new Error(
      `No component customId found with prefix "${prefix}". Available customIds: ${JSON.stringify(available)}`,
    );
  }
  return matches[0]!;
}

export function expectChannelMessage(
  channel: MockTextChannel | MockThread,
  matcher: string | RegExp,
): MockMessage {
  const active = channel.messagesList.filter((m) => !m.deleted);
  const found = active.find((m) => matchesText(messageToText(m), matcher));
  if (!found) {
    const previews = active.map((m) => messageToText(m));
    throw new Error(
      `No message in #${channel.name} matched ${String(matcher)}. Messages: ${JSON.stringify(previews)}`,
    );
  }
  return found;
}

export function expectDmReceived(
  user: MockUser,
  matcher: string | RegExp,
): MockMessage {
  const active = user.sentDms.filter((m) => !m.deleted);
  const found = active.find((m) => matchesText(messageToText(m), matcher));
  if (!found) {
    const previews = active.map((m) => messageToText(m));
    throw new Error(
      `No DM to ${user.username} matched ${String(matcher)}. DMs: ${JSON.stringify(previews)}`,
    );
  }
  return found;
}

export function expectMemberHasRole(member: MockMember, roleId: string): void {
  expect(member.roles.has(roleId)).toBe(true);
}

export function expectMemberLacksRole(member: MockMember, roleId: string): void {
  expect(member.roles.has(roleId)).toBe(false);
}

export function expectSecretRedacted(text: string, secret: string): void {
  expect(text).not.toContain(secret);
  const segments = secret.split('.').filter((seg) => seg.length >= 8);
  for (const seg of segments) {
    expect(text).not.toContain(seg);
  }
}
