import { beforeEach, describe, expect, it } from 'vitest';
import type { MySummary, OverviewView } from '../../api/types';
import { mineToFix } from '../handlers/clash/common';
import { call } from '../handlers/testkit';
import { getRuntime, resetRuntime, setRole, type Runtime } from '../runtime';
import { setLatency } from '../server/http';

setLatency(0);
let rt: Runtime;
let clock: number;

function ticks(n: number) {
  for (let i = 0; i < n; i++) {
    clock += 1000;
    rt.sim.tick();
  }
}

describe('конвейер коллизий: сценарий ТЗ', () => {
  beforeEach(() => {
    rt = resetRuntime();
    clock = rt.db.now().getTime();
    rt.db.now = () => new Date(clock);
  });

  it('повтор упавшей модели: задание проходит, коллизия Орлова снова активна, две исправлены, сводки согласованы', async () => {
    const db = rt.db;
    const failed = db.jobs.find((j) => j.modelName === 'СПИ_ЖКС_К2_ОВ.rvt' && j.status === 'Failed' && j.moduleKind === 'clash-extract')!;
    const scenario = db.clash.collisions.filter((c) => c.scenario);
    expect(scenario.map((c) => c.status)).toEqual(['Unchecked', 'Unchecked', 'Unchecked']);
    const stays = scenario.find((c) => c.scenario === 'stays')!;
    const gone = scenario.filter((c) => c.scenario === 'gone');
    const known = new Set(db.clash.collisions.map((c) => c.id));
    setRole('Designer');
    const before = (await call('GET', '/api/clash/my/summary')).body as MySummary;
    setRole('Operator');
    const r = await call('POST', `/api/jobs/${failed.id}/retry`);
    expect(r.status).toBe(200);
    const retried = () => db.jobs.find((j) => j.runId === r.body.runId)!;
    for (let i = 0; i < 900 && !(retried().status === 'Succeeded' && scenario[0].status !== 'Unchecked'); i++) ticks(1);
    expect(retried().status).toBe('Succeeded');
    expect(stays.status).toBe('Active');
    expect(gone.map((c) => c.status)).toEqual(['Fixed', 'Fixed']);
    setRole('Designer');
    const after = (await call('GET', '/api/clash/my/summary')).body as MySummary;
    // Прогон мог найти и новые пересечения в разделах Орлова — они честно прибавляются к «исправить мне».
    const orlov = db.users.find((u) => u.id === db.demoUsers.Designer)!;
    const fresh = db.clash.collisions.filter((c) => !known.has(c.id) && mineToFix(c, orlov.disciplines ?? [])).length;
    expect(after.toFix - fresh).toBe(before.toFix - 2);
    setRole('Admin');
    const o = (await call('GET', '/api/overview')).body as OverviewView;
    // Плитка коллизий «Обзора» считает те же открытые коллизии, что и списки.
    const open = db.clash.collisions.filter((c) => ['New', 'Active', 'Returned', 'FixedPending', 'Unchecked'].includes(c.status)).length;
    expect(o.tiles.find((t) => t.module === 'clash')?.value).toBe(String(open));
    void getRuntime;
  });

  it('упавшая выгрузка модели переводит её открытые коллизии в «Не проверена»', () => {
    const db = rt.db;
    const model = db.models.find((m) => db.clash.collisions.some((c) => c.status === 'Active' && c.a.modelId === m.id))!;
    db.models.find((m) => m.id === model.id)!.fragility = 1;
    const job = db.jobs.find((j) => j.moduleKind === 'clash-extract' && j.modelId === model.id)!;
    for (const hook of db.onJobFinished) hook(db, { ...job, status: 'Failed', note: 'Нет доступа к файлу', finishedAt: db.now().toISOString() });
    expect(db.clash.collisions.filter((c) => c.a.modelId === model.id && c.status === 'Active')).toHaveLength(0);
    expect(db.clash.collisions.some((c) => c.a.modelId === model.id && c.status === 'Unchecked')).toBe(true);
  });
});
