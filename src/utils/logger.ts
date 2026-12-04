import type { LogLevel } from '../config/env.js';

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

export interface LoggerOptions {
  level?: LogLevel;
  secrets?: readonly (string | undefined)[];
  bindings?: Record<string, unknown>;
  sink?: (line: string, level: LogLevel) => void;
}

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const DISCORD_TOKEN_LIKE_PATTERN =
  /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{18,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g;

export function redactSecrets(
  input: string,
  secrets: readonly (string | undefined)[] = [],
): string {
  let result = input;
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      result = result.split(secret).join('[REDACTED]');
    }
  }
  result = result.replace(DISCORD_TOKEN_LIKE_PATTERN, '[REDACTED_TOKEN]');
  return result;
}

function sanitizeValue(
  value: unknown,
  secrets: readonly (string | undefined)[],
  seen: WeakSet<object>,
): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value, secrets);
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    const out: Record<string, unknown> = {
      name: value.name,
      message: redactSecrets(value.message, secrets),
    };
    if ('code' in value && typeof (value as { code?: unknown }).code === 'string') {
      out.code = (value as { code: string }).code;
    }
    if (value.stack) {
      out.stack = redactSecrets(value.stack, secrets);
    }
    return out;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    return value.map((item) => sanitizeValue(item, secrets, seen));
  }
  if (typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const lowerKey = k.toLowerCase();
      if (
        lowerKey.includes('token') ||
        lowerKey.includes('secret') ||
        lowerKey.includes('password') ||
        lowerKey.includes('authorization') ||
        lowerKey.includes('apikey') ||
        lowerKey.includes('api_key') ||
        lowerKey.includes('api-key')
      ) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeValue(v, secrets, seen);
      }
    }
    return out;
  }
  return redactSecrets(String(value), secrets);
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const level: LogLevel = options.level ?? 'info';
  const secrets = (options.secrets ?? []).filter(
    (s): s is string => typeof s === 'string' && s.length > 0,
  );
  const bindings = options.bindings ?? {};
  const minPriority = LEVEL_PRIORITY[level];

  const defaultSink = (line: string, msgLevel: LogLevel): void => {
    if (msgLevel === 'error' || msgLevel === 'warn') {
      process.stderr.write(`${line}\n`);
    } else {
      process.stdout.write(`${line}\n`);
    }
  };

  const sink = options.sink ?? defaultSink;

  const log = (
    msgLevel: LogLevel,
    message: string,
    meta?: Record<string, unknown>,
  ): void => {
    if (LEVEL_PRIORITY[msgLevel] < minPriority) {
      return;
    }
    const seen = new WeakSet<object>();
    const payload: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level: msgLevel,
      msg: redactSecrets(message, secrets),
      ...(Object.keys(bindings).length > 0
        ? (sanitizeValue(bindings, secrets, seen) as Record<string, unknown>)
        : {}),
      ...(meta !== undefined
        ? (sanitizeValue(meta, secrets, seen) as Record<string, unknown>)
        : {}),
    };
    const serialized = redactSecrets(JSON.stringify(payload), secrets);
    sink(serialized, msgLevel);
  };

  return {
    debug(message, meta) {
      log('debug', message, meta);
    },
    info(message, meta) {
      log('info', message, meta);
    },
    warn(message, meta) {
      log('warn', message, meta);
    },
    error(message, meta) {
      log('error', message, meta);
    },
    child(childBindings) {
      return createLogger({
        level,
        secrets,
        bindings: { ...bindings, ...childBindings },
        sink,
      });
    },
  };
}
