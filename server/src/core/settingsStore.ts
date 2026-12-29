import type { Db } from '../db/client.ts';
import { DEFAULT_SETTINGS, SETTING_DEFS, type Settings, settingsPatchSchema } from '../config/settings.ts';

export class SettingsStore {
  private current: Settings = { ...DEFAULT_SETTINGS };
  private listeners: ((s: Settings) => void)[] = [];
  constructor(private readonly db: Db) {}
  get(): Readonly<Settings> { return this.current; }
  onChange(fn: (s: Settings) => void) { this.listeners.push(fn); }

  async load() {
    const known = new Set<string>(SETTING_DEFS.map((d) => d.key));
    const rows = (await this.db.query('select key, value from settings')).filter((r) => known.has(r.key));
    // A stored value that no longer validates falls back to its default instead of breaking startup.
    for (const r of rows) if (settingsPatchSchema.safeParse({ [r.key]: r.value }).success) (this.current as unknown as Record<string, unknown>)[r.key] = r.value;
  }

  /** Only people change settings. Agents propose hypotheses, which a person approves through the API. */
  async update(patch: unknown, actor: string, reason: string | null = null): Promise<Settings> {
    if (!actor.startsWith('human')) throw new Error(`Actor "${actor}" is not allowed to change settings`);
    const parsed = settingsPatchSchema.parse(patch) as Partial<Settings>;
    const next = { ...this.current }; const now = Date.now();
    await this.db.tx(async (q) => {
      for (const [k, v] of Object.entries(parsed)) {
        if (v === undefined) continue;
        const old = (this.current as unknown as Record<string, unknown>)[k];
        if (old === v) continue;
        await q.query('insert into settings (key, value, updated_at) values ($1, $2::jsonb, $3) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at', [k, JSON.stringify(v), now]);
        await q.query('insert into settings_audit (ts, actor, key, old_value, new_value, reason) values ($1, $2, $3, $4::jsonb, $5::jsonb, $6)', [now, actor, k, JSON.stringify(old), JSON.stringify(v), reason]);
        (next as unknown as Record<string, unknown>)[k] = v;
      }
    });
    this.current = next;
    for (const l of this.listeners) l(next);
    return next;
  }
}
