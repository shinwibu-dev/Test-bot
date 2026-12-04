import { describe, expect, it } from 'vitest';
import { loadConfig, validateDiscordToken } from '../../src/config/env.js';
import { ConfigError, ValidationError } from '../../src/config/errors.js';
import { createLogger, redactSecrets } from '../../src/utils/logger.js';
import {
  addRepeatInterval,
  formatDiscordTimestamp,
  formatDuration,
  getDateKeyInTimeZone,
  isValidTimeZone,
  parseDateTimeInput,
  parseDurationMs,
  wallClockToUtc,
} from '../../src/utils/time.js';

const VALID_SYNTHETIC_TOKEN =
  'MTIzNDU2Nzg5MDEyMzQ1Njc4.GhIjKl.MnOpQrStUvWxYz0123456789_-abcd';

describe('Config & Token Validation', () => {
  it('accepts a valid 3-segment Discord token', () => {
    const res = validateDiscordToken(VALID_SYNTHETIC_TOKEN);
    expect(res).toEqual({ valid: true, token: VALID_SYNTHETIC_TOKEN });
  });

  it('rejects missing, empty, and whitespace-containing tokens', () => {
    expect(validateDiscordToken(undefined).valid).toBe(false);
    expect(validateDiscordToken('').valid).toBe(false);
    expect(validateDiscordToken('   ').valid).toBe(false);
    expect(validateDiscordToken(` ${VALID_SYNTHETIC_TOKEN}`).valid).toBe(false);
    expect(validateDiscordToken(`${VALID_SYNTHETIC_TOKEN} `).valid).toBe(false);
    expect(validateDiscordToken('abc def.ghij.klmnopqrstuvwxyz1234').valid).toBe(
      false,
    );
  });

  it('rejects known placeholder token values including 3-segment placeholders', () => {
    for (const placeholder of [
      'your_token_here',
      'your-bot-token',
      'changeme',
      'replace_me',
      'example',
      '<token>',
      'xxx',
      'xxx.xxx.xxx',
      'xxxxxxxxxxxxxxxxxx.xxxx.xxxxxxxxxxxxxxxxxxxx',
      'EXAMPLE_TOKEN_12345678.abcd.efghijklmnopqrstuvwxyz',
      'my_placeholder_12345678.abcd.efghijklmnopqrstuvwxyz',
      'MTIzNDU2Nzg5MDEyMzQ1Njc4.xxxx.MnOpQrStUvWxYz0123456789_-abcd',
      'YOUR_BOT_TOKEN_1234567.abcd.efghijklmnopqrstuvwxyz',
    ]) {
      const res = validateDiscordToken(placeholder);
      expect(res.valid, `expected placeholder "${placeholder}" to be rejected`).toBe(false);
    }
  });

  it('rejects malformed tokens without 3 valid segments', () => {
    expect(validateDiscordToken('not_a_token').valid).toBe(false);
    expect(validateDiscordToken('segment1.segment2').valid).toBe(false);
    expect(validateDiscordToken('short.seg.toolongornot').valid).toBe(false);
    expect(
      validateDiscordToken('MTIzNDU2Nzg5MDEyMzQ1Njc4.GhIjKl.short').valid,
    ).toBe(false);
  });

  it('loads valid config with defaults and optional fields', () => {
    const cfg = loadConfig({
      DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
    });
    expect(cfg).toEqual({
      discordToken: VALID_SYNTHETIC_TOKEN,
      databasePath: './data/guildpulse.db',
      defaultTimezone: 'UTC',
      logLevel: 'info',
    });

    const full = loadConfig({
      DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
      DISCORD_CLIENT_ID: '123456789012345678',
      DISCORD_GUILD_ID: '987654321098765432',
      DATABASE_PATH: ':memory:',
      DEFAULT_TIMEZONE: 'America/New_York',
      LOG_LEVEL: 'DEBUG',
    });
    expect(full.clientId).toBe('123456789012345678');
    expect(full.guildId).toBe('987654321098765432');
    expect(full.databasePath).toBe(':memory:');
    expect(full.defaultTimezone).toBe('America/New_York');
    expect(full.logLevel).toBe('debug');
  });

  it('throws ConfigError without leaking raw token on invalid config', () => {
    const badMalformed = 'MTIzNDU2Nzg5MDEyMzQ1Njc4.bad.short';
    try {
      loadConfig({ DISCORD_TOKEN: badMalformed });
      expect.unreachable('Expected ConfigError');
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as ConfigError).message).not.toContain(badMalformed);
    }

    expect(() =>
      loadConfig({
        DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
        DEFAULT_TIMEZONE: 'Mars/Olympus_Mons',
      }),
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig({
        DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
        LOG_LEVEL: 'verbose',
      }),
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig({
        DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
        DATABASE_PATH: '',
      }),
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig({
        DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
        DATABASE_PATH: '   ',
      }),
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig({
        DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
        DEFAULT_TIMEZONE: '',
      }),
    ).toThrow(ConfigError);

    expect(() =>
      loadConfig({
        DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
        DEFAULT_TIMEZONE: '   ',
      }),
    ).toThrow(ConfigError);
  });
});

describe('Logger & Secret Redaction', () => {
  it('redacts explicit secrets and token-like strings', () => {
    const out = redactSecrets(
      `Failed login with ${VALID_SYNTHETIC_TOKEN} and extra secret-abc`,
      [VALID_SYNTHETIC_TOKEN, 'secret-abc'],
    );
    expect(out).not.toContain(VALID_SYNTHETIC_TOKEN);
    expect(out).not.toContain('secret-abc');
    expect(out).toContain('[REDACTED]');
  });

  it('logs structured JSON respecting log levels, circular refs, and secret keys', () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'warn',
      secrets: [VALID_SYNTHETIC_TOKEN],
      sink: (line) => lines.push(line),
    });

    logger.debug('hidden debug');
    logger.info('hidden info');
    expect(lines).toHaveLength(0);

    const circular: Record<string, unknown> = {
      token: VALID_SYNTHETIC_TOKEN,
      nested: `Bearer ${VALID_SYNTHETIC_TOKEN}`,
    };
    circular.self = circular;

    logger.error('Failure occurred', {
      err: new Error(`Auth failed: ${VALID_SYNTHETIC_TOKEN}`),
      payload: circular,
    });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed.level).toBe('error');
    expect(lines[0]).not.toContain(VALID_SYNTHETIC_TOKEN);
  });

  it('redacts hyphen-bounded 3-segment tokens and authorization/apiKey fields', () => {
    const hyphenToken = '-TIzNDU2Nzg5MDEyMzQ1Njc4.GhIjKl.MnOpQrStUvWxYz012345-';
    const redacted = redactSecrets(`Bad header ${hyphenToken} failed`);
    expect(redacted).toBe('Bad header [REDACTED_TOKEN] failed');
    expect(redacted).not.toContain('-');

    const lines: string[] = [];
    const logger = createLogger({
      level: 'info',
      sink: (line) => lines.push(line),
    });

    logger.info('auth check', {
      authorization: 'Bearer raw_bearer_secret_999',
      apiKey: 'raw_apikey_999',
      api_key: 'raw_snake_apikey_999',
    });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed.authorization).toBe('[REDACTED]');
    expect(parsed.apiKey).toBe('[REDACTED]');
    expect(parsed.api_key).toBe('[REDACTED]');
    expect(lines[0]).not.toContain('raw_bearer_secret_999');
    expect(lines[0]).not.toContain('raw_apikey_999');
    expect(lines[0]).not.toContain('raw_snake_apikey_999');
  });
});

describe('Time & Timezone Utilities', () => {
  it('parses and formats durations accurately', () => {
    expect(parseDurationMs('10m')).toBe(600_000);
    expect(parseDurationMs('2h30m')).toBe(9_000_000);
    expect(parseDurationMs('1d 12h 30s')).toBe(129_630_000);
    expect(parseDurationMs('500ms')).toBe(500);

    expect(() => parseDurationMs('')).toThrow(ValidationError);
    expect(() => parseDurationMs('0m')).toThrow(ValidationError);
    expect(() => parseDurationMs('tomorrow')).toThrow(ValidationError);

    expect(formatDuration(9_030_000)).toBe('2h 30m 30s');
    expect(formatDuration(0)).toBe('0s');
  });

  it('validates IANA timezones and computes timezone-specific date keys', () => {
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('Invalid/Zone')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);

    // 2026-01-15T03:00:00Z is still 2026-01-14 in New York (UTC-5), already 2026-01-15 in Tokyo (UTC+9)
    const instant = new Date('2026-01-15T03:00:00Z');
    expect(getDateKeyInTimeZone(instant, 'America/New_York')).toBe('2026-01-14');
    expect(getDateKeyInTimeZone(instant, 'Asia/Tokyo')).toBe('2026-01-15');
  });

  it('parses relative, wall-clock, and ISO date inputs', () => {
    const now = new Date('2026-06-01T14:00:00Z');
    expect(parseDateTimeInput('in 15m', 'UTC', now).toISOString()).toBe(
      '2026-06-01T14:15:00.000Z',
    );
    expect(parseDateTimeInput('tomorrow 09:00', 'UTC', now).toISOString()).toBe(
      '2026-06-02T09:00:00.000Z',
    );
    // America/New_York in June is EDT (UTC-4), so 09:00 NY == 13:00 UTC
    expect(
      parseDateTimeInput('tomorrow 09:00', 'America/New_York', now).toISOString(),
    ).toBe('2026-06-02T13:00:00.000Z');
    expect(
      parseDateTimeInput('2026-12-01 18:30', 'UTC', now).toISOString(),
    ).toBe('2026-12-01T18:30:00.000Z');
    expect(
      parseDateTimeInput('2026-12-01T18:30:00Z', 'UTC', now).toISOString(),
    ).toBe('2026-12-01T18:30:00.000Z');

    expect(() =>
      parseDateTimeInput('2026-02-30 12:00', 'UTC', now),
    ).toThrow(ValidationError);

    // English duration words and bare "tomorrow"
    expect(parseDurationMs('2 hours')).toBe(7_200_000);
    expect(parseDurationMs('1 hour 30 minutes')).toBe(5_400_000);
    expect(() => parseDurationMs('10months')).toThrow(ValidationError);
    expect(() => parseDurationMs('10m 5x')).toThrow(ValidationError);

    expect(parseDateTimeInput('in 2 hours', 'UTC', now).toISOString()).toBe(
      '2026-06-01T16:00:00.000Z',
    );
    expect(parseDateTimeInput('in 30 minutes', 'UTC', now).toISOString()).toBe(
      '2026-06-01T14:30:00.000Z',
    );
    expect(parseDateTimeInput('in 1 day', 'UTC', now).toISOString()).toBe(
      '2026-06-02T14:00:00.000Z',
    );
    expect(parseDateTimeInput('in 2 weeks', 'UTC', now).toISOString()).toBe(
      '2026-06-15T14:00:00.000Z',
    );
    expect(parseDateTimeInput('in 45 seconds', 'UTC', now).toISOString()).toBe(
      '2026-06-01T14:00:45.000Z',
    );
    expect(
      parseDateTimeInput('in 1 hour 30 minutes', 'UTC', now).toISOString(),
    ).toBe('2026-06-01T15:30:00.000Z');
    expect(
      parseDateTimeInput('tomorrow', 'America/New_York', now).toISOString(),
    ).toBe('2026-06-02T13:00:00.000Z');

    // requireFuture enforcement (3-arg options and 4-arg now + options)
    expect(() =>
      parseDateTimeInput('2020-01-01T00:00:00Z', 'UTC', now, {
        requireFuture: true,
      }),
    ).toThrow(ValidationError);
    expect(() =>
      parseDateTimeInput('today 08:00', 'UTC', {
        now,
        requireFuture: true,
      }),
    ).toThrow(ValidationError);
    expect(() =>
      parseDateTimeInput('2026-06-01T14:00:00Z', 'UTC', now, {
        requireFuture: true,
      }),
    ).toThrow(ValidationError);
    expect(
      parseDateTimeInput('2026-06-01T14:05:00Z', 'UTC', {
        now,
        requireFuture: true,
      }).toISOString(),
    ).toBe('2026-06-01T14:05:00.000Z');

    // Nonexistent DST spring-forward wall-clock time throws ValidationError
    expect(() =>
      wallClockToUtc(2026, 3, 8, 2, 30, 0, 'America/New_York'),
    ).toThrow(ValidationError);
    expect(() =>
      parseDateTimeInput('2026-03-08 02:30', 'America/New_York', now),
    ).toThrow(ValidationError);
  });

  it('advances repeat intervals and formats Discord timestamps', () => {
    const jan31 = new Date('2026-01-31T10:00:00Z');
    expect(addRepeatInterval(jan31, 'daily', 'UTC').toISOString()).toBe(
      '2026-02-01T10:00:00.000Z',
    );
    expect(addRepeatInterval(jan31, 'weekly', 'UTC').toISOString()).toBe(
      '2026-02-07T10:00:00.000Z',
    );
    expect(addRepeatInterval(jan31, 'monthly', 'UTC').toISOString()).toBe(
      '2026-02-28T10:00:00.000Z',
    );

    expect(formatDiscordTimestamp(new Date(1_700_000_000_000), 'R')).toBe(
      '<t:1700000000:R>',
    );
  });
});
