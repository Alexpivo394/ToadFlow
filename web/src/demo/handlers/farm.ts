import type { AgentView, FarmSummary, Source, SourceEntry } from '../../api/types';
import { journal } from '../db/journal';
import { DAY_MS, localParts, MSK_OFFSET_MS } from '../db/time';
import type { DemoAgent, DemoDb } from '../db/types';
import type { Runtime } from '../runtime';
import { moduleOfKind } from '../seed/export';
import { error, json, noContent } from '../server/http';
import { finalLine, refreshRun } from './export';

// Ферма: агенты, экземпляры Revit, источники и их дерево, сводка фермы, журнал действий.
// Сверка с сервером: Agents/AgentEndpoints.cs, Agents/InstanceEndpoints.cs, Sources/SourceEndpoints.cs,
// Overview/FarmSummaryEndpoints.cs, Events/EventHandlers.cs.

export function agentView(db: DemoDb, a: DemoAgent, newest: string): AgentView {
  return {
    id: a.id,
    machineName: a.machineName,
    ip: a.ip,
    agentVersion: a.agentVersion,
    totalRamMb: a.totalRamMb,
    state: a.state,
    isDraining: a.isDraining,
    lastSeenAt: a.lastSeenAt,
    cpuPercent: a.cpuPercent,
    ramUsedMb: a.ramUsedMb,
    revits: a.revits,
    limits: a.limits,
    instances: a.instances.map((i) => ({ ...i, modelName: i.jobId ? (db.jobs.find((j) => j.id === i.jobId)?.modelName ?? null) : null })),
    isOutdated: a.agentVersion.localeCompare(newest, undefined, { numeric: true }) < 0,
  };
}

const codeAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** Убить Revit: его задание падает, как когда агент снимает процесс по команде. */
export function killInstance(db: DemoDb, agent: DemoAgent, slot: number): void {
  const instance = agent.instances.find((i) => i.slot === slot);
  if (!instance) return;
  const job = instance.jobId ? db.jobs.find((j) => j.id === instance.jobId) : null;
  if (job && job.status === 'Running') {
    job.status = 'Failed';
    job.finishedAt = db.now().toISOString();
    job.note = 'Revit остановлен по команде «Убить»';
    const log = db.jobLogs.get(job.id);
    if (log) log.push(finalLine(job));
    refreshRun(db, job.runId);
    db.emit('jobs', job.id);
  }
  agent.instances = agent.instances.filter((i) => i.slot !== slot);
  db.emit('agents', agent.id);
}

export function registerFarm({ db, router }: Runtime): void {
  const find = (id: string) => db.agents.find((a) => a.id === id);

  router.on('GET', '/api/agents', () => {
    const newest = db.agents.map((a) => a.agentVersion).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0] ?? '0';
    return json([...db.agents].sort((a, b) => a.machineName.localeCompare(b.machineName)).map((a) => agentView(db, a, newest)));
  });
  router.on(
    'POST',
    '/api/agents/registration-codes',
    () => {
      const pick = () => Array.from({ length: 4 }, () => codeAlphabet[db.rng.int(0, codeAlphabet.length - 1)]).join('');
      return json({ code: `TF-${pick()}-${pick()}`, expiresAt: new Date(db.now().getTime() + DAY_MS).toISOString() });
    },
    { role: 'Admin' },
  );
  router.on(
    'PUT',
    '/api/agents/:id/limits',
    ({ user, params, body }) => {
      const a = find(params.id);
      if (!a) return error(404, 'Не найдено');
      const limits = body as { year: number; maxInstances: number }[];
      const bad = limits.find((l) => !a.revits.some((r) => r.year === l.year));
      if (bad) return error(400, `На агенте нет Revit ${bad.year}`);
      if (limits.some((l) => l.maxInstances < 0 || l.maxInstances > 8)) return error(400, 'Экземпляров — от 0 до 8');
      a.limits = a.revits.map((r) => ({ year: r.year, maxInstances: limits.find((l) => l.year === r.year)?.maxInstances ?? 0 }));
      journal(db, user, 'AgentChanged', `Лимиты агента ${a.machineName}: ${a.limits.map((l) => `R${l.year}: ${l.maxInstances}`).join(', ')}`);
      db.emit('agents', a.id);
      return json(a.limits);
    },
    { role: 'Admin' },
  );
  router.on(
    'POST',
    '/api/agents/:id/drain',
    ({ user, params, body }) => {
      const a = find(params.id);
      if (!a) return error(404, 'Не найдено');
      if (a.state === 'Disabled') return error(409, 'Агент отключён');
      a.isDraining = (body as { draining: boolean }).draining;
      if (a.state !== 'Offline') a.state = a.isDraining ? 'Draining' : 'Online';
      journal(db, user, 'AgentChanged', `Агент ${a.machineName}: ${a.isDraining ? 'дорабатывает и не берёт новое' : 'снова берёт задания'}`);
      db.emit('agents', a.id);
      return noContent();
    },
    { role: 'Admin' },
  );
  router.on(
    'POST',
    '/api/agents/:id/disable',
    ({ user, params, body }) => {
      const a = find(params.id);
      if (!a) return error(404, 'Не найдено');
      const disabled = (body as { disabled?: boolean } | undefined)?.disabled ?? a.state !== 'Disabled';
      a.state = disabled ? 'Disabled' : a.isDraining ? 'Draining' : 'Online';
      if (disabled) for (const i of [...a.instances]) killInstance(db, a, i.slot);
      journal(db, user, 'AgentChanged', `Агент ${a.machineName} ${disabled ? 'отключён' : 'включён'}`);
      db.emit('agents', a.id);
      return noContent();
    },
    { role: 'Admin' },
  );
  router.on(
    'DELETE',
    '/api/agents/:id',
    ({ user, params }) => {
      const a = find(params.id);
      if (!a) return error(404, 'Не найдено');
      if (a.state !== 'Offline' && a.state !== 'Disabled') return error(409, 'Удалить можно только агента, который не в сети или отключён');
      db.agents.splice(db.agents.indexOf(a), 1);
      journal(db, user, 'AgentChanged', `Удалён агент ${a.machineName}`);
      db.emit('agents', a.id);
      return noContent();
    },
    { role: 'Admin' },
  );
  router.on(
    'POST',
    '/api/agents/:id/instances/:slot/kill',
    ({ user, params }) => {
      const a = find(params.id);
      if (!a) return error(404, 'Не найдено');
      if (a.state === 'Offline') return error(409, 'Агент не на связи');
      killInstance(db, a, Number(params.slot));
      journal(db, user, 'InstanceKilled', `Убит Revit на ${a.machineName}, экземпляр ${params.slot}`);
      return noContent();
    },
    { role: 'Operator' },
  );

  // Источники.
  router.on('GET', '/api/sources', () => json([...db.sources].sort((a, b) => a.name.localeCompare(b.name, 'ru'))));
  const sourceError = (b: Partial<Source>): string | null => {
    if (!b.name?.trim()) return 'Укажите название';
    if (!b.host?.trim()) return b.kind === 'RevitServer' ? 'Укажите имя Revit Server' : 'Укажите папку';
    if (b.kind === 'RevitServer') {
      if (!b.revitYear) return 'Для Revit Server укажите версию Revit';
      if (b.revitYear < 2020 || b.revitYear > 2027) return 'Версия Revit — от 2020 до 2027';
    } else if (!/^(\\\\[^\\]+\\.+|[A-Za-z]:\\.*)$/.test(b.host.trim())) return 'Папка — полный путь: \\\\сервер\\папка или X:\\папка';
    return null;
  };
  router.on(
    'POST',
    '/api/sources',
    ({ user, body }) => {
      const b = body as Source;
      const e = sourceError(b);
      if (e) return error(400, e);
      const source: Source = { id: db.rng.uuid(), name: b.name.trim(), kind: b.kind, host: b.host.trim(), revitYear: b.revitYear ?? null, rootPath: b.rootPath ?? '' };
      db.sources.push(source);
      journal(db, user, 'CatalogChanged', `Добавлен источник «${source.name}»`);
      return json(source, 201);
    },
    { role: 'Admin' },
  );
  router.on(
    'PUT',
    '/api/sources/:id',
    ({ user, params, body }) => {
      const b = body as Source;
      const e = sourceError(b);
      if (e) return error(400, e);
      const source = db.sources.find((s) => s.id === params.id);
      if (!source) return error(404, 'Не найдено');
      Object.assign(source, { name: b.name.trim(), kind: b.kind, host: b.host.trim(), revitYear: b.revitYear ?? null, rootPath: b.rootPath ?? '' });
      journal(db, user, 'CatalogChanged', `Изменён источник «${source.name}»`);
      return json(source);
    },
    { role: 'Admin' },
  );
  router.on(
    'DELETE',
    '/api/sources/:id',
    ({ user, params }) => {
      const source = db.sources.find((s) => s.id === params.id);
      if (!source) return error(404, 'Не найдено');
      if (db.schedules.some((s) => s.sourceId === source.id)) return error(409, 'Источник используется в расписаниях — сначала измените или удалите их');
      db.sources.splice(db.sources.indexOf(source), 1);
      journal(db, user, 'CatalogChanged', `Удалён источник «${source.name}»`);
      return noContent();
    },
    { role: 'Admin' },
  );
  router.on(
    'GET',
    '/api/sources/:id/tree',
    ({ params, query }) => {
      const source = db.sources.find((s) => s.id === params.id);
      if (!source) return error(404, 'Не найдено');
      if (!db.agents.some((a) => a.state !== 'Offline' && a.state !== 'Disabled')) return error(503, 'Нет агентов в сети, которые видят этот источник');
      const path = query.get('path') ?? '';
      const models = db.models.filter((m) => m.sourceId === source.id);
      const entries: SourceEntry[] = path
        ? models.filter((m) => m.folder === path).map((m) => ({ name: m.name, folderPath: m.folder, modelPath: m.path, isFolder: false }))
        : [...new Set(models.map((m) => m.folder))].map((f) => ({ name: f, folderPath: f, modelPath: '', isFolder: true }));
      return json(entries.sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || a.name.localeCompare(b.name, 'ru')));
    },
    { role: 'Operator' },
  );

  // Сводка фермы за 14 дней (FarmSummaryEndpoints).
  router.on(
    'GET',
    '/api/farm/summary',
    () => {
      const now = db.now();
      const kpi = { queued: 0, running: 0 };
      for (const j of db.jobs) {
        if (j.status === 'Queued') kpi.queued++;
        else if (j.status === 'Running') kpi.running++;
      }
      const t = localParts(now);
      const first = Date.UTC(t.y, t.m, t.d) - 13 * DAY_MS;
      const daily = Array.from({ length: 14 }, (_, i) => ({ date: new Date(first + i * DAY_MS).toISOString().slice(0, 10), succeeded: 0, failed: 0 }));
      for (const j of db.jobs) {
        if (!j.finishedAt || !(j.status === 'Succeeded' || j.status === 'Warning' || j.status === 'Failed')) continue;
        const day = Math.floor((Date.parse(j.finishedAt) + MSK_OFFSET_MS - first) / DAY_MS);
        if (day < 0 || day > 13) continue;
        if (j.status === 'Failed') daily[day].failed++;
        else daily[day].succeeded++;
      }
      const upcoming = db.schedules
        .filter((s) => s.isEnabled && s.nextRunAt)
        .sort((a, b) => a.nextRunAt!.localeCompare(b.nextRunAt!))
        .slice(0, 5)
        .map((s) => ({
          scheduleId: s.id,
          name: s.name,
          at: s.nextRunAt!,
          modelCount: db.models.filter((m) => s.selection.folders.some((f) => f.folderPath === m.folder) && m.sourceId === s.sourceId).length,
          module: moduleOfKind(s.moduleKind) ?? '',
        }));
      const recentErrors = db.jobs
        .filter((j) => j.status === 'Failed')
        .sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt))
        .slice(0, 10)
        .map((j) => ({
          at: j.finishedAt ?? j.createdAt,
          modelName: j.modelName,
          note: j.note,
          agentName: j.agentId ? (db.agents.find((a) => a.id === j.agentId)?.machineName ?? null) : null,
          revitYear: j.revitYear,
          jobId: j.id,
          runId: j.runId,
        }));
      const summary: FarmSummary = { kpi, daily, upcoming, recentErrors };
      return json(summary);
    },
    { role: 'Operator' },
  );

  // Журнал действий.
  router.on(
    'GET',
    '/api/events',
    ({ query }) => {
      const actor = query.get('actor')?.trim().toLowerCase();
      const kind = query.get('kind')?.trim();
      const from = query.get('from');
      const to = query.get('to');
      const before = query.get('before');
      const take = Math.min(Math.max(Number(query.get('take') ?? 50) || 50, 1), 200);
      const list = db.events.filter(
        (e) =>
          (!actor || e.actorName.toLowerCase().includes(actor)) &&
          (!kind || e.kind === kind) &&
          (!from || Date.parse(e.at) >= Date.parse(from)) &&
          (!to || Date.parse(e.at) <= Date.parse(to)) &&
          (!before || e.id < Number(before)),
      );
      return json(list.sort((a, b) => b.id - a.id).slice(0, take));
    },
    { role: 'Operator' },
  );
  router.on('GET', '/api/events/kinds', () => json([...new Set(db.events.map((e) => e.kind))].sort()), { role: 'Operator' });
}
