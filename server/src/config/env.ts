import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

if (existsSync('.env')) process.loadEnvFile('.env');

const str = (k: string, d = '') => (process.env[k]?.trim() || d);
const num = (k: string, d: number) => {
  const raw = str(k);
  if (!raw) return d;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Environment variable ${k} must be a non-negative number, got "${raw}"`);
  return n;
};

const jupiterKey = str('JUPITER_API_KEY');

export const env = {
  host: str('HOST', '127.0.0.1'),
  port: num('PORT', 8787),
  apiToken: str('API_TOKEN'),
  /** exact names under which a private proxy on this machine, such as Tailscale Serve, may pass on requests */
  allowedHosts: str('ALLOWED_HOSTS').toLowerCase().split(',').map((h) => h.trim()).filter(Boolean),
  logLevel: str('LOG_LEVEL', 'info'),
  databaseUrl: str('DATABASE_URL'),
  dataDir: resolve(str('DATA_DIR', './data')),
  /** where daily backups go; empty = the backups folder inside DATA_DIR */
  backupDir: str('BACKUP_DIR') && resolve(str('BACKUP_DIR')),
  /** secret ntfy channel for phone messages; empty = off */
  ntfyTopic: str('NTFY_TOPIC'),
  ntfyUrl: str('NTFY_URL', 'https://ntfy.sh').replace(/\/+$/, ''),
  jupiterKey,
  jupiterRpm: num('JUPITER_RPM', jupiterKey ? 60 : 30),
  rpcUrl: str('SOLANA_RPC_URL', 'https://api.mainnet-beta.solana.com'),
  rpcRpm: num('SOLANA_RPC_RPM', 60),
  geckoRpm: num('GECKOTERMINAL_RPM', 5),
  rugcheckRpm: num('RUGCHECK_RPM', 12),
  dexscreenerRpm: num('DEXSCREENER_RPM', 200),
  anthropicModel: str('ANTHROPIC_MODEL'),
  llmMaxCallsPerHour: num('LLM_MAX_CALLS_PER_HOUR', 12),
} as const;

export const isLoopback = (host: string) => ['127.0.0.1', 'localhost', '::1'].includes(host);
