import type { BulkRequest, CheckCount, CollisionCard, CollisionStatus, CollisionSummary } from '../../../api/types';
import type { DemoDb, DemoUser } from '../../db/types';
import type { Runtime } from '../../runtime';
import { checkKey, n, type DemoCollision } from '../../seed/clash';
import { error, json, noContent } from '../../server/http';
import { notify } from '../overview';
import {
  addNote,
  apply,
  ChangeError,
  changeAssignee,
  changeStatus,
  elementGroups,
  facets,
  filterOf,
  groupKinds,
  isOpen,
  keyGroups,
  needCheck,
  row,
  side,
  sort,
  take,
  type Filter,
} from './common';
import { myQuery } from './my';

// Коллизии утверждённой проверки: сводка, список, фасеты, карточка, отработка, массовые действия.
// Сверка с сервером: Clash/Collisions/CollisionEndpoints.cs, BulkEndpoints.cs.

export function partCollisions(db: DemoDb, partId: string): DemoCollision[] {
  return db.clash.collisions.filter((c) => c.partId === partId);
}

/** Пары наборов внутри проверки (KeyGroups.SetPairIdsAsync): setpair — «setA|setB» в форме N. */
function inSetPair(list: DemoCollision[], check: string | null, setpair: string | null): DemoCollision[] {
  if (!setpair) return list;
  if (!check) return [];
  return list.filter((c) => c.checks.includes(check) && `${n(c.a.setIds[0] ?? '')}|${n(c.b.setIds[0] ?? '')}` === setpair);
}

export function summary(db: DemoDb, partId: string): CollisionSummary | null {
  const part = db.clash.parts.find((p) => p.id === partId);
  if (!part) return null;
  const all = partCollisions(db, partId);
  const statuses = new Map<CollisionStatus, number>();
  for (const c of all) statuses.set(c.status, (statuses.get(c.status) ?? 0) + 1);
  const counts = new Map<string, number>();
  for (const c of all) if (isOpen(c)) for (const k of c.checks) counts.set(k, (counts.get(k) ?? 0) + 1);
  const checks: CheckCount[] = part.config.matrix
    .filter((m) => m.enabled)
    .map((m) => {
      const a = part.config.groups.find((g) => g.id === m.groupA)!;
      const b = part.config.groups.find((g) => g.id === m.groupB)!;
      const key = checkKey(a.id, b.id);
      return { key, groupA: a.id, groupAName: a.name, groupB: b.id, groupBName: b.name, count: counts.get(key) ?? 0, toleranceMm: m.toleranceMm };
    });
  return {
    total: all.filter(isOpen).length,
    statuses: [...statuses].map(([status, count]) => ({ status, count })),
    checks,
  };
}

/** Изменение коллизии и всё, что за ним следует у сервера: событие, лента «Обзора», уведомление. */
export function changed(db: DemoDb, c: DemoCollision): void {
  db.emit('clash-collisions', c.partId);
}

function handleChange(db: DemoDb, c: DemoCollision | undefined, action: (c: DemoCollision) => void) {
  if (!c) return error(404, 'Не найдено');
  try {
    action(c);
  } catch (e) {
    if (e instanceof ChangeError) return error(e.status, e.message);
    throw e;
  }
  changed(db, c);
  return json(row(db, c));
}

export function registerClashCollisions({ db, router }: Runtime): void {
  const member = { role: 'Member' as const };
  const find = (id: string) => db.clash.collisions.find((c) => c.id === id);

  router.on('GET', '/api/clash/parts/:id/approved/summary', ({ params }) => {
    const s = summary(db, params.id);
    return s ? json(s) : error(404, 'Не найдено');
  }, member);
  router.on('GET', '/api/clash/parts/:id/approved/collisions', ({ params, query }) => {
    const f = filterOf(query);
    const page = Math.max(1, Number(query.get('page') ?? 1) || 1);
    const size = Math.min(Math.max(Number(query.get('pageSize') ?? 50) || 50, 1), 500);
    const base = inSetPair(partCollisions(db, params.id), f.check ?? null, query.get('setpair'));
    const list = apply(db, base, f);
    const group = query.get('group')?.trim().toLowerCase() ?? null;
    if (group && groupKinds.includes(group)) {
      if (group === 'setpair' && !f.check) return error(400, needCheck);
      return json(keyGroups(db, list, group, db.clash.parts, f.check ?? null, page, size));
    }
    if (group === 'element') {
      const s = query.get('side')?.trim();
      if (!s) return error(400, 'Выберите раздел: группировать по его элементам');
      return json(elementGroups(db, list, [s], page, size));
    }
    const sorted = sort(list, query.get('sort'));
    return json({ total: list.length, items: sorted.slice((page - 1) * size, page * size).map((c) => row(db, c)) });
  }, member);
  router.on('GET', '/api/clash/parts/:id/approved/facets', ({ params, query }) => {
    const f = filterOf(query);
    return json(facets(db, inSetPair(partCollisions(db, params.id), f.check ?? null, query.get('setpair')), f));
  }, member);

  router.on('GET', '/api/clash/collisions/:id', ({ params }) => {
    const c = find(params.id);
    if (!c) return error(404, 'Не найдено');
    const card: CollisionCard = {
      collision: row(db, c),
      feed: [...c.feed].sort((x, y) => y.at.localeCompare(x.at)).map(({ userId, ...f }) => ({ ...f, userId: userId ?? null })),
    };
    return json(card);
  }, member);
  router.on('POST', '/api/clash/collisions/:id/seen', ({ user, params }) => {
    const c = find(params.id);
    if (!c) return error(404, 'Не найдено');
    if (!c.seenBy.includes(user.id)) c.seenBy.push(user.id);
    return noContent();
  }, member);
  router.on('POST', '/api/clash/collisions/:id/status', ({ user, params, body }) => {
    const b = body as { status: CollisionStatus; note?: string | null };
    return handleChange(db, find(params.id), (c) => changeStatus(db, c, b.status, b.note, user));
  }, member);
  router.on('POST', '/api/clash/collisions/:id/assignee', ({ user, params, body }) => {
    const b = body as { assignee: DemoCollision['assignee']; note?: string | null };
    return handleChange(db, find(params.id), (c) => changeAssignee(db, c, b.assignee, b.note, user));
  }, member);
  router.on('POST', '/api/clash/collisions/:id/take', ({ user, params }) => handleChange(db, find(params.id), (c) => take(db, c, user)), member);
  router.on('POST', '/api/clash/collisions/:id/notes', ({ user, params, body }) =>
    handleChange(db, find(params.id), (c) => addNote(db, c, (body as { text?: string }).text, user)), member);
  router.on('POST', '/api/clash/collisions/:id/merge', ({ user, params, body }) => {
    const c = find(params.id);
    const into = find((body as { predecessorId?: string; targetId?: string }).predecessorId ?? (body as { targetId?: string }).targetId ?? '');
    if (!c || !into) return error(404, 'Не найдено');
    if (c.partId !== into.partId) return error(400, 'Объединять можно коллизии одной проверки');
    into.feed.push({ at: db.now().toISOString(), kind: 'Merged', userName: user.displayName, text: `Объединена с №${c.number}`, fromStatus: null, toStatus: null, version: null, depthMm: null, userId: user.id });
    db.clash.collisions.splice(db.clash.collisions.indexOf(c), 1);
    changed(db, into);
    return json(row(db, into));
  }, { role: 'Operator' });

  // Массовые действия: по выбранным или по фильтру списка (BulkEndpoints).
  router.on('POST', '/api/clash/collisions/bulk', ({ user, body }) => {
    const b = body as BulkRequest;
    let targets: DemoCollision[];
    if (b.ids?.length) targets = b.ids.map(find).filter((c): c is DemoCollision => !!c);
    else if (b.filter) {
      const f = b.filter as Filter & { my?: boolean; scope?: string; object?: string; since?: string; setpair?: string };
      targets = f.my ? myQuery(db, user, new URLSearchParams(Object.entries(f).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]))) : apply(db, inSetPair(partCollisions(db, b.partId), f.check ?? null, f.setpair ?? null), f);
    } else return error(400, 'Выберите коллизии или задайте фильтр');
    if (b.expectedCount !== undefined && b.expectedCount !== targets.length)
      return error(409, `Список изменился: под фильтр попадает ${targets.length}, а не ${b.expectedCount}. Обновите страницу и повторите`);
    const bulkId = db.rng.uuid();
    const refused: { number: number; reason: string }[] = [];
    let done = 0;
    let unchanged = 0;
    for (const c of targets) {
      try {
        switch (b.action) {
          case 'Take':
            take(db, c, user, bulkId);
            break;
          case 'Assignee':
            changeAssignee(db, c, b.assignee!, b.note, user, bulkId);
            break;
          case 'Fake':
            changeStatus(db, c, 'Fake', b.note, user, bulkId);
            break;
          case 'FixedPending':
            changeStatus(db, c, 'FixedPending', b.note, user, bulkId);
            break;
          case 'Note':
            addNote(db, c, b.note, user, bulkId);
            break;
          case 'Seen':
            if (!c.seenBy.includes(user.id)) c.seenBy.push(user.id);
            break;
        }
        done++;
      } catch (e) {
        if (e instanceof ChangeError && e.status === 409 && /уже/.test(e.message)) unchanged++;
        else if (e instanceof ChangeError) refused.push({ number: c.number, reason: e.message });
        else throw e;
      }
    }
    if (done > 0) db.emit('clash-collisions', b.partId);
    return json({ done, refused, unchanged });
  }, member);

  // Новые коллизии в разделах проектировщика — уведомление (clash.new), как после прогона на сервере.
  db.onCollisionsFound.push((d, found) => {
    const byUser = new Map<string, number>();
    for (const c of found)
      for (const u of d.users)
        if (u.role === 'Designer' && side(c, u.disciplines ?? []) !== null) byUser.set(u.id, (byUser.get(u.id) ?? 0) + 1);
    for (const [userId, count] of byUser) notify(d, userId, 'clash.new', 'Новые коллизии', `В ваших разделах новых коллизий: ${count}`, '/clash/my');
  });
}

export type { DemoUser };
