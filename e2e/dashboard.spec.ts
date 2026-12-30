import { expect, type Page, test } from '@playwright/test';

const errors: string[] = [];
test.beforeEach(async ({ page }, info) => { errors.length = 0; if (!info.title.startsWith('start-up')) await page.addInitScript(() => { sessionStorage.setItem('lab.booted', '1'); }); page.on('pageerror', (e) => { errors.push(e.message); }); });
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
  await open(page, 'overview', 'Overview'); await expect(page.getByRole('status').first()).toHaveText('Live'); await expect(page.getByLabel('Portfolio')).toContainText('since 20 SOL start'); await expect(page.getByText('Paper', { exact: true })).toBeVisible();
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
  await open(page, 'overview', 'Overview'); await page.getByRole('button', { name: 'Tiles' }).click(); await page.getByRole('button', { name: 'Layout' }).click(); await page.getByRole('checkbox', { name: 'Alerts' }).uncheck(); await expect(page.getByRole('heading', { name: 'Alerts' })).toHaveCount(0);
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

test('start-up plays once per tab and ends on the dashboard', async ({ page }) => {
  await page.goto('/'); const boot = page.getByRole('dialog', { name: 'Starting up' }); await expect(boot).toBeVisible(); await expect(boot.getByRole('heading', { name: 'AI Trading Command Center' })).toBeVisible(); await expect(boot.getByText('Connected', { exact: true })).toBeVisible();
  await expect(boot).toHaveCount(0, { timeout: 16_000 }); await expect(page.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible(); await page.reload(); await expect(page.getByRole('button', { name: 'Stop entries' })).toBeVisible(); await expect(boot).toHaveCount(0);
});

test('start-up can be skipped, replayed and switched off', async ({ page, context }) => {
  await page.goto('/#/settings'); const boot = page.getByRole('dialog', { name: 'Starting up' }); await page.getByRole('button', { name: 'Skip' }).click(); await expect(boot).toHaveCount(0, { timeout: 3000 });
  await page.getByRole('button', { name: 'Play start-up animation' }).click(); await expect(boot).toBeVisible(); await page.keyboard.press('Escape'); await expect(boot).toHaveCount(0, { timeout: 3000 });
  await page.getByRole('checkbox', { name: 'Start-up animation' }).uncheck(); const tab = await context.newPage(); await tab.goto('/'); await expect(tab.getByRole('heading', { level: 1, name: 'Overview' })).toBeVisible(); await expect(tab.getByRole('dialog')).toHaveCount(0);
});

test('start-up does not claim success without a server', async ({ page }) => {
  await page.routeWebSocket(/\/api\/ws/, (ws) => { void ws.close(); }); await page.goto('/'); await expect(page.getByText('Server not reachable')).toBeVisible({ timeout: 16_000 }); await expect(page.getByText('All set')).toHaveCount(0); await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 5000 });
});
test('the overview shows every tile on one screen and pulses only for real data', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 }); await open(page, 'overview', 'Overview'); await page.getByRole('button', { name: 'Tiles' }).click(); await expect(page.getByLabel('Portfolio')).toContainText('SOL start');
  const tiles = page.locator('.tile'); await expect(tiles).toHaveCount(12); for (const t of await tiles.all()) { const r = (await t.boundingBox())!; expect(r.y + r.height).toBeLessThanOrEqual(900); }
  await expect(page.locator('[data-pulse]').first()).toBeAttached({ timeout: 25_000 });
  await page.getByRole('link', { name: 'Token radar' }).click(); await expect(page.getByRole('heading', { level: 1, name: 'Live radar' })).toBeVisible();
});

const AGENTS = ['Discovery', 'Alpha research', 'Creator checks', 'Smart money', 'Security', 'Risk manager', 'Entry', 'Capital recovery', 'Runner', 'Learning', 'Reporting'];
test('the 3D overview shows the market agent and all agents on one screen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 }); await open(page, 'overview', 'Overview'); await expect(page.getByRole('heading', { name: 'Market agent' })).toBeVisible();
  const tags = page.locator('.space-agent'); await expect(tags).toHaveCount(AGENTS.length); await expect(tags.first()).toHaveAttribute('style', /translate/);
  for (const name of AGENTS) { const r = (await tags.filter({ hasText: name }).first().boundingBox())!; expect(r.x, name).toBeGreaterThanOrEqual(212); expect(r.x + r.width, name).toBeLessThanOrEqual(1440); expect(r.y + r.height, name).toBeLessThanOrEqual(900); }
  await expect(page.getByText(/market agent: /i)).toBeVisible({ timeout: 25_000 });
  await tags.filter({ hasText: 'Risk manager' }).dispatchEvent('click'); await expect(page.getByRole('dialog')).toContainText('Veto: cannot be overridden');
});
test('without 3D graphics the overview falls back to tiles and says so', async ({ page }) => {
  await page.addInitScript(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...a: any[]) { return String(a[0]).startsWith('webgl') ? null : (get as any).apply(this, a); } as any; });
  await open(page, 'overview', 'Overview'); await expect(page.getByText('This browser cannot draw the 3D view')).toBeVisible(); await expect(page.locator('.tile')).toHaveCount(12);
});

test('can be added to a phone home screen with its own icon', async ({ page, request }) => {
  await open(page, 'overview', 'Overview'); const icon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href'); const m = await (await request.get((await page.locator('link[rel="manifest"]').getAttribute('href'))!)).json(); expect(m.display).toBe('standalone');
  for (const src of [icon!, ...m.icons.map((i: { src: string }) => i.src)]) expect((await request.get(src)).headers()['content-type'], src).toBe('image/png');
});

test('on the overview a notice hides no agent, and five positions fit', async ({ page }) => {
  // Invented positions and notices, only in this browser: the test is about the layout.
  const list = Array.from({ length: 5 }, (_, i) => ({ id: i + 1, mint: `M${i}`, symbol: `COIN${i}`, state: 'OPEN_UNRECOVERED', strategy: 'first_pullback', openedAt: Date.now() - 6e6, costSol: 0.5, realizedSol: 0, unrealizedSol: 0.05, multiple: 1.1, markSol: 0.55, markAt: Date.now(), markBasis: 'jupiter quote', runnerStartedAt: null }));
  await page.routeWebSocket(/api\/ws/, (ws) => { const s = ws.connectToServer(); s.onMessage((m) => { const j = JSON.parse(String(m)); ws.send(j.t === 'positions' ? JSON.stringify({ t: 'positions', d: list }) : m); }); setTimeout(() => { for (const id of [1, 2]) ws.send(JSON.stringify({ t: 'event', d: { id: 9e6 + id, ts: Date.now(), level: 'critical', type: 'TEST', message: `Layout notice ${id} `.repeat(8), mint: null } })); }, 3000); });
  await page.setViewportSize({ width: 1440, height: 900 }); await open(page, 'overview', 'Overview'); await expect(page.locator('.notice')).toHaveCount(1); await expect(page.locator('.notice')).toContainText('+1 more'); await expect(page.locator('.pos-card')).toHaveCount(5);
  const r = await page.evaluate(() => { const box = (e: Element) => e.getBoundingClientRect(); const n = box(document.querySelector('.notice')!); const l = document.querySelector('.pos-list')!; return { hit: [...document.querySelectorAll('.space-agent, .space-card, main button')].filter((e) => { const a = box(e); return a.left < n.right && n.left < a.right && a.top < n.bottom && n.top < a.bottom; }).length, hidden: l.scrollHeight - l.clientHeight }; });
  expect(r).toEqual({ hit: 0, hidden: 0 }); await page.getByRole('button', { name: 'Dismiss' }).click(); await expect(page.locator('.notice')).not.toContainText('more'); await expect(page.locator('.notice')).toHaveCount(0, { timeout: 20_000 });
});
