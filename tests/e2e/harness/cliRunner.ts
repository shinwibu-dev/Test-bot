import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '../../..');

export interface CliRunOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
  dotEnvContent?: string;
  timeoutMs?: number;
  mode?: 'tsx' | 'dist';
}

export interface CliResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

const STRIPPED_ENV_KEYS = [
  'DISCORD_TOKEN',
  'DISCORD_CLIENT_ID',
  'DISCORD_GUILD_ID',
  'DATABASE_PATH',
  'DEFAULT_TIMEZONE',
  'LOG_LEVEL',
] as const;

export async function runCli(
  args: readonly string[] = [],
  options: CliRunOptions = {},
): Promise<CliResult> {
  const startMs = Date.now();
  const timeoutMs = options.timeoutMs ?? 150_000;
  const mode = options.mode ?? 'tsx';

  let createdTempDir: string | null = null;
  const cwd =
    options.cwd ??
    (() => {
      createdTempDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'guildpulse-cli-test-'),
      );
      return createdTempDir;
    })();

  try {
    if (options.dotEnvContent !== undefined) {
      fs.writeFileSync(path.join(cwd, '.env'), options.dotEnvContent, 'utf8');
    }

    const childEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const key of STRIPPED_ENV_KEYS) {
      delete childEnv[key];
    }
    if (options.env) {
      for (const [k, v] of Object.entries(options.env)) {
        if (v === undefined) {
          delete childEnv[k];
        } else {
          childEnv[k] = v;
        }
      }
    }

    const spawnArgs =
      mode === 'dist'
        ? [path.join(PROJECT_ROOT, 'dist', 'index.js'), ...args]
        : [
            '--import',
            path.join(PROJECT_ROOT, 'node_modules', 'tsx', 'dist', 'loader.mjs'),
            path.join(PROJECT_ROOT, 'src', 'index.ts'),
            ...args,
          ];

    return await new Promise<CliResult>((resolve, reject) => {
      const child = spawn(process.execPath, spawnArgs, {
        cwd,
        env: childEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let settled = false;
      let killTimer: ReturnType<typeof setTimeout> | undefined;

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');

      child.stdout.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk;
      });

      const timeoutTimer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        killTimer = setTimeout(() => {
          if (!settled) {
            child.kill('SIGKILL');
          }
        }, 500);
      }, timeoutMs);

      child.on('error', (err) => {
        clearTimeout(timeoutTimer);
        if (killTimer) clearTimeout(killTimer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });

      child.on('close', (exitCode, signal) => {
        clearTimeout(timeoutTimer);
        if (killTimer) clearTimeout(killTimer);
        if (!settled) {
          settled = true;
          resolve({
            exitCode,
            signal,
            stdout,
            stderr,
            timedOut,
            durationMs: Date.now() - startMs,
          });
        }
      });
    });
  } finally {
    if (createdTempDir) {
      fs.rmSync(createdTempDir, { recursive: true, force: true });
    }
  }
}
