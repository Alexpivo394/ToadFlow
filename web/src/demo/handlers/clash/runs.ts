import type { ApprovedRunSummary, DraftHitView, DraftRunSummary } from '../../../api/types';
import { bundlesOf, type ClashConfig } from '../../../lib/clashConfig';
import type { DemoDb } from '../../db/types';
import { checkKey, n, type DemoApprovedRun, type DemoCollision, type DemoPart } from '../../seed/clash';
import { isOpen, modelName, pairKey } from './common';
import { inSet } from './sets';

// Прогоны движка коллизий в демо: черновика и утверждённой версии. Движка нет — прогон идёт в симуляции за полминуты,
// а находит пересечения, которые уже известны по геометрии данных демо (коллизии части), под правила конфигурации.

export interface DemoDraftRun {
  id: string;
  partId: string;
  state: 'Queued' | 'Running' | 'Succeeded' | 'Failed' | 'Cancelled';
  stage: string | null;
  createdAt: string;
  finishedAt: string | null;
  ticks: number;
  config: ClashConfig;
  hits: DraftHit[];
}

export interface DraftHit {
  number: number;
  collision: DemoCollision;
  setNamesA: string[];
  setNamesB: string[];
  check: string;
  setPairKey: string;
}

const stages = ['Загрузка слепков', 'Широкая фаза', 'Точная проверка', 'Сохранение результата'];
export const runTicks = 24;

/** Пересечения под правила конфигурации: проверка включена, элементы в наборах своих групп, глубина больше допуска. */
export function hitsFor(db: DemoDb, part: DemoPart, config: ClashConfig): DraftHit[] {
  const out: DraftHit[] = [];
  const setsOf = (groupId: string) => config.sets.filter((s) => s.groupId === groupId);
  const groupOf = (discipline: string) => config.groups.find((g) => g.source.disciplines.includes(discipline));
  let number = 0;
  for (const c of db.clash.collisions) {
    if (c.partId !== part.id || c.status === 'Fixed' || c.status === 'GoneByRules') continue;
    const ga = groupOf(c.a.discipline);
    const gb = groupOf(c.b.discipline);
    if (!ga || !gb) continue;
    const cell = config.matrix.find((m) => (m.groupA === ga.id && m.groupB === gb.id) || (m.groupA === gb.id && m.groupB === ga.id));
    if (!cell?.enabled || c.depthMm <= cell.toleranceMm) continue;
    const sa = setsOf(ga.id).filter((s) => inSet(db, c.a, s));
    const sb = setsOf(gb.id).filter((s) => inSet(db, c.b, s));
    if (!sa.length || !sb.length) continue;
    const [ka, kb] = [n(c.a.modelId), n(c.b.modelId)];
    if (bundlesOf(config).some((b) => b.modelKeys.includes(ka) && b.modelKeys.includes(kb))) continue;
    if (config.exclusions.some((e) => sa.some((s) => s.id === e.setA || s.id === e.setB) && sb.some((s) => s.id === e.setA || s.id === e.setB))) continue;
    out.push({ number: ++number, collision: c, setNamesA: sa.map((s) => s.name), setNamesB: sb.map((s) => s.name), check: checkKey(ga.id, gb.id), setPairKey: `${n(sa[0].id)}|${n(sb[0].id)}` });
  }
  return out;
}

export function hitView(db: DemoDb, run: DemoDraftRun, h: DraftHit): DraftHitView {
  const c = h.collision;
  return {
    runId: run.id,
    number: h.number,
    depthMm: c.depthMm,
    x: c.point[0],
    y: c.point[1],
    z: c.point[2],
    modelA: n(c.a.modelId),
    modelNameA: modelName(db, c.a.modelId),
    uniqueIdA: c.a.uniqueId,
    elementIdA: c.a.elementId,
    disciplineA: c.a.discipline,
    setNamesA: h.setNamesA,
    categoryA: c.a.category,
    familyA: c.a.family,
    typeA: c.a.type,
    levelA: c.a.level,
    modelB: n(c.b.modelId),
    modelNameB: modelName(db, c.b.modelId),
    uniqueIdB: c.b.uniqueId,
    elementIdB: c.b.elementId,
    disciplineB: c.b.discipline,
    setNamesB: h.setNamesB,
    categoryB: c.b.category,
    familyB: c.b.family,
    typeB: c.b.type,
    levelB: c.b.level,
    checks: [h.check],
    setPairKey: h.setPairKey,
  };
}

const stats = (elements: number) => ({
  elements,
  triangles: elements * 85,
  candidatePairs: Math.round(elements * 1.7),
  loadSeconds: 6.2,
  broadSeconds: 3.1,
  narrowSeconds: 11.4,
  peakManagedBytes: 1_400_000_000,
  peakWorkingSetBytes: 2_900_000_000,
});

export function draftSummary(run: DemoDraftRun | DemoApprovedRun, queue: number): DraftRunSummary {
  const draft = 'hits' in run;
  const ticks = draft ? run.ticks : ((run as DemoApprovedRun & { ticks?: number }).ticks ?? runTicks);
  return {
    runId: run.id,
    state: run.state,
    stage: run.state === 'Running' ? stages[Math.min(stages.length - 1, Math.floor((ticks / runTicks) * stages.length))] : null,
    hitCount: run.state === 'Succeeded' ? (draft ? run.hits.length : (run.summary?.found ?? null)) : null,
    error: run.state === 'Failed' ? 'Движок остановился' : null,
    createdAt: run.createdAt,
    finishedAt: run.finishedAt,
    stats: run.state === 'Succeeded' ? stats(draft ? run.hits.length * 40 + 12_000 : run.elements) : null,
    queuePosition: run.state === 'Queued' ? queue : null,
    typicalSeconds: runTicks,
  };
}

/** Итог утверждённого прогона по коллизиям части (ApprovedRunSummary). */
export function approvedSummary(db: DemoDb, part: DemoPart, run: DemoApprovedRun): ApprovedRunSummary {
  const mine = db.clash.collisions.filter((c) => c.partId === part.id);
  const found = mine.filter((c) => c.lastFoundRunId === run.id);
  return {
    found: found.length,
    new: mine.filter((c) => c.firstRunId === run.id).length,
    active: found.filter((c) => c.status === 'Active').length,
    returned: found.filter((c) => c.status === 'Returned').length,
    fixed: mine.filter((c) => c.status === 'Fixed' && c.feed.at(-1)?.at === run.finishedAt).length,
    goneByRules: mine.filter((c) => c.status === 'GoneByRules' && c.feed.at(-1)?.at === run.finishedAt).length,
    unchecked: mine.filter((c) => c.status === 'Unchecked').length,
    fake: found.filter((c) => c.status === 'Fake').length,
    reusedPairs: Math.round(found.length * 0.85),
  };
}

/** Шаг симуляции: прогоны идут по очереди — один за другим, как у одного движка. */
export function clashRunsStep(db: DemoDb): void {
  const now = db.now().toISOString();
  const active = [...db.clash.draftRuns, ...db.clash.runs].filter((r) => r.state === 'Queued' || r.state === 'Running').sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const run = active[0] as (DemoDraftRun | (DemoApprovedRun & { ticks?: number })) | undefined;
  if (!run) return;
  if (run.state === 'Queued') run.state = 'Running';
  run.ticks = (run.ticks ?? 0) + 1;
  if (run.ticks % 2 === 0) db.emit('clash-run-progress', run.partId);
  if (run.ticks < runTicks) return;
  run.state = 'Succeeded';
  run.finishedAt = now;
  const part = db.clash.parts.find((p) => p.id === run.partId)!;
  if ('hits' in run) run.hits = hitsFor(db, part, run.config);
  else {
    for (const hook of db.clashReconcile) hook(db, part, run);
    run.summary = approvedSummary(db, part, run);
    db.emit('clash-collisions', part.id);
  }
  db.emit('clash-parts', part.id);
}

export const openCount = (db: DemoDb, partId: string) => db.clash.collisions.filter((c) => c.partId === partId && isOpen(c)).length;
export { pairKey };
