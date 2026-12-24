import type { ExportJobResult, ExportSettings, Preset } from '../../api/types';
import type { Rng } from '../db/rng';
import { DAY_MS, iso, nextRun, occurrences } from '../db/time';
import type { DemoAgent, DemoDb, DemoJob, DemoModel, DemoRun, DemoSchedule } from '../db/types';
import { objects } from './org';

// Ферма и выгрузка: модели, источники, агенты, пресеты, расписания и месяц запусков.

/** Части объектов (корпуса, секции) и разделы, которые в них ведутся. */
const layout: Record<string, { year: number; parts: string[]; disciplines: string[] }> = {
  ЖКС: {
    year: 2023,
    parts: ['К1_С1', 'К1_С2', 'К1_С3', 'К1_С4', 'К2', 'К3_С1', 'К3_С2', 'К3_С3', 'К4_С1', 'К4_С2', 'К4_С3', 'К5_С1', 'К5_С2', 'ПРК'],
    disciplines: ['АР', 'КР', 'ОВ', 'ВК', 'ЭО', 'ЭМ', 'СС', 'АПС', 'ТМ', 'ИТП'],
  },
  ШК12: { year: 2022, parts: ['БЛ1', 'БЛ2', 'БЛ3'], disciplines: ['АР', 'КР', 'ОВ', 'ВК', 'ЭО', 'ЭМ', 'СС', 'АПС', 'ТХ'] },
  БЦС: { year: 2024, parts: ['К1_С1', 'К1_С2', 'К1_С3', 'К2', 'СТЛ'], disciplines: ['АР', 'КР', 'ОВ', 'ВК', 'ЭО', 'ЭМ', 'СС', 'АПС', 'ТМ', 'ИТП', 'АУПТ'] },
  ПОЗ: { year: 2024, parts: ['К1', 'К2'], disciplines: ['АР', 'КР', 'ОВ', 'ВК', 'ЭО', 'ЭМ', 'СС', 'АПС', 'ТХ', 'ТМ', 'ГСН', 'ИТП'] },
  ЛЦВ: { year: 2022, parts: ['К1', 'К2', 'К3', 'СКЛ', 'АБК'], disciplines: ['АР', 'КР', 'ОВ', 'ВК', 'ЭО', 'ЭМ', 'СС', 'АПС', 'АУПТ'] },
};

export const scenarioModelName = 'СПИ_ЖКС_К2_ОВ.rvt';
export const scenarioNote = 'Пропущено 1 из 1: модель повреждена';

/** Причины падений и предупреждений — как пишут агент и аддин. */
const failures = [
  'Нет доступа к файлу: модель занята другим пользователем',
  'Revit не ответил за 40 мин — процесс остановлен',
  'Модель открылась с ошибкой: отсутствует центральная модель',
  'Нехватка памяти: Revit завершился аварийно',
];
const warnings = ['NWC: вид «Navisworks» не найден, выгружен 3D-вид по умолчанию', 'Аудит нашёл и исправил 3 ошибки', 'Отсутствуют связи: 2 файла не найдены'];

export function defaultExportSettings(): ExportSettings {
  return {
    skipLinks: true,
    audit: false,
    worksetKeyword: 'Связи',
    deleteRevitLinks: true,
    deleteCad: true,
    deletePointClouds: true,
    purge: false,
    compact: true,
    nwcViewName: 'Navisworks',
    nwcSharedCoordinates: true,
    nwcConvertElementProperties: true,
    nwcParameters: 'All',
    nwcDivideIntoLevels: true,
    nwcExportLinks: false,
    nwcConvertLinkedCad: false,
    nwcExportParts: false,
    nwcRoomGeometry: true,
    nwcRoomAsAttribute: true,
    nwcConvertLights: false,
    nwcExportElementIds: true,
    nwcExportUrls: false,
    nwcFindMissingMaterials: true,
    nwcFacetingFactor: 1,
  };
}


export function seedExport(db: DemoDb, rng: Rng): void {
  const now = db.now().getTime();
  const admin = db.demoUsers.Admin;
  const coordinator = db.demoUsers.Operator;

  // Источники: по Revit Server на версию.
  const years = [2022, 2023, 2024];
  db.sources = years.map((year) => ({ id: rng.uuid(), name: `Revit Server ${year}`, kind: 'RevitServer' as const, host: year === 2024 ? 'rs-02' : 'rs-01', revitYear: year, rootPath: '' }));
  const sourceOf = (year: number) => db.sources.find((s) => s.revitYear === year)!;

  // Модели.
  for (const o of objects) {
    const l = layout[o.code];
    for (const part of l.parts)
      for (const discipline of l.disciplines) {
        if (part === 'ПРК' && !['АР', 'КР', 'ОВ', 'ВК', 'ЭО', 'АУПТ'].includes(discipline)) continue;
        if (part === 'СТЛ' && ['ИТП', 'АУПТ'].includes(discipline)) continue;
        const name = `СПИ_${o.code}_${part}_${discipline}.rvt`;
        const source = sourceOf(l.year);
        db.models.push({
          id: rng.uuid(),
          name,
          path: `RSN://${source.host}/${o.name}/${name}`,
          sourceId: source.id,
          folder: o.name,
          objectCode: o.code,
          discipline,
          part,
          revitYear: l.year,
          sizeMb: Math.round(discipline === 'АР' || discipline === 'КР' ? rng.int(180, 620) : rng.int(40, 260)),
          fragility: rng.chance(0.06) ? 0.2 : 0.012,
          scenario: name === scenarioModelName ? 'recovers' : undefined,
        });
      }
  }

  // Агенты.
  const agent = (machineName: string, ip: string, version: string, ram: number, revits: number[], limits: number[], draining = false): DemoAgent => ({
    id: rng.uuid(),
    machineName,
    ip,
    agentVersion: version,
    totalRamMb: ram,
    state: draining ? 'Draining' : 'Online',
    isDraining: draining,
    lastSeenAt: iso(now - 3_000),
    cpuPercent: rng.int(8, 30),
    ramUsedMb: Math.round(ram * 0.3),
    revits: revits.map((year) => ({ year, hasNwcExporter: true })),
    limits: revits.map((year, i) => ({ year, maxInstances: limits[i] })),
    instances: [],
  });
  db.agents = [
    agent('WS-01', '10.20.0.31', '3.5.1', 65_536, [2022, 2023], [2, 1]),
    agent('WS-02', '10.20.0.32', '3.5.1', 65_536, [2023, 2024], [1, 2]),
    agent('WS-03', '10.20.0.33', '3.5.1', 32_768, [2024], [2]),
    agent('WS-04', '10.20.0.34', '3.5.0', 49_152, [2022, 2024], [1, 1], true),
  ];

  // Пресеты.
  const base = defaultExportSettings();
  db.presets = [
    { id: rng.uuid(), name: 'Стандарт NWC', isDefault: true, settings: base },
    { id: rng.uuid(), name: 'RVT для заказчика', isDefault: false, settings: { ...base, purge: true, audit: true, deleteRevitLinks: true, deleteCad: true } },
    { id: rng.uuid(), name: 'NWC без деления на уровни', isDefault: false, settings: { ...base, nwcDivideIntoLevels: false } },
  ] satisfies Preset[];

  // Расписания: по объекту — ночная выгрузка (Пн–Пт), выгрузка на коллизии (Вт/Чт/Сб), проверка LOI (Вс).
  const created = iso(now - 120 * DAY_MS);
  objects.forEach((o, i) => {
    const source = sourceOf(layout[o.code].year);
    const make = (name: string, moduleKind: string, mask: number, time: string, settings: DemoSchedule['moduleSettings'], folder: string): DemoSchedule => {
      const s: DemoSchedule = {
        id: rng.uuid(),
        name,
        moduleKind,
        sourceId: source.id,
        outputFolderTemplate: folder,
        selection: { models: [], folders: [{ folderPath: o.name, rvt: moduleKind === 'export' && o.code === 'ЖКС', nwc: true }] },
        moduleSettings: settings,
        recurrenceKind: 'Weekly',
        daysOfWeekMask: mask,
        timeOfDay: time,
        intervalHours: null,
        onceAt: null,
        priority: o.code === 'ЖКС' ? 1 : 0,
        modelTimeoutMinutes: 40,
        maxRetries: 1,
        isEnabled: true,
        nextRunAt: null,
        createdBy: admin,
        createdAt: created,
        updatedBy: coordinator,
        updatedAt: iso(now - rng.int(5, 60) * DAY_MS),
        followers: [admin, coordinator],
        changes: [
          { at: created, userId: admin, summary: 'создано' },
          { at: iso(now - rng.int(5, 60) * DAY_MS), userId: coordinator, summary: 'время запуска изменено' },
        ],
      };
      s.nextRunAt = nextRun(s, new Date(now))?.toISOString() ?? null;
      return s;
    };
    const minute = String(i * 15).padStart(2, '0');
    db.schedules.push(
      make(`Ночная выгрузка — ${o.name}`, 'export', 0b0011111, `01:${minute}:00`, { presetId: db.presets[0].id, overrides: {} }, `\\\\fs-01\\Выгрузки\\${o.name}\\{дата}`),
      make(`Выгрузка на коллизии — ${o.name}`, 'clash-extract', 0b0101010, `22:${minute}:00`, { viewName: 'Navisworks', worksetKeyword: 'Связи', parts: [] }, ''),
      make(
        `Проверка LOI — ${o.name}`,
        'loi',
        0b1000000,
        `03:${minute}:00`,
        { profileId: null, modelProfiles: [], disciplines: [], fallbackProfileId: null, viewName: null, worksetKeyword: null, skipLinks: true, problemsOnly: false, historyFile: '', analytics: true },
        `\\\\fs-01\\LOI\\${o.name}\\{дата}`,
      ),
    );
  });

  // Месяц запусков по расписаниям. Последний запуск «Выгрузки на коллизии — ЖК Северный» идёт прямо сейчас.
  const from = new Date(now - 30 * DAY_MS);
  const live = db.schedules.find((s) => s.moduleKind === 'clash-extract' && s.name.endsWith('ЖК Северный'))!;
  for (const schedule of db.schedules) {
    const times = occurrences(schedule, from, new Date(now - 7 * 3_600_000)).map((d) => d.getTime());
    if (schedule === live) times.push(now - 5 * 3_600_000);
    for (const at of times) addRun(db, rng, schedule, at, schedule === live && at === now - 5 * 3_600_000);
  }
  db.runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  seedJournal(db, rng);
  db.knownModels = () => db.models.map((m) => ({ name: m.name.replace(/\.rvt$/i, ''), path: m.path }));
  db.resultFor.export = (_db, job) => job.result;
}

export function modelsOf(db: DemoDb, schedule: DemoSchedule): DemoModel[] {
  const picked = new Map<string, DemoModel>();
  for (const f of schedule.selection.folders)
    for (const m of db.models) if (m.sourceId === schedule.sourceId && (m.folder === f.folderPath || m.folder.startsWith(f.folderPath + '/'))) picked.set(m.id, m);
  for (const sel of schedule.selection.models) {
    const m = db.models.find((x) => x.path === sel.modelPath);
    if (m) picked.set(m.id, m);
  }
  return [...picked.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

export const moduleOfKind = (kind: string): string | null =>
  kind === 'export' ? 'export' : kind === 'loi' || kind === 'loi-catalog' ? 'loi' : kind === 'clash-extract' ? 'clash' : kind.startsWith('families') ? 'families' : null;

/** Сколько секунд обычно идёт задание по модели. */
export function plannedSeconds(rng: Rng, kind: string, model: DemoModel): number {
  const base = kind === 'loi' ? 90 : kind === 'clash-extract' ? 150 : 120;
  return Math.round(base + model.sizeMb * (kind === 'export' ? 1.6 : 1.1) * (0.7 + rng.next() * 0.6));
}

/** Исход задания по модели: капризные модели падают чаще. */
export function plannedOutcome(rng: Rng, kind: string, model: DemoModel): { outcome: DemoJob['outcome']; note: string | null } {
  if (rng.chance(model.fragility * (kind === 'loi' ? 0.5 : 1))) return { outcome: 'Failed', note: rng.pick(failures) };
  if (kind === 'export' && rng.chance(0.05)) return { outcome: 'Warning', note: rng.pick(warnings) };
  return { outcome: 'Succeeded', note: null };
}

export function exportResult(job: DemoJob, model: DemoModel, at: number, folder: string): ExportJobResult {
  const date = new Date(at + 3 * 3_600_000).toISOString().slice(0, 10);
  const dir = folder.replace('{дата}', date).replace('{время}', '0100').replace('{расписание}', model.folder);
  const ok = job.outcome !== 'Failed';
  const base = model.name.replace(/\.rvt$/i, '');
  return {
    rvt: !job.requiresRvt ? 'NotRequested' : ok ? 'Done' : 'Failed',
    nwc: !job.requiresNwc ? 'NotRequested' : ok ? 'Done' : 'Skipped',
    rvtSizeBytes: job.requiresRvt && ok ? Math.round(model.sizeMb * 0.8 * 1_048_576) : null,
    nwcSizeBytes: job.requiresNwc && ok ? Math.round(model.sizeMb * 0.35 * 1_048_576) : null,
    rvtPath: job.requiresRvt && ok ? `${dir}\\${base}.rvt` : null,
    nwcPath: job.requiresNwc && ok ? `${dir}\\${base}.nwc` : null,
  };
}

/** Агент, который мог взять модель этой версии (для истории): кроме отключённых. */
function agentFor(db: DemoDb, rng: Rng, year: number) {
  const able = db.agents.filter((a) => a.limits.some((l) => l.year === year && l.maxInstances > 0));
  return rng.pick(able);
}

function addRun(db: DemoDb, rng: Rng, schedule: DemoSchedule, at: number, live: boolean): void {
  const models = modelsOf(db, schedule);
  const module = moduleOfKind(schedule.moduleKind);
  const run: DemoRun = {
    id: rng.uuid(),
    scheduleId: schedule.id,
    module,
    name: schedule.name,
    createdAt: iso(at),
    startedAt: iso(at + 20_000),
    finishedAt: null,
    state: 'Completed',
    triggeredByUserId: null,
    warning: null,
    cancelRequested: false,
  };
  db.runs.push(run);
  const folder = schedule.selection.folders[0];
  // Задания идут параллельно по 4 слотам: начало каждого — конец предыдущего в его слоте.
  const slots = [at + 20_000, at + 25_000, at + 31_000, at + 40_000];
  let last = at;
  const liveDone = Math.floor(models.length * 0.7);
  models.forEach((model, i) => {
    const seconds = plannedSeconds(rng, schedule.moduleKind, model);
    const { outcome, note } = plannedOutcome(rng, schedule.moduleKind, model);
    const slot = i % slots.length;
    const start = slots[slot];
    slots[slot] = start + seconds * 1000 + rng.int(5_000, 30_000);
    const a = agentFor(db, rng, model.revitYear);
    const job: DemoJob = {
      id: rng.uuid(),
      runId: run.id,
      moduleKind: schedule.moduleKind,
      modelId: model.id,
      modelName: model.name,
      modelPath: model.path,
      status: outcome,
      revitYear: model.revitYear,
      requiresNwc: schedule.moduleKind === 'export' ? folder.nwc : false,
      requiresRvt: schedule.moduleKind === 'export' ? folder.rvt : false,
      agentId: a.id,
      slot: rng.int(1, 2),
      attempt: outcome === 'Failed' && schedule.maxRetries > 0 ? 2 : 1,
      maxAttempts: schedule.maxRetries + 1,
      priority: schedule.priority,
      createdAt: run.createdAt,
      startedAt: iso(start),
      finishedAt: iso(start + seconds * 1000),
      note,
      result: null,
      cancelRequested: false,
      plannedSeconds: seconds,
      outcome,
      outcomeNote: note,
      progress: 1,
    };
    if (live) {
      if (model.scenario === 'recovers') {
        job.status = 'Failed';
        job.outcome = 'Failed';
        job.note = job.outcomeNote = scenarioNote;
        job.attempt = job.maxAttempts;
      } else if (i >= liveDone) {
        // Хвост ночи: две модели в работе, остальные ждут.
        const running = i < liveDone + 2;
        const bump = plannedOutcome(rng, schedule.moduleKind, model);
        Object.assign(job, {
          status: running ? 'Running' : 'Queued',
          outcome: bump.outcome,
          outcomeNote: bump.note,
          note: null,
          agentId: running ? db.agents[i - liveDone].id : null,
          slot: running ? 1 : null,
          attempt: running ? 1 : 0,
          startedAt: running ? iso(db.now().getTime() - rng.int(30, 110) * 1000) : null,
          finishedAt: null,
          progress: running ? rng.next() * 0.6 : 0,
          // Хвост ночи в демо дорабатывается за минуты, а не часы.
          plannedSeconds: Math.round(Math.min(seconds, 140) / 2.5),
        });
        if (job.outcome === 'Failed' && model.scenario) job.outcome = 'Succeeded';
      }
    }
    if (job.status !== 'Running' && job.status !== 'Queued' && schedule.moduleKind === 'export')
      job.result = exportResult(job, model, at, schedule.outputFolderTemplate);
    if (job.finishedAt) last = Math.max(last, Date.parse(job.finishedAt));
    db.jobs.push(job);
  });
  // Изредка кто-то отменяет модель руками.
  if (!live && rng.chance(0.08)) {
    const j = db.jobs[db.jobs.length - 1 - rng.int(0, Math.min(5, models.length - 1))];
    j.status = 'Cancelled';
    j.note = 'отменено пользователем';
    j.result = null;
  }
  if (live) {
    run.state = 'Running';
    for (const [i, a] of db.agents.slice(0, 2).entries()) {
      const job = db.jobs.find((j) => j.runId === run.id && j.status === 'Running' && j.agentId === a.id);
      if (job) a.instances = [{ slot: 1, year: job.revitYear!, pid: 4100 + i * 37, state: 'Busy', jobId: job.id, stage: 'Выгрузка геометрии', stageSince: job.startedAt, modelName: job.modelName }];
    }
  } else run.finishedAt = iso(last + 5_000);
}

/** Журнал действий за месяц: что делали люди и агенты (как события IDomainEvents). */
function seedJournal(db: DemoDb, rng: Rng): void {
  const now = db.now().getTime();
  const staff = db.users.filter((u) => u.role === 'Admin' || u.role === 'Operator');
  const entries: { at: number; actor: { kind: 'User' | 'Agent' | 'System'; name: string }; kind: string; text: string }[] = [];
  for (let d = 30; d >= 0; d--) {
    for (const a of db.agents)
      if (rng.chance(0.15)) {
        const at = now - d * DAY_MS - rng.int(1, 20) * 3_600_000;
        entries.push({ at, actor: { kind: 'Agent', name: a.machineName }, kind: 'AgentWentOffline', text: `Агент ${a.machineName} не на связи` });
        entries.push({ at: at + rng.int(2, 15) * 60_000, actor: { kind: 'Agent', name: a.machineName }, kind: 'AgentWentOnline', text: `Агент ${a.machineName} снова на связи` });
      }
    if (rng.chance(0.5)) {
      const u = rng.pick(staff);
      const s = rng.pick(db.schedules);
      entries.push({ at: now - d * DAY_MS - rng.int(9, 18) * 3_600_000, actor: { kind: 'User', name: u.displayName }, kind: 'ScheduleChanged', text: `Расписание «${s.name}»: ${rng.pick(['время запуска изменено', 'выбор моделей изменён', 'настройки изменены', 'приоритет 0 → 1'])}` });
    }
    if (rng.chance(0.35)) {
      const u = rng.pick(staff);
      const failed = db.jobs.filter((j) => j.status === 'Failed');
      const j = rng.pick(failed);
      entries.push({ at: now - d * DAY_MS - rng.int(9, 18) * 3_600_000, actor: { kind: 'User', name: u.displayName }, kind: 'RunChanged', text: `Повтор модели ${j.modelName}` });
    }
  }
  entries.push({ at: now - 2 * DAY_MS, actor: { kind: 'User', name: 'Ирина Соколова' }, kind: 'AgentChanged', text: 'Агент WS-04: дорабатывает и не берёт новое' });
  entries.sort((a, b) => a.at - b.at);
  for (const e of entries) db.events.push({ id: db.events.length + 1, at: iso(e.at), actorKind: e.actor.kind, actorName: e.actor.name, kind: e.kind, text: e.text });
  db.seq.event = db.events.length;
}
