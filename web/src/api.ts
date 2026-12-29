import { useCallback, useEffect, useRef, useState } from 'react';

const KEY = 'lab.token';
export const getToken = () => localStorage.getItem(KEY) ?? '';
export const setToken = (t: string) => { localStorage.setItem(KEY, t); };
export class ApiError extends Error { constructor(readonly status: number, message: string) { super(message); } }
export const needToken = new EventTarget();

export async function api<T = any>(path: string, o: { method?: string; body?: unknown } = {}): Promise<T> {
  const t = getToken(); const write = !!o.method && o.method !== 'GET';
  let r: Response;
  try { r = await fetch(`/api/${path}`, { method: o.method, headers: { ...(write ? { 'content-type': 'application/json' } : {}), ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: write ? JSON.stringify(o.body ?? {}) : undefined }); } catch { throw new ApiError(0, 'The lab server is not reachable'); }
  if (r.status === 401) needToken.dispatchEvent(new Event('need'));
  const text = await r.text(); let b: any = null; try { b = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
  if (!r.ok) throw new ApiError(r.status, b?.error ?? `Request failed (${r.status})`);
  return b as T;
}

export interface Loaded<T> { data: T | null; error: string | null; loading: boolean; at: number | null; reload: () => void }
/** Fetches and optionally polls. Old data stays visible while refreshing or when a refresh fails. */
export function useApi<T = any>(path: string | null, everyMs = 0): Loaded<T> {
  const [s, set] = useState<{ path: string | null; data: T | null; error: string | null; at: number | null }>({ path: null, data: null, error: null, at: null }); const [n, bump] = useState(0); const live = useRef(true);
  useEffect(() => {
    live.current = true; if (!path) return; let stop = false; let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      try { const data = await api<T>(path); if (!stop) set({ path, data, error: null, at: Date.now() }); } catch (e) { if (!stop) set((p) => ({ path, data: p.path === path ? p.data : null, error: (e as Error).message, at: p.at })); }
      if (!stop && everyMs) timer = setTimeout(run, document.hidden ? everyMs * 4 : everyMs);
    };
    void run(); return () => { stop = true; clearTimeout(timer); };
  }, [path, everyMs, n]);
  const mine = s.path === path;
  return { data: mine ? s.data : null, error: mine ? s.error : null, loading: !!path && !mine, at: s.at, reload: useCallback(() => { bump((x) => x + 1); }, []) };
}
