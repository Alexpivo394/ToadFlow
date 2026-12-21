import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRuntime, resetRuntime, type Runtime } from '../runtime';

let rt: Runtime;
let clock: number;

/** Часы демо, которые идут на секунду за тик. */
function ticks(n: number) {
  for (let i = 0; i < n; i++) {
    clock += 1000;
    rt.sim.tick();
  }
}

describe('симуляция фермы', () => {
  beforeEach(() => {
    rt = resetRuntime();
    clock = rt.db.now().getTime();
    rt.db.now = () => new Date(clock);
  });

  it('задание проходит путь Queued → Running → финал и публикует события', () => {
    const seen = vi.fn();
    getRuntime().bus.subscribe('/hubs/ui', seen);
    const queued = rt.db.jobs.find((j) => j.status === 'Queued' && j.revitYear === 2023)!;
    const statuses = new Set<string>();
    for (let i = 0; i < 400 && !['Succeeded', 'Warning', 'Failed', 'Cancelled'].includes(queued.status); i++) {
      ticks(1);
      statuses.add(queued.status);
    }
    expect(statuses.has('Running')).toBe(true);
    expect(['Succeeded', 'Warning', 'Failed']).toContain(queued.status);
    expect(queued.finishedAt).not.toBeNull();
    expect(rt.db.jobLogs.get(queued.id)?.length).toBeGreaterThan(2);
    expect(seen).toHaveBeenCalledWith('changed', 'jobs', queued.id);
  });

  it('агент на доработке не берёт новое', () => {
    const ws4 = rt.db.agents.find((a) => a.machineName === 'WS-04')!;
    ticks(300);
    expect(rt.db.jobs.some((j) => j.agentId === ws4.id && j.startedAt && Date.parse(j.startedAt) > clock - 300_000)).toBe(false);
  });

  it('экземпляров не больше лимита агента', () => {
    for (let i = 0; i < 50; i++) {
      ticks(7);
      for (const a of rt.db.agents)
        for (const l of a.limits) expect(a.instances.filter((x) => x.year === l.year).length).toBeLessThanOrEqual(l.maxInstances);
    }
  });

  it('10 000 тиков: очередь не кончается надолго и не разрастается, история не пухнет', () => {
    const jobsBefore = rt.db.jobs.length;
    let maxQueued = 0;
    let emptyRun = 0;
    let longestEmpty = 0;
    for (let i = 0; i < 10_000; i++) {
      ticks(1);
      const q = rt.db.jobs.filter((j) => j.status === 'Queued').length;
      if (i > 300) maxQueued = Math.max(maxQueued, q);
      emptyRun = q === 0 ? emptyRun + 1 : 0;
      longestEmpty = Math.max(longestEmpty, emptyRun);
    }
    expect(maxQueued).toBeLessThanOrEqual(60);
    expect(longestEmpty).toBeLessThan(120);
    expect(rt.db.jobs.length).toBeLessThan(jobsBefore * 1.3);
  }, 60_000);

  it('stop() — тики прекращаются', () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(rt.sim, 'tick');
    rt.sim.start();
    vi.advanceTimersByTime(3000);
    rt.sim.stop();
    vi.advanceTimersByTime(3000);
    expect(spy).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});
