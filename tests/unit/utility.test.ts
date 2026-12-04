import { PermissionFlagsBits } from 'discord.js';
import { afterEach, describe, expect, it } from 'vitest';
import { createBotApp, type BotApp } from '../../src/app.js';
import { notesModule, tagsModule } from '../../src/commands/utility.js';
import { ConfigError } from '../../src/config/errors.js';
import { deployCommands } from '../../src/deployCommands.js';
import { UtilityService } from '../../src/services/utilityService.js';
import { openDatabase, type AppDatabase } from '../../src/storage/database.js';
import { runMigrations } from '../../src/storage/migrations.js';
import { GuildConfigRepo } from '../../src/storage/repositories/guildConfigRepo.js';
import { UtilityRepo } from '../../src/storage/repositories/utilityRepo.js';
import {
  createMockChatInputInteraction,
  createMockClient,
  createMockGuild,
  createMockMember,
  createMockTextChannel,
  createMockUser,
} from '../helpers/discordMocks.js';

const VALID_TOKEN =
  'MTIzNDU2Nzg5MDEyMzQ1Njc4.GhIjKl.MnOpQrStUvWxYz0123456789_-abcd';

const appsToStop: BotApp[] = [];
const dbsToClose: AppDatabase[] = [];

afterEach(async () => {
  for (const app of appsToStop.splice(0)) {
    await app.stop();
  }
  for (const db of dbsToClose.splice(0)) {
    if (!db.isClosed()) db.close();
  }
});

function setupUtility() {
  const db = openDatabase(':memory:');
  dbsToClose.push(db);
  runMigrations(db);
  const guildConfigRepo = new GuildConfigRepo(db, 'UTC');
  const utilityRepo = new UtilityRepo(db, guildConfigRepo);
  const utilityService = new UtilityService(utilityRepo);

  const chanA = createMockTextChannel({ id: 'chan-a', guildId: 'guild-a' });
  const guildA = createMockGuild({ id: 'guild-a', channels: [chanA] });
  const chanB = createMockTextChannel({ id: 'chan-b', guildId: 'guild-b' });
  const guildB = createMockGuild({ id: 'guild-b', channels: [chanB] });
  const client = createMockClient([guildA, guildB]);

  const app = createBotApp(
    {
      discordToken: VALID_TOKEN,
      databasePath: ':memory:',
      defaultTimezone: 'UTC',
      logLevel: 'error',
    },
    {
      database: db,
      client,
      gatewayLogin: async () => undefined,
      modules: [tagsModule, notesModule],
    },
  );
  app.getContext().services.utility = utilityService;
  appsToStop.push(app);

  return { app, db, guildA, guildB, chanA, chanB, utilityRepo, utilityService };
}

function getErrorCode(reply: unknown): string | undefined {
  const opts = reply as {
    embeds?: Array<{ toJSON(): { footer?: { text?: string } } }>;
  };
  return opts.embeds?.[0]?.toJSON().footer?.text;
}

describe('F12 Server FAQ Tags (/tag)', () => {
  it('validates tag names, permissions, usage increment, creator/ManageMessages delete, and guild isolation', async () => {
    const h = setupUtility();
    const router = h.app.getRouter();

    const modUser = createMockUser({ id: 'mod-1', username: 'Mod' });
    const modMember = createMockMember({
      id: 'mod-1',
      user: modUser,
      permissions: PermissionFlagsBits.ManageMessages,
    });
    const authorUser = createMockUser({ id: 'author-1', username: 'Author' });
    const authorMember = createMockMember({
      id: 'author-1',
      user: authorUser,
      permissions: PermissionFlagsBits.ManageMessages,
    });
    const regularUser = createMockUser({ id: 'reg-1', username: 'Regular' });
    const regularMember = createMockMember({
      id: 'reg-1',
      user: regularUser,
      permissions: 0n,
    });

    // Regular user without ManageMessages cannot create tag
    const unauthCreate = createMockChatInputInteraction({
      commandName: 'tag',
      subcommand: 'create',
      options: { name: 'rules', content: 'Be nice' },
      user: regularUser,
      member: regularMember,
      guild: h.guildA,
      channel: h.chanA,
    });
    await router.route(unauthCreate);
    expect(getErrorCode(unauthCreate.replies[0])).toContain('PERMISSION_DENIED');

    // Invalid tag name rejected
    const badName = createMockChatInputInteraction({
      commandName: 'tag',
      subcommand: 'create',
      options: { name: 'bad tag!', content: 'Nope' },
      user: authorUser,
      member: authorMember,
      guild: h.guildA,
      channel: h.chanA,
    });
    await router.route(badName);
    expect(getErrorCode(badName.replies[0])).toContain('VALIDATION_ERROR');

    // Create tag in guild-a
    await router.route(
      createMockChatInputInteraction({
        commandName: 'tag',
        subcommand: 'create',
        options: { name: 'Welcome-Guide', content: 'Read #rules first!' },
        user: authorUser,
        member: authorMember,
        guild: h.guildA,
        channel: h.chanA,
      }),
    );

    // Duplicate tag in same guild rejected
    const dupCreate = createMockChatInputInteraction({
      commandName: 'tag',
      subcommand: 'create',
      options: { name: 'welcome-guide', content: 'Duplicate' },
      user: modUser,
      member: modMember,
      guild: h.guildA,
      channel: h.chanA,
    });
    await router.route(dupCreate);
    expect(getErrorCode(dupCreate.replies[0])).toContain('TAG_EXISTS');

    // /tag get increments uses
    await router.route(
      createMockChatInputInteraction({
        commandName: 'tag',
        subcommand: 'get',
        options: { name: 'welcome-guide' },
        user: regularUser,
        member: regularMember,
        guild: h.guildA,
        channel: h.chanA,
      }),
    );
    expect(h.utilityRepo.getTag('guild-a', 'welcome-guide')?.uses).toBe(1);

    // /tag list lists tags in guild-a
    const listTags = createMockChatInputInteraction({
      commandName: 'tag',
      subcommand: 'list',
      options: { page: 1 },
      user: regularUser,
      member: regularMember,
      guild: h.guildA,
      channel: h.chanA,
    });
    await router.route(listTags);
    const listDesc = (
      listTags.replies[0] as { embeds: Array<{ toJSON(): { description?: string } }> }
    ).embeds[0]!.toJSON().description ?? '';
    expect(listDesc).toContain('welcome-guide');

    // /tag info shows metadata without incrementing uses
    const infoTag = createMockChatInputInteraction({
      commandName: 'tag',
      subcommand: 'info',
      options: { name: 'welcome-guide' },
      user: regularUser,
      member: regularMember,
      guild: h.guildA,
      channel: h.chanA,
    });
    await router.route(infoTag);
    const infoJson = (
      infoTag.replies[0] as {
        embeds: Array<{
          toJSON(): {
            title?: string;
            description?: string;
            fields?: Array<{ name: string; value: string }>;
          };
        }>;
      }
    ).embeds[0]!.toJSON();
    expect(infoJson.title).toContain('welcome-guide');
    expect(infoJson.description).toContain('Read #rules first!');
    expect(infoJson.fields?.find((f) => f.name === 'Author')?.value).toContain('author-1');
    expect(infoJson.fields?.find((f) => f.name === 'Uses')?.value).toBe('1');
    expect(h.utilityRepo.getTag('guild-a', 'welcome-guide')?.uses).toBe(1);

    // Guild B isolation: tag does not exist in guild-b
    const crossGuildGet = createMockChatInputInteraction({
      commandName: 'tag',
      subcommand: 'get',
      options: { name: 'welcome-guide' },
      user: regularUser,
      guild: h.guildB,
      channel: h.chanB,
    });
    await router.route(crossGuildGet);
    expect(getErrorCode(crossGuildGet.replies[0])).toContain('TAG_NOT_FOUND');

    // Regular user cannot delete author's tag
    const unauthDel = createMockChatInputInteraction({
      commandName: 'tag',
      subcommand: 'delete',
      options: { name: 'welcome-guide' },
      user: regularUser,
      member: regularMember,
      guild: h.guildA,
      channel: h.chanA,
    });
    await router.route(unauthDel);
    expect(getErrorCode(unauthDel.replies[0])).toContain('PERMISSION_DENIED');

    // Creator (even if ManageMessages were later removed) can delete own tag
    const authorPlain = createMockMember({
      id: 'author-1',
      user: authorUser,
      permissions: 0n,
    });
    await router.route(
      createMockChatInputInteraction({
        commandName: 'tag',
        subcommand: 'delete',
        options: { name: 'welcome-guide' },
        user: authorUser,
        member: authorPlain,
        guild: h.guildA,
        channel: h.chanA,
      }),
    );
    expect(h.utilityRepo.getTag('guild-a', 'welcome-guide')).toBeUndefined();
  });
});

describe('F12 Personal Notes (/note)', () => {
  it('always responds ephemerally, works in DMs and guilds, enforces 50-cap, and strictly isolates users', async () => {
    const h = setupUtility();
    const router = h.app.getRouter();

    const alice = createMockUser({ id: 'alice-1', username: 'Alice' });
    const bob = createMockUser({ id: 'bob-1', username: 'Bob' });

    // Add note in Guild -> ephemeral
    const addGuild = createMockChatInputInteraction({
      commandName: 'note',
      subcommand: 'add',
      options: { title: 'Todo', content: 'Finish M3 docs' },
      user: alice,
      guild: h.guildA,
      channel: h.chanA,
    });
    await router.route(addGuild);
    expect((addGuild.replies[0] as { ephemeral?: boolean }).ephemeral).toBe(true);

    const aliceNote = h.utilityRepo.listNotesByUser('alice-1')[0]!;

    // List & Get in DM -> ephemeral
    const listDm = createMockChatInputInteraction({
      commandName: 'note',
      subcommand: 'list',
      user: alice,
      guild: null,
      guildId: null,
      member: null,
    });
    await router.route(listDm);
    expect((listDm.replies[0] as { ephemeral?: boolean }).ephemeral).toBe(true);

    const getByTitleDm = createMockChatInputInteraction({
      commandName: 'note',
      subcommand: 'get',
      options: { query: 'todo' },
      user: alice,
      guild: null,
      guildId: null,
      member: null,
    });
    await router.route(getByTitleDm);
    expect((getByTitleDm.replies[0] as { ephemeral?: boolean }).ephemeral).toBe(true);

    // User B cannot get or delete Alice's note ID
    const bobGet = createMockChatInputInteraction({
      commandName: 'note',
      subcommand: 'get',
      options: { query: aliceNote.id },
      user: bob,
      guild: h.guildA,
    });
    await router.route(bobGet);
    expect(getErrorCode(bobGet.replies[0])).toContain('NOTE_NOT_FOUND');

    const bobDel = createMockChatInputInteraction({
      commandName: 'note',
      subcommand: 'delete',
      options: { note_id: aliceNote.id },
      user: bob,
      guild: h.guildA,
    });
    await router.route(bobDel);
    expect(getErrorCode(bobDel.replies[0])).toContain('NOTE_NOT_FOUND');

    // Alice still has her note, then add 49 more (total 50) -> 51st throws NOTE_LIMIT_REACHED
    for (let i = 2; i <= 50; i += 1) {
      h.utilityService.addNote({
        userId: 'alice-1',
        title: `Note ${i}`,
        content: `Body ${i}`,
      });
    }
    const overLimit = createMockChatInputInteraction({
      commandName: 'note',
      subcommand: 'add',
      options: { title: 'Note 51', content: 'Too many' },
      user: alice,
      guild: null,
      guildId: null,
      member: null,
    });
    await router.route(overLimit);
    expect(getErrorCode(overLimit.replies[0])).toContain('NOTE_LIMIT_REACHED');

    // Alice deletes her first note
    await router.route(
      createMockChatInputInteraction({
        commandName: 'note',
        subcommand: 'delete',
        options: { note_id: aliceNote.id },
        user: alice,
        guild: null,
        guildId: null,
        member: null,
      }),
    );
    expect(h.utilityRepo.countNotesByUser('alice-1')).toBe(49);
  });
});

describe('F13 Command Deployment Script (deployCommands.ts)', () => {
  it('supports dry-run, rejects missing DISCORD_CLIENT_ID, and dispatches guild/global REST PUT', async () => {
    await expect(
      deployCommands({
        env: { DISCORD_TOKEN: VALID_TOKEN },
        dryRun: true,
      }),
    ).rejects.toThrow(ConfigError);

    const dryRes = await deployCommands({
      env: {
        DISCORD_TOKEN: VALID_TOKEN,
        DISCORD_CLIENT_ID: '123456789012345678',
        DISCORD_GUILD_ID: '987654321098765432',
      },
      dryRun: true,
    });
    expect(dryRes.scope).toBe('guild');
    expect(dryRes.commandCount).toBe(26);
    expect(dryRes.commandNames).toContain('roles');
    expect(dryRes.commandNames).toContain('automod');
    expect(dryRes.commandNames).toContain('note');

    const putCalls: Array<{ route: string; count: number }> = [];
    const liveRes = await deployCommands({
      env: {
        DISCORD_TOKEN: VALID_TOKEN,
        DISCORD_CLIENT_ID: '123456789012345678',
      },
      restFactory: () => ({
        put: async (route, options) => {
          putCalls.push({
            route,
            count: Array.isArray(options.body) ? options.body.length : 0,
          });
          return options.body;
        },
      }),
    });
    expect(liveRes.scope).toBe('global');
    expect(putCalls).toHaveLength(1);
    expect(putCalls[0]!.route).toContain('/applications/123456789012345678/commands');
    expect(putCalls[0]!.count).toBe(26);
  });
});
