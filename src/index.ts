import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createBotApp } from './app.js';
import { loadConfig } from './config/env.js';
import { ConfigError } from './config/errors.js';
import { createLogger, redactSecrets } from './utils/logger.js';

export async function runCli(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  if (env === process.env) {
    dotenv.config({ quiet: true });
  }

  const checkOnly =
    argv.includes('--check-config') || argv.includes('--dry-run');

  let config;
  try {
    config = loadConfig(env);
  } catch (err) {
    const rawMsg =
      err instanceof ConfigError
        ? err.userMessage
        : err instanceof Error
          ? err.message
          : String(err);
    const safeMsg = redactSecrets(rawMsg, [env.DISCORD_TOKEN]);
    process.stderr.write(`Configuration error: ${safeMsg}\n`);
    return 1;
  }

  let app: ReturnType<typeof createBotApp> | undefined;
  try {
    app = createBotApp(
      config,
      checkOnly
        ? {
            logger: createLogger({
              level: 'warn',
              secrets: [config.discordToken],
            }),
          }
        : {},
    );

    if (checkOnly) {
      if (!app.isInitialized()) {
        process.stderr.write(
          'Initialization error: GuildPulse failed readiness checks.\n',
        );
        await app.stop();
        return 1;
      }
      const summary = {
        ok: true,
        mode: argv.includes('--dry-run') ? 'dry-run' : 'check-config',
        databasePath: config.databasePath,
        defaultTimezone: config.defaultTimezone,
        logLevel: config.logLevel,
        commands: app.getContext().commandRegistry.list().length,
      };
      process.stdout.write(`${JSON.stringify(summary)}\n`);
      await app.stop();
      return 0;
    }

    const shutdown = async (signal: string) => {
      process.stderr.write(`Received ${signal}, shutting down GuildPulse...\n`);
      await app?.stop();
      process.exit(0);
    };

    process.once('SIGINT', () => {
      void shutdown('SIGINT');
    });
    process.once('SIGTERM', () => {
      void shutdown('SIGTERM');
    });

    await app.start();
    return 0;
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = redactSecrets(rawMsg, [config.discordToken, env.DISCORD_TOKEN]);
    process.stderr.write(`Startup error: ${safeMsg}\n`);
    await app?.stop();
    return 1;
  }
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const resolvedEntry = fs.realpathSync(path.resolve(entry));
    const resolvedSelf = fs.realpathSync(fileURLToPath(import.meta.url));
    return resolvedEntry === resolvedSelf;
  } catch {
    return (
      path.resolve(entry) === path.resolve(fileURLToPath(import.meta.url))
    );
  }
}

if (isMainModule()) {
  runCli().then(
    (code) => {
      if (
        code !== 0 ||
        process.argv.includes('--check-config') ||
        process.argv.includes('--dry-run')
      ) {
        process.exit(code);
      }
    },
    (err) => {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        [process.env.DISCORD_TOKEN],
      );
      process.stderr.write(`Fatal error: ${msg}\n`);
      process.exit(1);
    },
  );
}
