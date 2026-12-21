import type { Direction, NewRequest, RequestEdit, RequestFile, RequestKind, RequestListItem, RequestResolution, RequestState, RequestUrgency, RequestView } from '../../../pages/families/api';
import { journal } from '../../db/journal';
import { DAY_MS } from '../../db/time';
import type { DemoDb, DemoUser } from '../../db/types';
import type { Runtime } from '../../runtime';
import { binary, error, json, noContent } from '../../server/http';
import { notify } from '../overview';

// Заявки на семейства и направления: создание, переписка, файлы, работа координатора, приёмка автором.
// Сверка с сервером: Families/Requests/RequestEndpoints.cs, RequestWorkflow.cs, RequestQueries.cs, RequestFiles.cs, DirectionEndpoints.cs.

export interface DemoRequest {
  id: string;
  number: number;
  title: string;
  text: string;
  reason: string | null;
  section: string;
  urgency: RequestUrgency;
  project: string;
  state: RequestState;
  authorId: string;
  assigneeId: string | null;
  cardId: string | null;
  kind: RequestKind;
  directionId: string | null;
  neededBy: string | null;
  promisedBy: string | null;
  blocksIssue: boolean;
  revitYear: number | null;
  targetCardId: string | null;
  resolution: RequestResolution | null;
  reviewSince: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  members: { userId: string; joinedAt: string }[];
  messages: { id: string; authorId: string | null; text: string; isEvent: boolean; at: string; fileIds: string[] }[];
  files: (RequestFile & { blobKey: string })[];
  seenAt: Record<string, string>;
}

const openStates: RequestState[] = ['New', 'InWork', 'NeedInfo', 'Review'];
export const isOpenRequest = (r: DemoRequest) => openStates.includes(r.state);
const isStaff = (u: DemoUser) => u.role === 'Operator' || u.role === 'Admin';
const name = (db: DemoDb, id: string | null) => (id ? (db.users.find((u) => u.id === id)?.displayName ?? '—') : null);

export function listItem(db: DemoDb, r: DemoRequest, me: string): RequestListItem {
  const now = db.now().getTime();
  const direction = db.families.directions.find((d) => d.id === r.directionId);
  const last = r.messages.at(-1);
  const turn = r.state === 'NeedInfo' || r.state === 'Review' ? 'author' : isOpenRequest(r) ? 'staff' : null;
  const card = r.cardId ? db.families.cards.find((c) => c.id === r.cardId) : null;
  const target = r.targetCardId ? db.families.cards.find((c) => c.id === r.targetCardId) : null;
  return {
    id: r.id,
    number: r.number,
    title: r.title,
    section: r.section,
    urgency: r.urgency,
    project: r.project,
    state: r.state,
    authorId: r.authorId,
    authorName: name(db, r.authorId) ?? '—',
    assigneeId: r.assigneeId,
    assigneeName: name(db, r.assigneeId),
    cardId: r.cardId,
    cardName: card?.name ?? null,
    members: r.members.length,
    isMember: r.members.some((m) => m.userId === me),
    unread: !!last && (!r.seenAt[me] || r.seenAt[me] < last.at) && last.authorId !== me,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    kind: r.kind,
    directionId: r.directionId,
    directionName: direction?.name ?? null,
    neededBy: r.neededBy,
    promisedBy: r.promisedBy,
    blocksIssue: r.blocksIssue,
    overdue: isOpenRequest(r) && !!r.neededBy && Date.parse(r.neededBy) < now,
    turn,
    waitingDays: Math.floor((now - Date.parse(r.updatedAt)) / DAY_MS),
    thumbnailFileId: r.files.find((f) => f.contentType.startsWith('image/'))?.id ?? null,
    revitYear: r.revitYear,
    targetCardId: r.targetCardId,
    targetCardName: target?.name ?? null,
    resolution: r.resolution,
    reviewSince: r.reviewSince,
  };
}

function view(db: DemoDb, r: DemoRequest, me: string): RequestView {
  return {
    request: listItem(db, r, me),
    text: r.text,
    reason: r.reason,
    members: r.members.map((m) => ({ userId: m.userId, name: name(db, m.userId) ?? '—' })),
    messages: r.messages.map((m) => ({ id: m.id, authorId: m.authorId, authorName: name(db, m.authorId), text: m.text, isEvent: m.isEvent, at: m.at, fileIds: m.fileIds })),
    files: r.files.map(({ blobKey, ...f }) => (void blobKey, f)),
    autoAcceptAt: r.state === 'Review' && r.reviewSince ? new Date(Date.parse(r.reviewSince) + (db.families.settings.autoAcceptDays ?? 5) * DAY_MS).toISOString() : null,
  };
}

/** Сообщение-событие и затем, на мгновение позже, сообщение человека — порядок как в исправлении 3.2.4. */
function say(db: DemoDb, r: DemoRequest, authorId: string | null, text: string, isEvent: boolean, fileIds: string[] = []): void {
  let at = db.now().getTime();
  const last = r.messages.at(-1);
  if (last && Date.parse(last.at) >= at) at = Date.parse(last.at) + 1;
  r.messages.push({ id: db.rng.uuid(), authorId, text, isEvent, at: new Date(at).toISOString(), fileIds });
  r.updatedAt = new Date(at).toISOString();
}

function directionCoordinators(db: DemoDb, r: DemoRequest): string[] {
  const d = db.families.directions.find((x) => x.id === r.directionId);
  const ids = d?.coordinators.map((c) => c.id) ?? [];
  return ids.length ? ids : db.users.filter((u) => u.role === 'Operator').map((u) => u.id);
}

export function registerFamiliesRequests({ db, router }: Runtime): void {
  const member = { role: 'Member' as const };
  const op = { role: 'Operator' as const };
  const find = (id: string) => db.families.requests.find((r) => r.id === id);
  const changed = (r: DemoRequest, user: DemoUser, what: string) => {
    journal(db, user, 'CatalogChanged', `Семейства: заявка № ${r.number} — ${what}`);
    db.emit('family-requests', r.id);
  };
  const act = (id: string, user: DemoUser, what: string, action: (r: DemoRequest) => string | null) => {
    const r = find(id);
    if (!r) return error(404, 'Не найдено');
    const problem = action(r);
    if (problem) return error(400, problem);
    say(db, r, user.id, `${user.displayName} ${what}`, true);
    changed(r, user, what);
    return json(view(db, r, user.id));
  };

  router.on('GET', '/api/families/requests', ({ user, query }) => {
    const scope = query.get('scope');
    const states = (query.get('state') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const words = (query.get('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const mineDirections = db.families.directions.filter((d) => d.coordinators.some((c) => c.id === user.id)).map((d) => d.id);
    let list = db.families.requests.filter((r) => {
      switch (scope) {
        case 'all':
          return true;
        case 'direction':
          return isOpenRequest(r) && (mineDirections.length === 0 || !r.directionId || mineDirections.includes(r.directionId));
        case 'assigned':
          return isOpenRequest(r) && r.assigneeId === user.id;
        case 'unassigned':
          return isOpenRequest(r) && !r.assigneeId;
        case 'needinfo':
          return r.state === 'NeedInfo';
        case 'review':
          return r.state === 'Review';
        default:
          return r.members.some((m) => m.userId === user.id) || r.assigneeId === user.id;
      }
    });
    if (states.length) list = list.filter((r) => states.some((s) => s.toLowerCase() === r.state.toLowerCase()));
    for (const w of words) list = list.filter((r) => `${r.number} ${r.title} ${r.text} ${r.project} ${r.section}`.toLowerCase().includes(w));
    list = [...list].sort(
      (a, b) =>
        Number(!isOpenRequest(a)) - Number(!isOpenRequest(b)) ||
        Number(isOpenRequest(b) && b.blocksIssue) - Number(isOpenRequest(a) && a.blocksIssue) ||
        (a.neededBy ?? '9999').localeCompare(b.neededBy ?? '9999') ||
        b.members.length - a.members.length ||
        a.createdAt.localeCompare(b.createdAt),
    );
    const page = Math.max(1, Number(query.get('page') ?? 1) || 1);
    const size = Math.min(Math.max(Number(query.get('pageSize') ?? 50) || 50, 1), 200);
    return json({ items: list.slice((page - 1) * size, page * size).map((r) => listItem(db, r, user.id)), total: list.length });
  }, member);
  router.on('GET', '/api/families/requests/updates', ({ user }) => json(db.families.requests.filter((r) => r.members.some((m) => m.userId === user.id)).map((r) => listItem(db, r, user.id)).filter((x) => x.unread)), member);
  router.on('GET', '/api/families/requests/similar', ({ user, query }) => {
    const words = (query.get('q') ?? '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    if (!words.length) return json({ families: [], requests: [] });
    const like = (text: string) => words.some((w) => text.toLowerCase().includes(w));
    return json({
      families: db.families.cards.filter((c) => c.state === 'Approved' && like(c.name)).slice(0, 5).map((c) => ({ id: c.id, name: c.name, section: c.section, relativePath: c.relativePath, category: c.category, revitYear: c.revitYear, typeCount: c.content.types.length, state: c.state, hasPreview: true, updatedAt: c.updatedAt, previewHash: c.versions.find((v) => v.isCurrent)?.hash ?? null, loadCount: c.loadCount, coordinatorsOnly: c.coordinatorsOnly, iterationCount: 0 })),
      requests: db.families.requests.filter((r) => isOpenRequest(r) && like(r.title)).slice(0, 5).map((r) => listItem(db, r, user.id)),
    });
  }, member);
  router.on('GET', '/api/families/requests/projects', ({ query }) => {
    const q = (query.get('q') ?? '').toLowerCase();
    return json([...new Set(db.families.requests.map((r) => r.project).concat(db.models.map((m) => m.folder)))].filter((p) => p && p.toLowerCase().includes(q)).sort().slice(0, 20));
  }, member);
  router.on('GET', '/api/families/requests/stats', ({ user }) => {
    const open = db.families.requests.filter(isOpenRequest);
    const now = db.now().getTime();
    const closed = db.families.requests.filter((r) => r.closedAt).map((r) => (Date.parse(r.closedAt!) - Date.parse(r.createdAt)) / 3_600_000).sort((a, b) => a - b);
    const mine = db.families.directions.filter((d) => d.coordinators.some((c) => c.id === user.id)).map((d) => d.id);
    return json({
      open: open.length,
      overdue: open.filter((r) => r.neededBy && Date.parse(r.neededBy) < now).length,
      unassigned: open.filter((r) => !r.assigneeId).length,
      medianCloseHours: closed.length ? closed[Math.floor(closed.length / 2)] : null,
      mineDirection: open.filter((r) => r.directionId && mine.includes(r.directionId)).length,
    });
  }, op);
  router.on('GET', '/api/families/requests/assignees', () =>
    json(db.users.filter((u) => !u.isDisabled && !u.isPending && (u.role === 'Operator' || u.role === 'Admin')).sort((a, b) => a.displayName.localeCompare(b.displayName, 'ru')).map((u) => ({ id: u.id, name: u.displayName }))), op);
  router.on('GET', '/api/families/requests/:id:guid', ({ user, params }) => {
    const r = find(params.id);
    return r ? json(view(db, r, user.id)) : error(404, 'Не найдено');
  }, member);
  router.on('POST', '/api/families/requests/:id:guid/seen', ({ user, params }) => {
    const r = find(params.id);
    if (r) r.seenAt[user.id] = db.now().toISOString();
    return noContent();
  }, member);

  router.on('POST', '/api/families/requests', ({ user, body }) => {
    const b = body as NewRequest & { urgency?: RequestUrgency };
    const title = b.title?.trim() ?? '';
    if (!title) return error(400, 'Напишите, какое семейство нужно');
    if (b.kind === 'Fix' && !db.families.cards.some((c) => c.id === b.targetCardId && c.state !== 'Archived')) return error(400, 'Укажите семейство каталога, в котором проблема');
    if (b.directionId && !db.families.directions.some((d) => d.id === b.directionId)) return error(400, 'Направление не найдено');
    if (b.revitYear !== null && b.revitYear !== undefined && (b.revitYear < 2020 || b.revitYear > 2027)) return error(400, 'Версия Revit — от 2020 до 2027');
    const now = db.now().toISOString();
    const direction = b.directionId ?? db.families.directions.find((d) => d.sections.includes(b.section))?.id ?? null;
    const r: DemoRequest = {
      id: db.rng.uuid(),
      number: Math.max(0, ...db.families.requests.map((x) => x.number)) + 1,
      title,
      text: b.text?.trim() ?? '',
      reason: null,
      section: b.section?.trim() ?? '',
      urgency: b.urgency ?? 'Normal',
      project: b.project?.trim() ?? '',
      state: 'New',
      authorId: user.id,
      assigneeId: null,
      cardId: null,
      kind: b.kind,
      directionId: direction,
      neededBy: b.neededBy,
      promisedBy: null,
      blocksIssue: b.blocksIssue,
      revitYear: b.revitYear,
      targetCardId: b.targetCardId,
      resolution: null,
      reviewSince: null,
      createdAt: now,
      updatedAt: now,
      closedAt: null,
      members: [{ userId: user.id, joinedAt: now }],
      messages: [],
      files: [],
      seenAt: { [user.id]: now },
    };
    for (const id of b.fileIds ?? []) {
      const f = db.families.files.get(id);
      if (f) r.files.push({ id, fileName: f.fileName, size: f.size, contentType: f.contentType, uploadedByName: user.displayName, at: now, messageId: null, uploadedBy: user.id, inline: false, blobKey: id });
    }
    db.families.requests.push(r);
    say(db, r, user.id, `${user.displayName} создал(а) заявку`, true);
    for (const c of directionCoordinators(db, r)) notify(db, c, 'request.new', 'Новая заявка', `№ ${r.number} «${r.title}»`, `/families/requests/${r.id}`);
    journal(db, user, 'CatalogChanged', `Семейства: новая заявка № ${r.number} «${title}»`);
    db.emit('family-requests', r.id);
    return json(listItem(db, r, user.id), 201);
  }, member);
  router.on('PUT', '/api/families/requests/:id:guid', ({ user, params, body }) => {
    const b = body as RequestEdit;
    if (!b.title?.trim()) return error(400, 'Напишите, какое семейство нужно');
    return act(params.id, user, 'изменил описание', (r) => {
      if (r.authorId !== user.id && !isStaff(user)) return 'Менять описание может автор или координатор';
      Object.assign(r, { title: b.title.trim(), text: b.text?.trim() ?? '', section: b.section?.trim() ?? '', project: b.project?.trim() ?? '', neededBy: b.neededBy, blocksIssue: b.blocksIssue, revitYear: b.revitYear });
      return null;
    });
  }, member);
  router.on('POST', '/api/families/requests/:id:guid/join', ({ user, params }) =>
    act(params.id, user, 'присоединился к заявке', (r) => {
      if (!isOpenRequest(r)) return 'Заявка уже закрыта';
      if (!r.members.some((m) => m.userId === user.id)) r.members.push({ userId: user.id, joinedAt: db.now().toISOString() });
      if (r.assigneeId) notify(db, r.assigneeId, 'request.joined', 'К заявке присоединились', `${user.displayName} тоже ждёт «${r.title}»`, `/families/requests/${r.id}`);
      return null;
    }), member);
  router.on('POST', '/api/families/requests/:id:guid/leave', ({ user, params }) =>
    act(params.id, user, 'вышел из заявки', (r) => {
      if (r.authorId === user.id) return 'Автор не может выйти из своей заявки';
      r.members = r.members.filter((m) => m.userId !== user.id);
      return null;
    }), member);
  router.on('POST', '/api/families/requests/:id:guid/messages', ({ user, params, body }) => {
    const b = body as { text?: string; fileIds?: string[] };
    const text = b.text?.trim() ?? '';
    if ((!text && !(b.fileIds ?? []).length) || text.length > 4000) return error(400, 'Сообщение — до 4000 знаков; пустое — только с файлами');
    const r = find(params.id);
    if (!r) return error(404, 'Не найдено');
    if (!isStaff(user) && !r.members.some((m) => m.userId === user.id)) return error(400, 'Писать в заявку могут её участники и координаторы — присоединитесь к ней');
    const answered = r.state === 'NeedInfo' && user.id !== r.assigneeId && r.members.some((m) => m.userId === user.id);
    if (answered) {
      r.state = 'InWork';
      say(db, r, null, 'Автор ответил', true);
    }
    say(db, r, user.id, text, false, b.fileIds ?? []);
    for (const id of b.fileIds ?? []) {
      const f = db.families.files.get(id);
      if (f) r.files.push({ id, fileName: f.fileName, size: f.size, contentType: f.contentType, uploadedByName: user.displayName, at: db.now().toISOString(), messageId: r.messages.at(-1)!.id, uploadedBy: user.id, inline: false, blobKey: id });
    }
    for (const m of r.members) if (m.userId !== user.id) notify(db, m.userId, 'request.message', 'Новое сообщение в заявке', `${user.displayName}: ${text.slice(0, 80) || 'приложил файлы'}`, `/families/requests/${r.id}`);
    db.emit('family-requests', r.id);
    return json(view(db, r, user.id));
  }, member);
  router.on('POST', '/api/families/requests/:id:guid/accept', ({ user, params }) =>
    act(params.id, user, 'принял работу', (r) => {
      if (r.state !== 'Review') return 'Принять можно только заявку на приёмке';
      if (r.authorId !== user.id && !isStaff(user)) return 'Принимает работу автор заявки';
      r.state = r.resolution === 'Existed' ? 'Exists' : 'Done';
      r.closedAt = db.now().toISOString();
      if (r.assigneeId) notify(db, r.assigneeId, 'request.closed', 'Заявка закрыта', `«${r.title}» принята автором`, `/families/requests/${r.id}`);
      return null;
    }), member);
  router.on('POST', '/api/families/requests/:id:guid/decline', ({ user, params, body }) => {
    const reason = ((body as { reason?: string; text?: string } | undefined)?.reason ?? (body as { text?: string } | undefined)?.text ?? '').trim();
    if (!reason) return error(400, 'Напишите, что не так');
    return act(params.id, user, `вернул работу: ${reason}`, (r) => {
      if (r.state !== 'Review') return 'Вернуть можно только заявку на приёмке';
      r.state = 'InWork';
      r.reviewSince = null;
      if (r.assigneeId) notify(db, r.assigneeId, 'request.declined', 'Автор вернул работу', `«${r.title}»: ${reason}`, `/families/requests/${r.id}`);
      return null;
    });
  }, member);
  router.on('POST', '/api/families/requests/:id:guid/withdraw', ({ user, params }) =>
    act(params.id, user, 'отозвал заявку', (r) => {
      if (r.authorId !== user.id) return 'Отозвать может только автор';
      if (!isOpenRequest(r)) return 'Заявка уже закрыта';
      r.state = 'Withdrawn';
      r.closedAt = db.now().toISOString();
      return null;
    }), member);

  // Работа координатора.
  router.on('POST', '/api/families/requests/:id:guid/take', ({ user, params, body }) => {
    const promised = (body as { promisedBy?: string | null } | undefined)?.promisedBy ?? null;
    return act(params.id, user, promised ? `взял в работу, обещает к ${promised.slice(0, 10)}` : 'взял в работу', (r) => {
      if (!isOpenRequest(r)) return 'Заявка закрыта — сначала верните её в работу';
      r.assigneeId = user.id;
      if (promised) r.promisedBy = promised;
      if (r.state === 'New') r.state = 'InWork';
      return null;
    });
  }, op);
  router.on('POST', '/api/families/requests/:id:guid/assign', ({ user, params, body }) => {
    const to = db.users.find((u) => u.id === (body as { userId: string }).userId && !u.isDisabled);
    if (!to || !isStaff(to)) return error(400, 'Передать можно координатору или администратору');
    return act(params.id, user, `передал заявку: ${to.displayName}`, (r) => {
      if (!isOpenRequest(r)) return 'Заявка закрыта — сначала верните её в работу';
      r.assigneeId = to.id;
      if (r.state === 'New') r.state = 'InWork';
      notify(db, to.id, 'request.assigned', 'Заявку передали мне', `«${r.title}» — передал ${user.displayName}`, `/families/requests/${r.id}`);
      return null;
    });
  }, op);
  router.on('POST', '/api/families/requests/:id:guid/promise', ({ user, params, body }) => {
    const promised = (body as { promisedBy?: string | null }).promisedBy ?? null;
    return act(params.id, user, promised ? `обещает к ${promised.slice(0, 10)}` : 'снял обещанный срок', (r) => {
      r.promisedBy = promised;
      return null;
    });
  }, op);
  router.on('POST', '/api/families/requests/:id:guid/ask', ({ user, params, body }) => {
    const text = ((body as { text?: string }).text ?? '').trim();
    if (!text) return error(400, 'Напишите вопрос');
    const r = find(params.id);
    if (!r) return error(404, 'Не найдено');
    r.state = 'NeedInfo';
    say(db, r, user.id, `${user.displayName} задал вопрос`, true);
    say(db, r, user.id, text, false);
    notify(db, r.authorId, 'request.ask', 'Вопрос по заявке', `«${r.title}»: ${text.slice(0, 80)}`, `/families/requests/${r.id}`);
    changed(r, user, 'задан вопрос автору');
    return json(view(db, r, user.id));
  }, op);
  router.on('POST', '/api/families/requests/:id:guid/direction', ({ user, params, body }) => {
    const id = (body as { directionId: string | null }).directionId;
    if (id && !db.families.directions.some((d) => d.id === id)) return error(400, 'Направление не найдено');
    return act(params.id, user, 'сменил направление', (r) => {
      r.directionId = id;
      return null;
    });
  }, op);
  const closeWithCard = (state: 'Done' | 'Exists') => ({ user, params, body }: { user: DemoUser; params: Record<string, string>; body: unknown }) => {
    const card = db.families.cards.find((c) => c.id === (body as { cardId: string }).cardId && c.state !== 'Archived');
    if (!card) return error(400, 'Семейство не найдено в каталоге');
    return act(params.id, user, `${state === 'Done' ? 'готово' : 'такое семейство уже есть'}: «${card.name}» — на приёмке у автора`, (r) => {
      if (r.state === 'Rejected' || r.state === 'Withdrawn') return 'Заявка закрыта — сначала верните её в работу';
      r.state = 'Review';
      r.cardId = card.id;
      r.resolution = state === 'Exists' ? 'Existed' : 'Made';
      r.reviewSince = db.now().toISOString();
      r.assigneeId ??= user.id;
      notify(db, r.authorId, 'request.review', 'Заявка готова — нужно принять', `«${r.title}»: ${card.name}`, `/families/requests/${r.id}`);
      return null;
    });
  };
  router.on('POST', '/api/families/requests/:id:guid/done', closeWithCard('Done'), op);
  router.on('POST', '/api/families/requests/:id:guid/exists', closeWithCard('Exists'), op);
  router.on('POST', '/api/families/requests/:id:guid/reject', ({ user, params, body }) => {
    const reason = ((body as { reason?: string }).reason ?? '').trim();
    if (!reason) return error(400, 'Напишите причину отклонения');
    return act(params.id, user, `отклонил заявку: ${reason}`, (r) => {
      r.state = 'Rejected';
      r.reason = reason;
      r.closedAt = db.now().toISOString();
      notify(db, r.authorId, 'request.closed', 'Заявка закрыта', `«${r.title}» отклонена: ${reason}`, `/families/requests/${r.id}`);
      return null;
    });
  }, op);
  router.on('POST', '/api/families/requests/:id:guid/reopen', ({ user, params }) =>
    act(params.id, user, 'вернул заявку в работу', (r) => {
      r.state = 'InWork';
      r.closedAt = null;
      r.reason = null;
      return null;
    }), op);

  // Файлы заявок — в памяти вкладки.
  const store = async (form: FormData) => {
    const file = form.get('file');
    if (!file || typeof file === 'string') return null;
    const id = db.rng.uuid();
    const fileName = (file as File).name || 'файл';
    const contentType = file.type || 'application/octet-stream';
    db.families.files.set(id, { bytes: await file.arrayBuffer(), size: file.size, fileName, contentType });
    return { id, fileName, size: file.size, contentType };
  };
  router.on('POST', '/api/families/requests/uploads', async ({ body }) => {
    const r = body instanceof FormData ? await store(body) : null;
    return r ? json(r) : error(400, 'Нет файла');
  }, member);
  router.on('GET', '/api/families/requests/uploads/:fileId:guid', ({ params }) => {
    const f = db.families.files.get(params.fileId);
    return f ? binary(f.bytes, f.contentType) : error(404, 'Не найдено');
  }, member);
  router.on('GET', '/api/families/requests/:id:guid/files/:fileId:guid', ({ params }) => {
    const f = db.families.files.get(params.fileId);
    return f ? binary(f.bytes, f.contentType) : error(404, 'Не найдено');
  }, member);
  router.on('POST', '/api/families/requests/:id:guid/files', async ({ user, params, body }) => {
    const r = find(params.id);
    const f = body instanceof FormData ? await store(body) : null;
    if (!r || !f) return error(400, 'Нет файла');
    r.files.push({ ...f, uploadedByName: user.displayName, at: db.now().toISOString(), messageId: null, uploadedBy: user.id, inline: false, blobKey: f.id });
    db.emit('family-requests', r.id);
    return json(f);
  }, member);
  router.on('DELETE', '/api/families/requests/:id:guid/files/:fileId:guid', ({ params }) => {
    const r = find(params.id);
    if (r) r.files = r.files.filter((f) => f.id !== params.fileId);
    db.families.files.delete(params.fileId);
    return noContent();
  }, member);

  // Направления.
  router.on('GET', '/api/families/directions', () => json(db.families.directions), member);
  router.on('GET', '/api/families/directions/uncovered', () => {
    const covered = new Set(db.families.directions.flatMap((d) => d.sections));
    return json([...new Set(db.families.cards.map((c) => c.section).filter(Boolean))].filter((s) => !covered.has(s)).sort((a, b) => a.localeCompare(b, 'ru')));
  }, op);
  router.on('PUT', '/api/families/directions', ({ user, body }) => {
    const list = body as Direction[];
    if (new Set(list.map((d) => d.name.trim())).size !== list.length) return error(400, 'Имена направлений повторяются');
    if (list.some((d) => d.coordinators.some((c) => !isStaff(db.users.find((u) => u.id === c.id) ?? ({ role: 'Designer' } as DemoUser))))) return error(400, 'Координатором направления может быть только координатор или администратор');
    db.families.directions = list.map((d) => ({ ...d, id: d.id || db.rng.uuid() }));
    journal(db, user, 'CatalogChanged', 'Семейства: изменены направления заявок');
    return json(db.families.directions);
  }, { role: 'Admin' });
}
