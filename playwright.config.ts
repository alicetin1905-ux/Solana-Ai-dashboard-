import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

const PORT = 8797;
const dir = process.env.E2E_DATA_DIR ?? mkdtempSync(join(tmpdir(), 'lab-e2e-'));
process.env.E2E_DATA_DIR = dir;
/** Runs against a real server with its own empty database. Assertions never depend on which tokens the market offers. */
export default defineConfig({
  testDir: 'e2e', timeout: 40_000, workers: 1, reporter: 'line',
  use: { baseURL: `http://127.0.0.1:${PORT}`, launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {} },
  webServer: { command: 'node --import tsx server/src/main.ts', url: `http://127.0.0.1:${PORT}/api/health`, timeout: 60_000, env: { ...(process.env as Record<string, string>), PORT: String(PORT), DATA_DIR: dir, DATABASE_URL: '' } },
});
