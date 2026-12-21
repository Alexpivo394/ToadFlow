import { beforeEach, describe, expect, it } from 'vitest';
import type { CommandsView, MachinesView, SummaryView, WaitsView } from '../../pages/usage/api';
import { resetRuntime } from '../runtime';
import { setLatency } from '../server/http';
import { call } from './testkit';

setLatency(0);

describe('аналитика работы', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('сводка, ожидания, машины, команды отвечают в формах types', async () => {
    const s = (await call('GET', '/api/usage/summary')).body as SummaryView;
    expect(s.totals.people).toBeGreaterThan(20);
    expect(s.slowMachines.length).toBeGreaterThan(0);
    const w = (await call('GET', '/api/usage/waits?group=machine&kind=Open')).body as WaitsView;
    expect(w.rows[0].medianMs).toBeGreaterThan(0);
    const m = (await call('GET', '/api/usage/machines')).body as MachinesView;
    expect(m.rows).toHaveLength(32);
    const c = (await call('GET', '/api/usage/commands?source=ToadTools')).body as CommandsView;
    expect(c.rows.every((r) => r.source === 'ToadTools')).toBe(true);
  });

  it('период сужает выборку', async () => {
    const all = (await call('GET', '/api/usage/summary?period=30d')).body as SummaryView;
    const week = (await call('GET', '/api/usage/summary?period=7d')).body as SummaryView;
    expect(week.totals.waitMs).toBeLessThan(all.totals.waitMs);
  });

  it('старые машины на HDD медленнее открывают модели', async () => {
    const m = (await call('GET', '/api/usage/machines')).body as MachinesView;
    const hdd = m.rows.filter((r) => r.diskKind === 'Hdd').map((r) => r.openMedianMs ?? 0);
    const ssd = m.rows.filter((r) => r.diskKind === 'Ssd').map((r) => r.openMedianMs ?? 0);
    expect(Math.min(...hdd)).toBeGreaterThan(Math.min(...ssd));
  });
});
