import type {
  ServerCard, ServerCase, ServerError, ServerLoadPoint, ServerLoadView, ServerLock, ServerModel, ServerOperation, ServerRow,
} from '../../pages/usage/api';
import { journal } from '../db/journal';
import { DAY_MS, iso } from '../db/time';
import type { DemoModel } from '../db/types';
import type { Runtime } from '../runtime';
import type { DemoOperation } from '../seed/usage';
import { error, json, noContent } from '../server/http';

// Серверы Revit в аналитике: операции сервера выводятся из ожиданий людей, поэтому «Что было на сервере» сходится со случаем.
// Сверка с сервером: Usage/RevitServers/RsQueryEndpoints.cs, RsCaseEndpoint.cs, RsAttention.cs (упрощённо).

const GB = 1024 ** 3;
const HOUR = 3_600_000;

interface DemoServer {
  id: string;
  name: string;
  years: number[];
  cpu: string;
  cores: number;
  ramMb: number;
  /** Во сколько раз сервер нагружен относительно обычного. */
  strain: number;
  disks: ServerRow['disks'];
  disabled: boolean;
}

const seedServers = (): DemoServer[] => [
  { id: '7d0c1f6e-52a1-4f3b-9a51-0d1c5e2a7b01', name: 'RS-01', years: [2022, 2023], cpu: 'Intel Xeon Silver 4214', cores: 12, ramMb: 65_536, strain: 1, disabled: false,
    disks: [{ drive: 'C:', totalBytes: 200 * GB, freeBytes: 84 * GB }, { drive: 'D:', totalBytes: 2000 * GB, freeBytes: 760 * GB }] },
  { id: '7d0c1f6e-52a1-4f3b-9a51-0d1c5e2a7b02', name: 'RS-02', years: [2024], cpu: 'Intel Xeon E5-2650 v4', cores: 8, ramMb: 32_768, strain: 1.8, disabled: false,
    disks: [{ drive: 'C:', totalBytes: 120 * GB, freeBytes: 31 * GB }, { drive: 'D:', totalBytes: 1000 * GB, freeBytes: 74 * GB }] },
];

/** Постоянная доля 0..1 по строке: числа одной операции не меняются от запроса к запросу. */
function part(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

const middle = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
const serverPath = (m: DemoModel) => `${m.folder}/${m.name}`;

export function registerRevitServers({ db, router }: Runtime): void {
  let servers = seedServers();
  const now = () => db.now().getTime();
  const find = (id: string) => servers.find((s) => s.id === id);
  const modelOf = (id: string) => db.models.find((m) => m.id === id)!;
  const machine = (key: string) => ({ key, name: db.usage.machines.find((m) => m.key === key)?.name ?? key });
  const person = (id: string) => ({ id, name: db.users.find((u) => u.id === id)?.displayName ?? '—' });
  const serverOf = (o: DemoOperation) => servers.find((s) => s.years.includes(modelOf(o.modelId).revitYear))!;

  function rangeOf(q: URLSearchParams) {
    const from = q.get('from') ? Date.parse(q.get('from')!) : now() - 30 * DAY_MS;
    const to = q.get('to') ? Date.parse(q.get('to')!) + DAY_MS : now();
    return { from, to: Math.min(to, now()) };
  }

  /** До сервера доходят только открытия (скачивание) и синхронизации. */
  const raw = (s: DemoServer, from: number, to: number) =>
    db.usage.operations.filter((o) => (o.kind === 'Sync' || o.kind === 'Open') && o.at >= from && o.at < to && serverOf(o) === s);

  function operation(o: DemoOperation): ServerOperation {
    const s = serverOf(o);
    const model = modelOf(o.modelId);
    const p = part(o.id);
    const redo = o.kind === 'Sync' && p < 0.06;
    const colleagues = db.usage.operations.filter((x) => x.kind === 'Sync' && x.modelId === o.modelId && x.userId !== o.userId);
    const durationMs = Math.round(o.durationMs * (o.kind === 'Sync' ? 0.9 : 0.5));
    return {
      id: o.id, kind: o.kind === 'Sync' ? 'Sync' : 'Download', year: model.revitYear, startedAt: iso(o.at), durationMs,
      serverMs: Math.round(durationMs * Math.min(0.85, (0.12 + part(`${o.id}s`) * 0.3) * s.strain)), calls: 40 + Math.floor(p * 160),
      person: person(o.userId), machine: machine(o.machine), modelGuid: model.id, modelPath: serverPath(model),
      outcome: o.outcome === 'Succeeded' ? 'Succeeded' : 'Abandoned', redos: redo ? 1 : 0, redoMs: redo ? Math.round(durationMs * 0.35) : 0,
      redoPerson: redo && colleagues.length ? person(colleagues[Math.floor(p * 1000) % colleagues.length].userId) : null, method: null,
    };
  }

  /** Замирания: редкие, чаще на нагруженном сервере. */
  function stalls(s: DemoServer, from: number, to: number): ServerOperation[] {
    return raw(s, from, to).filter((o) => o.kind === 'Sync' && part(`${o.id}x`) < 0.006 * s.strain).map((o) => {
      const durationMs = 6000 + Math.round(part(`${o.id}d`) * 25_000);
      return { ...operation(o), id: `${o.id}-stall`, kind: 'Stall', startedAt: iso(o.at + 2000), durationMs, serverMs: durationMs, calls: 1, redos: 0, redoMs: 0, redoPerson: null,
        outcome: 'Succeeded', method: 'GetModelDataVersion' };
    });
  }

  const operations = (s: DemoServer, from: number, to: number) => [...raw(s, from, to).map(operation), ...stalls(s, from, to)];

  /** Нагрузка за промежуток: фон, рабочие часы (по Москве) и число операций в нём. */
  function loadAt(s: DemoServer, at: number, step: number, inside: DemoOperation[]): ServerLoadPoint {
    const hour = ((at + 3 * HOUR) % DAY_MS) / HOUR;
    const noise = part(`${s.id}${at}`);
    const weekday = new Date(at + 3 * HOUR).getUTCDay();
    const busy = weekday === 0 || weekday === 6 ? 0.05 : Math.max(0.05, Math.exp(-(((hour - 14) / 4) ** 2)));
    const cpu = Math.min(96, (4 + busy * 26 + noise * 8) * s.strain);
    const people = new Set(inside.map((o) => o.machine)).size;
    return {
      at: iso(at), cpu: Math.round(cpu * 10) / 10, cpuMax: Math.min(100, Math.round(cpu * (1.3 + noise * 0.6))), ramUsedMb: Math.round(s.ramMb * (0.38 + busy * 0.22)),
      w3wpMb: Math.round(2200 + busy * 3800 * s.strain), netIn: Math.round((0.4 + busy * 9 + noise) * 1_048_576), netOut: Math.round((0.6 + busy * 22 + noise * 3) * 1_048_576),
      diskLatencyMs: Math.round((0.8 + busy * 5 * s.strain ** 2 + noise) * 10) / 10, calls: Math.round((60 + busy * 5200) * (step / 60) * (0.8 + noise * 0.4)), people,
      waitMs: inside.reduce((sum, o) => sum + o.durationMs, 0),
    };
  }

  function row(s: DemoServer, from: number, to: number): ServerRow {
    const at = now();
    const last = loadAt(s, at - 5 * 60_000, 5, []);
    const recent = new Set(raw(s, at - 2 * HOUR, at).map((o) => o.machine)).size;
    return {
      id: s.id, name: s.name, years: s.years, online: !s.disabled, disabled: s.disabled, lastSeenAt: iso(at - (s.disabled ? HOUR : 20_000)), agentVersion: '3.9.0', outdated: false,
      peopleNow: s.disabled ? null : recent, cpu: s.disabled ? null : last.cpu, diskLatencyMs: s.disabled ? null : last.diskLatencyMs, disks: s.disks,
      syncs: raw(s, from, to).filter((o) => o.kind === 'Sync' && o.outcome === 'Succeeded').length,
    };
  }

  const locksOf = (s: DemoServer): ServerLock[] => {
    const [locked, busy] = s.strain > 1 && !s.disabled ? db.models.filter((m) => s.years.includes(m.revitYear)) : [];
    const user = db.users.find((u) => u.role === 'Designer' && !u.isPending);
    const seenAt = iso(now() - 30_000);
    return [
      ...(locked ? [{ year: locked.revitYear, path: serverPath(locked), admin: true, user: null, options: null, lockType: null, since: iso(now() - 47 * 60_000), seenAt }] : []),
      ...(busy ? [{ year: busy.revitYear, path: serverPath(busy), admin: false, user: user?.login ?? null, options: 0, lockType: 0, since: iso(now() - 95_000), seenAt }] : []),
    ];
  };

  router.on('GET', '/api/usage/servers', ({ query }) => {
    const { from, to } = rangeOf(query);
    return json(servers.map((s) => row(s, from, to)));
  });
  router.on('POST', '/api/usage/servers/registration-codes', () => json({ code: 'RS-DEMO-7K2M', expiresAt: iso(now() + HOUR) }), { role: 'Admin' });

  const base = '/api/usage/servers/:id';
  router.on('GET', base, ({ params, query }) => {
    const s = find(params.id);
    if (!s) return error(404, 'Не найдено');
    const { from, to } = rangeOf(query);
    const syncs = raw(s, from, to).filter((o) => o.kind === 'Sync').map(operation);
    const total = syncs.reduce((n, o) => n + o.durationMs, 0);
    const methods: [string, number, number][] = [['GetModelDataVersion', 9, 14], ['DownloadStreamData', 3.2, 95], ['LockData', 2, 11], ['UploadDeltaStream', 1, 210], ['CommitNewVersion', 1, 160]];
    const card: ServerCard = {
      server: row(s, from, to), os: 'Windows Server 2019 Standard', cpu: s.cpu, cores: s.cores, ramMb: s.ramMb, logBytes: Math.round(2.4 * GB * s.strain), infoAt: iso(now() - HOUR),
      services: [{ name: 'IIS', year: null, running: true }, ...s.years.map((year) => ({ name: 'Revit Server AutoSync', year, running: true }))],
      collectors: ['log', 'models', 'locks'].flatMap((name) => s.years.map((year) => ({ name, year: year as number | null, ok: true, message: null })))
        .concat([{ name: 'load', year: null, ok: true, message: null }, { name: 'services', year: null, ok: true, message: null }]),
      syncMedianMs: middle(syncs.map((o) => o.durationMs)), syncServerShare: total ? syncs.reduce((n, o) => n + o.serverMs, 0) / total : null,
      redos: syncs.reduce((n, o) => n + o.redos, 0), stalls: stalls(s, from, to).length, locks: locksOf(s).filter((l) => l.admin).length,
      methods: methods.map(([name, times, ms]) => {
        const count = Math.round(syncs.length * times * 4);
        return { name, count, totalMs: Math.round(count * ms * s.strain), maxMs: Math.round(ms * 40 * s.strain) };
      }).sort((a, b) => b.totalMs - a.totalMs),
    };
    return json(card);
  });

  router.on('GET', `${base}/load`, ({ params, query }) => {
    const s = find(params.id);
    if (!s) return error(404, 'Не найдено');
    const { from, to } = rangeOf(query);
    const stepMinutes = to - from <= 3 * DAY_MS ? 5 : 60;
    const step = stepMinutes * 60_000;
    const byStep = new Map<number, DemoOperation[]>();
    for (const o of raw(s, from, to)) {
      const at = Math.floor(o.at / step) * step;
      byStep.set(at, [...(byStep.get(at) ?? []), o]);
    }
    const points: ServerLoadPoint[] = [];
    for (let at = Math.ceil(from / step) * step; at < to; at += step) points.push(loadAt(s, at, stepMinutes, byStep.get(at) ?? []));
    const view: ServerLoadView = { stepMinutes, points };
    return json(view);
  });

  router.on('GET', `${base}/operations`, ({ params, query }) => {
    const s = find(params.id);
    if (!s) return error(404, 'Не найдено');
    const { from, to } = rangeOf(query);
    const kind = query.get('kind');
    return json(operations(s, from, to)
      .filter((o) => (!kind || o.kind === kind) && (query.get('redos') !== 'true' || o.redos > 0))
      .sort((a, b) => (query.get('order') === 'long' ? b.durationMs - a.durationMs : b.startedAt.localeCompare(a.startedAt)))
      .slice(0, 500));
  });

  router.on('GET', `${base}/models`, ({ params, query }) => {
    const s = find(params.id);
    if (!s) return error(404, 'Не найдено');
    const { from, to } = rangeOf(query);
    const syncs = raw(s, from, to).filter((o) => o.kind === 'Sync' && o.outcome === 'Succeeded');
    const models: ServerModel[] = db.models.filter((m) => s.years.includes(m.revitYear)).map((m) => {
      const mine = syncs.filter((o) => o.modelId === m.id);
      const sizeBytes = Math.round(m.sizeMb * 1_048_576 * 2.6); // на сервере модель с резервными данными
      return {
        guid: m.id, year: m.revitYear, path: serverPath(m), sizeBytes, growthBytes: mine.length ? Math.round(mine.length * (part(m.id) - 0.15) * 1_500_000) : 0, versions: mine.length,
        syncs: mine.length, authors: [...new Set(mine.map((o) => person(o.userId).name))].sort((a, b) => a.localeCompare(b, 'ru')),
        modifiedAt: mine.length ? iso(Math.max(...mine.map((o) => o.at))) : iso(now() - Math.round((60 + part(m.id) * 120) * DAY_MS)), deletedAt: null,
      };
    });
    return json(models.sort((a, b) => b.sizeBytes - a.sizeBytes));
  });

  router.on('GET', `${base}/locks`, ({ params }) => {
    const s = find(params.id);
    return s ? json(locksOf(s)) : error(404, 'Не найдено');
  });

  router.on('GET', `${base}/errors`, ({ params, query }) => {
    const s = find(params.id);
    if (!s) return error(404, 'Не найдено');
    const { from, to } = rangeOf(query);
    const syncs = raw(s, from, to).filter((o) => o.kind === 'Sync');
    const lastAt = iso(syncs.length ? Math.max(...syncs.map((o) => o.at)) : to);
    const errors: ServerError[] = [
      { kind: 'DataStorageModelLockBusyException', count: Math.round(syncs.length * 0.4 * s.strain) },
      { kind: 'ModelHasNewVersionException', count: syncs.map(operation).filter((o) => o.redos > 0).length },
      { kind: 'ModelMissingException', count: Math.round(syncs.length * 0.02) },
    ].filter((e) => e.count > 0).map((e) => ({ year: s.years.at(-1)!, source: 'ModelService', lastAt, text: null, ...e }));
    return json(errors);
  });

  router.on('POST', `${base}/disable`, ({ params, user }) => {
    const s = find(params.id);
    if (!s) return error(404, 'Не найдено');
    s.disabled = true;
    journal(db, user, 'SettingsChanged', `Отключён агент сервера Revit ${s.name}`);
    return noContent();
  }, { role: 'Admin' });
  router.on('DELETE', base, ({ params, user }) => {
    const s = find(params.id);
    if (!s) return error(404, 'Не найдено');
    if (!s.disabled) return error(409, 'Сначала отключите агента');
    servers = servers.filter((x) => x !== s);
    journal(db, user, 'SettingsChanged', `Удалён сервер Revit ${s.name}`);
    return noContent();
  }, { role: 'Admin' });

  router.on('GET', '/api/usage/waits/cases/:id/server', ({ params }) => {
    const o = db.usage.operations.find((x) => x.id === params.id);
    if (!o) return error(404, 'Не найдено');
    const s = serverOf(o);
    const empty: ServerCase = { state: 'NoServer', server: null, operation: null, load: null, stalls: [], others: [], reasons: [] };
    if (!s) return json(empty);
    const at = Math.floor(o.at / 300_000) * 300_000;
    const point = loadAt(s, at, 5, raw(s, at, at + 300_000));
    const load = { cpu: point.cpu, cpuMax: point.cpuMax, diskLatencyMs: point.diskLatencyMs, people: point.people };
    const server = { id: s.id, name: s.name };
    if (o.kind !== 'Sync' && o.kind !== 'Open') return json({ ...empty, state: 'NoOperation', server, load });
    const own = operation(o);
    const frozen = stalls(s, o.at, o.at + 1);
    const others = raw(s, o.at - 120_000, o.at + o.durationMs).filter((x) => x.kind === 'Sync' && x.modelId === o.modelId && x.id !== o.id).map(operation);
    const reasons: ServerCase['reasons'] = [];
    if (frozen.length) reasons.push('Stall');
    if (own.redos) reasons.push('Redo');
    if (own.serverMs * 2 > own.durationMs) reasons.push('ServerBusy');
    if (load.cpu! >= 85 || load.diskLatencyMs! >= 25) reasons.push('HighLoad');
    if (!reasons.length) reasons.push('Elsewhere');
    return json({ state: 'Found', server, operation: own, load, stalls: frozen, others, reasons } satisfies ServerCase);
  });

  db.overview.push({
    module: 'usage',
    attention: () => servers.flatMap((s) => {
      const page = `/usage/servers/${s.id}`;
      const item = (text: string, tab: string) => ({ level: 'Problem' as const, text: `Сервер Revit ${s.name}: ${text}`, link: `${page}?tab=${tab}`, module: 'usage', minRole: 'Viewer' as const });
      if (s.disabled) return [];
      const low = s.disks.filter((d) => d.freeBytes < db.usage.settings.serverLowDiskGb * GB || d.freeBytes < d.totalBytes * (db.usage.settings.serverLowDiskPercent / 100));
      const long = locksOf(s).filter((l) => l.admin && now() - Date.parse(l.since) > db.usage.settings.serverLockMinutes * 60_000);
      return [
        ...low.map((d) => item(`на диске ${d.drive} свободно ${Math.round(d.freeBytes / GB)} ГБ`, 'server')),
        ...long.map((l) => item(`модель «${l.path.split('/').at(-1)}» заблокирована в админке Revit Server дольше ${db.usage.settings.serverLockMinutes} минут`, 'locks')),
      ];
    }),
  });
}
