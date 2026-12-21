import type { FamilyCardView, FamilyFacets, FamilyHit, FamilyReviewItem, LibraryStatus } from '../../../pages/families/api';
import { journal } from '../../db/journal';
import { DAY_MS } from '../../db/time';
import type { DemoDb, DemoUser } from '../../db/types';
import { renderBoxesPng } from '../../render/collisionImage';
import type { Runtime } from '../../runtime';
import type { DemoFamily } from '../../seed/families';
import { error, json, noContent, unavailableFile } from '../../server/http';
import { notify } from '../overview';

// Семейства: поиск и фасеты, карточка, превью, проверка версий, итерации, случаи библиотеки, настройки и состояние.
// Сверка с сервером: Families/Search/*.cs, Cards/*.cs, Actions/ActionEndpoints.cs, Scan/ScanEndpoints.cs, FamiliesEndpoints.cs,
// Analytics/FamiliesAnalytics.cs.

const isDesigner = (u: DemoUser) => u.role === 'Designer';

/** Видимость карточек (CardVisibility.Visible): проектировщику — утверждённые (и непроверенные по запросу), координатору — по фильтру состояния. */
function visible(user: DemoUser, cards: DemoFamily[], state: string | null, unreviewed: boolean): DemoFamily[] {
  if (!isDesigner(user)) return cards.filter((c) => (state ? c.state === state : unreviewed ? c.state !== 'Archived' : c.state === 'Approved'));
  return cards.filter((c) => c.state === 'Approved' || (unreviewed && c.state === 'InReview'));
}

const searchText = (c: DemoFamily) => `${c.name} ${c.relativePath} ${c.category} ${c.section} ${c.tags.join(' ')} ${c.manufacturer ?? ''} ${c.content.parameters.map((p) => p.name).join(' ')}`.toLowerCase();

function hit(c: DemoFamily): FamilyHit {
  const current = c.versions.find((v) => v.isCurrent);
  return {
    id: c.id,
    name: c.name,
    section: c.section,
    relativePath: c.relativePath,
    category: c.category,
    revitYear: c.revitYear,
    typeCount: c.content.types.length,
    state: c.state,
    hasPreview: !!current?.hasPreview,
    updatedAt: c.updatedAt,
    previewHash: current?.hasPreview ? current.hash : null,
    loadCount: c.loadCount,
    coordinatorsOnly: c.coordinatorsOnly,
    iterationCount: c.iterations.filter((i) => !i.removedAt && !i.isFinal).length,
  };
}

function cardView(db: DemoDb, c: DemoFamily, user: DemoUser): FamilyCardView {
  const current = c.versions.find((v) => v.isCurrent) ?? null;
  return {
    id: c.id,
    name: c.name,
    relativePath: c.relativePath,
    fullPath: `${db.families.settings.root}\\${c.relativePath.replace(/\//g, '\\')}`,
    section: c.section,
    state: c.state,
    category: c.category,
    placement: c.placement,
    revitYear: c.revitYear,
    typeCount: c.content.types.length,
    description: c.description,
    tags: c.tags,
    manufacturer: c.manufacturer,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    archivedAt: c.archivedAt,
    currentVersionId: current?.id ?? null,
    currentReadState: current?.readState ?? null,
    currentReadError: null,
    hasPreview: !!current?.hasPreview,
    content: c.content,
    versions: [...c.versions].reverse().map(({ authorId, ...v }) => ({ ...v, authorName: authorId ? (db.users.find((u) => u.id === authorId)?.displayName ?? null) : null })),
    loadCount: c.loadCount,
    lastLoadedAt: c.lastLoadedAt,
    openFixRequests: db.families.requests.filter((r) => r.kind === 'Fix' && r.targetCardId === c.id && ['New', 'InWork', 'NeedInfo', 'Review'].includes(r.state)).map((r) => ({ id: r.id, number: r.number, title: r.title })),
    loadedProjects: c.loadedProjects,
    coordinatorsOnly: c.coordinatorsOnly,
    silent: c.silent,
    iterations: c.iterations.filter((i) => !isDesigner(user) || !i.coordinatorsOnly),
  };
}

function facets(cards: DemoFamily[]): FamilyFacets {
  const count = (xs: string[]) => {
    const m = new Map<string, number>();
    for (const x of xs) if (x) m.set(x, (m.get(x) ?? 0) + 1);
    return [...m].map(([value, c]) => ({ value, count: c })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'ru'));
  };
  return {
    sections: count(cards.map((c) => c.section)),
    categories: count(cards.map((c) => c.category)),
    years: count(cards.map((c) => String(c.revitYear))).sort((a, b) => a.value.localeCompare(b.value)),
    placements: count(cards.map((c) => c.placement)),
  };
}

const publish = (db: DemoDb, user: DemoUser, cardId: string | null, text: string) => {
  journal(db, user, 'CatalogChanged', text);
  db.emit('families', cardId ?? '');
};

export function registerFamiliesCatalog({ db, router }: Runtime): void {
  const member = { role: 'Member' as const };
  const op = { role: 'Operator' as const };
  const card = (id: string) => db.families.cards.find((c) => c.id === id);
  const versionOf = (id: string) => {
    for (const c of db.families.cards) {
      const v = c.versions.find((x) => x.id === id);
      if (v) return { c, v };
    }
    return null;
  };
  const iterationOf = (id: string) => {
    for (const c of db.families.cards) {
      const i = c.iterations.find((x) => x.id === id);
      if (i) return { c, i };
    }
    return null;
  };

  router.on('GET', '/api/families/search', ({ user, query }) => {
    const q = (query.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10);
    let list = visible(user, db.families.cards, query.get('state'), query.get('unreviewed') === 'true');
    for (const w of q) list = list.filter((c) => searchText(c).includes(w));
    const section = query.get('section');
    const category = query.get('category');
    const year = query.get('year');
    const placement = query.get('placement');
    if (section) list = list.filter((c) => c.section === section);
    if (category) list = list.filter((c) => c.category === category);
    if (year) list = list.filter((c) => c.revitYear === Number(year));
    if (placement) list = list.filter((c) => c.placement === placement);
    const page = Math.max(1, Number(query.get('page') ?? 1) || 1);
    if (list.length === 0 && page === 1 && !section && !category && !year && !placement && q.length) {
      const text = q.join(' ');
      const miss = db.families.misses.find((m) => m.query === text);
      if (miss) {
        miss.count++;
        miss.lastAt = db.now().toISOString();
        if (!miss.userIds.includes(user.id)) miss.userIds.push(user.id);
      } else db.families.misses.push({ query: text, userIds: [user.id], count: 1, lastAt: db.now().toISOString(), requestId: null });
    }
    const byName = (c: DemoFamily) => q.every((w) => c.name.toLowerCase().includes(w));
    list = [...list].sort((a, b) => Number(byName(b)) - Number(byName(a)) || b.loadCount - a.loadCount || b.updatedAt.localeCompare(a.updatedAt) || a.name.localeCompare(b.name, 'ru'));
    const size = Math.min(Math.max(Number(query.get('pageSize') ?? 40) || 40, 1), 200);
    return json({ items: list.slice((page - 1) * size, page * size).map(hit), total: list.length });
  }, member);
  router.on('GET', '/api/families/facets', ({ user, query }) => json(facets(visible(user, db.families.cards, query.get('state'), query.get('unreviewed') === 'true'))), member);
  router.on('GET', '/api/families/misses', () =>
    json([...db.families.misses].sort((a, b) => b.count - a.count).map((m) => {
      const r = m.requestId ? db.families.requests.find((x) => x.id === m.requestId) : null;
      return { query: m.query, count: m.count, users: m.userIds.length, lastAt: m.lastAt, requestId: r?.id ?? null, requestNumber: r?.number ?? null };
    })), op);

  router.on('GET', '/api/families/:id:guid', ({ user, params, query }) => {
    const c = card(params.id);
    if (!c || (isDesigner(user) && !(c.state === 'Approved' || (query.get('unreviewed') === 'true' && c.state === 'InReview')))) return error(404, 'Не найдено');
    return json(cardView(db, c, user));
  }, member);
  router.on('GET', '/api/families/:id:guid/preview', async ({ params }) => {
    const c = card(params.id);
    if (!c) return error(404, 'Не найдено');
    const colors: Record<string, string> = { Окна: '#74c0fc', Двери: '#e8a87c', 'Оборудование ОВ': '#4dabf7', Сантехника: '#e9ecef', 'Арматура трубопроводов': '#ff922b', Электрика: '#ffe066', Мебель: '#c49a6c' };
    const k = c.content.types.length;
    const box = { min: [0, 0, 0] as [number, number, number], max: [600 + k * 80, 300 + (c.name.length % 5) * 120, 400 + (c.name.length % 7) * 150] as [number, number, number], color: colors[c.section] ?? '#adb5bd' };
    return new Response(await renderBoxesPng([box], { w: 256, h: 256 }), { status: 200, headers: { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=31536000' } });
  }, member);
  router.on('GET', '/api/families/review', () => {
    const items: FamilyReviewItem[] = db.families.cards.flatMap((c) =>
      c.versions.filter((v) => v.state === 'InReview').map((v) => ({ cardId: c.id, versionId: v.id, name: c.name, relativePath: v.relativePath, isNew: c.state === 'InReview', revitYear: v.revitYear, seenAt: v.seenAt })),
    );
    return json(items.sort((a, b) => a.seenAt.localeCompare(b.seenAt)));
  }, op);
  router.on('GET', '/api/families/issues', ({ query }) => json(db.families.issues.filter((i) => query.get('open') !== 'true' || !i.resolvedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt))), op);
  router.on('POST', '/api/families/issues/:id/resolve', ({ user, params }) => {
    const i = db.families.issues.find((x) => x.id === params.id);
    if (!i) return error(404, 'Не найдено');
    if (i.kind === 'UnreviewedChange' || i.kind === 'Unreadable') return error(400, 'Этот случай закроется сам, когда его причину исправят в папке библиотеки');
    i.resolvedAt = db.now().toISOString();
    publish(db, user, i.cardId, `Семейства: случай «${i.text}» снят`);
    return noContent();
  }, op);
  router.on('POST', '/api/families/issues/:id/answer', ({ user, params, body }) => {
    const i = db.families.issues.find((x) => x.id === params.id);
    if (!i) return error(404, 'Не найдено');
    if (i.resolvedAt) return error(400, 'Случай уже решён');
    const answer = (body as { answer: string }).answer;
    if (!['delete', 'keep', 'rename', 'same', 'other', 'retry'].includes(answer)) return error(400, 'Такого ответа на этот случай нет');
    i.resolvedAt = db.now().toISOString();
    publish(db, user, i.cardId, `Семейства: случай «${i.text}» решён`);
    return noContent();
  }, op);
  router.on('PUT', '/api/families/:id:guid/notes', ({ user, params, body }) => {
    const c = card(params.id);
    if (!c) return error(404, 'Не найдено');
    const b = body as { description: string | null; tags: string[]; manufacturer: string | null };
    if ((b.description ?? '').length > 2000 || (b.manufacturer ?? '').length > 200 || b.tags.length > 20) return error(400, 'Описание — до 2000 знаков, производитель — до 200, меток — до 20');
    Object.assign(c, { description: b.description?.trim() || null, tags: b.tags.map((t) => t.trim()).filter(Boolean), manufacturer: b.manufacturer?.trim() || null });
    publish(db, user, c.id, `Семейства: изменено описание «${c.name}»`);
    return json(cardView(db, c, user));
  }, op);
  router.on('PUT', '/api/families/:id:guid/flags', ({ user, params, body }) => {
    const c = card(params.id);
    if (!c) return error(404, 'Не найдено');
    const b = body as { coordinatorsOnly?: boolean; silent?: boolean };
    if (b.coordinatorsOnly !== undefined) c.coordinatorsOnly = b.coordinatorsOnly;
    if (b.silent !== undefined) c.silent = b.silent;
    publish(db, user, c.id, `Семейства: изменены флаги «${c.name}»`);
    return noContent();
  }, op);

  // Действия с файлами библиотеки.
  router.on('GET', '/api/families/actions', () => json({ available: true, reason: null }), op);
  router.on('GET', '/api/families/folders', () => json([...new Set(db.families.cards.map((c) => c.section).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru'))), op);
  router.on('POST', '/api/families/:id:guid/approve', ({ user, params, body }) => {
    const c = card(params.id);
    if (!c) return error(404, 'Не найдено');
    if (c.state !== 'InReview') return error(400, 'Утвердить и переложить можно только новое семейство из папки проверки');
    const folder = ((body as { folder?: string }).folder ?? '').trim();
    if (!folder || folder.startsWith('_') || folder.includes('..')) return error(400, 'Укажите папку библиотеки вне папки проверки и служебной папки, без «..»');
    c.state = 'Approved';
    c.section = folder.split('/')[0];
    c.relativePath = `${folder}/${c.relativePath.split('/').pop()}`;
    for (const v of c.versions) if (v.state === 'InReview') v.state = 'Approved';
    c.updatedAt = db.now().toISOString();
    publish(db, user, c.id, `Семейства: утверждено новое семейство «${c.name}»`);
    return json(cardView(db, c, user));
  }, op);
  router.on('POST', '/api/families/:id:guid/archive', ({ user, params }) => {
    const c = card(params.id);
    if (!c) return error(404, 'Не найдено');
    if (c.state === 'Archived') return error(400, 'Семейство уже в архиве');
    c.state = 'Archived';
    c.archivedAt = db.now().toISOString();
    publish(db, user, c.id, `Семейства: «${c.name}» в архиве`);
    return noContent();
  }, op);
  router.on('POST', '/api/families/:id:guid/restore', ({ user, params }) => {
    const c = card(params.id);
    if (!c) return error(404, 'Не найдено');
    if (c.state !== 'Archived') return error(400, 'Семейство не в архиве');
    if (db.families.cards.some((x) => x.id !== c.id && x.state !== 'Archived' && x.name === c.name)) return error(409, `Имя «${c.name}» уже занято другим семейством библиотеки`);
    c.state = 'Approved';
    c.archivedAt = null;
    publish(db, user, c.id, `Семейства: «${c.name}» возвращено из архива`);
    return noContent();
  }, op);
  router.on('POST', '/api/families/versions/:id/approve', ({ user, params }) => {
    const found = versionOf(params.id);
    if (!found || found.v.state !== 'InReview' || found.c.state !== 'Approved') return error(400, 'Это не версия-кандидат утверждённого семейства');
    for (const v of found.c.versions) v.isCurrent = false;
    found.v.state = 'Approved';
    found.v.isCurrent = true;
    found.v.relativePath = found.c.relativePath;
    found.c.updatedAt = db.now().toISOString();
    publish(db, user, found.c.id, `Семейства: утверждена новая версия «${found.c.name}»`);
    // Тем, кто загружал семейство, — уведомление «обновилось» (family.updated).
    for (const u of db.users.filter((x) => x.role === 'Designer').slice(0, 3)) notify(db, u.id, 'family.updated', 'Обновилось семейство', `«${found.c.name}»: новая версия`, `/families?card=${found.c.id}`);
    return noContent();
  }, op);
  router.on('POST', '/api/families/versions/:id/reject', ({ user, params, body }) => {
    const found = versionOf(params.id);
    if (!found) return error(404, 'Не найдено');
    const reason = ((body as { reason?: string }).reason ?? '').trim();
    if (!reason || reason.length > 2000) return error(400, 'Напишите причину отклонения');
    if (found.v.state !== 'InReview' || found.c.state === 'Archived') return error(400, 'Отклонить можно только то, что лежит в папке проверки');
    found.v.state = 'Rejected';
    found.v.note = reason;
    if (found.c.state === 'InReview') db.families.cards.splice(db.families.cards.indexOf(found.c), 1);
    publish(db, user, found.c.id, `Семейства: отклонена версия «${found.c.name}» — ${reason}`);
    return noContent();
  }, op);
  router.on('POST', '/api/families/versions/:id/revert', ({ user, params }) => {
    const found = versionOf(params.id);
    if (!found || found.v.state !== 'Approved' || found.c.state !== 'Approved' || found.v.iterationId) return error(400, 'Вернуть можно прошлую утверждённую версию утверждённого семейства');
    if (found.v.isCurrent) return error(400, 'Эта версия и так действует');
    for (const v of found.c.versions) v.isCurrent = false;
    found.v.isCurrent = true;
    publish(db, user, found.c.id, `Семейства: «${found.c.name}» — возвращена версия от ${found.v.seenAt.slice(0, 10)}`);
    return noContent();
  }, op);
  router.on('PUT', '/api/families/versions/:id/comment', ({ params, body }) => {
    const found = versionOf(params.id);
    if (!found) return error(404, 'Не найдено');
    const comment = ((body as { comment?: string }).comment ?? '').trim();
    if (comment.length > 2000) return error(400, 'Комментарий — до 2000 знаков');
    found.v.comment = comment || null;
    return noContent();
  }, op);

  // Итерации.
  router.on('POST', '/api/families/:id:guid/iterations', ({ user, params, body }) => {
    const c = card(params.id);
    if (!c) return error(404, 'Не найдено');
    if (c.state === 'Archived') return error(400, 'Семейство в архиве — сначала верните его');
    const b = body as { name?: string; comment?: string | null; versionId?: string | null; coordinatorsOnly?: boolean };
    const name = (b.name ?? '').trim();
    if (!name) return error(400, 'Укажите название итерации');
    if (c.iterations.some((i) => i.name === name)) return error(409, `Итерация «${name}» у этого семейства уже есть`);
    const source = c.versions.find((v) => v.id === (b.versionId ?? c.versions.find((x) => x.isCurrent)?.id));
    if (!source) return error(400, 'Выберите версию этого семейства, от которой делается итерация');
    const id = db.rng.uuid();
    const versionId = db.rng.uuid();
    const rel = `${db.families.settings.iterationsFolder}/${c.name}/${name}/${c.name}.rfa`;
    c.versions.push({ ...source, id: versionId, isCurrent: false, iterationId: id, relativePath: rel, seenAt: db.now().toISOString(), note: `Итерация «${name}»` });
    c.iterations.push({
      id, name, comment: b.comment?.trim() || null, currentVersionId: versionId, relativePath: rel, fullPath: `${db.families.settings.root}\\${rel.replace(/\//g, '\\')}`,
      coordinatorsOnly: !!b.coordinatorsOnly, isFinal: false, finalVersionId: null, finalComment: null, finalByName: null, finalAt: null, removedAt: null,
      createdAt: db.now().toISOString(), updatedAt: db.now().toISOString(), revitYear: c.revitYear, currentHash: source.hash, previewHash: source.hash, currentReadState: 'Done', content: c.content,
    });
    publish(db, user, c.id, `Семейства: создана итерация «${name}» семейства «${c.name}»`);
    return json(cardView(db, c, user), 201);
  }, op);
  router.on('PUT', '/api/families/iterations/:id', ({ user, params, body }) => {
    const found = iterationOf(params.id);
    if (!found) return error(404, 'Не найдено');
    const b = body as { name?: string; comment?: string | null; coordinatorsOnly?: boolean };
    Object.assign(found.i, { name: b.name?.trim() || found.i.name, comment: b.comment?.trim() || null, coordinatorsOnly: !!b.coordinatorsOnly, updatedAt: db.now().toISOString() });
    publish(db, user, found.c.id, `Семейства: изменена итерация «${found.i.name}»`);
    return json(null);
  }, op);
  router.on('POST', '/api/families/iterations/:id/final', ({ user, params, body }) => {
    const comment = ((body as { comment?: string; versionId?: string | null }).comment ?? '').trim();
    if (!comment) return error(400, 'Напишите, что проделано в финальной версии');
    if (comment.length > 2000) return error(400, 'Комментарий — до 2000 знаков');
    const found = iterationOf(params.id);
    if (!found) return error(404, 'Не найдено');
    const versionId = (body as { versionId?: string | null }).versionId ?? found.i.currentVersionId;
    if (!versionId || !found.c.versions.some((v) => v.id === versionId && v.iterationId === found.i.id)) return error(400, 'Финальной можно сделать только версию этой итерации');
    Object.assign(found.i, { isFinal: true, finalVersionId: versionId, finalComment: comment, finalByName: user.displayName, finalAt: db.now().toISOString(), updatedAt: db.now().toISOString() });
    publish(db, user, found.c.id, `Семейства: итерация «${found.i.name}» завершена — ${comment}`);
    return json(null);
  }, op);
  router.on('DELETE', '/api/families/iterations/:id/final', ({ user, params }) => {
    const found = iterationOf(params.id);
    if (!found) return error(404, 'Не найдено');
    Object.assign(found.i, { isFinal: false, finalVersionId: null, finalComment: null, finalByName: null, finalAt: null, updatedAt: db.now().toISOString() });
    publish(db, user, found.c.id, `Семейства: снят финал итерации «${found.i.name}»`);
    return json(null);
  }, op);
  router.on('POST', '/api/families/iterations/:id/archive', ({ user, params }) => {
    const found = iterationOf(params.id);
    if (!found) return error(404, 'Не найдено');
    found.i.removedAt = db.now().toISOString();
    publish(db, user, found.c.id, `Семейства: итерация «${found.i.name}» убрана`);
    return json(null);
  }, op);
  router.on('POST', '/api/families/iterations/:id/restore', ({ user, params }) => {
    const found = iterationOf(params.id);
    if (!found) return error(404, 'Не найдено');
    found.i.removedAt = null;
    publish(db, user, found.c.id, `Семейства: итерация «${found.i.name}» возвращена`);
    return json(null);
  }, op);

  // Настройки, состояние библиотеки, агенты, обход.
  router.on('GET', '/api/families/settings', () => json(db.families.settings));
  router.on('PUT', '/api/families/settings', ({ user, body }) => {
    const b = body as DemoDb['families']['settings'];
    if (!b.root?.trim()) return error(400, 'Укажите корень библиотеки');
    db.families.settings = { ...db.families.settings, ...b };
    publish(db, user, null, 'Семейства: изменены параметры модуля');
    return json(db.families.settings);
  }, { role: 'Admin' });
  router.on('GET', '/api/families/status', () => {
    const agent = db.agents.find((a) => a.id === db.families.settings.libraryAgentId);
    const status: LibraryStatus = {
      configured: true,
      agentName: agent?.machineName ?? null,
      agentOnline: !!agent && agent.state !== 'Offline' && agent.state !== 'Disabled',
      lastScanAt: db.families.lastScanAt,
      lastScanComplete: true,
      lastScanErrors: [],
      pendingReads: 0,
      failedReads: db.families.issues.filter((i) => i.kind === 'Unreadable' && !i.resolvedAt).length,
    };
    return json(status);
  }, member);
  router.on('GET', '/api/families/agents', () => json(db.agents.map((a) => ({ id: a.id, machineName: a.machineName, online: a.state !== 'Offline' && a.state !== 'Disabled' }))), op);
  router.on('POST', '/api/families/scan', ({ user }) => {
    db.families.lastScanAt = db.now().toISOString();
    publish(db, user, null, 'Семейства: обход библиотеки запущен вручную');
    return json({ started: true });
  }, op);

  // Аналитика.
  router.on('GET', '/api/families/analytics', ({ query }) => {
    const days = Number(query.get('days') ?? 90) || 90;
    const since = db.now().getTime() - days * DAY_MS;
    const req = db.families.requests;
    const weeks = Array.from({ length: Math.ceil(days / 7) }, (_, i) => {
      const start = since + i * 7 * DAY_MS;
      return {
        week: new Date(start).toISOString().slice(0, 10),
        created: req.filter((r) => Date.parse(r.createdAt) >= start && Date.parse(r.createdAt) < start + 7 * DAY_MS).length,
        closed: req.filter((r) => r.closedAt && Date.parse(r.closedAt) >= start && Date.parse(r.closedAt) < start + 7 * DAY_MS).length,
      };
    });
    const open = (r: (typeof req)[number]) => ['New', 'InWork', 'NeedInfo', 'Review'].includes(r.state);
    return json({
      weeks,
      byDirection: db.families.directions.map((d) => {
        const mine = req.filter((r) => r.directionId === d.id);
        return { name: d.name, open: mine.filter(open).length, overdue: mine.filter((r) => open(r) && r.neededBy && Date.parse(r.neededBy) < db.now().getTime()).length, accepted: mine.filter((r) => r.state === 'Done').length, medianHours: 30, declinedShare: 0.08 };
      }),
      byAssignee: [...new Set(req.filter(open).map((r) => r.assigneeId).filter(Boolean))].map((id) => ({ name: db.users.find((u) => u.id === id)?.displayName ?? '—', open: req.filter((r) => open(r) && r.assigneeId === id).length })),
      topLoaded: [...db.families.cards].sort((a, b) => b.loadCount - a.loadCount).slice(0, 10).map((c) => ({ cardId: c.id, name: c.name, section: c.section, loads: c.loadCount })),
      unused: db.families.cards.filter((c) => c.state === 'Approved' && c.loadCount === 0).slice(0, 10).map((c) => ({ cardId: c.id, name: c.name, section: c.section, loads: 0 })),
      topMisses: db.families.misses.slice(0, 5).map((m) => ({ query: m.query, count: m.count, users: m.userIds.length, lastAt: m.lastAt, requestId: null, requestNumber: null })),
    });
  }, op);
  router.on('GET', '/api/families/analytics.xlsx', () => unavailableFile(), op);

  // «Обзор» и быстрый поиск.
  db.overview.push({
    module: 'families',
    tile: (d) => ({
      module: 'families',
      value: String(d.families.cards.filter((c) => c.state === 'Approved').length),
      label: 'семейств',
      trend: null,
      lines: [`на проверке: ${d.families.cards.reduce((n, c) => n + c.versions.filter((v) => v.state === 'InReview').length, 0)}`, `заявок открыто: ${d.families.requests.filter((r) => ['New', 'InWork', 'NeedInfo', 'Review'].includes(r.state)).length}`],
      link: '/families',
    }),
    attention: (d) => {
      const open = d.families.issues.filter((i) => !i.resolvedAt).length;
      return open ? [{ level: 'Todo' as const, text: `Семейства: ${open} ${open === 1 ? 'случай' : open < 5 ? 'случая' : 'случаев'} в библиотеке`, link: '/families/issues', module: 'families', minRole: 'Operator' as const }] : [];
    },
  });
  db.search.push((q, user) => {
    const s = q.toLowerCase();
    return visible(user, db.families.cards, null, false)
      .filter((c) => c.name.toLowerCase().includes(s))
      .slice(0, 5)
      .map((c) => ({ kind: 'family', title: c.name, subtitle: `Семейство · ${c.section}`, link: `/families?card=${c.id}` }));
  });
}
