import type { CollisionStatus } from '../../../api/types';
import type { DemoDb, DemoJob } from '../../db/types';
import type { Runtime } from '../../runtime';
import type { DemoApprovedRun, DemoCollision, DemoPart } from '../../seed/clash';
import { isFinal } from '../export';
import { isOpen } from './common';
import { startApprovedRun } from './parts';

// Конвейер коллизий, как на сервере: выгрузка на коллизии закончилась → по успешным моделям запускаются утверждённые прогоны
// их проверок (TriggeredRuns) → прогон сверяет коллизии (CollisionReconciler + CollisionTransitions). Упавшая выгрузка модели
// делает её открытые коллизии «Не проверена».

/** Последняя выгрузка модели на коллизии упала — её слепок в прогон не попадёт. */
function lastExtractFailed(db: DemoDb, modelId: string): boolean {
  const last = db.jobs.filter((j) => j.modelId === modelId && j.moduleKind === 'clash-extract' && j.finishedAt && (j.status === 'Succeeded' || j.status === 'Failed')).sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))[0];
  return last?.status === 'Failed';
}

function event(c: DemoCollision, at: string, text: string, from: CollisionStatus | null, to: CollisionStatus | null, version: number | null) {
  c.feed.push({ at, kind: 'Status', userName: null, text, fromStatus: from, toStatus: to, version, depthMm: null });
  c.updatedAt = at;
}

/** Не выгрузилась модель: открытые коллизии с ней — «Не проверена» (NotFound при ModelUnchecked). */
function markUnchecked(db: DemoDb, job: DemoJob): void {
  const at = job.finishedAt ?? db.now().toISOString();
  const touched = new Set<string>();
  for (const c of db.clash.collisions) {
    if (c.a.modelId !== job.modelId && c.b.modelId !== job.modelId) continue;
    if (!isOpen(c) || c.status === 'Unchecked' || c.status === 'FixedPending') continue;
    event(c, at, 'Модель не выгрузилась — коллизия не проверена', c.status, 'Unchecked', null);
    c.status = 'Unchecked';
    c.foundNow = false;
    touched.add(c.partId);
  }
  for (const id of touched) db.emit('clash-collisions', id);
}

/** Сверка коллизий части по итогам утверждённого прогона. */
export function reconcile(db: DemoDb, part: DemoPart, run: DemoApprovedRun): void {
  const at = run.finishedAt ?? db.now().toISOString();
  run.uncheckedModels = part.modelIds.filter((id) => lastExtractFailed(db, id));
  const unchecked = new Set(run.uncheckedModels);
  const found: DemoCollision[] = [];
  for (const c of db.clash.collisions) {
    if (c.partId !== part.id) continue;
    const modelUnchecked = unchecked.has(c.a.modelId) || unchecked.has(c.b.modelId);
    if (modelUnchecked) {
      if (isOpen(c) && c.status !== 'Unchecked' && c.status !== 'FixedPending') {
        event(c, at, 'Модель не выгрузилась — коллизия не проверена', c.status, 'Unchecked', run.version);
        c.status = 'Unchecked';
        c.foundNow = false;
      }
      continue;
    }
    if (c.scenario === 'gone' && c.status === 'Unchecked') {
      // Элемент из модели убрали: пересечения нет — исправлена.
      event(c, at, 'Элемента больше нет в модели — коллизия исправлена', c.status, 'Fixed', run.version);
      c.status = 'Fixed';
      c.foundNow = false;
      c.scenario = undefined;
      continue;
    }
    if (c.status === 'Fixed' || c.status === 'GoneByRules') continue;
    // Пересечение осталось (Found): «не проверена» и «отмечена исправленной» снова активны, фиктивная остаётся фиктивной.
    const next: CollisionStatus = c.status === 'Fake' ? 'Fake' : 'Active';
    if (next !== c.status) event(c, at, c.status === 'FixedPending' ? 'Отмечена исправленной, но пересечение осталось' : 'Найдена снова', c.status, next, run.version);
    if (c.status === 'New') event(c, at, 'Найдена снова', 'New', 'Active', run.version);
    c.status = next;
    c.foundNow = true;
    c.lastFoundRunId = run.id;
    c.lastFoundVersion = run.version;
    if (c.scenario === 'stays') c.scenario = undefined;
    found.push(c);
  }
  // Изредка прогон находит и новые пересечения — для них уведомления проектировщикам.
  const fresh: DemoCollision[] = [];
  const pool = db.clash.collisions.filter((c) => c.partId === part.id && c.status === 'Fixed');
  const count = db.rng.chance(0.5) ? db.rng.int(1, 2) : 0;
  for (let i = 0; i < count && pool.length; i++) {
    const base = db.rng.pick(pool);
    const shift = db.rng.int(800, 2500);
    const number = Math.max(...db.clash.collisions.filter((c) => c.partId === part.id).map((c) => c.number)) + 1;
    const c: DemoCollision = {
      ...structuredClone(base),
      id: db.rng.uuid(),
      number,
      status: 'New',
      foundNow: true,
      point: [base.point[0] + shift, base.point[1], base.point[2]],
      firstRunId: run.id,
      lastFoundRunId: run.id,
      firstVersion: run.version,
      lastFoundVersion: run.version,
      createdAt: at,
      updatedAt: at,
      takenBy: null,
      takenAt: null,
      seenBy: [],
      feed: [{ at, kind: 'Found', userName: null, text: `Найдена прогоном версии ${run.version}`, fromStatus: null, toStatus: 'New', version: run.version, depthMm: base.depthMm }],
    };
    for (const e of [c.a, c.b]) {
      e.uniqueId = `${db.rng.uuid()}-new`;
      e.min = [e.min[0] + shift, e.min[1], e.min[2]];
      e.max = [e.max[0] + shift, e.max[1], e.max[2]];
    }
    db.clash.collisions.push(c);
    fresh.push(c);
  }
  if (fresh.length) for (const hook of db.onCollisionsFound) hook(db, fresh);
  void found;
}

export function registerClashPipeline({ db }: Runtime): void {
  db.clashReconcile.push(reconcile);
  db.onJobFinished.push((d, job) => {
    if (job.moduleKind !== 'clash-extract') return;
    if (job.status === 'Failed') markUnchecked(d, job);
    // Запуск выгрузки закончился целиком — прогоны проверок, где участвуют выгруженные модели (TriggeredRuns).
    const jobs = d.jobs.filter((j) => j.runId === job.runId);
    if (!jobs.every((j) => j.id === job.id || isFinal(j.status))) return;
    const ok = new Set(jobs.filter((j) => (j.id === job.id ? job.status : j.status) === 'Succeeded').map((j) => j.modelId));
    for (const part of d.clash.parts) {
      if (part.version === 0 || !part.modelIds.some((id) => ok.has(id))) continue;
      if (d.clash.runs.some((r) => r.partId === part.id && (r.state === 'Queued' || r.state === 'Running'))) continue;
      startApprovedRun(d, part, null);
    }
  });
}
