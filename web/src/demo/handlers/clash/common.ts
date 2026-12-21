import type { CollisionAssignee, CollisionFacets, CollisionRow, CollisionStatus, ElementGroupPage, KeyGroup, KeyGroupPage, ValueCount } from '../../../api/types';
import type { DemoDb, DemoUser } from '../../db/types';
import { checkKey, n, type DemoCollision, type DemoPart } from '../../seed/clash';

// Общее для коллизий: строка, фильтр, фасеты, группировки, правила отработки.
// Сверка с сервером: Clash/Collisions/CollisionFilter.cs, KeyGroups.cs, ElementGroups.cs, CollisionChanges.cs, CollisionTransitions.cs, MyCollisions.cs.

export const openStatuses: CollisionStatus[] = ['New', 'Active', 'Returned', 'FixedPending', 'Unchecked'];
export const isOpen = (c: DemoCollision) => openStatuses.includes(c.status);
export const noLevel = '-';

export const pairOf = (a: string, b: string) => (a.localeCompare(b, undefined, { sensitivity: 'accent' }) <= 0 ? `${a} × ${b}` : `${b} × ${a}`);
export const pairKey = (c: DemoCollision) => pairOf(c.a.discipline, c.b.discipline);

export function modelName(db: DemoDb, id: string): string {
  const m = db.models.find((x) => x.id === id || n(x.id) === id);
  return m ? m.name.replace(/\.rvt$/i, '') : id;
}

/** Версия картинки: по последним слепкам моделей A и B (Images/LatestSnapshots). */
function imageVersion(db: DemoDb, c: DemoCollision): string {
  const last = (modelId: string) => db.jobs.filter((j) => j.modelId === modelId && j.moduleKind === 'clash-extract' && j.status === 'Succeeded').at(-1)?.id.slice(0, 8) ?? '0';
  return `${last(c.a.modelId)}${last(c.b.modelId)}`;
}

export function row(db: DemoDb, c: DemoCollision): CollisionRow {
  return {
    id: c.id,
    number: c.number,
    status: c.status,
    assignee: c.assignee,
    foundNow: c.foundNow,
    depthMm: c.depthMm,
    x: c.point[0],
    y: c.point[1],
    z: c.point[2],
    modelA: n(c.a.modelId),
    modelNameA: modelName(db, c.a.modelId),
    uniqueIdA: c.a.uniqueId,
    elementIdA: c.a.elementId,
    disciplineA: c.a.discipline,
    categoryA: c.a.category,
    familyA: c.a.family,
    typeA: c.a.type,
    levelA: c.a.level,
    modelB: n(c.b.modelId),
    modelNameB: modelName(db, c.b.modelId),
    uniqueIdB: c.b.uniqueId,
    elementIdB: c.b.elementId,
    disciplineB: c.b.discipline,
    categoryB: c.b.category,
    familyB: c.b.family,
    typeB: c.b.type,
    levelB: c.b.level,
    checks: c.checks,
    firstVersion: c.firstVersion,
    lastFoundVersion: c.lastFoundVersion,
    suggestedPredecessorId: null,
    suggestedPredecessorNumber: null,
    imageVersion: imageVersion(db, c),
  };
}

export interface Filter {
  status?: string | null;
  check?: string | null;
  discipline?: string | null;
  pair?: string | null;
  assignee?: string | null;
  level?: string | null;
  model?: string | null;
  q?: string | null;
  stuckDays?: number | null;
  element?: string | null;
  category?: string | null;
  fixer?: string | null;
}

export function filterOf(q: URLSearchParams): Filter {
  const t = (k: string) => (q.get(k)?.trim() ? q.get(k)!.trim() : null);
  return {
    status: t('status'),
    check: t('check'),
    discipline: t('discipline'),
    pair: t('pair'),
    assignee: t('assignee'),
    level: t('level'),
    model: t('model'),
    q: t('q'),
    stuckDays: t('stuckDays') ? Number(t('stuckDays')) : null,
    element: t('element'),
    category: t('category'),
    fixer: t('fixer'),
  };
}

export function statusesOf(status: string | null | undefined): CollisionStatus[] | null {
  const s = status?.trim().toLowerCase();
  if (!s || s === 'open') return openStatuses;
  if (s === 'all') return null;
  if (s === 'fake') return ['Fake'];
  if (s === 'fixed') return ['Fixed'];
  if (s === 'gone') return ['GoneByRules'];
  const all: CollisionStatus[] = ['New', 'Active', 'Returned', 'Fake', 'FixedPending', 'Fixed', 'GoneByRules', 'Unchecked'];
  return status!.split(',').map((x) => all.find((a) => a.toLowerCase() === x.trim().toLowerCase())).filter((x): x is CollisionStatus => !!x);
}

export const byLevel = (c: DemoCollision, level: string) => {
  if (level === noLevel) return !c.a.level && !c.b.level;
  const w = level.toLowerCase();
  return c.a.level?.toLowerCase() === w || c.b.level?.toLowerCase() === w || `${c.a.level} / ${c.b.level}`.toLowerCase() === w;
};

export function byText(c: DemoCollision, q: string): boolean {
  const t = q.trim();
  const num = /^\d+$/.test(t) ? Number(t) : -1;
  return c.number === num || c.a.elementId === num || c.b.elementId === num || c.a.uniqueId.includes(t) || c.b.uniqueId.includes(t);
}

export function byElement(c: DemoCollision, element: string): boolean {
  const colon = element.indexOf(':');
  if (colon <= 0) return true;
  const model = element.slice(0, colon).trim().replace(/-/g, '');
  const uid = element.slice(colon + 1).trim();
  return (n(c.a.modelId) === model && c.a.uniqueId === uid) || (n(c.b.modelId) === model && c.b.uniqueId === uid);
}

/** Коллизия «висит»: открыта и не меняла статус дольше N дней (Overview.Stuck). */
export function stuck(c: DemoCollision, now: number, days: number): boolean {
  const lastStatus = c.feed.filter((f) => f.kind === 'Status' || f.kind === 'Found').at(-1)?.at ?? c.createdAt;
  return isOpen(c) && Date.parse(lastStatus) < now - days * 86_400_000;
}

/** Фильтр CollisionFilter.Apply по коллизиям части. */
export function apply(db: DemoDb, list: DemoCollision[], f: Filter): DemoCollision[] {
  const now = db.now().getTime();
  const statuses = f.status?.toLowerCase() === 'all' ? null : f.status ? statusesOf(f.status) : openStatuses;
  const keys = f.model ? new Set(db.models.filter((m) => m.name.replace(/\.rvt$/i, '') === f.model || n(m.id) === f.model).map((m) => m.id)) : null;
  return list.filter((c) => {
    if (f.stuckDays && f.stuckDays > 0 && !stuck(c, now, f.stuckDays)) return false;
    if (statuses && !statuses.includes(c.status)) return false;
    if (f.check && !c.checks.includes(f.check)) return false;
    if (f.discipline && c.a.discipline !== f.discipline && c.b.discipline !== f.discipline) return false;
    if (f.pair && pairKey(c) !== f.pair) return false;
    if (f.assignee && c.assignee.toLowerCase() !== f.assignee.toLowerCase()) return false;
    if (f.fixer) {
      const x = f.fixer;
      const ok = (c.assignee === 'SideA' && c.a.discipline === x) || (c.assignee === 'SideB' && c.b.discipline === x) || (c.assignee === 'Both' && c.a.discipline === x && c.b.discipline === x);
      if (!ok) return false;
    }
    if (f.level && !byLevel(c, f.level)) return false;
    if (keys && !keys.has(c.a.modelId) && !keys.has(c.b.modelId)) return false;
    if (f.element && !byElement(c, f.element)) return false;
    if (f.category && c.a.category !== f.category && c.b.category !== f.category) return false;
    if (f.q && !byText(c, f.q)) return false;
    return true;
  });
}

const levelZ = (list: DemoCollision[]) => {
  const z = new Map<string, number>();
  for (const c of list) {
    const key = c.a.level ?? c.b.level ?? '';
    z.set(key, Math.min(z.get(key) ?? Infinity, c.point[2]));
  }
  return z;
};

export function sort(list: DemoCollision[], sortBy: string | null): DemoCollision[] {
  if (sortBy === 'depth') return [...list].sort((a, b) => b.depthMm - a.depthMm || a.number - b.number);
  if (sortBy === 'level') {
    const z = levelZ(list);
    return [...list].sort((a, b) => (z.get(a.a.level ?? '') ?? 0) - (z.get(b.a.level ?? '') ?? 0) || a.number - b.number);
  }
  return [...list].sort((a, b) => a.number - b.number);
}

function ordered(values: Map<string, number>): ValueCount[] {
  return [...values].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'ru'));
}

const sides = <T>(a: T, b: T): T[] => (a === b ? [a] : [a, b]);

/** Фасеты: каждый считается без своего фильтра (FacetsAsync). */
export function facets(db: DemoDb, base: DemoCollision[], f: Filter): CollisionFacets {
  const pairs = new Map<string, number>();
  for (const c of apply(db, base, { ...f, pair: null })) pairs.set(pairKey(c), (pairs.get(pairKey(c)) ?? 0) + 1);
  const levels = new Map<string, { count: number; z: number }>();
  for (const c of apply(db, base, { ...f, level: null })) {
    const values = !c.a.level && !c.b.level ? [noLevel] : sides(c.a.level ?? '', c.b.level ?? '').filter(Boolean);
    for (const v of values) {
      const cur = levels.get(v) ?? { count: 0, z: Infinity };
      levels.set(v, { count: cur.count + 1, z: Math.min(cur.z, c.point[2]) });
    }
  }
  const models = new Map<string, number>();
  for (const c of apply(db, base, { ...f, model: null }))
    for (const m of sides(c.a.modelId, c.b.modelId)) models.set(modelName(db, m), (models.get(modelName(db, m)) ?? 0) + 1);
  const categories = new Map<string, number>();
  for (const c of apply(db, base, { ...f, category: null })) for (const cat of sides(c.a.category, c.b.category)) categories.set(cat, (categories.get(cat) ?? 0) + 1);
  return {
    pairs: ordered(pairs),
    levels: [...levels]
      .sort((a, b) => Number(a[0] === noLevel) - Number(b[0] === noLevel) || a[1].z - b[1].z || a[0].localeCompare(b[0], 'ru'))
      .map(([value, v]) => ({ value, count: v.count })),
    models: ordered(models),
    categories: ordered(categories),
  };
}

export const needCheck = 'Выберите проверку: пары наборов считаются внутри неё';
export const groupKinds = ['check', 'setpair', 'pair', 'level', 'model'];

/** Группировка по ключу (KeyGroups.PageAsync). */
export function keyGroups(db: DemoDb, list: DemoCollision[], by: string, parts: DemoPart[], check: string | null, page: number, size: number): KeyGroupPage {
  const groups = new Map<string, { label: string; ids: Set<string>; max: number; order: number }>();
  const add = (key: string, label: string, c: DemoCollision, order = 0) => {
    const g = groups.get(key) ?? { label, ids: new Set<string>(), max: 0, order };
    g.ids.add(c.id);
    g.max = Math.max(g.max, c.depthMm);
    g.order = Math.min(g.order, order);
    groups.set(key, g);
  };
  const partOf = new Map(parts.map((p) => [p.id, p]));
  for (const c of list) {
    const part = partOf.get(c.partId);
    if (by === 'check' && part)
      for (const k of c.checks) {
        const cell = part.config.matrix.find((m) => checkKey(m.groupA, m.groupB) === k);
        const ga = part.config.groups.find((g) => g.id === cell?.groupA);
        const gb = part.config.groups.find((g) => g.id === cell?.groupB);
        add(k, ga && gb ? `${ga.name} × ${gb.name}` : k, c);
      }
    else if (by === 'setpair' && part && check && c.checks.includes(check)) {
      const name = (id: string) => part.config.sets.find((s) => s.id === id)?.name ?? '—';
      const [sa, sb] = [c.a.setIds[0] ?? '', c.b.setIds[0] ?? ''];
      add(`${n(sa)}|${n(sb)}`, `${name(sa)} × ${name(sb)}`, c);
    } else if (by === 'pair') add(pairKey(c), pairKey(c), c);
    else if (by === 'level') {
      const values = !c.a.level && !c.b.level ? [noLevel] : sides(c.a.level ?? '', c.b.level ?? '').filter(Boolean);
      for (const v of values) add(v, v === noLevel ? 'Без уровня' : v, c, v === noLevel ? Infinity : c.point[2]);
    } else if (by === 'model') for (const m of sides(c.a.modelId, c.b.modelId)) add(n(m), modelName(db, m), c);
  }
  const all = [...groups].map(([key, g]): KeyGroup & { order: number } => ({ key, label: g.label, count: g.ids.size, maxDepthMm: g.max, order: g.order }));
  all.sort((a, b) => (by === 'level' ? a.order - b.order : by === 'model' || by === 'pair' ? a.label.localeCompare(b.label, 'ru') : b.count - a.count || a.label.localeCompare(b.label, 'ru')));
  return {
    by: by as KeyGroupPage['by'],
    groups: all.length,
    collisions: list.length,
    items: all.slice((page - 1) * size, page * size).map(({ order, ...g }) => {
      void order;
      return g;
    }),
  };
}

/** Группировка по элементам раздела (ElementGroups.PageAsync). */
export function elementGroups(db: DemoDb, list: DemoCollision[], disciplines: string[], page: number, size: number): ElementGroupPage {
  const groups = new Map<string, { e: DemoCollision['a']; count: number; max: number }>();
  for (const c of list)
    for (const e of [c.a, c.b]) {
      if (!disciplines.includes(e.discipline)) continue;
      const key = `${e.modelId}|${e.uniqueId}`;
      const g = groups.get(key) ?? { e, count: 0, max: 0 };
      g.count++;
      g.max = Math.max(g.max, c.depthMm);
      groups.set(key, g);
    }
  const all = [...groups.values()].sort((a, b) => b.count - a.count || b.max - a.max);
  return {
    groups: all.length,
    collisions: list.length,
    items: all.slice((page - 1) * size, page * size).map(({ e, count, max }) => ({
      model: n(e.modelId),
      modelName: modelName(db, e.modelId),
      uniqueId: e.uniqueId,
      elementId: e.elementId,
      discipline: e.discipline,
      category: e.category,
      family: e.family,
      type: e.type,
      level: e.level,
      count,
      maxDepthMm: max,
    })),
  };
}

export const notMine = 'Менять статус и «кто правит» можно только в коллизиях своего раздела: ни один её элемент не из ваших разделов';

/** Сторона пользователя в коллизии (MyCollisions.Side). */
export function side(c: DemoCollision, disciplines: string[]): CollisionAssignee | null {
  const a = disciplines.includes(c.a.discipline);
  const b = disciplines.includes(c.b.discipline);
  return a && b ? 'Both' : a ? 'SideA' : b ? 'SideB' : null;
}

export const mineToFix = (c: DemoCollision, ds: string[]) =>
  c.assignee === 'Both' || (c.assignee === 'SideA' && ds.includes(c.a.discipline)) || (c.assignee === 'SideB' && ds.includes(c.b.discipline));

/** Отрабатывает коллизии как сотрудник: Наблюдатель и выше (CollisionActor.IsStaff). */
export const isStaff = (u: DemoUser) => u.role !== 'Designer';

export class ChangeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const assigneeText = (c: DemoCollision, a: CollisionAssignee) => (a === 'Both' ? 'обе стороны' : a === 'SideA' ? c.a.discipline : c.b.discipline);

function feed(db: DemoDb, c: DemoCollision, user: DemoUser, kind: string, text: string, from: CollisionStatus | null = null, to: CollisionStatus | null = null, bulkId: string | null = null) {
  c.feed.push({ at: db.now().toISOString(), kind, userName: user.displayName, text, fromStatus: from, toStatus: to, version: null, depthMm: null, userId: user.id, bulkId });
  c.updatedAt = db.now().toISOString();
}

function requireMine(c: DemoCollision, user: DemoUser) {
  if (!isStaff(user) && side(c, user.disciplines ?? []) === null) throw new ChangeError(403, notMine);
}

/** Ручная смена статуса (CollisionChanges.Status + CollisionTransitions.Manual). */
export function changeStatus(db: DemoDb, c: DemoCollision, target: CollisionStatus, note: string | null | undefined, user: DemoUser, bulkId: string | null = null): void {
  requireMine(c, user);
  if (c.status === 'Fake' && target !== 'Fake' && !isStaff(user)) {
    const setBy = c.feed.filter((f) => f.toStatus === 'Fake').at(-1)?.userId;
    if (setBy !== user.id) throw new ChangeError(403, 'Снять фиктивную, поставленную другим, может координатор');
  }
  let next: CollisionStatus;
  if (target === 'Fake') {
    if (c.status === 'Fake') throw new ChangeError(409, 'Коллизия уже фиктивная');
    if (!note?.trim()) throw new ChangeError(400, 'Для фиктивной коллизии нужно примечание: почему она фиктивная');
    next = 'Fake';
  } else if (target === 'FixedPending') {
    if (c.status === 'FixedPending') throw new ChangeError(409, 'Коллизия уже отмечена исправленной');
    if (!['New', 'Active', 'Returned'].includes(c.status)) throw new ChangeError(409, 'Исправленной можно отметить только открытую коллизию');
    next = 'FixedPending';
  } else if (target === 'Active' && c.status === 'Fake') next = c.foundNow ? 'Active' : 'Fixed';
  else throw new ChangeError(409, 'Этот статус ставит прогон, а не человек');
  feed(db, c, user, 'Status', note?.trim() ?? '', c.status, next, bulkId);
  c.status = next;
}

export function changeAssignee(db: DemoDb, c: DemoCollision, assignee: CollisionAssignee, note: string | null | undefined, user: DemoUser, bulkId: string | null = null): void {
  requireMine(c, user);
  if (c.assignee === assignee) throw new ChangeError(409, '«Кто правит» уже такой');
  const text = note?.trim() ?? '';
  if (text.length > 2000) throw new ChangeError(400, 'Примечание — до 2000 символов');
  feed(db, c, user, 'Assignee', `Кто правит: ${assigneeText(c, c.assignee)} → ${assigneeText(c, assignee)}`, null, null, bulkId);
  c.assignee = assignee;
  if (text) feed(db, c, user, 'Note', text, null, null, bulkId);
}

export function take(db: DemoDb, c: DemoCollision, user: DemoUser, bulkId: string | null = null): void {
  const s = side(c, user.disciplines ?? []);
  if (!s) throw new ChangeError(409, 'Взять можно только коллизию своего раздела: ни один её элемент не из ваших разделов');
  const text = c.assignee === s ? `взял(а) ${user.displayName}: ${assigneeText(c, s)}` : `взял(а) ${user.displayName}: ${assigneeText(c, c.assignee)} → ${assigneeText(c, s)}`;
  feed(db, c, user, 'Assignee', text, null, null, bulkId);
  c.assignee = s;
  c.takenBy = user.id;
  c.takenAt = db.now().toISOString();
}

export function addNote(db: DemoDb, c: DemoCollision, text: string | null | undefined, user: DemoUser, bulkId: string | null = null): void {
  const note = text?.trim() ?? '';
  if (note.length === 0 || note.length > 2000) throw new ChangeError(400, 'Примечание — от 1 до 2000 символов');
  feed(db, c, user, 'Note', note, null, null, bulkId);
}
