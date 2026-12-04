import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REST, Routes } from 'discord.js';
import dotenv from 'dotenv';
import { getDefaultModules } from './app.js';
import { loadConfig } from './config/env.js';
import { ConfigError } from './config/errors.js';
import { CommandRegistry } from './discord/commandRegistry.js';
import { createLogger, redactSecrets, type Logger } from './utils/logger.js';

export interface RestClientLike {
  put(route: `/${string}`, options: { body: unknown }): Promise<unknown>;
}

export interface DeployCommandsOptions {
  env?: Record<string, string | undefined>;
  dryRun?: boolean;
  restFactory?: (token: string) => RestClientLike;
  logger?: Logger;
}

export interface DeployCommandsResult {
  scope: 'guild' | 'global';
  clientId: string;
  guildId: string | null;
  commandCount: number;
  commandNames: string[];
  route: `/${string}`;
  dryRun: boolean;
}

export async function deployCommands(
  options: DeployCommandsOptions = {},
): Promise<DeployCommandsResult> {
  const env = options.env ?? process.env;
  if (env === process.env) {
    dotenv.config({ quiet: true });
  }

  const config = loadConfig(env);
  if (!config.clientId) {
    throw new ConfigError(
      'DISCORD_CLIENT_ID is required to deploy slash commands.',
    );
  }

  const logger =
    options.logger ??
    createLogger({
      level: config.logLevel,
      secrets: [config.discordToken],
    });

  const registry = new CommandRegistry();
  for (const mod of getDefaultModules()) {
    registry.registerModule(mod);
  }

  const payload = registry.toJSON();
  const commandNames = registry.list().map((cmd) => cmd.data.name);
  const scope: 'guild' | 'global' = config.guildId ? 'guild' : 'global';
  const route = config.guildId
    ? Routes.applicationGuildCommands(config.clientId, config.guildId)
    : Routes.applicationCommands(config.clientId);

  if (options.dryRun) {
    logger.info('Dry-run slash command deployment prepared', {
      scope,
      clientId: config.clientId,
      guildId: config.guildId ?? null,
      commandCount: payload.length,
    });
    return {
      scope,
      clientId: config.clientId,
      guildId: config.guildId ?? null,
      commandCount: payload.length,
      commandNames,
      route,
      dryRun: true,
    };
  }

  const rest = options.restFactory
    ? options.restFactory(config.discordToken)
    : (new REST({ version: '10' }).setToken(
        config.discordToken,
      ) as unknown as RestClientLike);

  await rest.put(route, { body: payload });
  logger.info('Successfully deployed slash commands', {
    scope,
    clientId: config.clientId,
    guildId: config.guildId ?? null,
    commandCount: payload.length,
  });

  return {
    scope,
    clientId: config.clientId,
    guildId: config.guildId ?? null,
    commandCount: payload.length,
    commandNames,
    route,
    dryRun: false,
  };
}

export async function runDeployCli(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  if (env === process.env) {
    dotenv.config({ quiet: true });
  }
  const dryRun = argv.includes('--dry-run');

  try {
    const result = await deployCommands({ env, dryRun });
    process.stdout.write(`${JSON.stringify({ ok: true, ...result })}\n`);
    return 0;
  } catch (err) {
    const rawMsg =
      err instanceof ConfigError
        ? err.userMessage
        : err instanceof Error
          ? err.message
          : String(err);
    const safeMsg = redactSecrets(rawMsg, [env.DISCORD_TOKEN]);
    process.stderr.write(`Command deployment error: ${safeMsg}\n`);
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
  runDeployCli().then(
    (code) => process.exit(code),
    (err) => {
      const msg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        [process.env.DISCORD_TOKEN],
      );
      process.stderr.write(`Fatal deployment error: ${msg}\n`);
      process.exit(1);
    },
  );
}
