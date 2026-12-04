import { ValidationError } from '../config/errors.js';

export type RepeatInterval = 'daily' | 'weekly' | 'monthly';
export type DiscordTimestampStyle = 'f' | 'F' | 'd' | 'D' | 't' | 'T' | 'R';

export interface ParseDateTimeOptions {
  now?: Date;
  requireFuture?: boolean;
}

const DURATION_TOKEN_REGEX =
  /(\d+(?:\.\d+)?)\s*(milliseconds|millisecond|ms|weeks|week|wks|wk|w|days|day|d|hours|hour|hrs|hr|h|minutes|minute|mins|min|m|seconds|second|secs|sec|s)(?![A-Za-z])/gi;

const STANDALONE_DURATION_PREFIX_REGEX =
  /^\d+(?:\.\d+)?\s*(?:milliseconds|millisecond|ms|weeks|week|wks|wk|w|days|day|d|hours|hour|hrs|hr|h|minutes|minute|mins|min|m|seconds|second|secs|sec|s)(?![A-Za-z])/i;

const UNIT_MS: Record<string, number> = {
  ms: 1,
  millisecond: 1,
  milliseconds: 1,
  s: 1000,
  sec: 1000,
  secs: 1000,
  second: 1000,
  seconds: 1000,
  m: 60_000,
  min: 60_000,
  mins: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hr: 3_600_000,
  hrs: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  d: 86_400_000,
  day: 86_400_000,
  days: 86_400_000,
  w: 604_800_000,
  wk: 604_800_000,
  wks: 604_800_000,
  week: 604_800_000,
  weeks: 604_800_000,
};

export function isValidTimeZone(tz: string): boolean {
  if (typeof tz !== 'string' || tz.trim().length === 0) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export const isValidTimezone = isValidTimeZone;

export function parseDurationMs(input: string): number {
  if (typeof input !== 'string') {
    throw new ValidationError('Duration must be a non-empty string.');
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    throw new ValidationError('Duration cannot be empty.');
  }

  // Ensure the entire string consists solely of valid duration tokens and whitespace.
  const stripped = trimmed.replace(DURATION_TOKEN_REGEX, '').trim();
  if (stripped.length > 0) {
    throw new ValidationError(
      `Invalid duration "${input}". Examples: "10m", "2h30m", "1d 12h", "45s".`,
    );
  }

  let totalMs = 0;
  let matched = false;
  DURATION_TOKEN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = DURATION_TOKEN_REGEX.exec(trimmed)) !== null) {
    matched = true;
    const amount = Number(match[1]);
    const unit = (match[2] ?? '').toLowerCase();
    const factor = UNIT_MS[unit];
    if (!Number.isFinite(amount) || factor === undefined) {
      throw new ValidationError(`Invalid duration token "${match[0]}".`);
    }
    totalMs += amount * factor;
  }

  if (!matched || !Number.isFinite(totalMs) || totalMs <= 0) {
    throw new ValidationError('Duration must be greater than 0.');
  }

  return Math.round(totalMs);
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return '0s';
  }
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds === 0) {
    return `${Math.round(ms)}ms`;
  }

  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (seconds > 0 || parts.length === 0) parts.push(`${seconds}s`);
  return parts.join(' ');
}

interface DateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function getPartsInTimeZone(date: Date, timeZone: string): DateParts {
  if (!isValidTimeZone(timeZone)) {
    throw new ValidationError(`Invalid IANA timezone "${timeZone}".`);
  }
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = formatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const val = parts.find((p) => p.type === type)?.value;
    return Number(val ?? '0');
  };
  let hour = get('hour');
  if (hour === 24) hour = 0;
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour,
    minute: get('minute'),
    second: get('second'),
  };
}

export function getDateKeyInTimeZone(
  date: Date = new Date(),
  timeZone = 'UTC',
): string {
  const parts = getPartsInTimeZone(date, timeZone);
  const mm = String(parts.month).padStart(2, '0');
  const dd = String(parts.day).padStart(2, '0');
  return `${parts.year}-${mm}-${dd}`;
}

function getTimeZoneOffsetMs(utcDate: Date, timeZone: string): number {
  const tzParts = getPartsInTimeZone(utcDate, timeZone);
  const asUtc = Date.UTC(
    tzParts.year,
    tzParts.month - 1,
    tzParts.day,
    tzParts.hour,
    tzParts.minute,
    tzParts.second,
  );
  return asUtc - utcDate.getTime();
}

export function wallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  if (!isValidTimeZone(timeZone)) {
    throw new ValidationError(`Invalid IANA timezone "${timeZone}".`);
  }
  const targetUtcGuess = Date.UTC(year, month - 1, day, hour, minute, second);
  let offset = getTimeZoneOffsetMs(new Date(targetUtcGuess), timeZone);
  let candidate = targetUtcGuess - offset;
  const secondOffset = getTimeZoneOffsetMs(new Date(candidate), timeZone);
  if (secondOffset !== offset) {
    offset = secondOffset;
    candidate = targetUtcGuess - offset;
  }
  const result = new Date(candidate);
  const roundTrip = getPartsInTimeZone(result, timeZone);
  if (
    roundTrip.year !== year ||
    roundTrip.month !== month ||
    roundTrip.day !== day ||
    roundTrip.hour !== hour ||
    roundTrip.minute !== minute ||
    roundTrip.second !== second
  ) {
    const pad = (n: number) => String(n).padStart(2, '0');
    throw new ValidationError(
      `Local time ${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)} does not exist in timezone "${timeZone}" (DST transition gap).`,
    );
  }
  return result;
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number } {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
  };
}

function parseTimeOfDay(raw: string): { hour: number; minute: number; second: number } | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] !== undefined ? Number(match[3]) : 0;
  if (hour > 23 || minute > 59 || second > 59) {
    throw new ValidationError(`Invalid time of day "${raw}".`);
  }
  return { hour, minute, second };
}

export function parseDateTimeInput(
  input: string,
  timeZone?: string,
  options?: ParseDateTimeOptions,
): Date;
export function parseDateTimeInput(
  input: string,
  timeZone?: string,
  now?: Date,
  options?: ParseDateTimeOptions,
): Date;
export function parseDateTimeInput(
  input: string,
  timeZone = 'UTC',
  nowOrOptions?: Date | ParseDateTimeOptions,
  maybeOptions?: ParseDateTimeOptions,
): Date {
  if (!isValidTimeZone(timeZone)) {
    throw new ValidationError(`Invalid IANA timezone "${timeZone}".`);
  }
  if (typeof input !== 'string' || input.trim().length === 0) {
    throw new ValidationError('Date/time input cannot be empty.');
  }

  let resolvedNow: Date;
  let requireFuture = false;
  if (nowOrOptions instanceof Date) {
    resolvedNow = nowOrOptions;
    requireFuture = maybeOptions?.requireFuture ?? false;
  } else if (nowOrOptions !== undefined) {
    resolvedNow = nowOrOptions.now ?? new Date();
    requireFuture = nowOrOptions.requireFuture ?? maybeOptions?.requireFuture ?? false;
  } else {
    resolvedNow = maybeOptions?.now ?? new Date();
    requireFuture = maybeOptions?.requireFuture ?? false;
  }

  if (Number.isNaN(resolvedNow.getTime())) {
    throw new ValidationError('Reference "now" date is invalid.');
  }

  const trimmed = input.trim();
  let result: Date | undefined;

  // 1. Relative duration: "in 10m", "in 2 hours", "in 1 hour 30 minutes", or "10m" / "2h30m"
  const inPrefixMatch = /^in\s+(.+)$/i.exec(trimmed);
  if (inPrefixMatch && inPrefixMatch[1]) {
    const ms = parseDurationMs(inPrefixMatch[1]);
    result = new Date(resolvedNow.getTime() + ms);
  } else if (STANDALONE_DURATION_PREFIX_REGEX.test(trimmed)) {
    const ms = parseDurationMs(trimmed);
    result = new Date(resolvedNow.getTime() + ms);
  }

  // 2. Relative day keywords: "tomorrow" (default 09:00), "today HH:MM[:SS]", "tomorrow HH:MM[:SS]"
  if (!result && /^tomorrow$/i.test(trimmed)) {
    const nowParts = getPartsInTimeZone(resolvedNow, timeZone);
    const targetDay = addCalendarDays(nowParts.year, nowParts.month, nowParts.day, 1);
    result = wallClockToUtc(
      targetDay.year,
      targetDay.month,
      targetDay.day,
      9,
      0,
      0,
      timeZone,
    );
  }

  if (!result) {
    const relDayMatch = /^(today|tomorrow)\s+(\S+)$/i.exec(trimmed);
    if (relDayMatch) {
      const keyword = (relDayMatch[1] ?? '').toLowerCase();
      const tod = parseTimeOfDay(relDayMatch[2] ?? '');
      if (!tod) {
        throw new ValidationError(
          `Invalid time "${relDayMatch[2]}" after "${relDayMatch[1]}". Expected HH:MM.`,
        );
      }
      const nowParts = getPartsInTimeZone(resolvedNow, timeZone);
      const targetDay =
        keyword === 'tomorrow'
          ? addCalendarDays(nowParts.year, nowParts.month, nowParts.day, 1)
          : { year: nowParts.year, month: nowParts.month, day: nowParts.day };
      result = wallClockToUtc(
        targetDay.year,
        targetDay.month,
        targetDay.day,
        tod.hour,
        tod.minute,
        tod.second,
        timeZone,
      );
    }
  }

  // 3. Explicit ISO-8601 with Z or numeric offset
  if (
    !result &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(
      trimmed,
    )
  ) {
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      throw new ValidationError(`Invalid ISO timestamp "${input}".`);
    }
    result = parsed;
  }

  // 4. Local wall-clock date+time in guild timezone: "YYYY-MM-DD HH:MM[:SS]" or "YYYY-MM-DDTHH:MM[:SS]"
  if (!result) {
    const localMatch = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(
      trimmed,
    );
    if (localMatch) {
      const year = Number(localMatch[1]);
      const month = Number(localMatch[2]);
      const day = Number(localMatch[3]);
      const hour = Number(localMatch[4]);
      const minute = Number(localMatch[5]);
      const second = localMatch[6] !== undefined ? Number(localMatch[6]) : 0;
      if (
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31 ||
        hour > 23 ||
        minute > 59 ||
        second > 59
      ) {
        throw new ValidationError(`Invalid date/time values in "${input}".`);
      }
      // Validate calendar day didn't overflow (e.g. Feb 30)
      const checkDate = new Date(Date.UTC(year, month - 1, day));
      if (
        checkDate.getUTCFullYear() !== year ||
        checkDate.getUTCMonth() + 1 !== month ||
        checkDate.getUTCDate() !== day
      ) {
        throw new ValidationError(`Invalid calendar date "${year}-${month}-${day}".`);
      }
      result = wallClockToUtc(year, month, day, hour, minute, second, timeZone);
    }
  }

  if (!result) {
    throw new ValidationError(
      `Could not parse date/time "${input}". Use a duration (e.g. "10m", "2h30m", "in 2 hours"), "today 18:00", "tomorrow", "tomorrow 09:00", or "YYYY-MM-DD HH:MM".`,
    );
  }

  if (requireFuture && result.getTime() <= resolvedNow.getTime()) {
    throw new ValidationError('Date/time must be in the future.');
  }

  return result;
}

export function addRepeatInterval(
  date: Date,
  repeat: RepeatInterval,
  timeZone = 'UTC',
): Date {
  const parts = getPartsInTimeZone(date, timeZone);
  if (repeat === 'daily') {
    const next = addCalendarDays(parts.year, parts.month, parts.day, 1);
    return wallClockToUtc(
      next.year,
      next.month,
      next.day,
      parts.hour,
      parts.minute,
      parts.second,
      timeZone,
    );
  }
  if (repeat === 'weekly') {
    const next = addCalendarDays(parts.year, parts.month, parts.day, 7);
    return wallClockToUtc(
      next.year,
      next.month,
      next.day,
      parts.hour,
      parts.minute,
      parts.second,
      timeZone,
    );
  }
  // Monthly: advance month, clamp day to last day of target month
  let targetYear = parts.year;
  let targetMonth = parts.month + 1;
  if (targetMonth > 12) {
    targetMonth = 1;
    targetYear += 1;
  }
  const lastDayOfTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth, 0),
  ).getUTCDate();
  const targetDay = Math.min(parts.day, lastDayOfTargetMonth);
  return wallClockToUtc(
    targetYear,
    targetMonth,
    targetDay,
    parts.hour,
    parts.minute,
    parts.second,
    timeZone,
  );
}

export function computeNextOccurrence(
  currentDue: Date,
  repeat: RepeatInterval,
  timeZone = 'UTC',
): Date {
  try {
    return addRepeatInterval(currentDue, repeat, timeZone);
  } catch (err) {
    if (!(err instanceof ValidationError)) {
      throw err;
    }
    // DST spring-forward gap: advance past the missing wall-clock window
    const parts = getPartsInTimeZone(currentDue, timeZone);
    let targetYear = parts.year;
    let targetMonth = parts.month;
    let targetDay = parts.day;

    if (repeat === 'daily') {
      const next = addCalendarDays(parts.year, parts.month, parts.day, 1);
      targetYear = next.year;
      targetMonth = next.month;
      targetDay = next.day;
    } else if (repeat === 'weekly') {
      const next = addCalendarDays(parts.year, parts.month, parts.day, 7);
      targetYear = next.year;
      targetMonth = next.month;
      targetDay = next.day;
    } else {
      targetMonth += 1;
      if (targetMonth > 12) {
        targetMonth = 1;
        targetYear += 1;
      }
      const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
      targetDay = Math.min(parts.day, lastDay);
    }

    const baseMinutes = parts.hour * 60 + parts.minute;
    for (let offsetMinutes = 15; offsetMinutes <= 24 * 60; offsetMinutes += 15) {
      const totalMins = baseMinutes + offsetMinutes;
      const dayDelta = Math.floor(totalMins / (24 * 60));
      const remMins = totalMins % (24 * 60);
      const tryHour = Math.floor(remMins / 60);
      const tryMinute = remMins % 60;
      const tryDate =
        dayDelta === 0
          ? { year: targetYear, month: targetMonth, day: targetDay }
          : addCalendarDays(targetYear, targetMonth, targetDay, dayDelta);
      try {
        const candidate = wallClockToUtc(
          tryDate.year,
          tryDate.month,
          tryDate.day,
          tryHour,
          tryMinute,
          parts.second,
          timeZone,
        );
        if (candidate.getTime() > currentDue.getTime()) {
          return candidate;
        }
      } catch {
        // Continue stepping past the DST gap
      }
    }
    throw err;
  }
}

export function computeNextLocalMidnight(
  now: Date = new Date(),
  timeZone = 'UTC',
): Date {
  const parts = getPartsInTimeZone(now, timeZone);
  const next = addCalendarDays(parts.year, parts.month, parts.day, 1);
  try {
    return wallClockToUtc(next.year, next.month, next.day, 0, 0, 0, timeZone);
  } catch {
    // Handle rare timezone where midnight itself is skipped on DST transition (e.g. America/Sao_Paulo)
    for (let offsetMinutes = 15; offsetMinutes <= 180; offsetMinutes += 15) {
      try {
        return wallClockToUtc(
          next.year,
          next.month,
          next.day,
          Math.floor(offsetMinutes / 60),
          offsetMinutes % 60,
          0,
          timeZone,
        );
      } catch {
        // continue
      }
    }
    return new Date(now.getTime() + 86_400_000);
  }
}

export function getPreviousDateKey(dateKey: string): string {
  const [yStr, mStr, dStr] = dateKey.split('-');
  const prev = addCalendarDays(Number(yStr), Number(mStr), Number(dStr), -1);
  return `${prev.year}-${String(prev.month).padStart(2, '0')}-${String(prev.day).padStart(2, '0')}`;
}

export function formatDiscordTimestamp(
  dateOrMs: Date | number,
  style: DiscordTimestampStyle = 'f',
): string {
  const ms = dateOrMs instanceof Date ? dateOrMs.getTime() : dateOrMs;
  const seconds = Math.floor(ms / 1000);
  return `<t:${seconds}:${style}>`;
}
