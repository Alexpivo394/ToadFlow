import type {
  ApprovePreview,
  ClashPartSummary,
  ClashPartView,
  ClashScheduleSettings,
  ConfigChange,
  DraftSummary,
  DraftView,
  MergeConflict,
  PartScheduleView,
  PresenceView,
  ReportRunView,
} from '../../../api/types';
import { bundlesOf, type ClashConfig } from '../../../lib/clashConfig';
import { journal } from '../../db/journal';
import type { DemoDb, DemoUser } from '../../db/types';
import type { Runtime } from '../../runtime';
import { buildConfig, n, type DemoApprovedRun, type DemoPart } from '../../seed/clash';
import { error, json, noContent } from '../../server/http';
import { checkView, snapshotsOf } from './misc';
import { modelName, pairKey } from './common';
import { approvedSummary, draftSummary, hitView, type DemoDraftRun } from './runs';
import { preview, unassigned, values, whyIn, inventory } from './sets';

// Проверки (части): состав моделей, черновик конфигурации, наборы, версии, утверждение, прогоны, шаблоны, присутствие.
// Сверка с сервером: Clash/Parts/*.cs, Templates/ClashTemplate.cs, Engine/TriggeredRuns.cs.

const find = (db: DemoDb, id: string) => db.clash.parts.find((p) => p.id === id);
const userName = (db: DemoDb, id: string) => db.users.find((u) => u.id === id)?.displayName ?? '—';

function disciplinesOf(db: DemoDb, part: DemoPart): string[] {
  return [...new Set(part.modelIds.map((id) => part.disciplineOverrides[id] ?? db.models.find((m) => m.id === id)!.discipline))].sort((a, b) => a.localeCompare(b));
}

function draftView(db: DemoDb, part: DemoPart): DraftView {
  return {
    configuration: part.draft.config,
    version: part.draft.version,
    disciplines: disciplinesOf(db, part),
    models: part.modelIds.map((id) => ({ modelKey: n(id), name: modelName(db, id), discipline: part.disciplineOverrides[id] ?? db.models.find((m) => m.id === id)!.discipline })),
    problems: part.draft.config.sets.filter((s) => s.anyOf.length === 0).map((s) => `Набор «${s.name}»: нет условий`),
  };
}

function lastDraftRun(db: DemoDb, partId: string): DemoDraftRun | undefined {
  return db.clash.draftRuns.filter((r) => r.partId === partId).at(-1);
}

function lastApproved(db: DemoDb, partId: string): DemoApprovedRun | undefined {
  return db.clash.runs.filter((r) => r.partId === partId).at(-1);
}

const queueOf = (db: DemoDb, id: string) =>
  [...db.clash.draftRuns, ...db.clash.runs].filter((r) => r.state === 'Queued').sort((a, b) => a.createdAt.localeCompare(b.createdAt)).findIndex((r) => r.id === id) + 1;

function partSummary(db: DemoDb, p: DemoPart): ClashPartSummary {
  const draftRun = lastDraftRun(db, p.id);
  const approved = db.clash.runs.filter((r) => r.partId === p.id && r.state === 'Succeeded').at(-1);
  return {
    id: p.id,
    name: p.name,
    object: p.object,
    part: p.part,
    models: p.modelIds.length,
    sets: p.draft.config.sets.length,
    updatedAt: p.updatedAt,
    groups: p.draft.config.groups.map((g) => g.name),
    warnings: [],
    lastRun: draftRun ? draftSummary(draftRun, queueOf(db, draftRun.id)) : null,
    approvedVersion: p.version,
    lastApproved: approved?.summary ?? null,
    scheduleNames: db.schedules.filter((s) => s.moduleKind === 'clash-extract' && (s.moduleSettings as ClashScheduleSettings).parts?.includes(p.id)).map((s) => s.name),
  };
}

function partView(db: DemoDb, p: DemoPart): ClashPartView {
  return {
    id: p.id,
    name: p.name,
    object: p.object,
    part: p.part,
    updatedAt: p.updatedAt,
    models: p.modelIds.map((id) => {
      const m = db.models.find((x) => x.id === id)!;
      return { modelId: id, name: m.name.replace(/\.rvt$/i, ''), modelPath: m.path, parsedDiscipline: m.discipline, disciplineOverride: p.disciplineOverrides[id] ?? null, discipline: p.disciplineOverrides[id] ?? m.discipline, latest: snapshotsOf(db, id)[0] ?? null };
    }),
  };
}

/** Изменения конфигурации версии против предыдущей (ApprovePreviews.ChangesAsync). */
export function configChanges(before: ClashConfig, after: ClashConfig): ConfigChange[] {
  const out: ConfigChange[] = [];
  const name = (c: ClashConfig, id: string) => c.groups.find((g) => g.id === id)?.name ?? '?';
  for (const g of after.groups) {
    const old = before.groups.find((x) => x.id === g.id);
    if (!old) out.push({ kind: 'GroupAdded', text: `Добавлена группа «${g.name}»` });
    else if (old.name !== g.name) out.push({ kind: 'GroupRenamed', text: `Группа «${old.name}» → «${g.name}»` });
    else if (JSON.stringify(old.source) !== JSON.stringify(g.source)) out.push({ kind: 'GroupSource', text: `Изменён состав группы «${g.name}»` });
  }
  for (const g of before.groups) if (!after.groups.some((x) => x.id === g.id)) out.push({ kind: 'GroupRemoved', text: `Удалена группа «${g.name}»` });
  for (const s of after.sets) {
    const old = before.sets.find((x) => x.id === s.id);
    if (!old) out.push({ kind: 'SetAdded', text: `Добавлен набор «${s.name}»` });
    else {
      if (old.name !== s.name) out.push({ kind: 'SetRenamed', text: `Набор «${old.name}» → «${s.name}»` });
      if (JSON.stringify(old.anyOf) !== JSON.stringify(s.anyOf)) out.push({ kind: 'SetConditions', text: `Изменены условия набора «${s.name}»` });
    }
  }
  for (const s of before.sets) if (!after.sets.some((x) => x.id === s.id)) out.push({ kind: 'SetRemoved', text: `Удалён набор «${s.name}»` });
  for (const m of after.matrix) {
    const old = before.matrix.find((x) => x.groupA === m.groupA && x.groupB === m.groupB);
    const label = `${name(after, m.groupA)} × ${name(after, m.groupB)}`;
    if (!old || old.enabled !== m.enabled) out.push({ kind: m.enabled ? 'CellEnabled' : 'CellDisabled', text: `Проверка ${label} ${m.enabled ? 'включена' : 'выключена'}` });
    else if (old.toleranceMm !== m.toleranceMm) out.push({ kind: 'CellTolerance', text: `Допуск ${label}: ${old.toleranceMm} → ${m.toleranceMm} мм` });
  }
  if (after.exclusions.length > before.exclusions.length) out.push({ kind: 'ExclusionAdded', text: 'Добавлено исключение пар наборов' });
  if (after.exclusions.length < before.exclusions.length) out.push({ kind: 'ExclusionRemoved', text: 'Убрано исключение пар наборов' });
  const [oldBundles, newBundles] = [bundlesOf(before), bundlesOf(after)];
  for (const b of newBundles) {
    const old = oldBundles.find((x) => x.id === b.id);
    if (!old) out.push({ kind: 'BundleAdded', text: `Добавлена связка «${b.name}»` });
    else if (JSON.stringify(old) !== JSON.stringify(b)) out.push({ kind: 'BundleChanged', text: `Изменена связка «${b.name}»` });
  }
  for (const b of oldBundles) if (!newBundles.some((x) => x.id === b.id)) out.push({ kind: 'BundleRemoved', text: `Удалена связка «${b.name}»` });
  return out;
}

function conflictsOf(current: ClashConfig, submitted: ClashConfig): MergeConflict[] {
  return submitted.sets
    .filter((s) => {
      const c = current.sets.find((x) => x.id === s.id);
      return c && JSON.stringify(c) !== JSON.stringify(s);
    })
    .map((s) => ({ key: `set:${s.id}`, label: `Набор «${current.sets.find((x) => x.id === s.id)!.name}»`, kind: 'set' as const }));
}

export function startApprovedRun(db: DemoDb, part: DemoPart, by: DemoUser | null): DemoApprovedRun {
  const run: DemoApprovedRun & { ticks: number; trigger: 'schedule' | 'manual'; startedBy: string | null } = {
    id: db.rng.uuid(),
    partId: part.id,
    version: part.version,
    createdAt: db.now().toISOString(),
    finishedAt: null,
    state: 'Queued',
    summary: null,
    elements: part.modelIds.length * 2800,
    triangles: part.modelIds.length * 160_000,
    candidatePairs: 60_000,
    uncheckedModels: [],
    ticks: 0,
    trigger: by ? 'manual' : 'schedule',
    startedBy: by?.id ?? null,
  };
  db.clash.runs.push(run);
  db.emit('clash-parts', part.id);
  return run;
}

export function startDraftRun(db: DemoDb, part: DemoPart): DemoDraftRun {
  const run: DemoDraftRun = { id: db.rng.uuid(), partId: part.id, state: 'Queued', stage: null, createdAt: db.now().toISOString(), finishedAt: null, ticks: 0, config: structuredClone(part.draft.config), hits: [] };
  db.clash.draftRuns.push(run);
  db.emit('clash-parts', part.id);
  return run;
}

export function registerClashParts({ db, router }: Runtime): void {
  const op = { role: 'Operator' as const };
  const member = { role: 'Member' as const };
  const touch = (p: DemoPart, user: DemoUser) => {
    p.updatedAt = db.now().toISOString();
    db.emit('clash-parts', p.id);
    void user;
  };

  router.on('GET', '/api/clash/parts', () => json([...db.clash.parts].sort((a, b) => a.object.localeCompare(b.object, 'ru') || a.name.localeCompare(b.name, 'ru')).map((p) => partSummary(db, p))));
  router.on('GET', '/api/clash/parts/suggest', ({ query }) => {
    const object = query.get('object') ?? '';
    return json({ name: object, models: db.models.filter((m) => m.folder === object && ['АР', 'КР', 'ОВ', 'ВК', 'ЭО'].includes(m.discipline)).map((m) => m.id) });
  });
  router.on('GET', '/api/clash/parts/:id', ({ params }) => {
    const p = find(db, params.id);
    return p ? json(partView(db, p)) : error(404, 'Не найдено');
  }, member);
  router.on('POST', '/api/clash/parts', ({ user, body }) => {
    const b = body as { name?: string; object?: string | null; part?: string | null; models?: { modelId: string; disciplineOverride?: string | null }[]; modelIds?: string[] };
    if (!b.name?.trim()) return error(400, 'Укажите название проверки');
    const ids = b.models?.map((m) => m.modelId) ?? b.modelIds ?? [];
    const disciplines = [...new Set(ids.map((id) => db.models.find((m) => m.id === id)?.discipline).filter((d): d is string => !!d))];
    const config = buildConfig(db.rng, disciplines.length ? disciplines : ['АР', 'КР', 'ОВ']);
    config.matrix = [];
    const p: DemoPart = {
      id: db.rng.uuid(),
      name: b.name.trim(),
      object: b.object ?? 'Без проекта',
      part: b.part ?? null,
      modelIds: ids,
      disciplineOverrides: {},
      config,
      version: 0,
      versions: [],
      draft: { config, version: 1, updatedAt: db.now().toISOString(), updatedBy: user.id },
      updatedAt: db.now().toISOString(),
      templateGroups: disciplines,
    };
    db.clash.parts.push(p);
    journal(db, user, 'CatalogChanged', `Создана проверка коллизий «${p.name}»`);
    touch(p, user);
    return json(partSummary(db, p), 201);
  }, op);
  router.on('PUT', '/api/clash/parts/:id', ({ user, params, body }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const b = body as { name?: string; object?: string | null; part?: string | null };
    if (!b.name?.trim()) return error(400, 'Укажите название проверки');
    Object.assign(p, { name: b.name.trim(), object: b.object ?? p.object, part: b.part ?? null });
    touch(p, user);
    return json(partSummary(db, p));
  }, op);
  router.on('DELETE', '/api/clash/parts/:id', ({ user, params }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    db.clash.parts.splice(db.clash.parts.indexOf(p), 1);
    db.clash.collisions = db.clash.collisions.filter((c) => c.partId !== p.id);
    journal(db, user, 'CatalogChanged', `Удалена проверка коллизий «${p.name}»`);
    db.emit('clash-parts', p.id);
    return noContent();
  }, op);
  router.on('PUT', '/api/clash/parts/:id/models', ({ user, params, body }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const list = body as { modelId: string; disciplineOverride: string | null }[];
    p.modelIds = list.map((m) => m.modelId);
    p.disciplineOverrides = Object.fromEntries(list.filter((m) => m.disciplineOverride).map((m) => [m.modelId, m.disciplineOverride!]));
    touch(p, user);
    return json(partView(db, p));
  }, op);

  // Расписания выгрузки, которые запускают проверку.
  const schedulesOf = (p: DemoPart): PartScheduleView[] =>
    db.schedules
      .filter((s) => s.moduleKind === 'clash-extract')
      .map((s) => ({ id: s.id, name: s.name, selected: (s.moduleSettings as ClashScheduleSettings).parts?.includes(p.id) ?? false, isEnabled: s.isEnabled, recurrenceKind: s.recurrenceKind, daysOfWeekMask: s.daysOfWeekMask, timeOfDay: s.timeOfDay, intervalHours: s.intervalHours, onceAt: s.onceAt, nextRunAt: s.nextRunAt }));
  router.on('GET', '/api/clash/parts/:id/schedules', ({ params }) => {
    const p = find(db, params.id);
    return p ? json(schedulesOf(p)) : error(404, 'Не найдено');
  }, member);
  router.on('PUT', '/api/clash/parts/:id/schedules', ({ params, body }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const ids = (body as { scheduleIds: string[] }).scheduleIds ?? [];
    for (const s of db.schedules.filter((x) => x.moduleKind === 'clash-extract')) {
      const settings = s.moduleSettings as ClashScheduleSettings;
      const parts = new Set(settings.parts ?? []);
      if (ids.includes(s.id)) parts.add(p.id);
      else parts.delete(p.id);
      s.moduleSettings = { ...settings, parts: [...parts] };
    }
    db.emit('schedules');
    return json(schedulesOf(p));
  }, op);

  // Кто сейчас правит проверку. Коллега координатора «сидит» в наборах первой проверки — видно, как работает присутствие.
  router.on('GET', '/api/clash/parts/:id/presence', ({ user, params }) => {
    const list = (db.clash.presence.get(params.id) ?? []).filter((x) => x.userId !== user.id);
    const colleague = db.users.find((u) => u.role === 'Operator' && u.id !== db.demoUsers.Operator);
    if (params.id === db.clash.parts[0]?.id && colleague && user.id !== colleague.id) list.push({ userId: colleague.id, displayName: colleague.displayName, tab: 'sets', setId: null });
    return json(list);
  }, member);
  router.on('POST', '/api/clash/parts/:id/presence', ({ user, params, body }) => {
    const b = body as { tab: string; setId: string | null };
    const list = (db.clash.presence.get(params.id) ?? []).filter((x) => x.userId !== user.id);
    list.push({ userId: user.id, displayName: user.displayName, tab: b.tab, setId: b.setId } satisfies PresenceView);
    db.clash.presence.set(params.id, list);
    return noContent();
  }, member);
  router.on('DELETE', '/api/clash/parts/:id/presence', ({ user, params }) => {
    db.clash.presence.set(params.id, (db.clash.presence.get(params.id) ?? []).filter((x) => x.userId !== user.id));
    return noContent();
  }, member);

  // Черновик.
  router.on('GET', '/api/clash/parts/:id/draft', ({ params }) => {
    const p = find(db, params.id);
    return p ? json(draftView(db, p)) : error(404, 'Не найдено');
  });
  router.on('PUT', '/api/clash/parts/:id/draft', ({ user, params, body }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const b = body as { baseVersion: number; configuration: ClashConfig };
    if (!b.configuration?.groups || !b.configuration.sets || !b.configuration.matrix) return error(400, 'Конфигурация не прочитана');
    if (b.baseVersion !== p.draft.version) {
      const conflicts = conflictsOf(p.draft.config, b.configuration);
      if (conflicts.length) return error(409, 'Эти элементы уже изменил другой пользователь', { conflicts, current: draftView(db, p) });
    }
    p.draft = { config: b.configuration, version: p.draft.version + 1, updatedAt: db.now().toISOString(), updatedBy: user.id };
    touch(p, user);
    return json(draftView(db, p));
  }, op);
  router.on('POST', '/api/clash/parts/:id/draft/matrix/fill', ({ user, params, body }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const config = structuredClone(p.draft.config);
    const tolerance = (body as { toleranceMm?: number } | undefined)?.toleranceMm ?? 20;
    for (let i = 0; i < config.groups.length; i++)
      for (let j = i + 1; j < config.groups.length; j++) {
        const [a, b2] = [config.groups[i].id, config.groups[j].id];
        if (!config.matrix.some((m) => (m.groupA === a && m.groupB === b2) || (m.groupA === b2 && m.groupB === a))) config.matrix.push({ groupA: a, groupB: b2, enabled: true, toleranceMm: tolerance });
      }
    p.draft = { config, version: p.draft.version + 1, updatedAt: db.now().toISOString(), updatedBy: user.id };
    touch(p, user);
    return json(draftView(db, p));
  }, op);
  router.on('POST', '/api/clash/parts/:id/draft/reset', ({ user, params }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    p.draft = { config: structuredClone(p.config), version: p.draft.version + 1, updatedAt: db.now().toISOString(), updatedBy: user.id };
    touch(p, user);
    return json(draftView(db, p));
  }, op);

  // Наборы: предпросмотр по несохранённому черновику.
  type Body = { configuration: ClashConfig; setId?: string; setIds?: string[]; groupId?: string; property?: { kind: 'category' }; model?: string; uniqueId?: string };
  router.on('POST', '/api/clash/parts/:id/preview', ({ params, body }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const r = preview(db, p, (body as Body).configuration, (body as Body).setId ?? '');
    return r ? json(r) : error(400, 'Набора нет в черновике');
  });
  router.on('POST', '/api/clash/parts/:id/values', ({ params, body }) => {
    const p = find(db, params.id);
    const b = body as Body;
    return p ? json(values(db, p, b.configuration, b.groupId ?? '', b.property ?? { kind: 'category' })) : error(404, 'Не найдено');
  });
  router.on('POST', '/api/clash/parts/:id/unassigned', ({ params, body }) => {
    const p = find(db, params.id);
    const b = body as Body;
    return p ? json(unassigned(db, p, b.configuration, b.groupId ?? '')) : error(404, 'Не найдено');
  });
  router.on('POST', '/api/clash/parts/:id/draft/sets/preview/batch', ({ params, body }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const b = body as Body;
    const counts = Object.fromEntries((b.setIds ?? []).map((id) => [id, preview(db, p, b.configuration, id)?.matched ?? 0]));
    return json({ counts, unassigned: b.groupId ? unassigned(db, p, b.configuration, b.groupId) : null });
  });
  router.on('POST', '/api/clash/parts/:id/draft/sets/why', ({ params, body }) => {
    const p = find(db, params.id);
    const b = body as Body;
    const set = b.configuration?.sets.find((s) => s.id === b.setId);
    if (!p || !set) return error(404, 'Не найдено');
    const e = inventory(db, db.models.find((m) => n(m.id) === (b.model ?? '').replace(/-/g, ''))?.id ?? '').find((x) => x.uniqueId === b.uniqueId);
    if (!e) return json([]);
    return json(whyIn(db, e, set).map((i) => `Группа условий ${i + 1}: ${set.anyOf[i].all.map((c) => `${c.property.kind} ${c.operator} ${c.value ?? (c.values ?? []).join(', ')}`).join(' и ')}`));
  });

  // Прогон черновика и его результат.
  router.on('GET', '/api/clash/parts/:id/draft/run', ({ params }) => {
    const r = lastDraftRun(db, params.id);
    return r ? json(draftSummary(r, queueOf(db, r.id))) : noContent();
  });
  router.on('POST', '/api/clash/parts/:id/draft/run', ({ params }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const r = startDraftRun(db, p);
    return json(draftSummary(r, queueOf(db, r.id)));
  }, op);
  router.on('POST', '/api/clash/parts/:id/draft/run/cancel', ({ params }) => {
    const r = lastDraftRun(db, params.id);
    if (!r || (r.state !== 'Queued' && r.state !== 'Running')) return error(404, 'Прогона нет');
    r.state = 'Cancelled';
    r.finishedAt = db.now().toISOString();
    db.emit('clash-parts', params.id);
    return json(null);
  }, op);
  const result = (id: string) => db.clash.draftRuns.filter((r) => r.partId === id && r.state === 'Succeeded').at(-1);
  router.on('GET', '/api/clash/parts/:id/draft/summary', ({ params }) => {
    const r = result(params.id);
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const counts = new Map<string, number>();
    for (const h of r?.hits ?? []) counts.set(h.check, (counts.get(h.check) ?? 0) + 1);
    const config = r?.config ?? p.draft.config;
    const summary: DraftSummary = {
      total: r?.hits.length ?? 0,
      checks: config.matrix.filter((m) => m.enabled).map((m) => {
        const a = config.groups.find((g) => g.id === m.groupA)!;
        const b2 = config.groups.find((g) => g.id === m.groupB)!;
        const key = [n(a.id), n(b2.id)].sort().join('|');
        return { key, groupA: a.id, groupAName: a.name, groupB: b2.id, groupBName: b2.name, count: counts.get(key) ?? 0, toleranceMm: m.toleranceMm };
      }),
      legacy: false,
    };
    return json(summary);
  });
  router.on('GET', '/api/clash/parts/:id/draft/checks/:check/setpairs', ({ params }) => {
    const r = result(params.id);
    const pairs = new Map<string, { setA: string; setAName: string; setB: string; setBName: string; count: number }>();
    for (const h of r?.hits.filter((x) => x.check === params.check) ?? []) {
      const [a, b2] = h.setPairKey.split('|');
      const cur = pairs.get(h.setPairKey) ?? { setA: a, setAName: h.setNamesA[0], setB: b2, setBName: h.setNamesB[0], count: 0 };
      cur.count++;
      pairs.set(h.setPairKey, cur);
    }
    return json([...pairs.values()].sort((x, y) => y.count - x.count));
  });
  const filteredHits = (id: string, q: URLSearchParams) => {
    const r = result(id);
    if (!r) return { r, hits: [] };
    const check = q.get('check');
    const setpair = q.get('setpair');
    const level = q.get('level');
    const model = q.get('model');
    const category = q.get('category');
    const text = q.get('q')?.trim();
    const hits = r.hits.filter((h) => {
      const c = h.collision;
      return (!check || h.check === check) && (!setpair || h.setPairKey === setpair) && (!level || c.a.level === level || c.b.level === level) &&
        (!model || modelName(db, c.a.modelId) === model || modelName(db, c.b.modelId) === model) && (!category || c.a.category === category || c.b.category === category) &&
        (!text || String(h.number) === text || String(c.a.elementId) === text || String(c.b.elementId) === text);
    });
    return { r, hits };
  };
  router.on('GET', '/api/clash/parts/:id/draft/hits', ({ params, query }) => {
    const { r, hits } = filteredHits(params.id, query);
    const page = Math.max(1, Number(query.get('page') ?? 1) || 1);
    const size = Math.min(Math.max(Number(query.get('pageSize') ?? 50) || 50, 1), 500);
    const sorted = query.get('sort') === 'depth' ? [...hits].sort((a, b) => b.collision.depthMm - a.collision.depthMm) : hits;
    return json({ total: hits.length, items: r ? sorted.slice((page - 1) * size, page * size).map((h) => hitView(db, r, h)) : [] });
  });
  router.on('GET', '/api/clash/parts/:id/draft/facets', ({ params, query }) => {
    const { hits } = filteredHits(params.id, query);
    const count = (xs: (string | null)[]) => {
      const m = new Map<string, number>();
      for (const x of xs) if (x) m.set(x, (m.get(x) ?? 0) + 1);
      return [...m].map(([value, c]) => ({ value, count: c })).sort((a, b) => b.count - a.count);
    };
    return json({
      levels: count(hits.flatMap((h) => [...new Set([h.collision.a.level, h.collision.b.level])])),
      models: count(hits.flatMap((h) => [modelName(db, h.collision.a.modelId), modelName(db, h.collision.b.modelId)])),
      categories: count(hits.flatMap((h) => [...new Set([h.collision.a.category, h.collision.b.category])])),
    });
  });

  // Версии и утверждение.
  router.on('GET', '/api/clash/parts/:id/versions', ({ params }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    return json([...p.versions].reverse().map((v) => ({ version: v.version, approvedAt: v.approvedAt, userName: userName(db, v.userId), comment: v.comment, runId: v.runId })));
  });
  router.on('GET', '/api/clash/parts/:id/versions/:version', ({ params }) => {
    const v = find(db, params.id)?.versions.find((x) => x.version === Number(params.version));
    return v ? json({ ...draftView(db, find(db, params.id)!), configuration: v.config, version: v.version }) : error(404, 'Не найдено');
  });
  router.on('GET', '/api/clash/parts/:id/versions/:version/changes', ({ params }) => {
    const p = find(db, params.id);
    const v = p?.versions.find((x) => x.version === Number(params.version));
    if (!p || !v) return error(404, 'Не найдено');
    const before = p.versions.find((x) => x.version === v.version - 1)?.config ?? { groups: [], sets: [], matrix: [], exclusions: [], ignoreConnectedMep: true };
    return json(configChanges(before, v.config));
  });
  router.on('GET', '/api/clash/parts/:id/approve/preview', ({ params }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const r = result(params.id);
    const pairs = new Map<string, { gone: number; new: number; same: number }>();
    const hitIds = new Set((r?.hits ?? []).map((h) => h.collision.id));
    for (const c of db.clash.collisions.filter((x) => x.partId === p.id && ['New', 'Active', 'Returned', 'Unchecked'].includes(x.status))) {
      const k = pairKey(c);
      const cur = pairs.get(k) ?? { gone: 0, new: 0, same: 0 };
      if (hitIds.has(c.id)) cur.same++;
      else cur.gone++;
      pairs.set(k, cur);
    }
    const view: ApprovePreview = {
      draftRunAt: r?.finishedAt ?? null,
      stale: !!r && r.finishedAt! < p.draft.updatedAt,
      neverRun: !r,
      firstApproval: p.version === 0,
      pairs: [...pairs].map(([pair, v]) => ({ pair, ...v })),
      changes: configChanges(p.config, p.draft.config),
    };
    return json(view);
  }, op);
  router.on('POST', '/api/clash/parts/:id/approve', ({ user, params, body }) => {
    const p = find(db, params.id);
    if (!p) return error(404, 'Не найдено');
    const b = body as { comment?: string | null; run?: boolean; schedules?: string[] };
    p.version += 1;
    p.config = structuredClone(p.draft.config);
    const run = b.run ? startApprovedRun(db, p, user) : null;
    p.versions.push({ version: p.version, approvedAt: db.now().toISOString(), userId: user.id, comment: b.comment?.trim() || null, runId: run?.id ?? null, config: p.config });
    journal(db, user, 'ClashPartApproved', `Коллизии: утверждена версия ${p.version} проверки «${p.name}»${b.comment ? ` — ${b.comment}` : ''}`);
    touch(p, user);
    return json({ version: p.version, approvedAt: db.now().toISOString(), userName: user.displayName, comment: b.comment?.trim() || null, runId: run?.id ?? null });
  }, op);

  // Утверждённые прогоны.
  router.on('GET', '/api/clash/parts/:id/approved/run', ({ params }) => {
    const r = lastApproved(db, params.id);
    return r ? json({ run: draftSummary(r, queueOf(db, r.id)), version: r.version, summary: r.summary }) : noContent();
  }, member);
  router.on('POST', '/api/clash/parts/:id/approved/run', ({ user, params }) => {
    const p = find(db, params.id);
    if (!p || p.version === 0) return error(400, 'Прогнать нельзя: часть не утверждена или утверждённую конфигурацию нельзя прогнать (см. «События системы»)');
    const r = startApprovedRun(db, p, user);
    return json({ run: draftSummary(r, queueOf(db, r.id)), version: r.version, summary: null });
  }, op);
  router.on('POST', '/api/clash/parts/:id/approved/run/cancel', ({ params }) => {
    const active = db.clash.runs.filter((r) => r.partId === params.id && (r.state === 'Queued' || r.state === 'Running'));
    for (const r of active) {
      r.state = 'Cancelled';
      r.finishedAt = db.now().toISOString();
    }
    if (active.length) db.emit('clash-parts', params.id);
    return active.length ? json(null) : error(404, 'Прогона нет');
  }, op);
  router.on('GET', '/api/clash/parts/:id/approved/runs', ({ params }) => {
    const runs = db.clash.runs.filter((r) => r.partId === params.id && r.state === 'Succeeded').reverse();
    const list: ReportRunView[] = runs.map((r) => {
      const extra = r as DemoApprovedRun & { trigger?: 'schedule' | 'manual'; startedBy?: string | null };
      return {
        runId: r.id,
        partId: r.partId,
        version: r.version,
        finishedAt: r.finishedAt!,
        trigger: extra.trigger ?? 'schedule',
        startedBy: extra.startedBy ? userName(db, extra.startedBy) : null,
        searchSeconds: (Date.parse(r.finishedAt!) - Date.parse(r.createdAt)) / 1000,
        summary: r.summary,
        comparable: true,
      };
    });
    return json(list);
  }, member);
  router.on('GET', '/api/clash/parts/:id/approved/runs/compare', ({ params, query }) => {
    const p = find(db, params.id);
    const a = db.clash.runs.find((r) => r.id === query.get('a'));
    const b2 = db.clash.runs.find((r) => r.id === query.get('b'));
    if (!p || !a || !b2) return error(404, 'Не найдено');
    const rows = new Map<string, { foundA: number; foundB: number; new: number; returned: number; fixed: number; goneByRules: number }>();
    const within = (at: string, r: DemoApprovedRun) => Date.parse(at) <= Date.parse(r.finishedAt!);
    for (const c of db.clash.collisions.filter((x) => x.partId === p.id)) {
      const k = pairKey(c);
      const row = rows.get(k) ?? { foundA: 0, foundB: 0, new: 0, returned: 0, fixed: 0, goneByRules: 0 };
      const inA = within(c.createdAt, a) && Date.parse(c.updatedAt) >= Date.parse(a.createdAt);
      const inB = within(c.createdAt, b2) && Date.parse(c.updatedAt) >= Date.parse(b2.createdAt);
      if (inA) row.foundA++;
      if (inB) row.foundB++;
      if (!inA && inB) row.new++;
      if (inA && !inB && c.status === 'Fixed') row.fixed++;
      if (inA && !inB && c.status === 'GoneByRules') row.goneByRules++;
      rows.set(k, row);
    }
    return json({ runA: a.id, runB: b2.id, rows: [...rows].map(([pair, v]) => ({ pair, ...v })) });
  }, member);

  // Прогоны, которые запустила выгрузка на коллизии (TriggeredRuns).
  router.on('GET', '/api/clash/extract-runs/:runId/engine-runs', ({ params }) => {
    const run = db.runs.find((r) => r.id === params.runId);
    if (!run) return json([]);
    const models = new Set(db.jobs.filter((j) => j.runId === run.id).map((j) => j.modelId));
    const after = run.finishedAt ?? run.createdAt;
    return json(
      db.clash.parts
        .filter((p) => p.modelIds.some((id) => models.has(id)))
        .map((p) => db.clash.runs.find((r) => r.partId === p.id && r.createdAt >= after))
        .filter((r): r is DemoApprovedRun => !!r)
        .map((r) => ({ runId: r.id, partId: r.partId, partName: find(db, r.partId)!.name, state: r.state, new: r.summary?.new ?? null, error: null })),
    );
  });

  // Шаблоны проверок.
  router.on('GET', '/api/clash/templates', () => json(db.clash.templates.map((t) => ({ id: t.id, name: t.name, sets: t.config.sets.length, groups: t.config.groups.map((g) => g.name), updatedAt: t.updatedAt }))));
  router.on('POST', '/api/clash/templates', ({ user, body }) => {
    const b = body as { name?: string; partId: string };
    const p = find(db, b.partId);
    if (!b.name?.trim()) return error(400, 'Укажите название шаблона');
    if (!p) return error(404, 'Не найдено');
    const t = { id: db.rng.uuid(), name: b.name.trim(), config: structuredClone(p.draft.config), updatedAt: db.now().toISOString() };
    db.clash.templates.push(t);
    journal(db, user, 'CatalogChanged', `Сохранён шаблон проверки «${t.name}»`);
    return json({ id: t.id, name: t.name, sets: t.config.sets.length, groups: t.config.groups.map((g) => g.name), updatedAt: t.updatedAt }, 201);
  }, op);
  router.on('DELETE', '/api/clash/templates/:id', ({ params }) => {
    db.clash.templates = db.clash.templates.filter((t) => t.id !== params.id);
    return noContent();
  }, op);
  router.on('POST', '/api/clash/templates/:id/apply/:partId', ({ user, params }) => {
    const t = db.clash.templates.find((x) => x.id === params.id);
    const p = find(db, params.partId);
    if (!t || !p) return error(404, 'Не найдено');
    p.draft = { config: structuredClone(t.config), version: p.draft.version + 1, updatedAt: db.now().toISOString(), updatedBy: user.id };
    touch(p, user);
    return json(draftView(db, p));
  }, op);

  // Проверка из «Мои/Проверки» открывается и для approved-сводки (checkView уже в misc): держим ссылку на помощник.
  void checkView;
  void approvedSummary;
}
