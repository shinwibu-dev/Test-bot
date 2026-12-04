import { EmbedBuilder } from 'discord.js';
import { ValidationError } from '../config/errors.js';

export const COLORS = {
  primary: 0x5865f2,
  success: 0x57f287,
  warning: 0xfee75c,
  error: 0xed4245,
  info: 0x3498db,
  neutral: 0x95a5a6,
} as const;

export interface BaseEmbedOptions {
  title?: string;
  description?: string;
  color?: number;
  footer?: string;
  timestamp?: boolean;
}

export function createBaseEmbed(opts: BaseEmbedOptions = {}): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(opts.color ?? COLORS.primary);
  if (opts.title !== undefined) {
    embed.setTitle(opts.title);
  }
  if (opts.description !== undefined) {
    embed.setDescription(opts.description);
  }
  if (opts.footer !== undefined) {
    embed.setFooter({ text: opts.footer });
  }
  if (opts.timestamp !== false) {
    embed.setTimestamp();
  }
  return embed;
}

export function buildSuccessEmbed(
  title: string,
  description?: string,
  footer?: string,
): EmbedBuilder {
  return createBaseEmbed({
    title,
    description,
    color: COLORS.success,
    footer,
  });
}

export function buildErrorEmbed(
  message: string,
  opts: { title?: string; code?: string; ref?: string } = {},
): EmbedBuilder {
  const footerParts: string[] = [];
  if (opts.code) footerParts.push(`Code: ${opts.code}`);
  if (opts.ref) footerParts.push(`Ref: ${opts.ref}`);

  return createBaseEmbed({
    title: opts.title ?? 'Action Failed',
    description: message,
    color: COLORS.error,
    footer: footerParts.length > 0 ? footerParts.join(' • ') : undefined,
  });
}

export function buildInfoEmbed(
  title: string,
  description?: string,
  footer?: string,
): EmbedBuilder {
  return createBaseEmbed({
    title,
    description,
    color: COLORS.info,
    footer,
  });
}

export function buildWarningEmbed(
  title: string,
  description?: string,
  footer?: string,
): EmbedBuilder {
  return createBaseEmbed({
    title,
    description,
    color: COLORS.warning,
    footer,
  });
}

export interface ProgressBarOptions {
  length?: number;
  filledChar?: string;
  emptyChar?: string;
  showPercent?: boolean;
}

export function formatProgressBar(
  value: number,
  max: number,
  options: ProgressBarOptions = {},
): string {
  const length = Math.max(1, Math.floor(options.length ?? 12));
  const filledChar = options.filledChar ?? '█';
  const emptyChar = options.emptyChar ?? '░';
  const showPercent = options.showPercent ?? true;

  const safeValue = Number.isFinite(value) ? value : 0;
  const safeMax = Number.isFinite(max) && max > 0 ? max : 0;
  const ratio =
    safeMax <= 0 ? 0 : Math.min(1, Math.max(0, safeValue / safeMax));

  const filledCount = Math.round(ratio * length);
  const emptyCount = length - filledCount;
  const bar = `${filledChar.repeat(filledCount)}${emptyChar.repeat(emptyCount)}`;

  if (!showPercent) {
    return `[${bar}]`;
  }
  const pct = Math.round(ratio * 100);
  return `[${bar}] ${pct}%`;
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  totalPages: number;
  totalItems: number;
  hasPrev: boolean;
  hasNext: boolean;
}

export function paginate<T>(
  items: readonly T[],
  page: number,
  pageSize: number,
): PaginatedResult<T> {
  if (!Number.isFinite(pageSize) || pageSize < 1) {
    throw new ValidationError('pageSize must be at least 1.');
  }
  const size = Math.floor(pageSize);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / size));
  const clampedPage = Math.min(
    totalPages,
    Math.max(1, Number.isFinite(page) ? Math.floor(page) : 1),
  );
  const start = (clampedPage - 1) * size;
  const sliced = items.slice(start, start + size);

  return {
    items: sliced,
    page: clampedPage,
    totalPages,
    totalItems,
    hasPrev: clampedPage > 1,
    hasNext: clampedPage < totalPages,
  };
}

export function truncateText(
  text: string,
  maxLength: number,
  ellipsis = '…',
): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  if (maxLength <= ellipsis.length) {
    return ellipsis.slice(0, maxLength);
  }
  return `${text.slice(0, maxLength - ellipsis.length)}${ellipsis}`;
}

export function truncateMentionList(
  ids: readonly string[],
  maxLength: number,
  emptyLabel = '_None_',
): string {
  if (ids.length === 0) return emptyLabel;
  if (maxLength <= 0) return '';

  const full = ids.map((id) => `<@${id}>`).join(', ');
  if (full.length <= maxLength) {
    return full;
  }

  const included: string[] = [];
  let currentLength = 0;

  for (let i = 0; i < ids.length; i += 1) {
    const mention = `<@${ids[i]}>`;
    const remainingAfter = ids.length - (i + 1);
    const sep = included.length > 0 ? ', ' : '';
    const suffix = remainingAfter > 0 ? `, +${remainingAfter} more` : '';
    const candidateLength =
      currentLength + sep.length + mention.length + suffix.length;

    if (candidateLength > maxLength) {
      break;
    }

    included.push(mention);
    currentLength += sep.length + mention.length;
  }

  const remaining = ids.length - included.length;
  if (included.length === 0) {
    return `+${remaining} more`.slice(0, maxLength);
  }
  return remaining > 0
    ? `${included.join(', ')}, +${remaining} more`
    : included.join(', ');
}
