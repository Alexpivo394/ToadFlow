import type { MyCollisionRow, MySummary } from '../../../api/types';
import type { DemoDb, DemoUser } from '../../db/types';
import type { Runtime } from '../../runtime';
import { n, type DemoCollision } from '../../seed/clash';
import { error, json, noContent } from '../../server/http';
import { byElement, byLevel, byText, elementGroups, facets, groupKinds, isOpen, keyGroups, mineToFix, pairKey, row, sort, statusesOf } from './common';

// «Мои коллизии»: коллизии разделов пользователя во всех утверждённых проверках.
// Сверка с сервером: Clash/Collisions/MyEndpoints.cs, MyCollisions.cs.

const firstVisitWindowMs = 7 * 86_400_000;

/** Отметка «новые с прошлого визита» (MyCollisions.Mark). */
function mark(db: DemoDb, user: DemoUser): number {
  const seen = db.clash.mySeenAt.get(user.id);
  return seen ? Date.parse(seen) : db.now().getTime() - firstVisitWindowMs;
}

const unseen = (c: DemoCollision, user: DemoUser) => isOpen(c) && !c.seenBy.includes(user.id);

const returnedSince = (c: DemoCollision, at: number) => c.feed.some((f) => f.kind === 'Status' && f.toStatus === 'Returned' && Date.parse(f.at) > at);

/** Выборка «Моих» по фильтру (MyCollisions.Query). */
export function myQuery(db: DemoDb, user: DemoUser, q: URLSearchParams, without?: string): DemoCollision[] {
  const ds = user.disciplines ?? [];
  if (ds.length === 0) return [];
  const t = (k: string) => (k === without ? null : q.get(k)?.trim() || null);
  const partId = t('partId');
  const object = t('object');
  const parts = new Set(db.clash.parts.filter((p) => (!partId || p.id === partId) && (!object || (p.object || 'Без проекта') === object)).map((p) => p.id));
  const scope = t('scope')?.toLowerCase();
  const statuses = statusesOf(t('status'));
  const pair = t('pair');
  const check = t('check');
  const level = t('level');
  const model = t('model');
  const modelIds = model ? new Set(db.models.filter((m) => n(m.id) === model.replace(/-/g, '') || m.name.replace(/\.rvt$/i, '') === model).map((m) => m.id)) : null;
  const element = t('element');
  const category = t('category');
  const text = t('q');
  const since = t('since')?.toLowerCase();
  const at = mark(db, user);
  return db.clash.collisions.filter((c) => {
    if (!parts.has(c.partId) || (!ds.includes(c.a.discipline) && !ds.includes(c.b.discipline))) return false;
    if (scope !== 'all' && mineToFix(c, ds) !== (scope !== 'taken')) return false;
    if (statuses && !statuses.includes(c.status)) return false;
    if (pair && pairKey(c) !== pair) return false;
    if (check && !c.checks.includes(check)) return false;
    if (level && !byLevel(c, level)) return false;
    if (modelIds && !modelIds.has(c.a.modelId) && !modelIds.has(c.b.modelId)) return false;
    if (element && !byElement(c, element)) return false;
    if (category && c.a.category !== category && c.b.category !== category) return false;
    if (text && !byText(c, text)) return false;
    if (since === 'visit' && !(Date.parse(c.createdAt) > at || returnedSince(c, at))) return false;
    if (since === 'unseen' && !unseen(c, user)) return false;
    return true;
  });
}

export function mySummary(db: DemoDb, user: DemoUser): MySummary {
  const ds = [...(user.disciplines ?? [])].sort((a, b) => a.localeCompare(b, 'ru'));
  const previous = db.clash.mySeenAt.get(user.id) ?? null;
  if (ds.length === 0) return { disciplines: [], toFix: 0, takenByOther: 0, newSinceVisit: 0, previousSeenAt: previous };
  const at = mark(db, user);
  const open = myQuery(db, user, new URLSearchParams({ scope: 'all' }));
  return {
    disciplines: ds,
    toFix: open.filter((c) => mineToFix(c, ds)).length,
    takenByOther: open.filter((c) => !mineToFix(c, ds)).length,
    newSinceVisit: open.filter((c) => Date.parse(c.createdAt) > at || returnedSince(c, at)).length,
    previousSeenAt: previous,
    newForMe: open.filter((c) => unseen(c, user)).length,
  };
}

export function registerClashMy({ db, router }: Runtime): void {
  const member = { role: 'Member' as const };
  router.on('GET', '/api/clash/my', ({ user, query }) => {
    const group = query.get('group')?.trim().toLowerCase() ?? null;
    if (group === 'setpair') return error(400, 'В «Моих» нет группировки по парам наборов — откройте проверку');
    const page = Math.max(1, Number(query.get('page') ?? 1) || 1);
    const size = Math.min(Math.max(Number(query.get('pageSize') ?? 50) || 50, 1), 500);
    const list = myQuery(db, user, query);
    if (group === 'element') return json(elementGroups(db, list, user.disciplines ?? [], page, size));
    if (group && groupKinds.includes(group)) return json(keyGroups(db, list, group, db.clash.parts, null, page, size));
    const s = query.get('sort');
    const ordered =
      s === 'new'
        ? [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.number - b.number)
        : s === 'depth' || s === 'level'
          ? sort(list, s)
          : [...list].sort((a, b) => a.partId.localeCompare(b.partId) || a.number - b.number);
    const parts = new Map(db.clash.parts.map((p) => [p.id, p]));
    const items: MyCollisionRow[] = ordered.slice((page - 1) * size, page * size).map((c) => {
      const part = parts.get(c.partId)!;
      const taker = c.takenBy && c.takenBy !== user.id ? db.users.find((u) => u.id === c.takenBy) : null;
      return {
        collision: row(db, c),
        partId: part.id,
        partName: part.name,
        object: part.object,
        part: part.part,
        mineToFix: mineToFix(c, user.disciplines ?? []),
        takenBy: taker?.displayName ?? null,
        takenAt: taker ? c.takenAt : null,
        unseen: unseen(c, user),
      };
    });
    return json({ total: list.length, items });
  }, member);
  router.on('GET', '/api/clash/my/summary', ({ user }) => json(mySummary(db, user)), member);
  router.on('GET', '/api/clash/my/facets', ({ user, query }) => {
    if ((user.disciplines ?? []).length === 0) return json({ pairs: [], levels: [], models: [], categories: [] });
    // Фасет без своего фильтра: базу берём без него и считаем фасеты общим способом.
    const base = (k: string) => myQuery(db, user, query, k);
    const all = { status: 'all' };
    return json({ pairs: facets(db, base('pair'), all).pairs, levels: facets(db, base('level'), all).levels, models: facets(db, base('model'), all).models, categories: facets(db, base('category'), all).categories });
  }, member);
  router.on('POST', '/api/clash/my/visit', ({ user }) => {
    db.clash.mySeenAt.set(user.id, db.now().toISOString());
    return noContent();
  }, member);
}
