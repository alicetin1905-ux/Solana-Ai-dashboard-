import { describe, expect, it } from 'vitest';
import type { AgentStatus, PortfolioDto, SystemStatus } from '../../shared/types.ts';
import { bootChecks, type BootInput } from '../../web/src/Boot.tsx';

const src = (status: string, critical = true) => ({ name: 'x', status, critical });
const input = (st: object = {}, o: Partial<BootInput> = {}): BootInput => ({ conn: 'live', status: { sources: [src('ok'), src('ok'), src('down', false)], universe: 5, entriesAllowed: true, entryBlockers: [], killSwitch: false, ...st } as unknown as SystemStatus, agents: [{ state: 'Idle' }] as unknown as AgentStatus[], portfolio: { equitySol: 20 } as PortfolioDto, ...o });
const level = (i: BootInput, label: string) => bootChecks(i).find((c) => c.label === label)!.level;

describe('start-up checks', () => {
  it('nothing is ready before the server has answered', () => { expect(bootChecks({ conn: 'connecting', status: null, agents: [], portfolio: null }).every((c) => c.level === 'wait')).toBe(true); });
  it('everything is ready only when each part says so', () => { expect(bootChecks(input()).every((c) => c.level === 'ok')).toBe(true); });
  it('a failing main source is a warning, an unused one is still waiting', () => { expect(level(input({ sources: [src('ok'), src('down')] }), 'Market data')).toBe('warn'); expect(level(input({ sources: [src('ok'), src('idle')] }), 'Market data')).toBe('wait'); });
  it('shows the kill switch and an agent error', () => { expect(level(input({ entriesAllowed: false, killSwitch: true }), 'Risk control')).toBe('warn'); expect(level(input({}, { agents: [{ state: 'Error' }] as unknown as AgentStatus[] }), 'AI agents')).toBe('warn'); });
});
