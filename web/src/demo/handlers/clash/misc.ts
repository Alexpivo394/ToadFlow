import type {
  AttentionItem,
  CheckView,
  ClashAnalyticsView,
  ClashModelView,
  ClashOverview,
  ClashProjectView,
  ClashSnapshotView,
  ModelCatalog,
  OverviewTile,
  ProjectModelView,
} from '../../../api/types';
import { createRng } from '../../db/rng';
import { journal } from '../../db/journal';
import { DAY_MS } from '../../db/time';
import type { DemoDb, DemoJob, DemoModel } from '../../db/types';
import type { Runtime } from '../../runtime';
import { n, type DemoPart } from '../../seed/clash';
import { hash } from '../../seed/loi';
import { error, json } from '../../server/http';
import { countByDay, plural } from '../overview';
import { isOpen, stuck } from './common';

// Коллизии вокруг проверок: проекты, модели и слепки, каталог, проверки для отработки, сводка, «Обзор» модуля.
// Сверка с сервером: Clash/ClashEndpoints.cs, Projects/ProjectEndpoints.cs, Collisions/CheckEndpoints.cs,
// Analytics/AnalyticsEndpoints.cs, Overview/OverviewEndpoints.cs (модуля), Engine/EngineEndpoints.cs.

/** Слепок модели — успешная выгрузка на коллизии (сам слепок хранить незачем: всё о нём выводится из задания). */
export function snapshotOf(db: DemoDb, job: DemoJob): ClashSnapshotView {
  const r = createRng(hash(job.id));
  const m = db.models.find((x) => x.id === job.modelId)!;
  const elements = Math.round(m.sizeMb * 22 + r.int(500, 3000));
  return {
    id: job.id,
    extractedAt: job.finishedAt!,
    revitYear: job.revitYear ?? m.revitYear,
    viewName: 'Navisworks',
    elements,
    triangles: elements * r.int(40, 120),
    inventory: elements + r.int(100, 900),
    geometryBytes: Math.round(m.sizeMb * 0.6 * 1_048_576),
    parametersBytes: Math.round(m.sizeMb * 0.15 * 1_048_576),
    jobId: job.id,
  };
}

export function snapshotsOf(db: DemoDb, modelId: string): ClashSnapshotView[] {
  return db.jobs
    .filter((j) => j.modelId === modelId && j.moduleKind === 'clash-extract' && j.status === 'Succeeded' && j.finishedAt)
    .sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))
    .slice(0, db.clash.settings.keepSnapshots)
    .map((j) => snapshotOf(db, j));
}

const disciplineOf = (part: DemoPart | null, m: DemoModel) => part?.disciplineOverrides[m.id] ?? m.discipline;

const clashModels = (db: DemoDb) => db.models.filter((m) => db.jobs.some((j) => j.modelId === m.id && j.moduleKind === 'clash-extract'));

function stale(db: DemoDb, latest: ClashSnapshotView | null): boolean {
  return !latest || Date.parse(latest.extractedAt) < db.now().getTime() - db.clash.settings.staleDays * DAY_MS;
}

export function checkView(db: DemoDb, p: DemoPart): CheckView {
  const runs = db.clash.runs.filter((r) => r.partId === p.id && r.state === 'Succeeded');
  const last = runs.at(-1);
  return {
    partId: p.id,
    name: p.name,
    object: p.object,
    part: p.part,
    version: p.version,
    lastRunAt: last?.finishedAt ?? null,
    lastRun: last?.summary ?? null,
    open: db.clash.collisions.filter((c) => c.partId === p.id && isOpen(c)).length,
    models: p.modelIds
      .map((id) => db.models.find((m) => m.id === id)!)
      .map((m) => ({ modelId: m.id, name: m.name.replace(/\.rvt$/i, ''), discipline: disciplineOf(p, m) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function overview(db: DemoDb): ClashOverview {
  const now = db.now().getTime();
  const notUploaded = db.clash.parts.flatMap((p) =>
    p.modelIds
      .map((id) => db.models.find((m) => m.id === id)!)
      .filter((m) => {
        const last = db.jobs.filter((j) => j.modelId === m.id && j.moduleKind === 'clash-extract' && j.finishedAt).sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))[0];
        return last?.status === 'Failed';
      })
      .map((m) => ({ partId: p.id, partName: p.name, modelId: m.id, modelName: m.name.replace(/\.rvt$/i, ''), reason: 'последняя выгрузка упала' })),
  );
  const unchecked = db.clash.parts
    .map((p) => ({ p, count: db.clash.collisions.filter((c) => c.partId === p.id && c.status === 'Unchecked').length }))
    .filter((x) => x.count > 0)
    .map(({ p, count }) => ({ partId: p.id, name: p.name, object: p.object, count, reason: `${count} ${plural(count, 'коллизия', 'коллизии', 'коллизий')} не проверено: модель не выгрузилась` }));
  const stuckDays = db.clash.settings.overview.stuckDays;
  const stuckParts = db.clash.parts
    .map((p) => ({ p, count: db.clash.collisions.filter((c) => c.partId === p.id && stuck(c, now, stuckDays)).length }))
    .filter((x) => x.count > 50)
    .map(({ p, count }) => ({ partId: p.id, name: p.name, object: p.object, count, reason: `висят дольше ${stuckDays} дней` }));
  return {
    notUploaded,
    runFailed: [],
    noRecentRun: [],
    unchecked,
    spike: [],
    stuck: stuckParts,
    noSchedule: [],
    agentsOffline: null,
    checks: db.clash.parts.length,
  };
}

function analytics(db: DemoDb, q: URLSearchParams): ClashAnalyticsView {
  const now = db.now().getTime();
  const to = q.get('to') ? Date.parse(q.get('to')!) : now;
  const from = q.get('from') ? Date.parse(q.get('from')!) : to - 30 * DAY_MS;
  const object = q.get('object');
  const partId = q.get('part') ?? q.get('partId');
  const parts = db.clash.parts.filter((p) => (!object || p.object === object) && (!partId || p.id === partId));
  const ids = new Set(parts.map((p) => p.id));
  const all = db.clash.collisions.filter((c) => ids.has(c.partId));
  const open = all.filter(isOpen);
  const undecided = open.filter((c) => c.assignee === 'Both');
  const disciplines = [...new Set(open.flatMap((c) => [c.a.discipline, c.b.discipline]))].sort((a, b) => a.localeCompare(b, 'ru'));
  const age = (c: (typeof open)[number]) => (now - Date.parse(c.createdAt)) / DAY_MS;
  const stuckDays = Number(q.get('stuckDays') ?? db.clash.settings.overview.stuckDays) || 14;
  const statusAt = (c: (typeof all)[number], at: number) => c.feed.filter((f) => f.toStatus && Date.parse(f.at) <= at).at(-1)?.toStatus ?? (Date.parse(c.createdAt) <= at ? 'New' : null);
  const days = Math.max(1, Math.round((to - from) / DAY_MS));
  const series = Array.from({ length: Math.min(days, 90) + 1 }, (_, i) => {
    const at = from + i * Math.max(1, Math.floor(days / 90)) * DAY_MS;
    const count = all.filter((c) => {
      const s = statusAt(c, at);
      return s !== null && ['New', 'Active', 'Returned', 'FixedPending', 'Unchecked'].includes(s);
    }).length;
    return { date: new Date(at).toISOString().slice(0, 10), open: count };
  });
  const inPeriod = (at: string) => Date.parse(at) >= from && Date.parse(at) <= to;
  return {
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    current: {
      open: open.length,
      fake: all.filter((c) => c.status === 'Fake').length,
      fakeShare: all.length ? all.filter((c) => c.status === 'Fake').length / all.length : 0,
      undecided: undecided.length,
      byDiscipline: disciplines.map((d) => ({
        discipline: d,
        assigned: open.filter((c) => (c.assignee === 'SideA' && c.a.discipline === d) || (c.assignee === 'SideB' && c.b.discipline === d)).length,
        undecided: undecided.filter((c) => c.a.discipline === d || c.b.discipline === d).length,
      })),
      ageBuckets: [
        { label: 'до недели', count: open.filter((c) => age(c) < 7).length },
        { label: '1–4 недели', count: open.filter((c) => age(c) >= 7 && age(c) < 28).length },
        { label: '1–3 месяца', count: open.filter((c) => age(c) >= 28 && age(c) < 90).length },
        { label: 'старше 3 месяцев', count: open.filter((c) => age(c) >= 90).length },
      ],
    },
    period: {
      new: all.filter((c) => inPeriod(c.createdAt)).length,
      fixed: all.filter((c) => c.feed.some((f) => f.toStatus === 'Fixed' && inPeriod(f.at))).length,
      returned: all.filter((c) => c.feed.some((f) => f.toStatus === 'Returned' && inPeriod(f.at))).length,
    },
    series,
    lagging: parts
      .map((p) => {
        const mine = open.filter((c) => c.partId === p.id);
        return {
          key: p.name,
          open: mine.length,
          growth: mine.filter((c) => Date.parse(c.createdAt) >= to - 7 * DAY_MS).length,
          stuck: mine.filter((c) => stuck(c, now, stuckDays)).length,
          partId: p.id,
        };
      })
      .sort((a, b) => b.open - a.open),
    stuckDays,
  };
}

function clashTile(db: DemoDb): OverviewTile {
  const open = db.clash.collisions.filter(isOpen);
  const now = db.now().getTime();
  const fresh = open.filter((c) => Date.parse(c.createdAt) >= now - DAY_MS).length;
  const stuckCount = open.filter((c) => stuck(c, now, db.clash.settings.overview.stuckDays)).length;
  return {
    module: 'clash',
    value: String(open.length),
    label: 'открытых',
    trend: fresh ? `▲ ${fresh}` : null,
    lines: [`проверок: ${db.clash.parts.length}`, `висят: ${stuckCount}`],
    link: '/clash/checks',
    series: countByDay(db, db.clash.collisions.filter((c) => c.feed.some((f) => f.toStatus === 'Fixed')).map((c) => Date.parse(c.updatedAt))),
    highlight: fresh ? `${fresh} ${plural(fresh, 'новая коллизия', 'новые коллизии', 'новых коллизий')} за сутки` : null,
  };
}

function clashAttention(db: DemoDb): AttentionItem[] {
  return overview(db).unchecked.map((p) => ({ level: 'Problem' as const, text: `${p.name}: ${p.reason}`, link: `/clash/checks/${p.partId}`, module: 'clash', minRole: 'Viewer' as const }));
}

export function registerClashMisc({ db, router }: Runtime): void {
  db.overview.push({
    module: 'clash',
    tile: clashTile,
    attention: clashAttention,
    personal: (d, user) => {
      if (user.role !== 'Designer' || !(user.disciplines ?? []).length) return [];
      const mine = d.clash.collisions.filter((c) => isOpen(c) && (user.disciplines ?? []).some((x) => x === c.a.discipline || x === c.b.discipline) && !c.seenBy.includes(user.id));
      return [{ module: 'clash', text: 'Коллизии: новые в моих разделах', link: '/clash/my', tone: 'Action' as const, count: mine.length }];
    },
  });

  const member = { role: 'Member' as const };
  router.on('GET', '/api/clash/checks', () => json([...db.clash.parts].sort((a, b) => a.object.localeCompare(b.object, 'ru') || a.name.localeCompare(b.name, 'ru')).map((p) => checkView(db, p))), member);
  router.on('GET', '/api/clash/checks/:id', ({ params }) => {
    const p = db.clash.parts.find((x) => x.id === params.id);
    return p ? json(checkView(db, p)) : error(404, 'Не найдено');
  }, member);
  router.on('GET', '/api/clash/analytics', ({ query }) => json(analytics(db, query)), member);
  router.on('GET', '/api/clash/overview', () => json(overview(db)), { role: 'Operator' });
  router.on('GET', '/api/clash/engine/status', () => json({ lastSeenAt: new Date(db.now().getTime() - 3000).toISOString(), serverStartedAt: db.serverStartedAt, queued: db.clash.runs.filter((r) => r.state === 'Queued').length }));

  router.on('GET', '/api/clash/projects', () => {
    const models = clashModels(db);
    const names = [...new Set(models.map((m) => m.folder))];
    const list: ClashProjectView[] = names.map((name) => ({
      object: name,
      name,
      parts: db.clash.parts.filter((p) => p.object === name).length,
      models: models.filter((m) => m.folder === name).length,
    }));
    return json(list.sort((a, b) => a.name.localeCompare(b.name, 'ru')));
  });
  router.on('GET', '/api/clash/projects/models', ({ query }) => {
    const object = query.get('object');
    const list: ProjectModelView[] = clashModels(db)
      .filter((m) => !object || m.folder === object)
      .map((m) => {
        const snaps = snapshotsOf(db, m.id);
        return { id: m.id, name: m.name.replace(/\.rvt$/i, ''), part: m.part, discipline: m.discipline, latest: snaps[0] ?? null, snapshotCount: snaps.length, stale: stale(db, snaps[0] ?? null) };
      });
    return json(list.sort((a, b) => a.name.localeCompare(b.name)));
  });
  router.on('GET', '/api/clash/models', () => {
    const list: ClashModelView[] = clashModels(db).map((m) => {
      const snaps = snapshotsOf(db, m.id);
      return { id: m.id, name: m.name.replace(/\.rvt$/i, ''), modelPath: m.path, latest: snaps[0] ?? null, snapshotCount: snaps.length };
    });
    return json(list.sort((a, b) => a.name.localeCompare(b.name)));
  });
  router.on('GET', '/api/clash/models/:id/snapshots', ({ params }) => json(snapshotsOf(db, db.models.find((m) => m.id === params.id || n(m.id) === params.id)?.id ?? '')));
  router.on('GET', '/api/clash/catalog', ({ query }) => {
    const ids = query.getAll('modelIds').concat(query.getAll('modelId')).flatMap((x) => x.split(','));
    const models = ids.length ? db.models.filter((m) => ids.includes(m.id) || ids.includes(n(m.id))) : clashModels(db);
    const elements = db.clash.collisions.flatMap((c) => [c.a, c.b]).filter((e) => models.some((m) => m.id === e.modelId));
    const count = (xs: (string | null)[]) => {
      const map = new Map<string, number>();
      for (const x of xs) if (x) map.set(x, (map.get(x) ?? 0) + 1);
      return map;
    };
    const categories = count(elements.map((e) => e.category));
    const catalog: ModelCatalog = {
      categories: [...categories].map(([key, c]) => ({ key, count: c * 37 })).sort((a, b) => b.count - a.count),
      parameters: ['ADSK_Наименование', 'ADSK_Марка', 'ADSK_Система', 'Комментарии', 'Рабочий набор', 'Смещение от уровня'].map((name, i) => ({
        name,
        sharedGuid: name.startsWith('ADSK') ? `0000000${i}-adsk-4000-8000-00000000000${i}` : null,
        count: elements.length * 30,
        isNumeric: name === 'Смещение от уровня',
        categories: [...categories.keys()],
      })),
      families: [...count(elements.map((e) => e.family)).keys()].sort(),
      types: [...count(elements.map((e) => e.type)).keys()].sort(),
      levels: [...count(elements.map((e) => e.level)).keys()].sort(),
      worksets: [...count(elements.map((e) => e.workset)).keys()].sort(),
    };
    return json(catalog);
  });
  router.on('GET', '/api/clash/settings', () => json({ storage: { keepSnapshots: db.clash.settings.keepSnapshots }, overview: { staleDays: db.clash.settings.staleDays, noRunDays: 7, spikeShare: 0.3, spikeMin: 20, stuckDays: db.clash.settings.overview.stuckDays } }));
  router.on('PUT', '/api/clash/settings', ({ user, body }) => {
    const b = body as { storage: { keepSnapshots: number }; overview: { staleDays: number; stuckDays: number } };
    if (b.storage.keepSnapshots < 1 || b.storage.keepSnapshots > 50) return error(400, 'Хранить выгрузок — от 1 до 50');
    db.clash.settings.keepSnapshots = b.storage.keepSnapshots;
    db.clash.settings.staleDays = b.overview.staleDays;
    db.clash.settings.overview.stuckDays = b.overview.stuckDays;
    journal(db, user, 'SettingsChanged', 'Изменены настройки коллизий');
    return json({ storage: { keepSnapshots: db.clash.settings.keepSnapshots }, overview: { ...b.overview, noRunDays: 7, spikeShare: 0.3, spikeMin: 20 } });
  }, { role: 'Admin' });
}
