# GuildPulse Discord Bot

GuildPulse is a modular, production-structured Discord bot for personal productivity and community server management, built with **TypeScript**, **discord.js v14**, and Node.js built-in **`node:sqlite`** (`DatabaseSync` with WAL mode and foreign key constraints).

## Features

- **Core Platform & Diagnostics (`core`)**
  - `/help [module]`, `/botstatus`, `/serverinfo`, `/config view|module|timezone|log_channel`
  - Strict token validation, `--check-config` / `--dry-run` startup checks, global error boundary with secret redaction
- **XP, Leveling & Daily Streaks (`leveling`)**
  - Message & voice XP, `/daily` timezone-aware streaks with 7d/30d milestone bonuses, `/rank`, `/leaderboard` (paginated `gp:lb:` buttons), `/xpadmin`, `/xpconfig` (including level role rewards)
- **Interactive Polls & Event RSVPs (`polls`, `events`)**
  - `/poll create|results|close` (buttons for 2–5 options, select menu for 6–10 options, single/multi-select, anonymous mode, auto-close scheduler)
  - `/event create|list|cancel` (Going/Maybe/Declined RSVP buttons, capacity caps, idempotent pre-event reminders)
- **Smart Reminders & Scheduled Announcements (`reminders`)**
  - `/remind set|list|cancel` (DM & guild safe, natural/relative/ISO timezone-aware parsing, 25-reminder cap, daily/weekly/monthly repeats)
  - `/announce schedule|list|cancel`
- **Community Utilities (`roles`, `starboard`, `welcome`, `tickets`)**
  - `/roles panel-create|panel-add|panel-remove|panel-publish` (persistent buttons/select menus, multiple or exclusive mode, role hierarchy checks)
  - `/starboard config|disable|top` (reaction threshold deduplication, self-star toggle, live star count updates)
  - `/welcome config|disable|test` (welcome/goodbye cards with safe template variables and optional auto-role)
  - `/ticket setup|open|close` (modal intake, private/public thread creation, claim/close buttons, log transcript summary)
- **Auto-Moderation & Active Moderation (`moderation`)**
  - AutoMod on message create/edit: spam burst sliding window, blocked words, invite/link filters, caps & mass-mention limits, role/channel/staff exemptions, 24h auto-timeout escalation
  - `/automod status|toggle|word-add|word-remove|spam|exempt-channel`, `/warn`, `/warnings`, `/clearwarn`, `/timeout`, `/purge`, `/modlog`
- **FAQ Tags & Personal Notes (`tags`, `notes`)**
  - `/tag create|get|list|info|delete` (per-guild FAQ responses with usage counters)
  - `/note add|list|get|delete` (always ephemeral, DM & guild safe, 50-note quota, strict user isolation)

## Prerequisites

- **Node.js `>= 24.0.0`** (uses built-in `node:sqlite`)
- **npm**
- A Discord Application & Bot Token from the [Discord Developer Portal](https://discord.com/developers/applications) with **Server Members Intent** and **Message Content Intent** enabled for full leveling, onboarding, and AutoMod functionality.

## Setup

1. Install dependencies:
   ```bash
   npm install
   ```

2. Create your environment file from `.env.example`:
   ```bash
   cp .env.example .env
   ```

3. Edit `.env` and supply your configuration:
   - `DISCORD_TOKEN` *(required)* — Your Discord bot token
   - `DISCORD_CLIENT_ID` *(required for deploying slash commands)* — Your Discord application ID
   - `DISCORD_GUILD_ID` *(optional)* — Target guild ID for instant guild-scoped slash command registration (omit for global commands)
   - `DATABASE_PATH` *(default `./data/guildpulse.db`)* — SQLite database file path (or `:memory:`)
   - `DEFAULT_TIMEZONE` *(default `UTC`)* — Default IANA timezone (e.g. `America/New_York`, `Europe/London`)
   - `LOG_LEVEL` *(default `info`)* — `debug | info | warn | error`

## Running & Deploying Commands

1. **Build TypeScript**:
   ```bash
   npm run build
   ```

2. **Validate configuration & initialization (no Discord login)**:
   ```bash
   npm run check-config
   # or using the compiled build:
   node dist/index.js --check-config
   ```

3. **Register slash commands with Discord**:
   ```bash
   # Preview command registration without network calls:
   npx tsx src/deployCommands.ts --dry-run

   # Deploy slash commands to DISCORD_GUILD_ID (or globally if omitted):
   npm run deploy-commands
   ```

4. **Start the bot**:
   ```bash
   npm start
   ```

## Testing

- **Typecheck**:
  ```bash
  npm run typecheck
  ```
- **Unit & Integration Tests** (mocked Discord + `:memory:` SQLite):
  ```bash
  npm run test:unit
  ```
- **Full Test Suite**:
  ```bash
  npm test
  ```
