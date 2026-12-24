import type {
  CommandsView,
  CoverageView,
  MachineCard,
  MachineRow,
  MachinesView,
  OperationKind,
  PersonView,
  ServiceView,
  SummaryView,
  UsageBasis,
  UsageFilters,
  UsageSettings,
  WaitCase,
  WaitsView,
} from '../../pages/usage/api';
import { journal } from '../db/journal';
import { DAY_MS, iso } from '../db/time';
import type { DemoDb } from '../db/types';
import type { Runtime } from '../runtime';
import { toadToolsCommands, type DemoOperation } from '../seed/usage';
import { error, json, noContent } from '../server/http';

// Аналитика работы в Revit: сводка, ожидания, машины, люди, покрытие ToadTools, команды, использование сервиса.
// Сверка с сервером: Usage/Query/*.cs, Usage/Service/*.cs, Usage/Settings/SettingsEndpoints.cs (формулы — упрощённо).

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const p90 = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.9))];
};

interface Range {
  from: number;
  to: number;
  user: string | null;
  machine: string | null;
  discipline: string | null;
  revitYear: number | null;
}

function rangeOf(db: DemoDb, q: URLSearchParams): Range {
  const now = db.now().getTime();
  const period = q.get('period');
  const days = period === '7d' ? 7 : period === '90d' ? 90 : 30;
  return {
    from: q.get('from') ? Date.parse(q.get('from')!) : now - days * DAY_MS,
    to: q.get('to') ? Date.parse(q.get('to')!) + DAY_MS : now,
    user: q.get('user'),
    machine: q.get('machine'),
    discipline: q.get('discipline'),
    revitYear: q.get('revitYear') ? Number(q.get('revitYear')) : null,
  };
}

function matchUser(db: DemoDb, r: Range, userId: string, machine: string): boolean {
  if (r.user && r.user !== userId) return false;
  if (r.machine && r.machine !== machine) return false;
  if (r.discipline && !(db.users.find((u) => u.id === userId)?.disciplines ?? []).includes(r.discipline)) return false;
  return true;
}

const ops = (db: DemoDb, r: Range) => db.usage.operations.filter((o) => o.at >= r.from && o.at < r.to && matchUser(db, r, o.userId, o.machine));
const person = (db: DemoDb, id: string) => ({ id, name: db.users.find((u) => u.id === id)?.displayName ?? '—' });
const machineRef = (db: DemoDb, key: string) => ({ key, name: db.usage.machines.find((m) => m.key === key)?.name ?? key });
const modelTitle = (db: DemoDb, id: string) => db.models.find((m) => m.id === id)?.name.replace(/\.rvt$/i, '') ?? id;

function basis(_db: DemoDb, list: { userId: string; machine: string }[]): UsageBasis {
  return { people: new Set(list.map((x) => x.userId)).size, machines: new Set(list.map((x) => x.machine)).size };
}

function machineRow(db: DemoDb, m: DemoDb['usage']['machines'][number], r: Range): MachineRow {
  const mine = ops(db, r).filter((o) => o.machine === m.key);
  const sessions = db.usage.sessions.filter((s) => s.machine === m.key && s.startedAt >= r.from && s.startedAt < r.to);
  const last = [...sessions].sort((a, b) => b.startedAt - a.startedAt)[0];
  const { firstSeenAt, slow, ...rest } = m;
  void firstSeenAt;
  void slow;
  return {
    ...rest,
    lastUser: last ? person(db, last.userId) : null,
    openMedianMs: median(mine.filter((o) => o.kind === 'Open').map((o) => o.durationMs)),
    syncMedianMs: median(mine.filter((o) => o.kind === 'Sync').map((o) => o.durationMs)),
    sessions: sessions.length,
    abnormal: sessions.filter((s) => s.abnormal).length,
    activeHours: Math.round(sessions.reduce((n, s) => n + (s.endedAt - s.startedAt), 0) / 3_600_000),
  };
}

function waitKey(db: DemoDb, o: DemoOperation, group: string): [string, string] {
  switch (group) {
    case 'machine':
      return [o.machine, machineRef(db, o.machine).name];
    case 'user':
      return [o.userId, person(db, o.userId).name];
    case 'server': {
      const host = db.models.find((m) => m.id === o.modelId)?.path.split('/')[2] ?? '—';
      return [host, `Revit Server ${host}`];
    }
    case 'link':
      return [o.hostModelId ?? o.modelId, modelTitle(db, o.hostModelId ?? o.modelId)];
    default:
      return [db.models.find((m) => m.id === o.modelId)?.path.toLowerCase() ?? o.modelId, modelTitle(db, o.modelId)];
  }
}

export function registerUsage({ db, router }: Runtime): void {
  router.on('GET', '/api/usage/filters', () => {
    const people = [...new Set(db.usage.sessions.map((s) => s.userId))].map((id) => {
      const u = db.users.find((x) => x.id === id)!;
      return { id, name: u.displayName, disciplines: u.disciplines ?? [] };
    });
    const filters: UsageFilters = {
      people: people.sort((a, b) => a.name.localeCompare(b.name, 'ru')),
      machines: db.usage.machines.map((m) => ({ key: m.key, name: m.name })),
      disciplines: [...new Set(people.flatMap((p) => p.disciplines))].sort(),
      revitYears: [2022, 2023, 2024],
    };
    return json(filters);
  });
  router.on('GET', '/api/usage/summary', ({ query }) => {
    const r = rangeOf(db, query);
    const span = r.to - r.from;
    const prev = { ...r, from: r.from - span, to: r.from };
    const totals = (x: Range) => {
      const list = ops(db, x);
      const sessions = db.usage.sessions.filter((s) => s.startedAt >= x.from && s.startedAt < x.to && matchUser(db, x, s.userId, s.machine));
      return {
        waitMs: list.reduce((n, o) => n + o.durationMs, 0),
        abnormalSessions: sessions.filter((s) => s.abnormal).length,
        people: new Set(sessions.map((s) => s.userId)).size,
        toadToolsRuns: db.usage.commands.filter((c) => c.source === 'ToadTools' && c.at >= x.from && c.at < x.to).length,
      };
    };
    const list = ops(db, r);
    const days = new Map<string, { openMs: number; linkMs: number; syncMs: number; saveMs: number }>();
    for (const o of list) {
      const day = iso(o.at).slice(0, 10);
      const d = days.get(day) ?? { openMs: 0, linkMs: 0, syncMs: 0, saveMs: 0 };
      if (o.kind === 'Open') d.openMs += o.durationMs;
      else if (o.kind === 'Link') d.linkMs += o.durationMs;
      else if (o.kind === 'Sync') d.syncMs += o.durationMs;
      else d.saveMs += o.durationMs;
      days.set(day, d);
    }
    const byModel = new Map<string, number[]>();
    for (const o of list.filter((x) => x.kind === 'Open')) byModel.set(o.modelId, [...(byModel.get(o.modelId) ?? []), o.durationMs]);
    const byMachine = new Map<string, number>();
    for (const o of list) byMachine.set(o.machine, (byMachine.get(o.machine) ?? 0) + o.durationMs);
    const view: SummaryView = {
      basis: basis(db, list),
      totals: totals(r),
      previous: totals(prev),
      days: [...days].sort().map(([day, d]) => ({ day, ...d })),
      slowModels: [...byModel].map(([id, xs]) => ({ key: id, title: modelTitle(db, id), medianMs: median(xs)!, count: xs.length })).sort((a, b) => b.medianMs - a.medianMs).slice(0, 10),
      slowMachines: [...byMachine].map(([key, totalMs]) => ({ key, name: machineRef(db, key).name, totalMs })).sort((a, b) => b.totalMs - a.totalMs).slice(0, 10),
      crashingMachines: db.usage.machines
        .map((m) => ({ key: m.key, name: m.name, abnormal: db.usage.sessions.filter((s) => s.machine === m.key && s.abnormal && s.startedAt >= r.from).length }))
        .filter((m) => m.abnormal > 0)
        .sort((a, b) => b.abnormal - a.abnormal)
        .slice(0, 10),
    };
    return json(view);
  });
  router.on('GET', '/api/usage/waits', ({ query }) => {
    const r = rangeOf(db, query);
    const group = query.get('group') ?? 'model';
    const kind = query.get('kind') as OperationKind | null;
    const list = ops(db, r).filter((o) => (!kind || o.kind === kind) && (group !== 'link' || o.kind === 'Link'));
    const rows = new Map<string, { title: string; xs: DemoOperation[] }>();
    for (const o of list) {
      const [key, title] = waitKey(db, o, group);
      const row = rows.get(key) ?? { title, xs: [] };
      row.xs.push(o);
      rows.set(key, row);
    }
    const weeks = 4;
    const view: WaitsView = {
      basis: basis(db, list),
      rows: [...rows]
        .map(([key, { title, xs }]) => ({
          key,
          title,
          count: xs.length,
          medianMs: median(xs.map((o) => o.durationMs)),
          p90Ms: p90(xs.map((o) => o.durationMs)),
          totalMs: xs.reduce((n, o) => n + o.durationMs, 0),
          failed: xs.filter((o) => o.outcome === 'Failed').length,
          trend: Array.from({ length: weeks }, (_, i) => median(xs.filter((o) => o.at >= r.to - (weeks - i) * 7 * DAY_MS && o.at < r.to - (weeks - i - 1) * 7 * DAY_MS).map((o) => o.durationMs))),
        }))
        .sort((a, b) => b.totalMs - a.totalMs),
    };
    return json(view);
  });
  router.on('GET', '/api/usage/waits/cases', ({ query }) => {
    const r = rangeOf(db, query);
    const group = query.get('group') ?? 'model';
    const key = query.get('key');
    const kind = query.get('kind');
    const cases: WaitCase[] = ops(db, r)
      .filter((o) => (!kind || o.kind === kind) && waitKey(db, o, group)[0] === key)
      .sort((a, b) => b.durationMs - a.durationMs)
      .slice(0, 50)
      .map((o) => {
        const m = db.models.find((x) => x.id === o.modelId)!;
        return { id: o.id, kind: o.kind, startedAt: iso(o.at), durationMs: o.durationMs, outcome: o.outcome, user: person(db, o.userId), machine: machineRef(db, o.machine), modelName: modelTitle(db, o.modelId), modelPath: m.path, hostModel: o.hostModelId ? modelTitle(db, o.hostModelId) : null, freeMemoryMb: o.freeMemoryMb, fileSizeBytes: m.sizeMb * 1_048_576 };
      });
    return json(cases);
  });
  router.on('GET', '/api/usage/machines', ({ query }) => {
    const r = rangeOf(db, query);
    const view: MachinesView = { basis: basis(db, ops(db, r)), rows: db.usage.machines.filter((m) => !r.machine || m.key === r.machine).map((m) => machineRow(db, m, r)) };
    return json(view);
  });
  router.on('GET', '/api/usage/machines/:key', ({ params, query }) => {
    const m = db.usage.machines.find((x) => x.key === params.key);
    if (!m) return error(404, 'Не найдено');
    const r = rangeOf(db, query);
    const sessions = db.usage.sessions.filter((s) => s.machine === m.key);
    const users = new Map<string, number>();
    for (const s of sessions.filter((x) => x.startedAt >= r.from)) users.set(s.userId, (users.get(s.userId) ?? 0) + 1);
    const card: MachineCard = {
      ...machineRow(db, m, r),
      firstSeenAt: m.firstSeenAt,
      users: [...users].map(([id, n]) => ({ ...person(db, id), sessions: n })),
      abnormalSessions: sessions.filter((s) => s.abnormal).slice(-10).map((s) => ({ id: s.id, startedAt: iso(s.startedAt), seenAt: iso(s.endedAt), user: person(db, s.userId) })),
      weeks: Array.from({ length: 4 }, (_, i) => {
        const start = r.to - (4 - i) * 7 * DAY_MS;
        const w = db.usage.operations.filter((o) => o.machine === m.key && o.at >= start && o.at < start + 7 * DAY_MS);
        return { start: iso(start).slice(0, 10), openMedianMs: median(w.filter((o) => o.kind === 'Open').map((o) => o.durationMs)), syncMedianMs: median(w.filter((o) => o.kind === 'Sync').map((o) => o.durationMs)) };
      }),
    };
    return json(card);
  });
  router.on('GET', '/api/usage/people/:id', ({ params, query }) => {
    const u = db.users.find((x) => x.id === params.id);
    if (!u) return error(404, 'Не найдено');
    const r = { ...rangeOf(db, query), user: u.id };
    const list = ops(db, r);
    const sessions = db.usage.sessions.filter((s) => s.userId === u.id && s.startedAt >= r.from);
    const days = new Map<string, { activeSeconds: number; sessions: number }>();
    for (const s of sessions) {
      const d = days.get(iso(s.startedAt).slice(0, 10)) ?? { activeSeconds: 0, sessions: 0 };
      d.activeSeconds += (s.endedAt - s.startedAt) / 1000;
      d.sessions++;
      days.set(iso(s.startedAt).slice(0, 10), d);
    }
    const kinds: OperationKind[] = ['Open', 'Link', 'Sync', 'Save'];
    const cmds = new Map<string, { source: 'ToadTools' | 'Revit' | 'Addin'; commandId: string; name: string; count: number }>();
    for (const c of db.usage.commands.filter((x) => x.userId === u.id && x.at >= r.from)) {
      const k = `${c.source}|${c.commandId}`;
      const cur = cmds.get(k) ?? { source: c.source, commandId: c.commandId, name: c.name, count: 0 };
      cur.count++;
      cmds.set(k, cur);
    }
    const view: PersonView = {
      user: { id: u.id, name: u.displayName, role: u.role, position: u.position ?? null, disciplines: u.disciplines ?? [] },
      machines: [...new Set(sessions.map((s) => s.machine))].map((k) => machineRef(db, k)),
      days: [...days].sort().map(([day, d]) => ({ day, activeSeconds: Math.round(d.activeSeconds), sessions: d.sessions })),
      waits: { totalMs: list.reduce((n, o) => n + o.durationMs, 0), rows: kinds.map((kind) => ({ kind, count: list.filter((o) => o.kind === kind).length, medianMs: median(list.filter((o) => o.kind === kind).map((o) => o.durationMs)) })) },
      commands: [...cmds.values()].sort((a, b) => b.count - a.count),
      web: [...new Set(db.usage.pageViews.filter((p) => p.userId === u.id).map((p) => p.space))].map((space) => ({ space, visits: db.usage.pageViews.filter((p) => p.userId === u.id && p.space === space).length })),
      plugins: [{ area: 'Коллизии', calls: db.usage.commands.filter((c) => c.userId === u.id && c.commandId === 'collisions').length }],
    };
    return json(view);
  });
  router.on('GET', '/api/usage/coverage', ({ query }) => {
    const discipline = query.get('discipline');
    const latest = '4.10.2';
    const view: CoverageView = {
      minToadTools: '4.6.0',
      latestToadTools: latest,
      rows: db.users
        .filter((u) => !u.isPending && (!discipline || (u.disciplines ?? []).includes(discipline)))
        .map((u) => {
          const sessions = db.usage.sessions.filter((s) => s.userId === u.id);
          const machine = db.usage.machines.find((m) => m.key === db.usage.seat.get(u.id));
          const last = sessions.at(-1);
          return {
            user: { id: u.id, name: u.displayName, role: u.role, disciplines: u.disciplines ?? [], position: u.position ?? null },
            state: sessions.length === 0 ? 'Never' : last && last.startedAt < db.now().getTime() - 21 * DAY_MS ? 'Gone' : 'Active',
            toadTools: sessions.length ? (machine?.toadTools ?? null) : null,
            outdated: !!machine && machine.toadTools !== latest,
            lastSessionAt: last ? iso(last.startedAt) : null,
            machines: [...new Set(sessions.map((s) => machineRef(db, s.machine).name))],
          };
        }),
    };
    return json(view);
  });
  router.on('GET', '/api/usage/commands', ({ query }) => {
    const r = rangeOf(db, query);
    const source = query.get('source');
    const list = db.usage.commands.filter((c) => c.at >= r.from && c.at < r.to && (!source || c.source === source) && matchUser(db, r, c.userId, db.usage.seat.get(c.userId) ?? ''));
    const rows = new Map<string, CommandsView['rows'][number] & { people_: Set<string>; ms: number[] }>();
    for (const c of list) {
      const k = `${c.source}|${c.commandId}`;
      const row = rows.get(k) ?? { source: c.source, commandId: c.commandId, name: c.name, tab: c.tab, count: 0, people: 0, failed: 0, cancelled: 0, avgMs: null, people_: new Set<string>(), ms: [] };
      row.count++;
      row.people_.add(c.userId);
      if (c.outcome === 'Failed') row.failed++;
      if (c.outcome === 'Cancelled') row.cancelled++;
      row.ms.push(c.durationMs);
      rows.set(k, row);
    }
    const used = new Set(list.map((c) => c.commandId));
    const view: CommandsView = {
      basis: { people: new Set(list.map((c) => c.userId)).size, machines: db.usage.machines.length },
      ribbonOnly: true,
      rows: [...rows.values()].map(({ people_, ms, ...row }) => ({ ...row, people: people_.size, avgMs: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length) })).sort((a, b) => b.count - a.count),
      unused: [['ssplan', 'План СС'], ['reinforcementbycolor', 'Армирование по цвету'], ...toadToolsCommands.filter(([id]) => !used.has(id)).map(([id, n]) => [id, n])].map(([commandId, name]) => ({ commandId, name, lastRunAt: null })),
    };
    return json(view);
  });
  router.on('GET', '/api/usage/commands/:source/:commandId', ({ params, query }) => {
    const r = rangeOf(db, query);
    const list = db.usage.commands.filter((c) => c.source === params.source && c.commandId === params.commandId && c.at >= r.from);
    const users = new Map<string, number>();
    for (const c of list) users.set(c.userId, (users.get(c.userId) ?? 0) + 1);
    return json({
      name: list[0]?.name ?? params.commandId,
      weeks: Array.from({ length: 4 }, (_, i) => {
        const start = r.to - (4 - i) * 7 * DAY_MS;
        const w = list.filter((c) => c.at >= start && c.at < start + 7 * DAY_MS);
        return { start: iso(start).slice(0, 10), count: w.length, people: new Set(w.map((c) => c.userId)).size };
      }),
      users: [...users].map(([id, count]) => ({ ...person(db, id), count })).sort((a, b) => b.count - a.count),
    });
  });
  router.on('GET', '/api/usage/service', ({ query }) => {
    const r = rangeOf(db, query);
    const views = db.usage.pageViews.filter((p) => p.at >= r.from && p.at < r.to);
    const by = <K extends string>(key: (p: (typeof views)[number]) => K) => {
      const m = new Map<K, Set<string> & { visits?: number }>();
      const visits = new Map<K, number>();
      for (const p of views) {
        const k = key(p);
        m.set(k, (m.get(k) ?? new Set<string>()).add(p.userId));
        visits.set(k, (visits.get(k) ?? 0) + 1);
      }
      return [...m].map(([k, s]) => ({ k, people: s.size, visits: visits.get(k)! }));
    };
    const view: ServiceView = {
      basis: { people: new Set(views.map((p) => p.userId)).size, machines: 0 },
      web: {
        days: by((p) => iso(p.at).slice(0, 10)).map((x) => ({ day: x.k, people: x.people })).sort((a, b) => a.day.localeCompare(b.day)),
        spaces: by((p) => p.space).map((x) => ({ space: x.k, visits: x.visits, people: x.people })),
        pages: by((p) => `${p.space}|${p.page}`).map((x) => ({ space: x.k.split('|')[0], page: x.k.split('|')[1], visits: x.visits, people: x.people })),
        roles: by((p) => db.users.find((u) => u.id === p.userId)?.role ?? 'Designer').map((x) => ({ role: x.k, people: x.people, visits: x.visits })),
      },
      plugins: {
        areas: [{ area: 'Коллизии', calls: db.usage.commands.filter((c) => c.commandId === 'collisions').length * 6, people: 31 }, { area: 'Семейства', calls: db.usage.commands.filter((c) => c.commandId === 'families').length * 4, people: 22 }, { area: 'LOI', calls: db.usage.commands.filter((c) => c.commandId === 'paramchecker').length * 2, people: 17 }],
        users: [],
      },
    };
    return json(view);
  });
  router.on('GET', '/api/usage/settings', () => json(db.usage.settings));
  router.on('PUT', '/api/usage/settings', ({ user, body }) => {
    const settings = body as UsageSettings;
    const months = settings.retentionMonths;
    if (months < 1 || months > 120) return error(400, 'Срок хранения — от 1 до 120 месяцев');
    Object.assign(db.usage.settings, settings);
    journal(db, user, 'SettingsChanged', `Аналитика работы: хранить ${months} мес.`);
    return json(db.usage.settings);
  }, { role: 'Admin' });
  router.on('POST', '/api/usage/pageview', ({ user, body }) => {
    const b = body as { space?: string; page?: string };
    db.usage.pageViews.push({ userId: user.id, at: db.now().getTime(), space: b.space ?? '', page: b.page ?? '' });
    return noContent();
  }, { role: 'Member' });
}
