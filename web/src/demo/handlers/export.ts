import type { JobRow, LogLine, RunCounts, RunRow, ScheduleView, Selection } from '../../api/types';
import { journal } from '../db/journal';
import { iso, nextRun } from '../db/time';
import type { DemoDb, DemoJob, DemoRun, DemoSchedule, DemoUser } from '../db/types';
import type { Runtime } from '../runtime';
import { modelsOf, moduleOfKind, plannedOutcome, plannedSeconds } from '../seed/export';
import { error, json, noContent, text } from '../server/http';

// Выгрузка и общая история: пресеты, расписания, запуски, задания, журналы заданий.
// Сверка с сервером: Export/PresetEndpoints.cs, Schedules/ScheduleEndpoints.cs, Runs/HistoryEndpoints.cs, Runs/RunCommandEndpoints.cs.

const moduleTitles: Record<string, string> = { export: 'Выгрузка', loi: 'Проверка LOI', clash: 'Коллизии', families: 'Семейства' };
/** Модули, которые Наблюдатель не видит (IServerModule.HiddenFromViewer). */
const hiddenFromViewer = new Set(['export', 'families']);

export function canSeeModule(user: DemoUser, module: string | null): boolean {
  if (module === null) return user.role !== 'Viewer';
  return !(user.role === 'Viewer' && hiddenFromViewer.has(module));
}

export const isFinal = (s: DemoJob['status']) => s === 'Succeeded' || s === 'Warning' || s === 'Failed' || s === 'Cancelled';
export const userName = (db: DemoDb, id: string | null) => (id ? (db.users.find((u) => u.id === id)?.displayName ?? 'удалённый пользователь') : null);

export function runRow(db: DemoDb, run: DemoRun, jobsByRun?: Map<string, DemoJob[]>): RunRow {
  const jobs = jobsByRun?.get(run.id) ?? db.jobs.filter((j) => j.runId === run.id);
  const count = (s: DemoJob['status']) => jobs.filter((j) => j.status === s).length;
  const counts: RunCounts = {
    succeeded: count('Succeeded'),
    warning: count('Warning'),
    failed: count('Failed'),
    queued: count('Queued'),
    running: count('Running'),
    cancelled: count('Cancelled'),
    total: jobs.length,
  };
  const started = run.startedAt ? Date.parse(run.startedAt) : null;
  const row = {
    id: run.id,
    scheduleId: run.scheduleId,
    module: run.module,
    name: run.name,
    createdAt: run.createdAt,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    state: run.state,
    triggeredBy: userName(db, run.triggeredByUserId),
    counts,
    durationSeconds: started === null ? null : ((run.finishedAt ? Date.parse(run.finishedAt) : db.now().getTime()) - started) / 1000,
    warning: run.warning,
  };
  return row as RunRow;
}

export function jobRow(db: DemoDb, job: DemoJob): JobRow {
  const run = db.runs.find((r) => r.id === job.runId);
  const agent = job.agentId ? db.agents.find((a) => a.id === job.agentId) : null;
  // «Ждёт Revit N»: в очереди, а подходящего агента в сети нет (как CanServe на сервере).
  const serving = db.agents.filter((a) => a.state === 'Online' && a.limits.some((l) => l.year === job.revitYear && l.maxInstances > 0));
  const waiting = job.status === 'Queued' && job.revitYear !== null && serving.length === 0 ? job.revitYear : null;
  return {
    id: job.id,
    runId: job.runId,
    runName: run?.name ?? '',
    moduleKind: job.moduleKind,
    modelName: job.modelName,
    modelPath: job.modelPath,
    status: job.status,
    revitYear: job.revitYear,
    requiresNwc: job.requiresNwc,
    agentId: job.agentId,
    agentName: agent?.machineName ?? null,
    slot: job.slot,
    attempt: job.attempt,
    maxAttempts: job.maxAttempts,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    durationSeconds: job.startedAt && job.finishedAt ? (Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000 : null,
    note: job.note,
    result: job.status === 'Queued' || job.status === 'Running' ? null : (db.resultFor[job.moduleKind]?.(db, job) ?? job.result),
    waitingForRevit: waiting,
    cancelRequested: job.cancelRequested,
  };
}

/** Шаги журнала по виду задания: [этап, текст]. */
export function stepsOf(job: DemoJob): [string, string][] {
  const open: [string, string][] = [
    ['Запуск Revit', `Revit ${job.revitYear}: экземпляр ${job.slot ?? 1} готов`],
    ['Открытие', `Открытие ${job.modelPath} с отсоединением, рабочие наборы «Связи» закрыты`],
  ];
  if (job.moduleKind === 'export') {
    const steps: [string, string][] = [...open, ['Подготовка', 'Удалены связи Revit, CAD и облака точек']];
    if (job.requiresNwc) steps.push(['Экспорт NWC', 'Вид «Navisworks», общие координаты, деление по уровням']);
    if (job.requiresRvt) steps.push(['Сохранение RVT', 'Сохранение отсоединённой копии со сжатием']);
    steps.push(['Закрытие', 'Модель закрыта без сохранения']);
    return steps;
  }
  if (job.moduleKind === 'clash-extract')
    return [...open, ['Выгрузка геометрии', 'Элементы вида «Navisworks»: геометрия и параметры'], ['Загрузка слепка', 'Слепок модели отправлен на сервер']];
  return [...open, ['Проверка LOI', 'Проверка заполнения параметров по профилю'], ['Отчёт', 'Отчёт записан']];
}

/** Журнал задания: у живых — что накопила симуляция, у прошлых — строится по самому заданию. */
export function jobLog(db: DemoDb, job: DemoJob): LogLine[] {
  const stored = db.jobLogs.get(job.id);
  if (stored) return stored;
  if (!job.startedAt) return [];
  const start = Date.parse(job.startedAt);
  const end = job.finishedAt ? Date.parse(job.finishedAt) : db.now().getTime();
  const steps = stepsOf(job);
  const reached = job.finishedAt ? steps.length : Math.max(1, Math.ceil(steps.length * job.progress));
  const lines: LogLine[] = [];
  for (let i = 0; i < reached; i++) lines.push({ at: iso(start + ((end - start) * i) / steps.length), stage: steps[i][0], text: steps[i][1] });
  if (job.finishedAt) lines.push(finalLine(job));
  return lines;
}

export function finalLine(job: DemoJob): LogLine {
  const at = job.finishedAt ?? new Date().toISOString();
  if (job.status === 'Failed') return { at, stage: 'Ошибка', text: job.note ?? 'ошибка' };
  if (job.status === 'Warning') return { at, stage: 'Предупреждение', text: job.note ?? '' };
  if (job.status === 'Cancelled') return { at, stage: 'Отмена', text: 'отменено пользователем' };
  return { at, stage: 'Готово', text: 'Модель обработана' };
}

type JobOptions = Pick<DemoJob, 'requiresNwc' | 'requiresRvt' | 'maxAttempts' | 'priority' | 'outcome' | 'outcomeNote'>;

function newJob(db: DemoDb, run: DemoRun, kind: string, modelId: string, o: JobOptions): DemoJob {
  const model = db.models.find((m) => m.id === modelId)!;
  return {
    id: db.rng.uuid(),
    runId: run.id,
    moduleKind: kind,
    modelId,
    modelName: model.name,
    modelPath: model.path,
    status: 'Queued',
    revitYear: model.revitYear,
    agentId: null,
    slot: null,
    attempt: 0,
    createdAt: run.createdAt,
    startedAt: null,
    finishedAt: null,
    note: null,
    result: null,
    cancelRequested: false,
    // В демо модели обрабатываются быстрее, чем ночью: посетитель видит итог за минуту-другую.
    plannedSeconds: Math.round(Math.min(plannedSeconds(db.rng, kind, model), 140) / 2.5),
    progress: 0,
    ...o,
  };
}

function newRun(db: DemoDb, schedule: { id: string | null; module: string | null }, name: string, by: DemoUser | null): DemoRun {
  const run: DemoRun = {
    id: db.rng.uuid(),
    scheduleId: schedule.id,
    module: schedule.module,
    name,
    createdAt: db.now().toISOString(),
    startedAt: null,
    finishedAt: null,
    state: 'Queued',
    triggeredByUserId: by?.id ?? null,
    warning: null,
    cancelRequested: false,
  };
  db.runs.push(run);
  return run;
}

/** Задания запуска по моделям расписания (RunFactory на сервере). */
export function enqueueRun(db: DemoDb, schedule: DemoSchedule, triggeredBy: DemoUser | null): DemoRun {
  const run = newRun(db, { id: schedule.id, module: moduleOfKind(schedule.moduleKind) }, schedule.name, triggeredBy);
  const folder = schedule.selection.folders[0] ?? schedule.selection.models[0];
  for (const model of modelsOf(db, schedule)) {
    const { outcome, note } = plannedOutcome(db.rng, schedule.moduleKind, model);
    db.jobs.push(
      newJob(db, run, schedule.moduleKind, model.id, {
        requiresNwc: schedule.moduleKind === 'export' ? (folder?.nwc ?? true) : false,
        requiresRvt: schedule.moduleKind === 'export' ? (folder?.rvt ?? false) : false,
        maxAttempts: schedule.maxRetries + 1,
        priority: schedule.priority,
        outcome: model.scenario ? 'Succeeded' : outcome,
        outcomeNote: model.scenario ? null : note,
      }),
    );
  }
  db.emit('runs', run.id);
  return run;
}

/** Повтор: новый запуск из тех же заданий (CreateRetryRunAsync). Модель сценария при повторе выгружается. */
export function retryJobs(db: DemoDb, user: DemoUser, source: DemoRun, name: string, jobs: DemoJob[]): DemoRun {
  const run = newRun(db, { id: source.scheduleId, module: moduleOfKind(jobs[0].moduleKind) ?? source.module }, name, user);
  for (const j of jobs) {
    const model = db.models.find((m) => m.id === j.modelId)!;
    const again = plannedOutcome(db.rng, j.moduleKind, model);
    db.jobs.push(
      newJob(db, run, j.moduleKind, j.modelId, {
        requiresNwc: j.requiresNwc,
        requiresRvt: j.requiresRvt,
        maxAttempts: j.maxAttempts,
        // В демо повтор, запущенный человеком, идёт вне очереди: посетитель видит итог за минуту, а не после ночного хвоста.
        priority: j.priority + 5,
        outcome: model.scenario ? 'Succeeded' : again.outcome,
        outcomeNote: model.scenario ? null : again.note,
      }),
    );
  }
  db.emit('runs', run.id);
  return run;
}

/** Отмена задания: в очереди — сразу, в работе — просьба агенту (CancelAsync). */
export function cancelJob(db: DemoDb, job: DemoJob): void {
  if (job.status === 'Queued') {
    job.status = 'Cancelled';
    job.finishedAt = db.now().toISOString();
    job.note = 'отменено пользователем';
  } else if (job.status === 'Running') job.cancelRequested = true;
  refreshRun(db, job.runId);
}

/** Состояние запуска по его заданиям (RunProgress). */
export function refreshRun(db: DemoDb, runId: string): void {
  const run = db.runs.find((r) => r.id === runId);
  if (!run || run.state === 'Cancelled' || run.state === 'Completed') return;
  const jobs = db.jobs.filter((j) => j.runId === runId);
  if (jobs.some((j) => j.status !== 'Queued')) {
    run.startedAt ??= db.now().toISOString();
    run.state = 'Running';
  }
  if (jobs.length > 0 && jobs.every((j) => isFinal(j.status))) {
    run.state = run.cancelRequested ? 'Cancelled' : 'Completed';
    run.finishedAt ??= db.now().toISOString();
  }
}

export function scheduleView(db: DemoDb, s: DemoSchedule): ScheduleView {
  const source = db.sources.find((x) => x.id === s.sourceId);
  let last: DemoRun | null = null;
  for (const r of db.runs) if (r.scheduleId === s.id && (!last || r.createdAt > last.createdAt)) last = r;
  const lastRow = last ? runRow(db, last) : null;
  return {
    id: s.id,
    name: s.name,
    moduleKind: s.moduleKind,
    module: moduleOfKind(s.moduleKind) ?? '',
    sourceId: s.sourceId,
    sourceName: source?.name ?? '',
    sourceRevitYear: source?.revitYear ?? null,
    outputFolderTemplate: s.outputFolderTemplate,
    selection: s.selection,
    moduleSettings: s.moduleSettings,
    recurrenceKind: s.recurrenceKind,
    daysOfWeekMask: s.daysOfWeekMask,
    timeOfDay: s.timeOfDay,
    intervalHours: s.intervalHours,
    onceAt: s.onceAt,
    priority: s.priority,
    modelTimeoutMinutes: s.modelTimeoutMinutes,
    maxRetries: s.maxRetries,
    isEnabled: s.isEnabled,
    nextRunAt: s.nextRunAt,
    modelCount: modelsOf(db, s).length,
    lastRun: lastRow
      ? {
          id: lastRow.id,
          state: lastRow.state,
          createdAt: lastRow.createdAt,
          succeeded: lastRow.counts.succeeded + lastRow.counts.warning,
          failed: lastRow.counts.failed,
          total: lastRow.counts.total,
        }
      : null,
    createdBy: userName(db, s.createdBy) ?? '',
    createdAt: s.createdAt,
    updatedBy: userName(db, s.updatedBy) ?? '',
    updatedAt: s.updatedAt,
    warnings: [],
  };
}

const sortKeys = ['created', 'started', 'finished', 'duration', 'name', 'status'];
function sortError(q: URLSearchParams): string | null {
  const sort = q.get('sort');
  const dir = q.get('dir');
  if (sort && !sortKeys.includes(sort)) return `Неизвестная сортировка «${sort}». Допустимые: ${sortKeys.join(', ')}`;
  if (dir && dir !== 'asc' && dir !== 'desc') return 'Направление сортировки — asc или desc';
  return null;
}
const statusOrder = ['Queued', 'Running', 'Succeeded', 'Warning', 'Failed', 'Cancelled'];
const runStateOrder = ['Expanding', 'Queued', 'Running', 'Completed', 'Cancelled'];

interface Timed {
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** Сортировка истории — как SortRuns/SortJobs: пустые даты в конце, затем ключ, затем дополнительный порядок. */
function sorted<T extends Timed>(items: T[], q: URLSearchParams, name: (x: T) => string, status: (x: T) => number, tie: (a: T, b: T) => number): T[] {
  const sort = q.get('sort') ?? 'created';
  const d = (q.get('dir') ?? (q.get('sort') ? 'asc' : 'desc')) === 'desc' ? -1 : 1;
  const nullsLast = (a: unknown, b: unknown) => (a === null ? 1 : 0) - (b === null ? 1 : 0);
  const dur = (x: T) => (x.startedAt && x.finishedAt ? Date.parse(x.finishedAt) - Date.parse(x.startedAt) : null);
  const cmp = (a: T, b: T): number => {
    switch (sort) {
      case 'started':
        return nullsLast(a.startedAt, b.startedAt) || d * (a.startedAt ?? '').localeCompare(b.startedAt ?? '');
      case 'finished':
        return nullsLast(a.finishedAt, b.finishedAt) || d * (a.finishedAt ?? '').localeCompare(b.finishedAt ?? '');
      case 'duration':
        return nullsLast(dur(a), dur(b)) || d * ((dur(a) ?? 0) - (dur(b) ?? 0));
      case 'name':
        return d * name(a).localeCompare(name(b), 'ru');
      case 'status':
        return d * (status(a) - status(b));
      default:
        return d * a.createdAt.localeCompare(b.createdAt);
    }
  };
  return [...items].sort((a, b) => cmp(a, b) || tie(a, b));
}

function page(q: URLSearchParams): { skip: number; take: number } {
  const take = Math.min(Math.max(Number(q.get('pageSize') ?? 50) || 50, 1), 200);
  return { skip: (Math.max(Number(q.get('page') ?? 1) || 1, 1) - 1) * take, take };
}

function inPeriod(at: string, q: URLSearchParams): boolean {
  const from = q.get('from');
  const to = q.get('to');
  return (!from || Date.parse(at) >= Date.parse(from)) && (!to || Date.parse(at) <= Date.parse(to));
}

export const kindsOf = (module: string): string[] =>
  module === 'export'
    ? ['export', '']
    : module === 'loi'
      ? ['loi', 'loi-catalog']
      : module === 'clash'
        ? ['clash-extract']
        : module === 'families'
          ? ['families-read', 'families-scan', 'families-files']
          : [];

function describeChange(before: DemoSchedule, r: Partial<Omit<DemoSchedule, 'modelTimeoutMinutes'>>): string {
  const parts: string[] = [];
  if (r.name && r.name.trim() !== before.name) parts.push(`название «${before.name}» → «${r.name.trim()}»`);
  if (r.timeOfDay && r.timeOfDay !== before.timeOfDay) parts.push(`время ${before.timeOfDay.slice(0, 5)} → ${r.timeOfDay.slice(0, 5)}`);
  if (r.daysOfWeekMask !== undefined && r.daysOfWeekMask !== before.daysOfWeekMask) parts.push('дни недели изменены');
  if (r.isEnabled !== undefined && r.isEnabled !== before.isEnabled) parts.push(r.isEnabled ? 'включено' : 'выключено');
  if (r.selection && JSON.stringify(r.selection) !== JSON.stringify(before.selection)) parts.push('выбор моделей изменён');
  if (r.moduleSettings && JSON.stringify(r.moduleSettings) !== JSON.stringify(before.moduleSettings)) parts.push('настройки изменены');
  if (r.priority !== undefined && r.priority !== before.priority) parts.push(`приоритет ${before.priority} → ${r.priority}`);
  return parts.length ? parts.join(', ') : 'без изменений';
}

type ScheduleBody = Omit<DemoSchedule, 'id' | 'modelTimeoutMinutes'> & { expectedUpdatedAt?: string | null; modelTimeoutMinutes: number | null };

function scheduleErrors(db: DemoDb, r: ScheduleBody): string[] {
  const errors: string[] = [];
  if (!r.name?.trim()) errors.push('Укажите название');
  if (!db.sources.some((x) => x.id === r.sourceId)) errors.push('Источник не найден');
  if (r.moduleKind !== 'clash-extract' || r.outputFolderTemplate?.trim()) {
    const t = r.outputFolderTemplate ?? '';
    if (!t.trim()) errors.push('Укажите папку результатов');
    else {
      const unknown = (t.match(/\{[^{}]*\}/g) ?? []).filter((x) => !['{дата}', '{время}', '{расписание}'].includes(x));
      if (unknown.length) errors.push(`Неизвестная подстановка ${unknown.join(', ')} — доступны {дата}, {время}, {расписание}`);
    }
  }
  const sel = r.selection as Selection | undefined;
  if (!sel || sel.models.length + sel.folders.length === 0) errors.push('Отметьте хотя бы одну модель или папку');
  else if ([...sel.models, ...sel.folders].some((x) => !x.rvt && !x.nwc)) errors.push('У каждой отмеченной модели и папки выберите RVT, NWC или оба');
  if (r.recurrenceKind === 'Weekly' && (r.daysOfWeekMask & 0b1111111) === 0) errors.push('Отметьте хотя бы один день недели');
  if (r.recurrenceKind === 'EveryNHours' && !(r.intervalHours && r.intervalHours >= 1 && r.intervalHours <= 24)) errors.push('Интервал — от 1 до 24 часов');
  if (r.recurrenceKind === 'Once' && !r.onceAt) errors.push('Укажите дату и время запуска');
  if (r.modelTimeoutMinutes !== null && r.modelTimeoutMinutes !== undefined && r.modelTimeoutMinutes < 1) errors.push('Таймаут на модель — не меньше 1 минуты');
  if (r.maxRetries < 0 || r.maxRetries > 10) errors.push('Повторов упавших — от 0 до 10');
  return errors;
}

export function registerExport({ db, router }: Runtime): void {
  const findSchedule = (id: string) => db.schedules.find((s) => s.id === id);

  // Пресеты выгрузки.
  type PresetBody = { name?: string; isDefault?: boolean; settings: DemoDb['presets'][number]['settings'] };
  const nameTaken = (name: string, id: string | null) => db.presets.some((p) => p.id !== id && p.name.toLowerCase() === name.trim().toLowerCase());
  router.on('GET', '/api/export/presets', () => json([...db.presets].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name, 'ru'))));
  router.on(
    'POST',
    '/api/export/presets',
    ({ user, body }) => {
      const b = body as PresetBody;
      if (!b.name?.trim()) return error(400, 'Укажите название');
      if (nameTaken(b.name, null)) return error(409, `Пресет «${b.name.trim()}» уже есть`);
      if (b.isDefault) for (const p of db.presets) p.isDefault = false;
      const preset = { id: db.rng.uuid(), name: b.name.trim(), isDefault: !!b.isDefault, settings: b.settings };
      db.presets.push(preset);
      journal(db, user, 'CatalogChanged', `Добавлен пресет выгрузки «${preset.name}»`);
      return json(preset, 201);
    },
    { role: 'Operator' },
  );
  router.on(
    'PUT',
    '/api/export/presets/:id',
    ({ user, params, body }) => {
      const b = body as PresetBody;
      if (!b.name?.trim()) return error(400, 'Укажите название');
      const preset = db.presets.find((p) => p.id === params.id);
      if (!preset) return error(404, 'Не найдено');
      if (nameTaken(b.name, preset.id)) return error(409, `Пресет «${b.name.trim()}» уже есть`);
      if (preset.isDefault && !b.isDefault) return error(409, 'Пресет по умолчанию нельзя снять — назначьте по умолчанию другой');
      if (b.isDefault) for (const p of db.presets) p.isDefault = false;
      Object.assign(preset, { name: b.name.trim(), isDefault: !!b.isDefault, settings: b.settings });
      journal(db, user, 'CatalogChanged', `Изменён пресет выгрузки «${preset.name}»`);
      return json(preset);
    },
    { role: 'Operator' },
  );
  router.on(
    'DELETE',
    '/api/export/presets/:id',
    ({ user, params }) => {
      const preset = db.presets.find((p) => p.id === params.id);
      if (!preset) return error(404, 'Не найдено');
      if (preset.isDefault) return error(409, 'Пресет по умолчанию удалить нельзя');
      if (db.schedules.some((s) => (s.moduleSettings as { presetId?: string }).presetId === preset.id))
        return error(409, 'Пресет используется в расписаниях — сначала поменяйте его там');
      db.presets.splice(db.presets.indexOf(preset), 1);
      journal(db, user, 'CatalogChanged', `Удалён пресет выгрузки «${preset.name}»`);
      return noContent();
    },
    { role: 'Operator' },
  );

  // Расписания.
  const visible = (user: DemoUser, s: DemoSchedule) => canSeeModule(user, moduleOfKind(s.moduleKind));
  router.on('GET', '/api/schedules', ({ user, query }) => {
    const module = query.get('module');
    const list = db.schedules.filter((s) => visible(user, s) && (!module || moduleOfKind(s.moduleKind) === module));
    return json(list.sort((a, b) => a.name.localeCompare(b.name, 'ru')).map((s) => scheduleView(db, s)));
  });
  router.on('GET', '/api/schedules/following', ({ user }) => json(db.schedules.filter((s) => s.followers.includes(user.id)).map((s) => s.id)));
  router.on('GET', '/api/schedules/:id', ({ user, params }) => {
    const s = findSchedule(params.id);
    return s && visible(user, s) ? json(scheduleView(db, s)) : error(404, 'Не найдено');
  });
  router.on('GET', '/api/schedules/:id/changes', ({ user, params }) => {
    const s = findSchedule(params.id);
    if (!s || !visible(user, s)) return error(404, 'Не найдено');
    return json([...s.changes].sort((a, b) => b.at.localeCompare(a.at)).map((c) => ({ at: c.at, userName: userName(db, c.userId) ?? '', summary: c.summary })));
  });
  router.on('POST', '/api/schedules/:id/follow', ({ user, params }) => {
    const s = findSchedule(params.id);
    if (!s || !visible(user, s)) return error(404, 'Не найдено');
    if (!s.followers.includes(user.id)) s.followers.push(user.id);
    return json(null);
  });
  router.on('DELETE', '/api/schedules/:id/follow', ({ user, params }) => {
    const s = findSchedule(params.id);
    if (s) s.followers = s.followers.filter((u) => u !== user.id);
    return json(null);
  });
  const save = (user: DemoUser, id: string | null, body: unknown) => {
    const r = body as ScheduleBody;
    const errors = scheduleErrors(db, r);
    if (errors.length) return error(400, errors.join('; '), { errors });
    const now = db.now().toISOString();
    let s: DemoSchedule;
    let summary = 'создано';
    if (id === null) {
      s = { id: db.rng.uuid(), createdBy: user.id, createdAt: now, followers: [user.id], changes: [] } as unknown as DemoSchedule;
      db.schedules.push(s);
    } else {
      const found = findSchedule(id);
      if (!found) return error(404, 'Не найдено');
      if (found.moduleKind !== r.moduleKind) return error(400, 'Вид задачи расписания не меняется: создайте расписание в нужном модуле');
      if (r.expectedUpdatedAt && Math.abs(Date.parse(found.updatedAt) - Date.parse(r.expectedUpdatedAt)) >= 1)
        return error(409, 'Расписание уже изменили — обновите страницу и повторите');
      s = found;
      summary = describeChange(found, r);
    }
    Object.assign(s, {
      name: r.name.trim(),
      moduleKind: r.moduleKind,
      sourceId: r.sourceId,
      outputFolderTemplate: r.outputFolderTemplate ?? '',
      selection: r.selection,
      moduleSettings: r.moduleSettings,
      recurrenceKind: r.recurrenceKind,
      daysOfWeekMask: r.daysOfWeekMask,
      timeOfDay: r.timeOfDay,
      intervalHours: r.intervalHours,
      onceAt: r.onceAt,
      priority: r.priority,
      modelTimeoutMinutes: r.modelTimeoutMinutes ?? db.settings.defaultModelTimeoutMinutes,
      maxRetries: r.maxRetries,
      isEnabled: r.isEnabled,
      updatedBy: user.id,
      updatedAt: now,
    });
    s.nextRunAt = s.isEnabled ? (nextRun(s, db.now())?.toISOString() ?? null) : null;
    s.changes.push({ at: now, userId: user.id, summary });
    journal(db, user, 'ScheduleChanged', `Расписание «${s.name}»: ${summary}`);
    db.emit('schedules', s.id);
    return json(scheduleView(db, s), id === null ? 201 : 200);
  };
  router.on('POST', '/api/schedules', ({ user, body }) => save(user, null, body), { role: 'Operator' });
  router.on('PUT', '/api/schedules/:id', ({ user, params, body }) => save(user, params.id, body), { role: 'Operator' });
  router.on(
    'POST',
    '/api/schedules/:id/enabled',
    ({ user, params, body }) => {
      const s = findSchedule(params.id);
      if (!s) return error(404, 'Не найдено');
      s.isEnabled = (body as { isEnabled: boolean }).isEnabled;
      s.nextRunAt = s.isEnabled ? (nextRun(s, db.now())?.toISOString() ?? null) : null;
      s.updatedBy = user.id;
      s.updatedAt = db.now().toISOString();
      const summary = s.isEnabled ? 'включено' : 'выключено';
      s.changes.push({ at: s.updatedAt, userId: user.id, summary });
      journal(db, user, 'ScheduleChanged', `Расписание «${s.name}»: ${summary}`);
      db.emit('schedules', s.id);
      return noContent();
    },
    { role: 'Operator' },
  );
  router.on(
    'DELETE',
    '/api/schedules/:id',
    ({ user, params }) => {
      const s = findSchedule(params.id);
      if (!s) return error(404, 'Не найдено');
      db.schedules.splice(db.schedules.indexOf(s), 1);
      journal(db, user, 'ScheduleChanged', `Расписание «${s.name}»: удалено`);
      db.emit('schedules', s.id);
      return noContent();
    },
    { role: 'Operator' },
  );
  router.on(
    'POST',
    '/api/schedules/:id/run',
    ({ user, params }) => {
      const s = findSchedule(params.id);
      if (!s) return error(404, 'Не найдено');
      const run = enqueueRun(db, s, user);
      journal(db, user, 'RunChanged', `Запущено вручную: ${s.name}`);
      return json({ runId: run.id });
    },
    { role: 'Operator' },
  );

  // История: запуски и задания.
  router.on('GET', '/api/runs', ({ user, query }) => {
    const e = sortError(query);
    if (e) return error(400, e);
    const module = query.get('module');
    const scheduleId = query.get('scheduleId');
    const status = query.get('status');
    const agentId = query.get('agentId');
    const search = query.get('search')?.trim().toLowerCase();
    const byRun = new Map<string, DemoJob[]>();
    for (const j of db.jobs) {
      const list = byRun.get(j.runId);
      if (list) list.push(j);
      else byRun.set(j.runId, [j]);
    }
    const runs = db.runs.filter((r) => {
      if (module ? r.module !== module || !canSeeModule(user, module) : !canSeeModule(user, r.module)) return false;
      if (!inPeriod(r.createdAt, query) || (scheduleId && r.scheduleId !== scheduleId)) return false;
      const jobs = byRun.get(r.id) ?? [];
      if (status && !jobs.some((j) => j.status === status)) return false;
      if (agentId && !jobs.some((j) => j.agentId === agentId)) return false;
      return !search || r.name.toLowerCase().includes(search) || jobs.some((j) => j.modelName.toLowerCase().includes(search));
    });
    const list = sorted(runs, query, (r) => r.name, (r) => runStateOrder.indexOf(r.state), (a, b) => b.createdAt.localeCompare(a.createdAt));
    const { skip, take } = page(query);
    return json({ items: list.slice(skip, skip + take).map((r) => runRow(db, r, byRun)), total: list.length });
  });
  router.on('GET', '/api/runs/:id', ({ user, params }) => {
    const run = db.runs.find((r) => r.id === params.id);
    if (!run) return error(404, 'Не найдено');
    if (!canSeeModule(user, run.module)) return error(403, 'Недостаточно прав');
    const jobs = db.jobs.filter((j) => j.runId === run.id).sort((a, b) => a.modelName.localeCompare(b.modelName, 'ru'));
    return json({ run: runRow(db, run), jobs: jobs.map((j) => jobRow(db, j)) });
  });
  router.on('GET', '/api/jobs', ({ user, query }) => {
    const e = sortError(query);
    if (e) return error(400, e);
    const module = query.get('module');
    const kinds = module
      ? canSeeModule(user, module)
        ? kindsOf(module)
        : []
      : ['export', 'loi', 'clash', 'families'].filter((m) => canSeeModule(user, m)).flatMap(kindsOf);
    const scheduleId = query.get('scheduleId');
    const ofSchedule = scheduleId ? new Set(db.runs.filter((r) => r.scheduleId === scheduleId).map((r) => r.id)) : null;
    const status = query.get('status');
    const agentId = query.get('agentId');
    const search = query.get('search')?.trim().toLowerCase();
    const jobs = db.jobs.filter(
      (j) =>
        kinds.includes(j.moduleKind) &&
        inPeriod(j.createdAt, query) &&
        (!ofSchedule || ofSchedule.has(j.runId)) &&
        (!status || j.status === status) &&
        (!agentId || j.agentId === agentId) &&
        (!search || j.modelName.toLowerCase().includes(search)),
    );
    const list = sorted(jobs, query, (j) => j.modelName, (j) => statusOrder.indexOf(j.status), (a, b) => a.modelName.localeCompare(b.modelName, 'ru'));
    const { skip, take } = page(query);
    return json({ items: list.slice(skip, skip + take).map((j) => jobRow(db, j)), total: list.length });
  });
  router.on('GET', '/api/jobs/:id/log', ({ user, params }) => {
    const job = db.jobs.find((j) => j.id === params.id);
    if (job && !canSeeModule(user, moduleOfKind(job.moduleKind))) return error(403, 'Недостаточно прав');
    return json(job ? jobLog(db, job) : []);
  });
  router.on('GET', '/api/jobs/:id/log.txt', ({ user, params }) => {
    const job = db.jobs.find((j) => j.id === params.id);
    if (!job) return error(404, 'Не найдено');
    if (!canSeeModule(user, moduleOfKind(job.moduleKind))) return error(403, 'Недостаточно прав');
    const local = (at: string) => new Date(Date.parse(at) + 3 * 3_600_000).toISOString().slice(11, 19);
    let body = jobLog(db, job)
      .map((l) => `[${local(l.at)}] ${l.stage}: ${l.text}\r\n`)
      .join('');
    if (job.note !== null) body += `Итог: ${job.status}, ${job.note}\r\n`;
    return text('\uFEFF' + body, 'text/plain', `${job.modelName.replace(/\.rvt$/i, '')}_${job.id.slice(0, 8)}.log`);
  });

  // Команды: отмена и повтор.
  router.on(
    'POST',
    '/api/runs/:id/cancel',
    ({ user, params }) => {
      const run = db.runs.find((r) => r.id === params.id);
      if (!run) return error(404, 'Не найдено');
      if (run.state === 'Completed' || run.state === 'Cancelled') return error(409, 'Запуск уже закончился');
      run.cancelRequested = true;
      for (const j of db.jobs.filter((x) => x.runId === run.id)) cancelJob(db, j);
      journal(db, user, 'RunChanged', `Отменён запуск «${run.name}»`);
      db.emit('runs', run.id);
      return noContent();
    },
    { role: 'Operator' },
  );
  router.on(
    'POST',
    '/api/jobs/:id/cancel',
    ({ user, params }) => {
      const job = db.jobs.find((j) => j.id === params.id);
      if (!job) return error(404, 'Не найдено');
      if (isFinal(job.status)) return error(409, 'Модель уже обработана');
      cancelJob(db, job);
      journal(db, user, 'JobChanged', `Отменена модель ${job.modelName}`);
      db.emit('jobs', job.id);
      return noContent();
    },
    { role: 'Operator' },
  );
  router.on(
    'POST',
    '/api/runs/:id/retry-failed',
    ({ user, params }) => {
      const run = db.runs.find((r) => r.id === params.id);
      if (!run) return error(404, 'Не найдено');
      const failed = db.jobs.filter((j) => j.runId === run.id && j.status === 'Failed' && j.revitYear !== null);
      if (failed.length === 0) return error(409, 'В запуске нет упавших моделей, которые можно повторить');
      const retry = retryJobs(db, user, run, `${run.name} — повтор упавших`, failed);
      journal(db, user, 'RunChanged', `Повтор упавших: ${run.name} (${failed.length})`);
      return json({ runId: retry.id });
    },
    { role: 'Operator' },
  );
  router.on(
    'POST',
    '/api/jobs/:id/retry',
    ({ user, params }) => {
      const job = db.jobs.find((j) => j.id === params.id);
      if (!job) return error(404, 'Не найдено');
      if (!isFinal(job.status)) return error(409, 'Модель ещё в работе');
      if (job.revitYear === null) return error(409, 'Версия Revit модели неизвестна — повторять нечего');
      const run = db.runs.find((r) => r.id === job.runId)!;
      const retry = retryJobs(db, user, run, `${run.name} — повтор ${job.modelName}`, [job]);
      journal(db, user, 'RunChanged', `Повтор модели ${job.modelName}`);
      return json({ runId: retry.id });
    },
    { role: 'Operator' },
  );

  // Быстрый поиск: расписания (CoreSearchSource).
  db.search.push((q, user) => {
    if (user.role === 'Designer') return [];
    const s = q.toLowerCase();
    return db.schedules
      .filter((x) => visible(user, x) && x.name.toLowerCase().includes(s))
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
      .map((x) => {
        const module = moduleOfKind(x.moduleKind) ?? '';
        const history = module === 'clash' ? '/clash/setup/history' : `/${module}/history`;
        return { kind: 'schedule', title: x.name, subtitle: `Расписание · ${moduleTitles[module] ?? module}`, link: `${history.slice(0, -'history'.length)}schedules/${x.id}` };
      });
  });
}
