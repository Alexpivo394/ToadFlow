import type { AttentionItem, FeedItem, OverviewPulse, OverviewTile, OverviewView, UserRole } from '../../api/types';
import type { NotificationItem } from '../../notifications/api';
import { journal, nextId } from '../db/journal';
import { DAY_MS, localParts, MSK_OFFSET_MS } from '../db/time';
import type { DemoDb, DemoJob, DemoUser } from '../db/types';
import type { Runtime } from '../runtime';
import { moduleOfKind } from '../seed/export';
import { error, json, noContent } from '../server/http';
import { moduleViews, serverStats } from './core';
import { canSeeModule, kindsOf } from './export';
import { serverLoad } from './serverLoad';

// «Обзор», лента «Что происходит», «Для вас», уведомления.
// Сверка с сервером: Overview/OverviewEndpoints.cs, CoreAttention.cs, OverviewFeed.cs, OverviewPulse.cs, PersonalEndpoints.cs,
// Notifications/NotificationEndpoints.cs, Export/ExportOverview.cs.

export interface PersonalItem {
  module: string | null;
  text: string;
  link: string;
  tone: 'Action' | 'Info';
  count: number;
  resolveKey?: string | null;
}

/** Модуль на «Обзоре» и в «Для вас» (IOverviewSource на сервере). */
export interface OverviewSource {
  module: string;
  tile?: (db: DemoDb) => OverviewTile | null;
  attention?: (db: DemoDb) => AttentionItem[];
  personal?: (db: DemoDb, user: DemoUser) => PersonalItem[];
}

/** Сколько упавших за сутки моделей модуля поднимает тревогу (FailedJobsAlarm): у выгрузки — 16, у остальных — 1. */
const failedAlarm: Record<string, number> = { export: 16 };
const titles = Object.fromEntries(moduleViews.map((m) => [m.name, m.title]));
const historyPaths: Record<string, string> = { export: '/export/history', loi: '/loi/history', clash: '/clash/setup/history', families: '/families/issues' };
const rank: Record<UserRole, number> = { Admin: 2, Operator: 1, Viewer: 0, Designer: -1 };

export function plural(n: number, one: string, few: string, many: string): string {
  const tens = Math.abs(n) % 100;
  const units = tens % 10;
  return tens >= 11 && tens <= 14 ? many : units === 1 ? one : units >= 2 && units <= 4 ? few : many;
}

export function duration(ms: number): string {
  const minutes = ms / 60_000;
  return minutes < 60 ? `${Math.max(1, Math.floor(minutes))} мин` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)} ч` : `${Math.floor(minutes / 1440)} д`;
}

/** Упавшие задания, после которых модель так и не прошла (FailedJobs.NotRecovered). */
export function notRecovered(db: DemoDb, failed: DemoJob[]): DemoJob[] {
  const lastOk = new Map<string, string>();
  for (const j of db.jobs)
    if ((j.status === 'Succeeded' || j.status === 'Warning') && j.finishedAt) {
      const key = `${j.moduleKind}|${j.modelPath}`;
      if ((lastOk.get(key) ?? '') < j.finishedAt) lastOk.set(key, j.finishedAt);
    }
  return failed.filter((j) => !j.modelPath || (lastOk.get(`${j.moduleKind}|${j.modelPath}`) ?? '') <= (j.finishedAt ?? ''));
}

function coreAttention(db: DemoDb): AttentionItem[] {
  const now = db.now().getTime();
  const items: AttentionItem[] = [];
  for (const a of db.agents.filter((x) => x.state === 'Offline').sort((x, y) => x.machineName.localeCompare(y.machineName))) {
    const silent = now - Date.parse(a.lastSeenAt);
    if (silent > db.settings.agentsOfflineMinutes * 60_000)
      items.push({ level: 'Problem', text: `Агент ${a.machineName} не в сети ${duration(silent)}`, link: '/farm/agents', module: null, minRole: 'Viewer' });
  }
  const pending = db.users.filter((u) => u.isPending).length;
  if (pending > 0)
    items.push({ level: 'Todo', text: `${pending} ${plural(pending, 'заявка', 'заявки', 'заявок')} на регистрацию`, link: '/admin/users', module: null, minRole: 'Operator' });
  const failed = notRecovered(
    db,
    db.jobs.filter((j) => j.status === 'Failed' && j.finishedAt && Date.parse(j.finishedAt) >= now - DAY_MS),
  );
  for (const module of ['export', 'loi', 'clash', 'families']) {
    const resolved = db.attentionResolved[module];
    const count = failed.filter((j) => kindsOf(module).includes(j.moduleKind) && !(resolved && j.finishedAt! <= resolved)).length;
    if (count > 0 && count >= (failedAlarm[module] ?? 1))
      items.push({
        level: 'Problem',
        text: `${titles[module]}: ${count} ${plural(count, 'модель', 'модели', 'моделей')} с ошибкой за сутки`,
        link: `${historyPaths[module]}?status=Failed`,
        module,
        minRole: 'Viewer',
        resolveKey: module,
      });
  }
  return items;
}

function pulse(db: DemoDb): OverviewPulse {
  const now = db.now().getTime();
  const currentHour = Math.floor(now / 3_600_000) * 3_600_000;
  const firstHour = currentHour - 23 * 3_600_000;
  const hourly = Array.from({ length: 24 }, (_, i) => ({ hour: new Date(firstHour + i * 3_600_000).toISOString(), succeeded: 0, warning: 0, failed: 0 }));
  let doneDay = 0;
  let failedDay = 0;
  let queued = 0;
  for (const j of db.jobs) {
    if (j.status === 'Queued') queued++;
    if (!j.finishedAt || !(j.status === 'Succeeded' || j.status === 'Warning' || j.status === 'Failed')) continue;
    const at = Date.parse(j.finishedAt);
    const h = Math.floor((at - firstHour) / 3_600_000);
    if (h >= 0 && h < 24) hourly[h][j.status === 'Succeeded' ? 'succeeded' : j.status === 'Warning' ? 'warning' : 'failed']++;
    if (at >= now - DAY_MS) {
      if (j.status === 'Failed') failedDay++;
      else doneDay++;
    }
  }
  const online = db.agents.filter((a) => a.state !== 'Offline' && a.state !== 'Disabled');
  const revitTotal = online.reduce((s, a) => s + a.limits.reduce((x, l) => x + l.maxInstances, 0), 0);
  const revitBusy = online.reduce((s, a) => s + a.instances.filter((i) => i.state === 'Busy' || i.state === 'Unresponsive').length, 0);
  return { doneDay, failedDay, queued, revitBusy, revitTotal, hourly };
}

/** Готово по дням за неделю — ряд для плитки (OverviewDays.CountByDay). */
export function countByDay(db: DemoDb, ats: number[], days = 7): number[] {
  const t = localParts(db.now());
  const first = Date.UTC(t.y, t.m, t.d) - (days - 1) * DAY_MS - MSK_OFFSET_MS;
  const out = new Array<number>(days).fill(0);
  for (const at of ats) {
    const i = Math.floor((at - first) / DAY_MS);
    if (i >= 0 && i < days) out[i]++;
  }
  return out;
}

function exportTile(db: DemoDb): OverviewTile {
  const now = db.now().getTime();
  const kinds = kindsOf('export');
  const done: number[] = [];
  let doneDay = 0;
  let failed = 0;
  for (const j of db.jobs) {
    if (!kinds.includes(j.moduleKind) || !j.finishedAt) continue;
    const at = Date.parse(j.finishedAt);
    if (j.status === 'Failed') {
      if (at >= now - DAY_MS) failed++;
    } else if (j.status === 'Succeeded' || j.status === 'Warning') {
      done.push(at);
      if (at >= now - DAY_MS) doneDay++;
    }
  }
  const next = db.schedules
    .filter((s) => s.isEnabled && s.nextRunAt && kinds.includes(s.moduleKind))
    .map((s) => s.nextRunAt!)
    .sort()[0];
  const local = (iso: string) => {
    const d = new Date(Date.parse(iso) + MSK_OFFSET_MS).toISOString();
    return `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)}`;
  };
  return {
    module: 'export',
    value: String(doneDay),
    label: 'за сутки',
    trend: null,
    lines: [failed === 0 ? 'без ошибок' : `ошибок: ${failed}`, next ? `следующий запуск ${local(next)}` : 'расписаний нет'],
    link: '/export/schedules',
    series: countByDay(db, done),
    highlight: doneDay === 0 ? null : `${doneDay % 10 === 1 && doneDay % 100 !== 11 ? 'выгружена' : 'выгружено'} ${doneDay} ${plural(doneDay, 'модель', 'модели', 'моделей')}`,
  };
}

/** Уведомление пользователю: в колокольчик и в личный хаб (INotifications на сервере). */
export function notify(db: DemoDb, userId: string, kind: string, title: string, text: string, link: string | null): void {
  if (db.muted.get(userId)?.includes(kind)) return;
  db.notifications.push({ id: nextId(db, 'notification'), userId, kind, title, text, link, count: 1, at: db.now().toISOString(), readAt: null });
  db.notifyHub(userId);
}

export const notificationKinds: [string, string, string][] = [
  ['request.new', 'Заявки на семейства', 'Новая заявка в моём направлении'],
  ['request.assigned', 'Заявки на семейства', 'Заявку передали мне'],
  ['request.ask', 'Заявки на семейства', 'Координатор задал вопрос по моей заявке'],
  ['request.review', 'Заявки на семейства', 'Моя заявка готова — нужно принять'],
  ['request.remind', 'Заявки на семейства', 'Напоминание: заявка скоро примется сама'],
  ['request.declined', 'Заявки на семейства', 'Автор вернул работу («Не то»)'],
  ['request.message', 'Заявки на семейства', 'Новое сообщение в заявке'],
  ['request.closed', 'Заявки на семейства', 'Заявка закрыта'],
  ['request.joined', 'Заявки на семейства', 'К моей заявке присоединились'],
  ['request.overdue', 'Заявки на семейства', 'Заявка просрочена'],
  ['family.updated', 'Семейства', 'Обновилось семейство, которое я загружал'],
  ['family.review', 'Семейства', 'Семейство пришло на проверку'],
  ['run.failed', 'Ферма', 'Ошибки в расписании, за которым я слежу'],
  ['clash.new', 'Коллизии', 'Новые коллизии в моих разделах'],
  ['user.pending', 'Администрирование', 'Новая заявка на регистрацию'],
];

function feed(db: DemoDb, user: DemoUser): FeedItem[] {
  const take = 15;
  const allowed: Record<string, [string | null, FeedItem['tone']]> = {
    AgentWentOnline: [null, 'ok'],
    AgentWentOffline: [null, 'fail'],
    InstanceKilled: [null, 'fail'],
    RunFinished: [null, 'info'],
    ClashPartApproved: ['clash', 'info'],
    ClashApprovedRunSkipped: ['clash', 'warn'],
    AttentionResolved: [null, 'ok'],
  };
  const finished = db.jobs
    .filter((j) => j.finishedAt && (j.status === 'Succeeded' || j.status === 'Warning' || j.status === 'Failed') && canSeeModule(user, moduleOfKind(j.moduleKind)))
    .sort((a, b) => b.finishedAt!.localeCompare(a.finishedAt!))
    .slice(0, take)
    .map((j): FeedItem => {
      const machine = j.agentId ? db.agents.find((a) => a.id === j.agentId)?.machineName : null;
      const outcome = j.status === 'Failed' ? 'ошибка' : j.status === 'Warning' ? 'с предупреждением' : 'готово';
      return { at: j.finishedAt!, module: moduleOfKind(j.moduleKind), text: `${j.modelName} — ${outcome}${machine ? ` · ${machine}` : ''}`, tone: j.status === 'Failed' ? 'fail' : j.status === 'Warning' ? 'warn' : 'ok' };
    });
  const events = db.events
    .filter((e) => e.kind in allowed || (e.kind === 'CatalogChanged' && e.text.startsWith('Семейства:')))
    .sort((a, b) => b.id - a.id)
    .slice(0, take)
    .map((e): FeedItem => {
      if (e.kind === 'AttentionResolved') return { at: e.at, module: moduleViews.find((m) => e.text.startsWith(m.title + ':'))?.name ?? null, text: e.text, tone: 'ok' };
      const known = allowed[e.kind];
      return known ? { at: e.at, module: known[0], text: e.text, tone: known[1] } : { at: e.at, module: 'families', text: e.text, tone: 'info' };
    });
  return [...finished, ...events]
    .filter((i) => i.module === null || canSeeModule(user, i.module))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, take);
}

function followedFailures(db: DemoDb, user: DemoUser): PersonalItem[] {
  const since = db.now().getTime() - DAY_MS;
  const followed = new Set(db.schedules.filter((s) => s.followers.includes(user.id)).map((s) => s.id));
  const runs = new Map(db.runs.filter((r) => r.scheduleId && followed.has(r.scheduleId) && r.finishedAt && Date.parse(r.finishedAt) >= since).map((r) => [r.id, r]));
  const failed = notRecovered(db, db.jobs.filter((j) => j.status === 'Failed' && runs.has(j.runId)));
  const byModule = new Map<string | null, Set<string>>();
  for (const j of failed) {
    const run = runs.get(j.runId)!;
    const resolved = run.module ? db.attentionResolved[run.module] : undefined;
    if (resolved && (j.finishedAt ?? run.finishedAt!) <= resolved) continue;
    const set = byModule.get(run.module) ?? new Set<string>();
    set.add(run.scheduleId!);
    byModule.set(run.module, set);
  }
  return [...byModule].map(([module, schedules]) => ({
    module: null,
    text: `${module ? titles[module] : 'Ферма'}: расписания с ошибками за сутки`,
    link: module ? historyPaths[module] : '/farm/queue',
    tone: 'Action' as const,
    count: schedules.size,
    resolveKey: module,
  }));
}

export function registerOverview({ db, router }: Runtime): void {
  db.overview.push({ module: 'export', tile: exportTile });
  const sources = db.overview;

  router.on('GET', '/api/overview', ({ user }) => {
    const visible = (m: string) => canSeeModule(user, m);
    const attention = [...coreAttention(db), ...sources.filter((s) => visible(s.module)).flatMap((s) => s.attention?.(db) ?? [])].filter(
      (a) => rank[user.role] >= rank[a.minRole] && (a.module === null || visible(a.module)),
    );
    const tiles = sources.filter((s) => visible(s.module) && s.tile).map((s) => s.tile!(db)).filter((t): t is OverviewTile => t !== null);
    const server = serverStats(db);
    const view: OverviewView = { attention, tiles, server, pulse: pulse(db) };
    return json(view);
  });
  router.on('GET', '/api/overview/server-load', ({ query }) => json(serverLoad(db.now().getTime(), query.get('range') === 'day' ? 'day' : 'hour')));
  router.on('GET', '/api/overview/feed', ({ user }) => json(feed(db, user)));
  router.on(
    'POST',
    '/api/overview/attention/:module/resolve',
    ({ user, params, body }) => {
      const module = moduleViews.find((m) => m.name === params.module);
      if (!module) return error(404, 'Не найдено');
      const note = (body as { note?: string } | undefined)?.note?.trim() ?? '';
      if (!note) return error(400, 'Напишите, почему ошибки решены');
      if (note.length > 500) return error(400, 'Примечание длиннее 500 символов');
      db.attentionResolved[module.name] = db.now().toISOString();
      journal(db, user, 'AttentionResolved', `${module.title}: ошибки отмечены решёнными — ${note}`);
      db.emit('overview');
      return noContent();
    },
    { role: 'Operator' },
  );
  router.on(
    'GET',
    '/api/me/today',
    ({ user }) => {
      const items = [...followedFailures(db, user), ...sources.flatMap((s) => s.personal?.(db, user) ?? [])]
        .filter((i) => i.count > 0 && canSeeModule(user, i.module ?? i.resolveKey ?? null))
        .sort((a, b) => (a.tone === b.tone ? 0 : a.tone === 'Action' ? -1 : 1));
      return json({ items });
    },
    { role: 'Member' },
  );

  // Уведомления.
  const mine = (user: DemoUser) => db.notifications.filter((n) => n.userId === user.id);
  const view = (n: DemoDb['notifications'][number]): NotificationItem => ({ id: n.id, kind: n.kind, title: n.title, text: n.text, link: n.link, count: n.count, at: n.at, read: n.readAt !== null });
  router.on(
    'GET',
    '/api/notifications',
    ({ user, query }) => {
      const before = query.get('before');
      const take = Math.min(Math.max(Number(query.get('take') ?? 30) || 30, 1), 100);
      return json(mine(user).filter((n) => !before || n.id < Number(before)).sort((a, b) => b.id - a.id).slice(0, take).map(view));
    },
    { role: 'Member' },
  );
  router.on('GET', '/api/notifications/count', ({ user }) => json({ unread: mine(user).filter((n) => n.readAt === null).length }), { role: 'Member' });
  router.on(
    'POST',
    '/api/notifications/:id/read',
    ({ user, params }) => {
      const n = mine(user).find((x) => x.id === Number(params.id));
      if (!n) return error(404, 'Не найдено');
      n.readAt ??= db.now().toISOString();
      return json(null);
    },
    { role: 'Member' },
  );
  router.on(
    'POST',
    '/api/notifications/read-all',
    ({ user }) => {
      for (const n of mine(user)) n.readAt ??= db.now().toISOString();
      return json(null);
    },
    { role: 'Member' },
  );
  router.on(
    'POST',
    '/api/notifications/read-link',
    ({ user, body }) => {
      const link = (body as { link: string }).link;
      for (const n of mine(user)) if (n.link === link) n.readAt ??= db.now().toISOString();
      return json(null);
    },
    { role: 'Member' },
  );
  const settings = (user: DemoUser) => ({
    kinds: notificationKinds.map(([kind, group, title]) => ({ kind, group, title, muted: db.muted.get(user.id)?.includes(kind) ?? false })),
  });
  router.on('GET', '/api/notifications/settings', ({ user }) => json(settings(user)), { role: 'Member' });
  router.on(
    'PUT',
    '/api/notifications/settings',
    ({ user, body }) => {
      const muted = [...new Set((body as { muted?: string[] }).muted ?? [])];
      const unknown = muted.find((k) => !notificationKinds.some(([kind]) => kind === k));
      if (unknown) return error(400, `Неизвестный вид уведомлений «${unknown}»`);
      db.muted.set(user.id, muted);
      return json(settings(user));
    },
    { role: 'Member' },
  );
}
