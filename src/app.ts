import { Events } from 'discord.js';
import {
  rolesModule,
  starboardModule,
  ticketsModule,
  welcomeModule,
} from './commands/community.js';
import { coreModule } from './commands/core.js';
import { levelingModule } from './commands/leveling.js';
import { moderationModule } from './commands/moderation.js';
import { eventsModule, pollsModule } from './commands/polls.js';
import { remindersModule } from './commands/reminders.js';
import { notesModule, tagsModule } from './commands/utility.js';
import type { BotConfig } from './config/env.js';
import { Scheduler } from './core/scheduler.js';
import { adaptClient } from './discord/adapters.js';
import { createDiscordClient, defaultGatewayLogin } from './discord/client.js';
import { CommandRegistry } from './discord/commandRegistry.js';
import { EventDispatcher } from './discord/eventHandlers.js';
import { InteractionRouter } from './discord/interactionRouter.js';
import type {
  BotContext,
  BotInteraction,
  FeatureModule,
  GatewayClient,
} from './discord/types.js';
import { CommunityService } from './services/communityService.js';
import { EventService } from './services/eventService.js';
import { LevelingService } from './services/levelingService.js';
import { ModService } from './services/modService.js';
import { PollService } from './services/pollService.js';
import { ReminderService } from './services/reminderService.js';
import { UtilityService } from './services/utilityService.js';
import { openDatabase, type AppDatabase } from './storage/database.js';
import { runMigrations } from './storage/migrations.js';
import { CommunityRepo } from './storage/repositories/communityRepo.js';
import { EventRepo } from './storage/repositories/eventRepo.js';
import { GuildConfigRepo } from './storage/repositories/guildConfigRepo.js';
import { LevelingRepo } from './storage/repositories/levelingRepo.js';
import { ModerationRepo } from './storage/repositories/moderationRepo.js';
import { PollRepo } from './storage/repositories/pollRepo.js';
import {
  AnnouncementRepo,
  ReminderRepo,
} from './storage/repositories/reminderRepo.js';
import { UtilityRepo } from './storage/repositories/utilityRepo.js';
import { createLogger, type Logger } from './utils/logger.js';

export function getDefaultModules(): FeatureModule[] {
  return [
    coreModule,
    moderationModule,
    levelingModule,
    pollsModule,
    eventsModule,
    remindersModule,
    rolesModule,
    starboardModule,
    welcomeModule,
    ticketsModule,
    tagsModule,
    notesModule,
  ];
}

export interface BotAppDeps {
  logger?: Logger;
  database?: AppDatabase;
  client?: GatewayClient;
  gatewayLogin?: (client: GatewayClient, token: string) => Promise<void>;
  modules?: readonly FeatureModule[];
  schedulerIntervalMs?: number;
}

export interface BotApp {
  start(): Promise<void>;
  stop(): Promise<void>;
  getRouter(): InteractionRouter;
  getEventDispatcher(): EventDispatcher;
  getScheduler(): Scheduler;
  getDatabase(): AppDatabase;
  getContext(): BotContext;
  isInitialized(): boolean;
}

export function createBotApp(config: BotConfig, deps: BotAppDeps = {}): BotApp {
  const logger =
    deps.logger ??
    createLogger({
      level: config.logLevel,
      secrets: [config.discordToken],
    });

  const database = deps.database ?? openDatabase(config.databasePath);
  const schemaVersion = runMigrations(database);
  logger.debug('Database migrations verified', { schemaVersion });

  const guildConfigRepo = new GuildConfigRepo(database, config.defaultTimezone);
  const levelingRepo = new LevelingRepo(database, guildConfigRepo);
  const pollRepo = new PollRepo(database, guildConfigRepo);
  const eventRepo = new EventRepo(database, guildConfigRepo);
  const reminderRepo = new ReminderRepo(database, guildConfigRepo);
  const announcementRepo = new AnnouncementRepo(database, guildConfigRepo);
  const communityRepo = new CommunityRepo(database, guildConfigRepo);
  const moderationRepo = new ModerationRepo(database, guildConfigRepo);
  const utilityRepo = new UtilityRepo(database, guildConfigRepo);

  const levelingService = new LevelingService(
    levelingRepo,
    guildConfigRepo,
    logger,
  );
  const pollService = new PollService(pollRepo, guildConfigRepo, logger);
  const eventService = new EventService(eventRepo, guildConfigRepo, logger);
  const reminderService = new ReminderService(
    reminderRepo,
    announcementRepo,
    guildConfigRepo,
    config.defaultTimezone,
    logger,
  );
  const communityService = new CommunityService(
    communityRepo,
    guildConfigRepo,
    logger,
  );
  const modService = new ModService(moderationRepo, guildConfigRepo, logger);
  const utilityService = new UtilityService(utilityRepo);

  const scheduler = new Scheduler(logger);
  const commandRegistry = new CommandRegistry();
  const eventDispatcher = new EventDispatcher(logger);
  const client = deps.client ?? adaptClient(createDiscordClient());
  const modules: FeatureModule[] =
    deps.modules !== undefined
      ? [coreModule, ...deps.modules]
      : getDefaultModules();

  const ctx: BotContext = {
    config,
    logger,
    database,
    guildConfigRepo,
    commandRegistry,
    modules,
    scheduler,
    client: () => client,
    startedAt: new Date(),
    services: {
      leveling: levelingService,
      poll: pollService,
      event: eventService,
      reminder: reminderService,
      community: communityService,
      moderation: modService,
      utility: utilityService,
    },
  };

  const router = new InteractionRouter(ctx);

  for (const mod of modules) {
    router.registerModule(mod);
    mod.registerEvents?.(eventDispatcher, ctx);
    mod.registerJobs?.(scheduler, ctx);
  }

  eventDispatcher.on(
    Events.InteractionCreate,
    'interactionRouter',
    (interaction: BotInteraction) => router.route(interaction),
  );

  eventDispatcher.attachToClient(client);

  let stopped = false;

  return {
    async start(): Promise<void> {
      const loginFn = deps.gatewayLogin ?? defaultGatewayLogin;
      await loginFn(client, config.discordToken);
      scheduler.start(deps.schedulerIntervalMs ?? 15_000);
      logger.info('GuildPulse bot started', {
        commands: commandRegistry.list().length,
        jobs: scheduler.getRegisteredJobs().length,
      });
    },

    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      scheduler.stop();
      try {
        await client.destroy();
      } catch (err) {
        logger.warn('Error while destroying Discord client', { err });
      }
      if (!database.isClosed()) {
        database.close();
      }
      logger.info('GuildPulse bot stopped');
    },

    getRouter(): InteractionRouter {
      return router;
    },

    getEventDispatcher(): EventDispatcher {
      return eventDispatcher;
    },

    getScheduler(): Scheduler {
      return scheduler;
    },

    getDatabase(): AppDatabase {
      return database;
    },

    getContext(): BotContext {
      return ctx;
    },

    isInitialized(): boolean {
      return !database.isClosed() && commandRegistry.list().length > 0;
    },
  };
}
