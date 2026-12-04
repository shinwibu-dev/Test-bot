import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PROJECT_ROOT,
  VALID_TEST_TOKEN,
  createE2EHarness,
  expectChannelMessage,
  expectEmbed,
  expectEphemeral,
  expectReplyText,
  expectSecretRedacted,
  loadConfig,
  runCli,
  validateDiscordToken,
  type E2EHarness,
  type E2EHarnessOptions,
} from './harness/index.js';

const DIST_INDEX_PATH = path.join(PROJECT_ROOT, 'dist', 'index.js');

type HarnessModule = NonNullable<E2EHarnessOptions['modules']>[number];

const activeHarnesses: E2EHarness[] = [];
const tempDirs: string[] = [];

async function makeHarness(options: E2EHarnessOptions = {}): Promise<E2EHarness> {
  const harness = await createE2EHarness(options);
  activeHarnesses.push(harness);
  return harness;
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const h = activeHarnesses.pop()!;
    await h.cleanup();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Tier 1 Core — F1: Config & Token Boundary', () => {
  it(
    'CLI --check-config with valid token exits 0 without connecting to Discord gateway',
    async () => {
      const res = await runCli(['--check-config'], {
        env: { DISCORD_TOKEN: VALID_TEST_TOKEN },
        timeoutMs: 150_000,
      });

      expect(res.timedOut).toBe(false);
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toBe('');
      expectSecretRedacted(res.stdout + res.stderr, VALID_TEST_TOKEN);

      const summary = JSON.parse(res.stdout.trim()) as {
        ok: boolean;
        mode: string;
        databasePath: string;
        defaultTimezone: string;
        logLevel: string;
        commands: number;
      };
      expect(summary.ok).toBe(true);
      expect(summary.mode).toBe('check-config');
      expect(summary.databasePath).toBe('./data/guildpulse.db');
      expect(summary.defaultTimezone).toBe('UTC');
      expect(summary.logLevel).toBe('info');
      expect(summary.commands).toBeGreaterThanOrEqual(4);
    },
    180_000,
  );

  it(
    'CLI --dry-run with valid token and .env in isolated temp cwd exits 0',
    async () => {
      const cwd = makeTempDir('gp-tier1-dryrun-');
      const res = await runCli(['--dry-run'], {
        cwd,
        dotEnvContent: [
          `DISCORD_TOKEN=${VALID_TEST_TOKEN}`,
          'DATABASE_PATH=:memory:',
          'DEFAULT_TIMEZONE=America/New_York',
          'LOG_LEVEL=debug',
        ].join('\n'),
        timeoutMs: 150_000,
      });

      expect(res.timedOut).toBe(false);
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toBe('');
      expectSecretRedacted(res.stdout + res.stderr, VALID_TEST_TOKEN);

      const summary = JSON.parse(res.stdout.trim()) as {
        ok: boolean;
        mode: string;
        databasePath: string;
        defaultTimezone: string;
        logLevel: string;
        commands: number;
      };
      expect(summary.ok).toBe(true);
      expect(summary.mode).toBe('dry-run');
      expect(summary.databasePath).toBe(':memory:');
      expect(summary.defaultTimezone).toBe('America/New_York');
      expect(summary.logLevel).toBe('debug');
      expect(summary.commands).toBeGreaterThanOrEqual(4);
    },
    180_000,
  );

  it.skipIf(!fs.existsSync(DIST_INDEX_PATH))(
    'built dist/index.js --check-config (mode: "dist") exits 0 without connecting to Discord gateway',
    async () => {
      const res = await runCli(['--check-config'], {
        env: { DISCORD_TOKEN: VALID_TEST_TOKEN },
        mode: 'dist',
        timeoutMs: 150_000,
      });

      expect(res.timedOut).toBe(false);
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toBe('');
      expectSecretRedacted(res.stdout + res.stderr, VALID_TEST_TOKEN);

      const summary = JSON.parse(res.stdout.trim()) as {
        ok: boolean;
        mode: string;
        databasePath: string;
        defaultTimezone: string;
        logLevel: string;
        commands: number;
      };
      expect(summary.ok).toBe(true);
      expect(summary.mode).toBe('check-config');
      expect(summary.commands).toBeGreaterThanOrEqual(4);
    },
    180_000,
  );

  it('loadConfig() returns expected defaults and respects explicit overrides', () => {
    const defaults = loadConfig({ DISCORD_TOKEN: VALID_TEST_TOKEN });
    expect(defaults).toEqual({
      discordToken: VALID_TEST_TOKEN,
      databasePath: './data/guildpulse.db',
      defaultTimezone: 'UTC',
      logLevel: 'info',
    });
    expect(defaults.clientId).toBeUndefined();
    expect(defaults.guildId).toBeUndefined();

    const overridden = loadConfig({
      DISCORD_TOKEN: VALID_TEST_TOKEN,
      DISCORD_CLIENT_ID: ' 123456789012345678 ',
      DISCORD_GUILD_ID: ' 987654321098765432 ',
      DATABASE_PATH: '/custom/path/guildpulse.sqlite',
      DEFAULT_TIMEZONE: 'Europe/London',
      LOG_LEVEL: 'DEBUG',
    });
    expect(overridden).toEqual({
      discordToken: VALID_TEST_TOKEN,
      clientId: '123456789012345678',
      guildId: '987654321098765432',
      databasePath: '/custom/path/guildpulse.sqlite',
      defaultTimezone: 'Europe/London',
      logLevel: 'debug',
    });
  });

  it('createE2EHarness() / app.start() initializes, records gatewayLogins only on start(), and stop() cleans up', async () => {
    const harness = await makeHarness();

    expect(harness.app.isInitialized()).toBe(true);
    expect(harness.gatewayLogins).toEqual([VALID_TEST_TOKEN]);
    expect(harness.world.client.isReady()).toBe(true);
    expect(harness.app.getScheduler().isRunning()).toBe(true);
    expect(harness.app.getDatabase().isClosed()).toBe(false);

    await harness.app.stop();
    expect(harness.world.client.isReady()).toBe(false);
    expect(harness.app.getScheduler().isRunning()).toBe(false);
    expect(harness.app.getDatabase().isClosed()).toBe(true);
    expect(harness.app.isInitialized()).toBe(false);
    expect(harness.gatewayLogins).toHaveLength(1);

    await harness.restart();
    expect(harness.app.isInitialized()).toBe(true);
    expect(harness.world.client.isReady()).toBe(true);
    expect(harness.gatewayLogins).toEqual([VALID_TEST_TOKEN, VALID_TEST_TOKEN]);
  });

  it('validateDiscordToken() accepts valid 3-segment Discord bot tokens', () => {
    const validTokens = [
      VALID_TEST_TOKEN,
      'ABCDEFGHIJKLMNOPQR.abcd.0123456789abcdefghij',
      'MTIz_456-789012345678.G-ab_1.abcdefghijklmnopqrstuvwxyz_0123456789-ABC',
    ];

    for (const token of validTokens) {
      const check = validateDiscordToken(token);
      expect(check).toEqual({ valid: true, token });
    }
  });
});

describe('Tier 1 Core — F2: SQLite Persistence & Migrations', () => {
  it(':memory: SQLite DB initializes cleanly and supports immediate slash commands (/config view)', async () => {
    const harness = await makeHarness();

    expect(harness.dbPath).toBe(':memory:');
    expect(harness.app.isInitialized()).toBe(true);
    expect(harness.app.getDatabase().isClosed()).toBe(false);

    const view = await harness.slash('config view', {}, harness.admin);
    expectEphemeral(view, true);
    expectEmbed(view, {
      title: 'Server Configuration',
      field: /Timezone[\s\S]*UTC/i,
    });
    expectEmbed(view, {
      title: 'Server Configuration',
      field: /Log Channel[\s\S]*Not set/i,
    });
  });

  it('file-backed SQLite (useTempFileDb: true) creates DB file on disk and persists /config timezone & log_channel', async () => {
    const harness = await makeHarness({ useTempFileDb: true });

    expect(harness.dbPath).not.toBe(':memory:');
    expect(fs.existsSync(harness.dbPath)).toBe(true);
    expect(fs.statSync(harness.dbPath).size).toBeGreaterThan(0);

    const tzRes = await harness.slash(
      'config timezone',
      { tz: 'America/Chicago' },
      harness.admin,
    );
    expectEphemeral(tzRes, true);
    expectEmbed(tzRes, {
      title: 'Timezone Updated',
      description: /America\/Chicago/,
    });

    const logRes = await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );
    expectEphemeral(logRes, true);
    expectEmbed(logRes, {
      title: 'Log Channel Updated',
      description: new RegExp(`<#${harness.channels.logs.id}>`),
    });

    const view = await harness.slash('config view', {}, harness.admin);
    expectEmbed(view, {
      title: 'Server Configuration',
      field: /America\/Chicago/,
    });
    expectEmbed(view, {
      title: 'Server Configuration',
      field: new RegExp(`<#${harness.channels.logs.id}>`),
    });
  });

  it('idempotent restart on same SQLite file preserves timezone, disabled modules, and log channel', async () => {
    const harness = await makeHarness({ useTempFileDb: true });

    await harness.slash('config timezone', { tz: 'Europe/Berlin' }, harness.admin);
    await harness.slash(
      'config module',
      { name: 'leveling', enabled: false },
      harness.admin,
    );
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );

    await harness.restart();

    const view = await harness.slash('config view', {}, harness.admin);
    expectEphemeral(view, true);
    expectEmbed(view, {
      title: 'Server Configuration',
      field: /Europe\/Berlin/,
    });
    expectEmbed(view, {
      title: 'Server Configuration',
      field: new RegExp(`<#${harness.channels.logs.id}>`),
    });
    expectReplyText(view, /⚪\s*`leveling`/);
    expectReplyText(view, /🟢\s*`core`/);

    const info = await harness.slash('serverinfo', {}, harness.member1);
    expectEmbed(info, {
      title: /Server Info:/,
      field: /Europe\/Berlin/,
    });
    const infoEmbed = info.latestReply?.embeds[0];
    const enabledField = infoEmbed?.fields?.find((f) => f.name === 'Enabled Modules');
    expect(enabledField?.value).toContain('`core`');
    expect(enabledField?.value).not.toContain('`leveling`');
  });

  it('multi-guild isolation stores independent timezone, module, and log configs across restart', async () => {
    const harness = await makeHarness({ useTempFileDb: true });
    const guildB = harness.createGuild('Guild B', 'guild-2');

    await harness.slash(
      'config timezone',
      { tz: 'America/New_York' },
      harness.admin,
      harness.channels.general,
    );
    await harness.slash(
      'config module',
      { name: 'polls', enabled: false },
      harness.admin,
      harness.channels.general,
    );
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
      harness.channels.general,
    );

    await harness.slash(
      'config timezone',
      { tz: 'Asia/Tokyo' },
      guildB.admin,
      guildB.channels.general,
    );
    await harness.slash(
      'config module',
      { name: 'starboard', enabled: false },
      guildB.admin,
      guildB.channels.general,
    );
    await harness.slash(
      'config log_channel',
      { channel: guildB.channels.logs },
      guildB.admin,
      guildB.channels.general,
    );

    await harness.restart();

    const viewA = await harness.slash(
      'config view',
      {},
      harness.admin,
      harness.channels.general,
    );
    expectEmbed(viewA, { field: /America\/New_York/ });
    expectEmbed(viewA, { field: new RegExp(`<#${harness.channels.logs.id}>`) });
    expectReplyText(viewA, /⚪\s*`polls`/);
    expectReplyText(viewA, /🟢\s*`starboard`/);

    const viewB = await harness.slash(
      'config view',
      {},
      guildB.admin,
      guildB.channels.general,
    );
    expectEmbed(viewB, { field: /Asia\/Tokyo/ });
    expectEmbed(viewB, { field: new RegExp(`<#${guildB.channels.logs.id}>`) });
    expectReplyText(viewB, /⚪\s*`starboard`/);
    expectReplyText(viewB, /🟢\s*`polls`/);
  });

  it(
    're-running CLI --check-config and reopening harness against an existing populated SQLite file succeeds cleanly',
    async () => {
      const dbDir = makeTempDir('gp-tier1-reopen-');
      const dbPath = path.join(dbDir, 'populated.sqlite');

      const h1 = await makeHarness({ dbPath });
      await h1.slash('config timezone', { tz: 'Pacific/Auckland' }, h1.admin);
      await h1.slash('config module', { name: 'notes', enabled: false }, h1.admin);
      await h1.cleanup();

      const cliRes = await runCli(['--check-config'], {
        env: {
          DISCORD_TOKEN: VALID_TEST_TOKEN,
          DATABASE_PATH: dbPath,
        },
        timeoutMs: 150_000,
      });
      expect(cliRes.timedOut).toBe(false);
      expect(cliRes.exitCode).toBe(0);
      const parsed = JSON.parse(cliRes.stdout.trim()) as {
        ok: boolean;
        databasePath: string;
      };
      expect(parsed.ok).toBe(true);
      expect(parsed.databasePath).toBe(dbPath);

      const h2 = await makeHarness({ dbPath });
      const view = await h2.slash('config view', {}, h2.admin);
      expectEmbed(view, { field: /Pacific\/Auckland/ });
      expectReplyText(view, /⚪\s*`notes`/);
    },
    180_000,
  );
});

describe('Tier 1 Core — F3: Guards, Error Boundary & Core Diagnostics', () => {
  it('/help returns ephemeral guide embed and /help with module="leveling" returns leveling-focused help', async () => {
    const baseHarness = await makeHarness();
    const generalHelp = await baseHarness.slash('help', {}, baseHarness.member1);
    expectEphemeral(generalHelp, true);
    expectEmbed(generalHelp, {
      title: 'GuildPulse Help',
      description: /core/i,
    });

    const coreHelp = await baseHarness.slash(
      'help',
      { module: 'core' },
      baseHarness.member1,
    );
    expectEphemeral(coreHelp, true);
    expectEmbed(coreHelp, {
      title: 'Help: Core (core)',
      description: /\/help[\s\S]*\/botstatus[\s\S]*\/serverinfo[\s\S]*\/config/i,
    });

    const hasLeveling = baseHarness.app
      .getContext()
      .modules.some((m) => m.id === 'leveling');

    let levelingHarness = baseHarness;
    if (!hasLeveling) {
      const stubLevelingModule: HarnessModule = {
        id: 'leveling',
        name: 'Leveling',
        description: 'XP, ranks, leaderboards, and daily streaks.',
        commands: [],
      };
      levelingHarness = await makeHarness({ modules: [stubLevelingModule] });
    }

    const levelingHelp = await levelingHarness.slash(
      'help',
      { module: 'leveling' },
      levelingHarness.member1,
    );
    expectEphemeral(levelingHelp, true);
    expectEmbed(levelingHelp, {
      title: /Help:.*Leveling.*\(leveling\)/i,
      description: /\*\*Status:\*\*\s*Enabled/i,
    });
  });

  it('/botstatus returns status embed with bot health, DB, uptime, and runtime diagnostics', async () => {
    const harness = await makeHarness();
    const res = await harness.slash('botstatus', {}, harness.member1);

    expectEphemeral(res, true);
    const embed = expectEmbed(res, {
      title: 'GuildPulse Bot Status',
      field: /Database[\s\S]*Healthy \(SQLite\)/i,
    });

    const fieldMap = new Map((embed.fields ?? []).map((f) => [f.name, f.value]));
    expect(fieldMap.get('Uptime')).toBeTruthy();
    expect(fieldMap.get('Node.js')).toBe(process.version);
    expect(fieldMap.get('Guilds Cached')).toBe('1');
    expect(Number(fieldMap.get('Commands Registered'))).toBeGreaterThanOrEqual(4);
    expect(fieldMap.get('Scheduler')).toMatch(/Running|Stopped/);
  });

  it('/serverinfo in guild returns member, role, channel counts and active guild config summary', async () => {
    const harness = await makeHarness();
    await harness.slash(
      'config timezone',
      { tz: 'America/Los_Angeles' },
      harness.admin,
    );
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );

    const res = await harness.slash('serverinfo', {}, harness.member1);
    expectEphemeral(res, false);
    const embed = expectEmbed(res, {
      title: `Server Info: ${harness.guild.name}`,
    });

    const fieldMap = new Map((embed.fields ?? []).map((f) => [f.name, f.value]));
    expect(fieldMap.get('Server ID')).toBe(harness.guild.id);
    expect(fieldMap.get('Owner')).toBe(`<@${harness.owner.id}>`);
    expect(fieldMap.get('Members')).toBe(String(harness.guild.memberCount));
    expect(fieldMap.get('Roles')).toBe(String(harness.guild.roles.cache.size));
    expect(fieldMap.get('Channels')).toBe(String(harness.guild.channels.cache.size));
    expect(fieldMap.get('Timezone')).toBe('America/Los_Angeles');
    expect(fieldMap.get('Log Channel')).toBe(`<#${harness.channels.logs.id}>`);
    expect(fieldMap.get('Enabled Modules')).toContain('`core`');
  });

  it('/config view by admin displays active module toggles, timezone, and log channel', async () => {
    const harness = await makeHarness();
    await harness.slash(
      'config timezone',
      { tz: 'Europe/Madrid' },
      harness.admin,
    );
    await harness.slash(
      'config module',
      { name: 'reminders', enabled: false },
      harness.admin,
    );
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );

    const res = await harness.slash('config view', {}, harness.admin);
    expectEphemeral(res, true);
    const embed = expectEmbed(res, { title: 'Server Configuration' });
    const fieldMap = new Map((embed.fields ?? []).map((f) => [f.name, f.value]));

    expect(fieldMap.get('Timezone')).toBe('Europe/Madrid');
    expect(fieldMap.get('Log Channel')).toBe(`<#${harness.channels.logs.id}>`);
    const modulesField = fieldMap.get('Modules') ?? '';
    expect(modulesField).toContain('🟢 `core`');
    expect(modulesField).toContain('⚪ `reminders`');
    expect(modulesField).toContain('🟢 `moderation`');
  });

  it('/config module toggles a non-core module, /config timezone updates IANA TZ, and /config log_channel sets & clears log channel', async () => {
    const harness = await makeHarness();

    const disableRes = await harness.slash(
      'config module',
      { name: 'polls', enabled: false },
      harness.admin,
    );
    expectEphemeral(disableRes, true);
    expectEmbed(disableRes, {
      title: 'Module Updated',
      description: /polls[\s\S]*disabled/i,
    });

    const enableRes = await harness.slash(
      'config module',
      { name: 'polls', enabled: true },
      harness.admin,
    );
    expectEphemeral(enableRes, true);
    expectEmbed(enableRes, {
      title: 'Module Updated',
      description: /polls[\s\S]*enabled/i,
    });

    const tzRes = await harness.slash(
      'config timezone',
      { tz: 'Australia/Sydney' },
      harness.admin,
    );
    expectEphemeral(tzRes, true);
    expectEmbed(tzRes, {
      title: 'Timezone Updated',
      description: /Australia\/Sydney/,
    });

    const setLogRes = await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );
    expectEphemeral(setLogRes, true);
    expectEmbed(setLogRes, {
      title: 'Log Channel Updated',
      description: new RegExp(`<#${harness.channels.logs.id}>`),
    });

    const viewAfterSet = await harness.slash('config view', {}, harness.admin);
    expectEmbed(viewAfterSet, { field: new RegExp(`<#${harness.channels.logs.id}>`) });

    const clearLogRes = await harness.slash('config log_channel', {}, harness.admin);
    expectEphemeral(clearLogRes, true);
    expectEmbed(clearLogRes, {
      title: 'Log Channel Updated',
      description: /cleared/i,
    });

    const viewAfterClear = await harness.slash('config view', {}, harness.admin);
    expectEmbed(viewAfterClear, { field: /Log Channel[\s\S]*Not set/i });
    expectEmbed(viewAfterClear, { field: /Australia\/Sydney/ });
    expectReplyText(viewAfterClear, /🟢\s*`polls`/);
  });

  it('messageCreate event dispatches cleanly without errors when core is active', async () => {
    const harness = await makeHarness();
    const sent = await harness.sendMessage(
      harness.channels.general,
      harness.member1,
      'Hello GuildPulse!',
    );
    expect(sent.content).toBe('Hello GuildPulse!');
    expectChannelMessage(harness.channels.general, 'Hello GuildPulse!');
  });
});
