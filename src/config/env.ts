import { ConfigError } from './errors.js';
import { isValidTimeZone } from '../utils/time.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type TokenValidationResult =
  | { valid: true; token: string }
  | { valid: false; reason: string };

export interface BotConfig {
  discordToken: string;
  clientId?: string;
  guildId?: string;
  databasePath: string;
  defaultTimezone: string;
  logLevel: LogLevel;
}

const VALID_LOG_LEVELS = new Set<LogLevel>(['debug', 'info', 'warn', 'error']);

const PLACEHOLDER_TOKENS = new Set([
  'your_token_here',
  'your-bot-token',
  'your_bot_token',
  'your-token-here',
  'changeme',
  'replace_me',
  'replace-me',
  'example',
  '<token>',
  'xxx',
  'token_here',
  'bot_token_here',
  'paste_token_here',
  'discord_token',
]);

const PLACEHOLDER_REGEX =
  /^(your[_-]?.*token.*|changeme|replace[_-]?me|<token>|example([_-]?token)?|x{3,}(\.x{3,})*)$/i;

const PLACEHOLDER_SUBSTRINGS = [
  'example',
  'placeholder',
  'changeme',
  'replace_me',
  'replace-me',
  'your_token',
  'your-token',
  'your_bot_token',
  'your-bot-token',
  '<token>',
  'token_here',
  'paste_token',
];

// Standard Discord bot token structure: <base64_bot_id>.<timestamp>.<hmac>
const DISCORD_TOKEN_REGEX =
  /^[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}$/;

export function validateDiscordToken(
  token: string | undefined,
): TokenValidationResult {
  if (typeof token !== 'string') {
    return {
      valid: false,
      reason: 'DISCORD_TOKEN is missing. Set it in .env or environment variables.',
    };
  }

  if (token.trim().length === 0) {
    return {
      valid: false,
      reason: 'DISCORD_TOKEN is empty. Provide a valid Discord bot token.',
    };
  }

  if (/\s/.test(token)) {
    return {
      valid: false,
      reason: 'DISCORD_TOKEN must not contain leading, trailing, or internal whitespace.',
    };
  }

  const lower = token.toLowerCase();
  const hasPlaceholderSubstring = PLACEHOLDER_SUBSTRINGS.some((sub) =>
    lower.includes(sub),
  );
  const hasRepeatedXSegment = token
    .split('.')
    .some((seg) => /^x{4,}$/i.test(seg));
  if (
    PLACEHOLDER_TOKENS.has(lower) ||
    PLACEHOLDER_REGEX.test(token) ||
    hasPlaceholderSubstring ||
    hasRepeatedXSegment
  ) {
    return {
      valid: false,
      reason: 'DISCORD_TOKEN is still set to a placeholder value. Replace it with a real Discord bot token.',
    };
  }

  if (!DISCORD_TOKEN_REGEX.test(token)) {
    return {
      valid: false,
      reason: 'DISCORD_TOKEN is malformed. Expected a 3-segment Discord bot token (<id>.<timestamp>.<hmac>).',
    };
  }

  return { valid: true, token };
}

function normalizeOptionalString(val: string | undefined): string | undefined {
  if (val === undefined) return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function loadConfig(
  env: Record<string, string | undefined> = process.env,
): BotConfig {
  const tokenCheck = validateDiscordToken(env.DISCORD_TOKEN);
  if (!tokenCheck.valid) {
    throw new ConfigError(tokenCheck.reason, 'INVALID_DISCORD_TOKEN');
  }

  const clientId = normalizeOptionalString(env.DISCORD_CLIENT_ID);
  if (clientId !== undefined && /\s/.test(clientId)) {
    throw new ConfigError(
      'DISCORD_CLIENT_ID must not contain whitespace.',
      'INVALID_CLIENT_ID',
    );
  }

  const guildId = normalizeOptionalString(env.DISCORD_GUILD_ID);
  if (guildId !== undefined && /\s/.test(guildId)) {
    throw new ConfigError(
      'DISCORD_GUILD_ID must not contain whitespace.',
      'INVALID_GUILD_ID',
    );
  }

  let databasePath = './data/guildpulse.db';
  if (env.DATABASE_PATH !== undefined) {
    const trimmedDbPath = env.DATABASE_PATH.trim();
    if (trimmedDbPath.length === 0) {
      throw new ConfigError(
        'DATABASE_PATH cannot be empty or whitespace-only when specified.',
        'INVALID_DATABASE_PATH',
      );
    }
    databasePath = trimmedDbPath;
  }

  let defaultTimezone = 'UTC';
  if (env.DEFAULT_TIMEZONE !== undefined) {
    const trimmedTimezone = env.DEFAULT_TIMEZONE.trim();
    if (trimmedTimezone.length === 0) {
      throw new ConfigError(
        'DEFAULT_TIMEZONE cannot be empty or whitespace-only when specified.',
        'INVALID_TIMEZONE',
      );
    }
    defaultTimezone = trimmedTimezone;
  }
  if (!isValidTimeZone(defaultTimezone)) {
    throw new ConfigError(
      `Invalid DEFAULT_TIMEZONE "${defaultTimezone}". Expected a valid IANA timezone (e.g., "UTC", "America/New_York").`,
      'INVALID_TIMEZONE',
    );
  }

  const rawLogLevel = normalizeOptionalString(env.LOG_LEVEL)?.toLowerCase();
  const logLevel = (rawLogLevel ?? 'info') as LogLevel;
  if (!VALID_LOG_LEVELS.has(logLevel)) {
    throw new ConfigError(
      `Invalid LOG_LEVEL "${env.LOG_LEVEL}". Expected one of: debug, info, warn, error.`,
      'INVALID_LOG_LEVEL',
    );
  }

  return {
    discordToken: tokenCheck.token,
    ...(clientId !== undefined ? { clientId } : {}),
    ...(guildId !== undefined ? { guildId } : {}),
    databasePath,
    defaultTimezone,
    logLevel,
  };
}
