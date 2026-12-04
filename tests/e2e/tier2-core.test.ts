import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ValidationError } from '../../src/config/errors.js';
import {
  VALID_TEST_TOKEN,
  createE2EHarness,
  expectEmbed,
  expectEphemeral,
  expectErrorReply,
  expectReplyText,
  expectSecretRedacted,
  loadConfig,
  runCli,
  validateDiscordToken,
  type E2EHarness,
  type E2EHarnessOptions,
} from './harness/index.js';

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

describe('Tier 2 Core — F1: Config & Token Boundary Error Cases', () => {
  it(
    'CLI --check-config with missing DISCORD_TOKEN exits 1 with clear stderr diagnostic and no unhandled crash',
    async () => {
      const res = await runCli(['--check-config'], { timeoutMs: 150_000 });
      expect(res.timedOut).toBe(false);
      expect(res.exitCode).toBe(1);
      expect(res.stdout).toBe('');
      expect(res.stderr).toMatch(/Configuration error:.*DISCORD_TOKEN is missing/i);
      expect(res.stderr).not.toMatch(/UnhandledPromiseRejection|^\s+at\s+/m);
    },
    180_000,
  );

  it(
    'CLI default startup with missing DISCORD_TOKEN exits 1 with clear stderr diagnostic and no unhandled crash',
    async () => {
      const res = await runCli([], { timeoutMs: 150_000 });
      expect(res.timedOut).toBe(false);
      expect(res.exitCode).toBe(1);
      expect(res.stdout).toBe('');
      expect(res.stderr).toMatch(/Configuration error:.*DISCORD_TOKEN is missing/i);
      expect(res.stderr).not.toMatch(/UnhandledPromiseRejection|^\s+at\s+/m);
    },
    180_000,
  );

  it.each(['your_token_here', 'CHANGEME', 'example'])(
    'CLI --check-config with placeholder token "%s" exits 1',
    async (token) => {
      const res = await runCli(['--check-config'], {
        env: { DISCORD_TOKEN: token },
        timeoutMs: 150_000,
      });
      expect(res.timedOut).toBe(false);
      expect(res.exitCode).toBe(1);
      expect(res.stdout).toBe('');
      expect(res.stderr).toMatch(/placeholder/i);
    },
    180_000,
  );

  it(
    'CLI --check-config with malformed token exits 1 and redacts secret from stdout/stderr',
    async () => {
      const malformedSecret = 'MalformedSecretSegmentOne123456.BadTwo';
      const malformedRes = await runCli(['--check-config'], {
        env: { DISCORD_TOKEN: malformedSecret },
        timeoutMs: 150_000,
      });

      expect(malformedRes.timedOut).toBe(false);
      expect(malformedRes.exitCode).toBe(1);
      expect(malformedRes.stderr).toMatch(/Configuration error:.*malformed/i);
      expectSecretRedacted(
        malformedRes.stdout + malformedRes.stderr,
        malformedSecret,
      );
    },
    180_000,
  );

  it(
    'CLI --dry-run with whitespace token in .env exits 1 and redacts secret from stdout/stderr',
    async () => {
      const whitespaceSecret = `${VALID_TEST_TOKEN} extraSecretSuffix99`;
      const whitespaceRes = await runCli(['--dry-run'], {
        dotEnvContent: `DISCORD_TOKEN="${whitespaceSecret}"\n`,
        timeoutMs: 150_000,
      });

      expect(whitespaceRes.timedOut).toBe(false);
      expect(whitespaceRes.exitCode).toBe(1);
      expect(whitespaceRes.stderr).toMatch(/Configuration error:.*whitespace/i);
      expectSecretRedacted(
        whitespaceRes.stdout + whitespaceRes.stderr,
        whitespaceSecret,
      );
    },
    180_000,
  );

  it('loadConfig() rejects invalid DEFAULT_TIMEZONE ("Mars/Olympus") and invalid LOG_LEVEL with ConfigError', () => {
    let caughtTz: unknown;
    try {
      loadConfig({
        DISCORD_TOKEN: VALID_TEST_TOKEN,
        DEFAULT_TIMEZONE: 'Mars/Olympus',
      });
    } catch (err) {
      caughtTz = err;
    }

    expect(caughtTz).toBeInstanceOf(Error);
    expect((caughtTz as Error).name).toBe('ConfigError');
    expect((caughtTz as { code?: string }).code).toBe('INVALID_TIMEZONE');
    expect((caughtTz as Error).message).toMatch(/Mars\/Olympus/);

    let caughtLevel: unknown;
    try {
      loadConfig({
        DISCORD_TOKEN: VALID_TEST_TOKEN,
        LOG_LEVEL: 'verbose',
      });
    } catch (err) {
      caughtLevel = err;
    }
    expect(caughtLevel).toBeInstanceOf(Error);
    expect((caughtLevel as Error).name).toBe('ConfigError');
    expect((caughtLevel as { code?: string }).code).toBe('INVALID_LOG_LEVEL');
  });

  it('validateDiscordToken() rejects undefined, empty, whitespace, 2-part, and too-short segment tokens', () => {
    const invalidInputs: Array<[string | undefined, RegExp]> = [
      [undefined, /missing/i],
      ['', /empty/i],
      ['   \t\n ', /empty/i],
      [` ${VALID_TEST_TOKEN}`, /whitespace/i],
      [`${VALID_TEST_TOKEN} `, /whitespace/i],
      ['MTIzNDU2Nzg5MDEyMzQ1Njc4.G12345.abc defghijklmnopqrstuvwxyz', /whitespace/i],
      ['MTIzNDU2Nzg5MDEyMzQ1Njc4.G12345', /malformed/i],
      ['shortId123.G12345.abcdefghijklmnopqrstuvwxyz012345', /malformed/i],
      ['MTIzNDU2Nzg5MDEyMzQ1Njc4.ab.abcdefghijklmnopqrstuvwxyz012345', /malformed/i],
      ['MTIzNDU2Nzg5MDEyMzQ1Njc4.G12345.tooShortHmac', /malformed/i],
      ['replace_me', /placeholder/i],
      ['<token>', /placeholder/i],
    ];

    for (const [candidate, reasonMatcher] of invalidInputs) {
      const result = validateDiscordToken(candidate);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.reason).toMatch(reasonMatcher);
      }
    }
  });
});

describe('Tier 2 Core — F2: SQLite Persistence Boundary & Error Cases', () => {
  it(
    'invalid/unwritable DATABASE_PATH inside a regular file path fails gracefully without hanging',
    async () => {
      const dir = makeTempDir('gp-tier2-baddb-');
      const regularFile = path.join(dir, 'notadir');
      fs.writeFileSync(regularFile, 'plain file blocking directory creation', 'utf8');
      const badDbPath = path.join(regularFile, 'db.sqlite');

      await expect(makeHarness({ dbPath: badDbPath })).rejects.toThrow();

      const cliRes = await runCli(['--check-config'], {
        env: {
          DISCORD_TOKEN: VALID_TEST_TOKEN,
          DATABASE_PATH: badDbPath,
        },
        timeoutMs: 150_000,
      });
      expect(cliRes.timedOut).toBe(false);
      expect(cliRes.exitCode).toBe(1);
      expect(cliRes.stderr).toMatch(/Startup error:/i);
      expectSecretRedacted(cliRes.stdout + cliRes.stderr, VALID_TEST_TOKEN);
    },
    180_000,
  );

  it('fresh guild with no prior records queries /config view cleanly with default values', async () => {
    const harness = await makeHarness();
    const freshGuild = harness.createGuild('Brand New Server', 'guild-fresh-99');

    const view = await harness.slash(
      'config view',
      {},
      freshGuild.admin,
      freshGuild.channels.general,
    );
    expectEphemeral(view, true);
    const embed = expectEmbed(view, { title: 'Server Configuration' });
    const fields = new Map((embed.fields ?? []).map((f) => [f.name, f.value]));

    expect(fields.get('Timezone')).toBe('UTC');
    expect(fields.get('Log Channel')).toBe('Not set');
    expect(fields.get('Modules')).toContain('🟢 `core`');
    expect(fields.get('Modules')).toContain('🟢 `leveling`');
    expect(fields.get('Modules')).toContain('🟢 `moderation`');
  });

  it('repeated app.stop() calls are safe and idempotent', async () => {
    const harness = await makeHarness({ useTempFileDb: true });

    await harness.app.stop();
    await harness.app.stop();
    await harness.app.stop();

    expect(harness.app.isInitialized()).toBe(false);
    expect(harness.app.getDatabase().isClosed()).toBe(true);
    expect(harness.app.getScheduler().isRunning()).toBe(false);
    expect(harness.world.client.isReady()).toBe(false);
  });

  it('clearing empty log_channel and querying unknown module fail/handle cleanly without corrupting SQLite config', async () => {
    const harness = await makeHarness({ useTempFileDb: true });

    await harness.slash('config timezone', { tz: 'America/Denver' }, harness.admin);
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );

    const unknownMod = await harness.slash(
      'config module',
      { name: 'nonexistent_module', enabled: false },
      harness.admin,
    );
    expectErrorReply(unknownMod, /Unknown module/i);

    const unknownHelp = await harness.slash(
      'help',
      { module: 'does_not_exist' },
      harness.member1,
    );
    expectErrorReply(unknownHelp, /not found/i);

    // Confirm prior SQLite config remains intact after rejected queries
    const view1 = await harness.slash('config view', {}, harness.admin);
    expectEmbed(view1, { field: /America\/Denver/ });
    expectEmbed(view1, { field: new RegExp(`<#${harness.channels.logs.id}>`) });

    // Clearing log_channel twice remains safe and uncorrupted
    const clear1 = await harness.slash('config log_channel', {}, harness.admin);
    expectEphemeral(clear1, true);
    expectEmbed(clear1, { description: /cleared/i });

    const clear2 = await harness.slash('config log_channel', {}, harness.admin);
    expectEphemeral(clear2, true);
    expectEmbed(clear2, { description: /cleared/i });

    const view2 = await harness.slash('config view', {}, harness.admin);
    expectEmbed(view2, { field: /America\/Denver/ });
    expectEmbed(view2, { field: /Log Channel[\s\S]*Not set/i });
  });

  it('multiple sequential /config updates persisted to temp file DB remain consistent after restart()', async () => {
    const harness = await makeHarness({ useTempFileDb: true });

    await harness.slash('config timezone', { tz: 'Asia/Seoul' }, harness.admin);
    await harness.slash('config timezone', { tz: 'Europe/Paris' }, harness.admin);

    await harness.slash('config module', { name: 'leveling', enabled: false }, harness.admin);
    await harness.slash('config module', { name: 'polls', enabled: false }, harness.admin);
    await harness.slash('config module', { name: 'leveling', enabled: true }, harness.admin);
    await harness.slash('config module', { name: 'tags', enabled: false }, harness.admin);

    await harness.slash(
      'config log_channel',
      { channel: harness.channels.general },
      harness.admin,
    );
    await harness.slash('config log_channel', {}, harness.admin);
    await harness.slash(
      'config log_channel',
      { channel: harness.channels.logs },
      harness.admin,
    );

    await harness.restart();

    const view = await harness.slash('config view', {}, harness.admin);
    expectEphemeral(view, true);
    expectEmbed(view, { field: /Europe\/Paris/ });
    expectEmbed(view, { field: new RegExp(`<#${harness.channels.logs.id}>`) });
    expectReplyText(view, /🟢\s*`leveling`/);
    expectReplyText(view, /⚪\s*`polls`/);
    expectReplyText(view, /⚪\s*`tags`/);
  });
});

describe('Tier 2 Core — F3: Guards, Error Boundary & Core Diagnostics Edge Cases', () => {
  it('/serverinfo and /config commands invoked in DM return guild-only error ephemerally', async () => {
    const harness = await makeHarness();

    const serverInfoDm = await harness.slash(
      'serverinfo',
      {},
      harness.member1.user,
      null,
    );
    expectErrorReply(serverInfoDm, /inside a Discord server/i);

    const configViewDm = await harness.slash(
      'config view',
      {},
      harness.admin.user,
      null,
    );
    expectErrorReply(configViewDm, /inside a Discord server/i);

    const configTzDm = await harness.slash(
      'config timezone',
      { tz: 'UTC' },
      harness.admin.user,
      harness.admin.user.dmChannel,
    );
    expectErrorReply(configTzDm, /inside a Discord server/i);
  });

  it('/config view, /config module, /config timezone, and /config log_channel by member without ManageGuild return permission error', async () => {
    const harness = await makeHarness();

    for (const actor of [harness.member1, harness.moderator]) {
      const viewRes = await harness.slash('config view', {}, actor);
      expectErrorReply(viewRes, /Manage Server|missing required permission/i);

      const modRes = await harness.slash(
        'config module',
        { name: 'leveling', enabled: false },
        actor,
      );
      expectErrorReply(modRes, /Manage Server|missing required permission/i);

      const tzRes = await harness.slash(
        'config timezone',
        { tz: 'America/New_York' },
        actor,
      );
      expectErrorReply(tzRes, /Manage Server|missing required permission/i);

      const logRes = await harness.slash(
        'config log_channel',
        { channel: harness.channels.logs },
        actor,
      );
      expectErrorReply(logRes, /Manage Server|missing required permission/i);
    }
  });

  it('/config module rejects disabling core and /config timezone rejects "Invalid/Zone"', async () => {
    const harness = await makeHarness();

    const disableCore = await harness.slash(
      'config module',
      { name: 'core', enabled: false },
      harness.admin,
    );
    expectErrorReply(disableCore, /core module cannot be disabled/i);

    const badTz = await harness.slash(
      'config timezone',
      { tz: 'Invalid/Zone' },
      harness.admin,
    );
    expectErrorReply(badTz, /Invalid.*timezone|Invalid\/Zone/i);

    const view = await harness.slash('config view', {}, harness.admin);
    expectEmbed(view, { field: /Timezone[\s\S]*UTC/i });
    expectReplyText(view, /🟢\s*`core`/);
  });

  it('unexpected runtime error in interaction and event handling is caught by global error boundary without crashing bot', async () => {
    const throwingModule: HarnessModule = {
      id: 'core',
      name: 'Test Fault Injection',
      description: 'Injects runtime error for boundary testing.',
      alwaysEnabled: true,
      commands: [
        {
          data: {
            name: 'test_runtime_boom',
            description: 'Throws unexpected error.',
            toJSON: () => ({
              name: 'test_runtime_boom',
              description: 'Throws unexpected error.',
            }),
          },
          module: 'core',
          execute: async () => {
            throw new Error('Simulated unexpected database/network crash');
          },
        },
      ],
    };

    const harness = await makeHarness({ modules: [throwingModule] });

    // 1. Slash command unexpected throw caught by InteractionRouter
    const boomRes = await harness.slash('test_runtime_boom', {}, harness.member1);
    expectErrorReply(boomRes, /unexpected error occurred.*reference/i);
    expectEmbed(boomRes, {
      title: 'Unexpected Error',
      footer: /Ref:\s*[a-f0-9]+/i,
    });

    // 2. Event listener unexpected throw caught by EventDispatcher
    harness.app.getEventDispatcher().on('messageCreate', 'faultyTestListener', () => {
      throw new Error('Simulated unexpected event listener failure');
    });
    await expect(
      harness.sendMessage(harness.channels.general, harness.member1, 'Trigger event'),
    ).resolves.toBeDefined();

    // 3. Bot remains healthy and subsequent /help succeeds
    expect(harness.app.isInitialized()).toBe(true);
    const helpRes = await harness.slash('help', {}, harness.member1);
    expectEphemeral(helpRes, true);
    expectEmbed(helpRes, { title: 'GuildPulse Help' });
  });

  it('deferred error path uses followUp and unknown command/component custom_ids route cleanly without unhandled rejection', async () => {
    const deferredThrowModule: HarnessModule = {
      id: 'core',
      name: 'Test Deferred Fault',
      description: 'Defers reply before throwing.',
      alwaysEnabled: true,
      commands: [
        {
          data: {
            name: 'test_deferred_boom',
            description: 'Defers then throws.',
            toJSON: () => ({
              name: 'test_deferred_boom',
              description: 'Defers then throws.',
            }),
          },
          module: 'core',
          execute: async (interaction) => {
            await interaction.deferReply({ ephemeral: true });
            throw new Error('Failure after deferReply');
          },
        },
      ],
    };

    const harness = await makeHarness({ modules: [deferredThrowModule] });

    // Deferred throw sends followUp error reply
    const deferredRes = await harness.slash(
      'test_deferred_boom',
      {},
      harness.member1,
    );
    expect(deferredRes.deferred).toBe(true);
    expectErrorReply(deferredRes, /unexpected error occurred/i);
    expect(deferredRes.latestReply?.kind).toBe('followUp');

    // Unknown slash command
    const unknownCmd = await harness.slash(
      'nonexistent_command',
      {},
      harness.member1,
    );
    expectErrorReply(unknownCmd, /Unknown command.*nonexistent_command/i);
    expectEmbed(unknownCmd, { footer: /Code:\s*UNKNOWN_COMMAND/i });

    // Unknown button, select menu, and modal custom_ids
    const unknownBtn = await harness.button('gp:unknown:btn:1', harness.member1);
    expectErrorReply(unknownBtn, /unrecognized or expired/i);
    expectEmbed(unknownBtn, { footer: /Code:\s*UNKNOWN_COMPONENT/i });

    const unknownSel = await harness.selectMenu(
      'gp:unknown:sel:1',
      ['opt1'],
      harness.member1,
    );
    expectErrorReply(unknownSel, /unrecognized or expired/i);

    const unknownModal = await harness.modalSubmit(
      'gp:unknown:modal:1',
      { field1: 'value' },
      harness.member1,
    );
    expectErrorReply(unknownModal, /unrecognized or expired/i);
  });

  it('unexpected runtime error inside select menu and modal submit handlers is caught by global error boundary without crashing bot', async () => {
    const componentFaultModule: HarnessModule = {
      id: 'core',
      name: 'Test Component Fault Injection',
      description: 'Injects runtime errors in select menu and modal submit handlers.',
      alwaysEnabled: true,
      commands: [],
      componentHandlers: [
        {
          prefix: 'gp:test:sel-boom:',
          module: 'core',
          kinds: ['select'],
          execute: async () => {
            throw new Error('Simulated unexpected select menu failure');
          },
        },
        {
          prefix: 'gp:test:modal-boom:',
          module: 'core',
          kinds: ['modal'],
          execute: async () => {
            throw new Error('Simulated unexpected modal submit failure');
          },
        },
      ],
    };

    const harness = await makeHarness({ modules: [componentFaultModule] });

    const selRes = await harness.selectMenu(
      'gp:test:sel-boom:1',
      ['opt_a'],
      harness.member1,
    );
    expectErrorReply(selRes, /unexpected error occurred.*reference/i);
    expectEmbed(selRes, {
      title: 'Unexpected Error',
      footer: /Ref:\s*[a-f0-9]+/i,
    });

    const modalRes = await harness.modalSubmit(
      'gp:test:modal-boom:1',
      { subject: 'Help' },
      harness.member1,
    );
    expectErrorReply(modalRes, /unexpected error occurred.*reference/i);
    expectEmbed(modalRes, {
      title: 'Unexpected Error',
      footer: /Ref:\s*[a-f0-9]+/i,
    });

    expect(harness.app.isInitialized()).toBe(true);
    const helpRes = await harness.slash('help', {}, harness.member1);
    expectEphemeral(helpRes, true);
    expectEmbed(helpRes, { title: 'GuildPulse Help' });
  });

  it('GuildPulseError thrown after deferReply sends domain error ephemerally via followUp', async () => {
    const deferredDomainModule: HarnessModule = {
      id: 'core',
      name: 'Test Deferred Domain Error',
      description: 'Defers reply then throws a GuildPulseError.',
      alwaysEnabled: true,
      commands: [
        {
          data: {
            name: 'test_deferred_domain_err',
            description: 'Defers then throws ValidationError.',
            toJSON: () => ({
              name: 'test_deferred_domain_err',
              description: 'Defers then throws ValidationError.',
            }),
          },
          module: 'core',
          execute: async (interaction) => {
            await interaction.deferReply({ ephemeral: true });
            throw new ValidationError(
              'Deferred validation failed: invalid input.',
              'DEFERRED_VALIDATION',
            );
          },
        },
      ],
      componentHandlers: [
        {
          prefix: 'gp:test:deferred-domain:',
          module: 'core',
          kinds: ['button'],
          execute: async (interaction) => {
            await interaction.deferReply({ ephemeral: true });
            throw new ValidationError(
              'Deferred button validation failed.',
              'DEFERRED_BTN_VALIDATION',
            );
          },
        },
      ],
    };

    const harness = await makeHarness({ modules: [deferredDomainModule] });

    const cmdRes = await harness.slash(
      'test_deferred_domain_err',
      {},
      harness.member1,
    );
    expect(cmdRes.deferred).toBe(true);
    expectErrorReply(cmdRes, /Deferred validation failed: invalid input/i);
    expect(cmdRes.latestReply?.kind).toBe('followUp');
    expectEmbed(cmdRes, {
      title: 'Action Failed',
      footer: /Code:\s*DEFERRED_VALIDATION/i,
    });

    const btnRes = await harness.button(
      'gp:test:deferred-domain:1',
      harness.member1,
    );
    expect(btnRes.deferred).toBe(true);
    expectErrorReply(btnRes, /Deferred button validation failed/i);
    expect(btnRes.latestReply?.kind).toBe('followUp');
    expectEmbed(btnRes, {
      title: 'Action Failed',
      footer: /Code:\s*DEFERRED_BTN_VALIDATION/i,
    });
  });
});
