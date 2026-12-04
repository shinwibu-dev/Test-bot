import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBotApp } from '../../src/app.js';
import type { BotConfig } from '../../src/config/env.js';
import { runCli } from '../../src/index.js';
import { openDatabase } from '../../src/storage/database.js';
import { EXPECTED_TABLES } from '../../src/storage/migrations.js';
import { createMockClient } from '../helpers/discordMocks.js';

const VALID_SYNTHETIC_TOKEN =
  'MTIzNDU2Nzg5MDEyMzQ1Njc4.GhIjKl.MnOpQrStUvWxYz0123456789_-abcd';

function makeConfig(overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    discordToken: VALID_SYNTHETIC_TOKEN,
    databasePath: ':memory:',
    defaultTimezone: 'UTC',
    logLevel: 'error',
    ...overrides,
  };
}

describe('App Startup, Lifecycle & CLI Boundary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('initializes DB, migrations, and core commands without calling gatewayLogin before start()', async () => {
    const db = openDatabase(':memory:');
    const mockClient = createMockClient();
    const gatewayLogin = vi.fn(async () => undefined);

    const app = createBotApp(makeConfig(), {
      database: db,
      client: mockClient,
      gatewayLogin,
    });

    expect(app.isInitialized()).toBe(true);
    expect(gatewayLogin).not.toHaveBeenCalled();
    expect(app.getScheduler().isRunning()).toBe(false);

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(
      expect.arrayContaining([...EXPECTED_TABLES]),
    );

    const cmds = app.getContext().commandRegistry.list().map((c) => c.data.name);
    expect(cmds).toEqual(
      expect.arrayContaining(['help', 'botstatus', 'serverinfo', 'config']),
    );

    await app.start();
    expect(gatewayLogin).toHaveBeenCalledTimes(1);
    expect(gatewayLogin).toHaveBeenCalledWith(mockClient, VALID_SYNTHETIC_TOKEN);
    expect(app.getScheduler().isRunning()).toBe(true);

    await app.stop();
    expect(app.getScheduler().isRunning()).toBe(false);
    expect(mockClient.destroyed).toBe(true);
    expect(db.isClosed()).toBe(true);
    expect(app.isInitialized()).toBe(false);

    // Calling stop() again is idempotent
    await app.stop();
  });

  it('does not leave scheduler running when gatewayLogin rejects', async () => {
    const db = openDatabase(':memory:');
    const mockClient = createMockClient();
    const gatewayLogin = vi.fn(async () => {
      throw new Error('401 Unauthorized');
    });

    const app = createBotApp(makeConfig(), {
      database: db,
      client: mockClient,
      gatewayLogin,
    });

    await expect(app.start()).rejects.toThrow('401 Unauthorized');
    expect(app.getScheduler().isRunning()).toBe(false);
    await app.stop();
  });

  it('handles --check-config and --dry-run cleanly via runCli without leaking tokens', async () => {
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];

    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      stdoutChunks.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });

    const codeOk = await runCli(['--check-config'], {
      DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
      DATABASE_PATH: ':memory:',
    });
    expect(codeOk).toBe(0);
    expect(stderrChunks.join('')).toBe('');
    const parsed = JSON.parse(stdoutChunks.join('')) as {
      ok: boolean;
      mode: string;
      commands: number;
    };
    expect(parsed.ok).toBe(true);
    expect(parsed.mode).toBe('check-config');
    expect(parsed.commands).toBeGreaterThanOrEqual(4);
    expect(stdoutChunks.join('')).not.toContain(VALID_SYNTHETIC_TOKEN);

    stdoutChunks.length = 0;
    const codeDry = await runCli(['--dry-run'], {
      DISCORD_TOKEN: VALID_SYNTHETIC_TOKEN,
      DATABASE_PATH: ':memory:',
    });
    expect(codeDry).toBe(0);
    expect(JSON.parse(stdoutChunks.join('')).mode).toBe('dry-run');
  });

  it('exits 1 with redacted stderr on missing, placeholder, or malformed token', async () => {
    const stderrChunks: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrChunks.push(String(chunk));
      return true;
    });

    expect(await runCli(['--check-config'], {})).toBe(1);
    expect(stderrChunks.join('')).toContain('DISCORD_TOKEN');

    stderrChunks.length = 0;
    expect(
      await runCli(['--check-config'], { DISCORD_TOKEN: 'your_token_here' }),
    ).toBe(1);
    expect(stderrChunks.join('')).toContain('placeholder');

    stderrChunks.length = 0;
    const malformed = 'badtoken.123456.short';
    expect(
      await runCli(['--check-config'], { DISCORD_TOKEN: malformed }),
    ).toBe(1);
    expect(stderrChunks.join('')).not.toContain(malformed);
  });
});
