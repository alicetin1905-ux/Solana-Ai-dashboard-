import { useState } from 'react';
import type { Verdict } from '../../../shared/types.ts';
import { useApi } from '../api.ts';
import { CountBars } from '../charts.tsx';
import { ago, pct, words } from '../format.ts';
import { useLab } from '../store.ts';
import { Empty, go, Load, PageHead, Panel, TokenIcon, VerdictTag } from '../ui.tsx';
import { Alerts } from './parts.tsx';

const COLOR: Record<Verdict, string> = { PASS: '#10a37f', CAUTION: '#c98500', REJECT: '#e5484d', UNKNOWN: '#7f8a9e', DATA_DEGRADED: '#7f8a9e' };
const RUG = new Set(['LIQUIDITY_WITHDRAWAL', 'CREATOR_SELL', 'NO_SELL_ROUTE', 'SECURITY_DOWNGRADE', 'TRADE_CLOSED']);
export default function Security() {
  const q = useApi('security', 10_000); const events = useLab((s) => s.events); const [f, setF] = useState<Verdict | null>(null);
  return <><PageHead title="Security and rug monitor" note="Tokens reviewed in the last 24 hours. Pass means no known problem was found; it is never a guarantee." /><Load q={q} h={420}>{(d) => { const vs = Object.keys(COLOR) as Verdict[]; const rows = d.recent.filter((r: any) => !f || r.verdict === f); return <>
    <div className="grid lg:grid-cols-3 gap-4 mb-4"><Panel title="Verdicts" note={`${d.recent.length} tokens`}><div className="h-[200px]"><CountBars data={vs.map((v) => ({ v: v === 'DATA_DEGRADED' ? 'Degraded' : words(v), k: v, n: d.recent.filter((r: any) => r.verdict === v).length }))} x="v" k="n" name="Tokens" colorOf={(x) => COLOR[x.k as Verdict]} /></div></Panel>
      <Panel title="Most common failures">{d.topFails.length ? <ul className="space-y-2">{d.topFails.slice(0, 8).map((x: any) => <li key={x.label} className="flex justify-between gap-3"><span className="text-ink2 truncate">{x.label}</span><span className="num">{x.tokens}</span></li>)}</ul> : <Empty title="No failures recorded" />}</Panel>
      <Panel title="Rug and exit signals"><div className="max-h-[220px] overflow-y-auto"><Alerts items={events.filter((e) => RUG.has(e.type) && e.level !== 'info').slice(0, 30)} /></div></Panel></div>
    <Panel title="Reviewed tokens" flush actions={<div className="flex flex-wrap gap-1.5">{vs.map((v) => <button key={v} className="chip" aria-pressed={f === v} onClick={() => { setF(f === v ? null : v); }}>{words(v)}</button>)}</div>}>{rows.length ? <div className="overflow-x-auto"><table className="tbl"><thead><tr><th>Token</th><th>Verdict</th><th>Main concerns</th><th className="r">Checks answered</th><th className="r">Reviewed</th></tr></thead><tbody>{rows.map((r: any) => <tr key={r.mint} className="click" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') go(`#/token/${r.mint}`); }} onClick={() => { go(`#/token/${r.mint}`); }}><td><span className="flex items-center gap-2 font-medium"><TokenIcon src={r.icon} s={r.symbol} size={22} />{r.symbol}</span></td><td><VerdictTag v={r.verdict} score={r.score} /></td><td className="text-ink2 min-w-[260px] max-w-[70ch]">{r.reason ?? r.concerns ?? 'No significant concern found'}</td><td className="r">{pct(r.confidence * 100, 0)}</td><td className="r whitespace-nowrap">{ago(r.ts)}</td></tr>)}</tbody></table></div> : <Empty title="No reviewed token in this group" />}</Panel></>; }}</Load></>;
}
