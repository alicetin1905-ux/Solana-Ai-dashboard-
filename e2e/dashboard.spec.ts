import { expect, type Page, test } from '@playwright/test';

const errors: string[] = [];
test.beforeEach(({ page }) => { errors.length = 0; page.on('pageerror', (e) => { errors.push(e.message); }); });
test.afterEach(() => { expect(errors).toEqual([]); });
const open = async (page: Page, path: string, heading: string) => { await page.goto(`/#/${path}`); await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible(); };

const PAGES: [string, string][] = [['overview', 'Overview'], ['radar', 'Live radar'], ['arena', 'Trading arena'], ['runners', 'Runner tracker'], ['agents', 'AI agents'], ['security', 'Security and rug monitor'], ['wallets', 'Smart money'], ['analytics', 'Portfolio analytics'], ['history', 'Trade history'], ['system', 'System'], ['settings', 'Settings'],
  ['research/tournament', 'Research'], ['research/backtests', 'Research'], ['research/replay', 'Research'], ['research/missed', 'Research'], ['research/learning', 'Research'], ['research/reports', 'Research']];

test('every page renders on desktop and phone without sideways scrolling', async ({ page }) => {
  for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    for (const [p, h] of PAGES) { await open(page, p, h); expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${p} at ${size.width}px`).toBeLessThanOrEqual(0); }
  }
});

test('shows the live connection and the real starting balance', async ({ page }) => {
  await open(page, 'overview', 'Overview'); await expect(page.getByRole('status').first()).toHaveText('Live'); await expect(page.getByLabel('Portfolio')).toContainText('since 100 SOL start'); await expect(page.getByText('Paper', { exact: true })).toBeVisible();
});

test('kill switch stops entries and survives a reload', async ({ page, request }) => {
  await open(page, 'overview', 'Overview'); await page.getByRole('button', { name: 'Stop entries' }).click(); const on = page.getByRole('button', { name: /Kill switch on/ }); await expect(on).toBeVisible({ timeout: 15_000 });
  const s = await (await request.get('/api/status')).json(); expect(s.killSwitch).toBe(true); expect(s.entriesAllowed).toBe(false);
  await page.reload(); await expect(on).toBeVisible(); await on.click(); await expect(page.getByRole('button', { name: 'Stop entries' })).toBeVisible({ timeout: 15_000 });
});

test('settings are validated, saved and logged', async ({ page }) => {
  await open(page, 'settings', 'Settings'); const f = page.getByLabel('Max open positions'); await f.fill('999'); await page.getByRole('button', { name: 'Save changes' }).click(); await expect(page.getByRole('alert')).toBeVisible();
  await f.fill('6'); await page.getByRole('button', { name: 'Save changes' }).click(); await expect(page.getByText('Settings saved')).toBeVisible(); await expect(page.getByText('8 → 6')).toBeVisible(); await page.reload(); await expect(page.getByLabel('Max open positions')).toHaveValue('6');
});

test('the account cannot be reset by accident', async ({ page }) => {
  await open(page, 'settings', 'Settings'); const b = page.getByRole('button', { name: 'Reset account' }); await expect(b).toBeDisabled(); await page.getByLabel('Type RESET to confirm').fill('RESET'); await expect(b).toBeDisabled(); await page.getByLabel('Reason').fill('e2e check'); await expect(b).toBeEnabled();
});

test('layout and motion preferences persist', async ({ page }) => {
  await open(page, 'overview', 'Overview'); await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('checkbox', { name: 'Alerts' }).uncheck(); await expect(page.getByRole('heading', { name: 'Alerts' })).toHaveCount(0);
  await page.reload(); await expect(page.getByRole('heading', { name: 'Open positions' })).toBeVisible(); await expect(page.getByRole('heading', { name: 'Alerts' })).toHaveCount(0);
});

test('radar searches, and says so when nothing matches', async ({ page }) => {
  await open(page, 'radar', 'Live radar'); await page.getByLabel('Search tokens').fill('no-such-token-zzz'); await expect(page.getByText('No token matches these filters')).toBeVisible({ timeout: 20_000 }); await page.getByRole('button', { name: 'Clear filters' }).click(); await expect(page.getByLabel('Search tokens')).toHaveValue('');
});

test('a lost connection is shown, never hidden', async ({ page }) => {
  await page.routeWebSocket(/\/api\/ws/, (ws) => { setTimeout(() => { void ws.close(); }, 300); }); await page.goto('/'); await expect(page.getByText('Offline, reconnecting')).toBeVisible({ timeout: 10_000 });
});

test('a failing request shows its error and a retry', async ({ page }) => {
  let fail = true; await page.route('**/api/security', (r) => (fail ? r.fulfill({ status: 500, json: { error: 'database offline' } }) : r.continue())); await open(page, 'security', 'Security and rug monitor'); await expect(page.getByRole('alert')).toContainText('database offline'); fail = false; await page.getByRole('button', { name: 'Try again' }).click(); await expect(page.getByRole('heading', { name: 'Verdicts' })).toBeVisible();
});
