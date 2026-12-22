import type { ApprovedRunSummary, CollisionAssignee, CollisionStatus, FeedEntry } from '../../api/types';
import type { ClashConfig, SelectionSet, SetGroup } from '../../lib/clashConfig';
import type { Rng } from '../db/rng';
import { DAY_MS, iso } from '../db/time';
import type { DemoDb, DemoModel } from '../db/types';
import { scenarioModelName } from './export';
import { objects } from './org';

// Коллизии: проверки (части) по объектам — группы разделов, наборы, матрица; утверждённые версии и прогоны; ~4000 коллизий.

export type Vec3 = [number, number, number];

export interface DemoElement {
  modelId: string;
  uniqueId: string;
  elementId: number;
  discipline: string;
  category: string;
  family: string | null;
  type: string | null;
  level: string | null;
  workset: string;
  /** Габарит, мм, в общей системе координат. */
  min: Vec3;
  max: Vec3;
  setIds: string[];
}

export interface DemoCollision {
  id: string;
  number: number;
  partId: string;
  status: CollisionStatus;
  assignee: CollisionAssignee;
  foundNow: boolean;
  depthMm: number;
  point: Vec3;
  a: DemoElement;
  b: DemoElement;
  checks: string[];
  firstVersion: number;
  lastFoundVersion: number;
  firstRunId: string;
  lastFoundRunId: string;
  createdAt: string;
  updatedAt: string;
  takenBy: string | null;
  takenAt: string | null;
  seenBy: string[];
  feed: (FeedEntry & { userId?: string | null })[];
  /** Сценарий ТЗ: после повтора выгрузки модели пересечение остаётся или элемент исчез. */
  scenario?: 'stays' | 'gone';
}

export interface DemoApprovedRun {
  id: string;
  partId: string;
  version: number;
  createdAt: string;
  finishedAt: string | null;
  state: 'Queued' | 'Running' | 'Succeeded' | 'Failed' | 'Cancelled';
  summary: ApprovedRunSummary | null;
  elements: number;
  triangles: number;
  candidatePairs: number;
  /** Модели, слепки которых взяты в прогон (для «Не проверена»). */
  uncheckedModels: string[];
  ticks?: number;
  trigger?: 'schedule' | 'manual';
  startedBy?: string | null;
}

export interface DemoPart {
  id: string;
  name: string;
  object: string;
  part: string | null;
  modelIds: string[];
  disciplineOverrides: Record<string, string>;
  config: ClashConfig;
  version: number;
  versions: { version: number; approvedAt: string; userId: string; comment: string | null; runId: string | null; config: ClashConfig }[];
  draft: { config: ClashConfig; version: number; updatedAt: string; updatedBy: string };
  updatedAt: string;
  templateGroups: string[];
}

export interface DemoClash {
  parts: DemoPart[];
  runs: DemoApprovedRun[];
  collisions: DemoCollision[];
  templates: { id: string; name: string; config: ClashConfig; updatedAt: string }[];
  /** Когда пользователь в последний раз открывал «Мои» (MySummary.previousSeenAt). */
  mySeenAt: Map<string, string>;
  settings: { keepSnapshots: number; staleDays: number; overview: { stuckDays: number } };
  draftRuns: import('../handlers/clash/runs').DemoDraftRun[];
  presence: Map<string, import('../../api/types').PresenceView[]>;
}

/** Идентификатор в форме N, как у сервера (Guid.ToString("N")). */
export const n = (id: string) => id.replace(/-/g, '');

export function checkKey(a: string, b: string): string {
  const [x, y] = [n(a), n(b)];
  return x <= y ? `${x}|${y}` : `${y}|${x}`;
}

/** Что встречается в модели раздела: категория, семейство, типы, вытянутость габарита. */
const catalog: Record<string, { category: string; family: string; types: string[]; size: Vec3 }[]> = {
  КР: [
    { category: 'Каркас несущий', family: 'Балка прямоугольная', types: ['Б-1 300×600', 'Б-2 400×700', 'Б-3 300×500'], size: [6000, 300, 600] },
    { category: 'Несущие колонны', family: 'Колонна прямоугольная', types: ['К-1 400×400', 'К-2 500×500'], size: [400, 400, 3300] },
    { category: 'Перекрытия', family: 'Плита перекрытия', types: ['ПМ-1 220 мм'], size: [6000, 6000, 220] },
    { category: 'Стены', family: 'Стена монолитная', types: ['СТм 200', 'СТм 250'], size: [6000, 200, 3300] },
  ],
  АР: [
    { category: 'Стены', family: 'Стена кладка', types: ['Кладка 250', 'Перегородка ГКЛ 100'], size: [5000, 250, 3000] },
    { category: 'Перекрытия', family: 'Пол', types: ['Пол 80 мм'], size: [5000, 5000, 80] },
    { category: 'Двери', family: 'Дверь однопольная', types: ['ДО 900×2100'], size: [900, 200, 2100] },
    { category: 'Потолки', family: 'Подвесной потолок', types: ['Армстронг 600×600'], size: [5000, 5000, 40] },
  ],
  ОВ: [
    { category: 'Воздуховоды', family: 'Прямоугольный воздуховод', types: ['500×300', '400×250', '800×400'], size: [300, 6000, 400] },
    { category: 'Соединительные детали воздуховодов', family: 'Отвод прямоугольный', types: ['500×300 90°'], size: [600, 600, 400] },
    { category: 'Оборудование', family: 'Приточная установка', types: ['ПУ-1'], size: [2500, 1200, 1500] },
  ],
  ВК: [
    { category: 'Трубы', family: 'Трубы стальные', types: ['Ду100', 'Ду50', 'Ду150'], size: [150, 6000, 150] },
    { category: 'Соединительные детали трубопроводов', family: 'Отвод', types: ['Ду100 90°'], size: [250, 250, 250] },
    { category: 'Сантехнические приборы', family: 'Унитаз', types: ['Унитаз подвесной'], size: [400, 600, 400] },
  ],
  ЭО: [
    { category: 'Кабельные лотки', family: 'Лоток перфорированный', types: ['200×50', '300×100'], size: [300, 6000, 100] },
    { category: 'Осветительные приборы', family: 'Светильник', types: ['Светильник LED 600×600'], size: [600, 600, 80] },
  ],
};

const setDefs: Record<string, { name: string; categories: string[] }[]> = {
  КР: [
    { name: 'Балки и колонны', categories: ['Каркас несущий', 'Несущие колонны'] },
    { name: 'Перекрытия и стены', categories: ['Перекрытия', 'Стены'] },
  ],
  АР: [{ name: 'Стены и перегородки', categories: ['Стены', 'Двери'] }, { name: 'Полы и потолки', categories: ['Перекрытия', 'Потолки'] }],
  ОВ: [{ name: 'Воздуховоды', categories: ['Воздуховоды', 'Соединительные детали воздуховодов'] }, { name: 'Оборудование ОВ', categories: ['Оборудование'] }],
  ВК: [{ name: 'Трубопроводы ВК', categories: ['Трубы', 'Соединительные детали трубопроводов'] }, { name: 'Сантехника', categories: ['Сантехнические приборы'] }],
  ЭО: [{ name: 'Лотки', categories: ['Кабельные лотки'] }, { name: 'Светильники', categories: ['Осветительные приборы'] }],
};

/** Проверки матрицы: пары групп и их доля в коллизиях. */
const pairs: [string, string, number, number][] = [
  ['КР', 'ОВ', 0.34, 0],
  ['АР', 'ОВ', 0.2, 0],
  ['КР', 'ВК', 0.18, 0],
  ['ОВ', 'ВК', 0.18, 50],
  ['ЭО', 'ОВ', 0.1, 0],
];

/** Части: какие корпуса объекта входят в проверку. */
const partPlan: { object: string; name: string; partFilter: (p: string) => boolean; collisions: number }[] = [
  { object: 'ЖКС', name: 'ЖК Северный — корпуса 1–3', partFilter: (p) => /^К[123]/.test(p), collisions: 1100 },
  { object: 'ЖКС', name: 'ЖК Северный — корпуса 4–5 и паркинг', partFilter: (p) => /^(К[45]|ПРК)/.test(p), collisions: 700 },
  { object: 'ШК12', name: 'Школа №12', partFilter: () => true, collisions: 420 },
  { object: 'БЦС', name: 'БЦ Сфера', partFilter: () => true, collisions: 650 },
  { object: 'ПОЗ', name: 'Поликлиника на Озёрной', partFilter: () => true, collisions: 380 },
  { object: 'ЛЦВ', name: 'Логистический центр Восток', partFilter: () => true, collisions: 560 },
];

const statusWeights: [CollisionStatus, number][] = [
  ['New', 11],
  ['Active', 44],
  ['Returned', 5],
  ['Fake', 8],
  ['FixedPending', 6],
  ['Fixed', 19],
  ['GoneByRules', 3],
  ['Unchecked', 4],
];

export function buildConfig(rng: Rng, disciplines: string[]): ClashConfig {
  const groups: SetGroup[] = disciplines.map((d) => ({ id: rng.uuid(), name: d, source: { disciplines: [d], modelKeys: [] } }));
  const sets: SelectionSet[] = groups.flatMap((g) =>
    (setDefs[g.name] ?? []).map((s) => ({
      id: rng.uuid(),
      groupId: g.id,
      name: s.name,
      anyOf: [{ all: [{ property: { kind: 'category' as const }, operator: 'oneOf' as const, value: null, values: s.categories }] }],
    })),
  );
  const byName = (name: string) => groups.find((g) => g.name === name);
  const matrix = pairs
    .filter(([a, b]) => byName(a) && byName(b))
    .map(([a, b, , tol]) => ({ groupA: byName(a)!.id, groupB: byName(b)!.id, enabled: true, toleranceMm: tol }));
  return { groups, sets, matrix, exclusions: [], groupExclusions: [], modelBundles: [], ignoreConnectedMep: true };
}

const levelName = (floor: number) => (floor < 0 ? `${floor} этаж` : `Этаж ${String(floor).padStart(2, '0')}`);

/** Элемент с габаритом вокруг точки: вытянут по своей оси, как балка, воздуховод или труба. */
function element(rng: Rng, model: DemoModel, discipline: string, point: Vec3, depth: number, side: 'A' | 'B', setIds: string[], floor: number): DemoElement {
  const kinds = catalog[discipline] ?? catalog.КР;
  const kind = rng.weighted(kinds.map((k, i) => [k, i === 0 ? 5 : 1] as const));
  const [sx, sy, sz] = kind.size;
  // Сторона B смещается на глубину пересечения: габариты перекрываются ровно на depth.
  const shift = side === 'A' ? -depth / 2 : depth / 2;
  const min: Vec3 = [point[0] - sx / 2 + shift, point[1] - sy / 2, point[2] - sz / 2];
  const max: Vec3 = [point[0] + sx / 2 + shift, point[1] + sy / 2, point[2] + sz / 2];
  return {
    modelId: model.id,
    uniqueId: `${rng.uuid()}-${rng.int(100000, 999999).toString(16).padStart(8, '0')}`,
    elementId: rng.int(200000, 3999999),
    discipline,
    category: kind.category,
    family: kind.family,
    type: rng.pick(kind.types),
    level: levelName(floor),
    workset: discipline === 'КР' ? 'Каркас' : discipline === 'АР' ? 'Архитектура' : `Сети ${discipline}`,
    min,
    max,
    setIds: setIds.length ? [setIds[0]] : [],
  };
}

export function seedClash(db: DemoDb, rng: Rng): void {
  const now = db.now().getTime();
  const clash: DemoClash = {
    parts: [],
    runs: [],
    collisions: [],
    templates: [],
    mySeenAt: new Map(),
    settings: { keepSnapshots: 3, staleDays: 14, overview: { stuckDays: 14 } },
    draftRuns: [],
    presence: new Map(),
  };
  db.clash = clash;
  const staff = db.users.filter((u) => u.role === 'Operator' || u.role === 'Admin');
  const designersOf = (d: string) => db.users.filter((u) => u.role === 'Designer' && (u.disciplines ?? []).includes(d));
  const orlov = db.demoUsers.Designer;

  // Шаблон проверки — его применяют к новым объектам.
  clash.templates.push({ id: rng.uuid(), name: 'Жилой дом: КР, АР, ОВ, ВК, ЭО', config: buildConfig(rng, ['АР', 'КР', 'ОВ', 'ВК', 'ЭО']), updatedAt: iso(now - 40 * DAY_MS) });

  for (const plan of partPlan) {
    const o = objects.find((x) => x.code === plan.object)!;
    const models = db.models.filter((m) => m.objectCode === o.code && plan.partFilter(m.part) && ['АР', 'КР', 'ОВ', 'ВК', 'ЭО'].includes(m.discipline));
    const disciplines = ['АР', 'КР', 'ОВ', 'ВК', 'ЭО'].filter((d) => models.some((m) => m.discipline === d));
    const config = buildConfig(rng, disciplines);
    const created = now - 34 * DAY_MS;
    const part: DemoPart = {
      id: rng.uuid(),
      name: plan.name,
      object: o.name,
      part: null,
      modelIds: models.map((m) => m.id),
      disciplineOverrides: {},
      config,
      version: 3,
      versions: [1, 2, 3].map((v) => ({
        version: v,
        approvedAt: iso(created + (v - 1) * 11 * DAY_MS),
        userId: rng.pick(staff).id,
        comment: v === 1 ? 'Первая версия по шаблону' : v === 2 ? 'Допуск ОВ × ВК 50 мм' : 'Добавлены светильники в ЭО',
        runId: null,
        config,
      })),
      draft: { config: structuredClone(config), version: 7, updatedAt: iso(now - 2 * DAY_MS), updatedBy: db.demoUsers.Operator },
      updatedAt: iso(now - 2 * DAY_MS),
      templateGroups: disciplines,
    };
    clash.parts.push(part);

    // Утверждённые прогоны: 4 в неделю, версии меняются на 1/3 и 2/3 месяца.
    const runs: DemoApprovedRun[] = [];
    for (let d = 30; d >= 0; d -= rng.pick([1, 2, 2])) {
      const at = now - d * DAY_MS - rng.int(2, 6) * 3_600_000;
      const version = at < created + 11 * DAY_MS ? 1 : at < created + 22 * DAY_MS ? 2 : 3;
      runs.push({
        id: rng.uuid(),
        partId: part.id,
        version,
        createdAt: iso(at),
        finishedAt: iso(at + rng.int(90, 400) * 1000),
        state: 'Succeeded',
        summary: null,
        elements: models.length * rng.int(1800, 4200),
        triangles: models.length * rng.int(90_000, 260_000),
        candidatePairs: rng.int(20_000, 120_000),
        uncheckedModels: [],
      });
    }
    for (const v of part.versions) v.runId = runs.find((r) => r.version === v.version)?.id ?? null;
    clash.runs.push(...runs);

    // Коллизии: по проверкам матрицы, точки — по этажам корпусов объекта.
    const groups = new Map(config.groups.map((g) => [g.name, g]));
    let number = 0;
    for (const [da, dbn, share] of pairs) {
      const ga = groups.get(da);
      const gb = groups.get(dbn);
      if (!ga || !gb) continue;
      const modelsA = models.filter((m) => m.discipline === da);
      const modelsB = models.filter((m) => m.discipline === dbn);
      const setsA = config.sets.filter((s) => s.groupId === ga.id).map((s) => s.id);
      const setsB = config.sets.filter((s) => s.groupId === gb.id).map((s) => s.id);
      const count = Math.round(plan.collisions * share * (0.85 + rng.next() * 0.3));
      for (let i = 0; i < count; i++) {
        const mb = rng.pick(modelsB);
        const ma = modelsA.find((m) => m.part === mb.part) ?? rng.pick(modelsA);
        const floor = mb.part === 'ПРК' ? -1 : rng.int(1, plan.object === 'ЖКС' ? 17 : 5);
        const point: Vec3 = [rng.int(0, 60_000), rng.int(0, 24_000), floor * 3300 + rng.int(2400, 3100)];
        const depth = Math.round(Math.max(3, Math.abs(rng.gaussian(60, 70))));
        const status = rng.weighted(statusWeights);
        const runIndex = rng.int(0, Math.max(0, runs.length - 3));
        const firstRun = runs[runIndex];
        const open = status !== 'Fixed' && status !== 'GoneByRules';
        const lastRun = open ? runs[runs.length - 1] : runs[rng.int(runIndex, runs.length - 1)];
        const c: DemoCollision = {
          id: rng.uuid(),
          number: ++number,
          partId: part.id,
          status,
          assignee: rng.weighted([['SideB', 6], ['SideA', 2], ['Both', 2]]),
          foundNow: status !== 'Fixed' && status !== 'GoneByRules' && status !== 'Unchecked' && status !== 'FixedPending',
          depthMm: depth,
          point,
          a: element(rng, ma, da, point, depth, 'A', setsA, floor),
          b: element(rng, mb, dbn, point, depth, 'B', setsB, floor),
          checks: [checkKey(ga.id, gb.id)],
          firstVersion: firstRun.version,
          lastFoundVersion: lastRun.version,
          firstRunId: firstRun.id,
          lastFoundRunId: lastRun.id,
          createdAt: firstRun.finishedAt!,
          updatedAt: lastRun.finishedAt!,
          takenBy: null,
          takenAt: null,
          seenBy: [],
          feed: [{ at: firstRun.finishedAt!, kind: 'Found', userName: null, text: `Найдена прогоном версии ${firstRun.version}`, fromStatus: null, toStatus: 'New', version: firstRun.version, depthMm: depth }],
        };
        decorate(db, rng, c, staff, designersOf(c.assignee === 'SideA' ? da : dbn), runs);
        clash.collisions.push(c);
      }
    }

    // Итоги прогонов — из коллизий (как ApprovedRunSummary сервера).
    for (const r of runs) {
      const mine = clash.collisions.filter((c) => c.partId === part.id);
      const found = mine.filter((c) => Date.parse(c.createdAt) <= Date.parse(r.finishedAt!) && Date.parse(c.updatedAt) >= Date.parse(r.createdAt));
      r.summary = {
        found: found.length,
        new: mine.filter((c) => c.firstRunId === r.id).length,
        active: found.filter((c) => c.status === 'Active').length,
        returned: found.filter((c) => c.status === 'Returned').length,
        fixed: mine.filter((c) => c.status === 'Fixed' && c.lastFoundRunId === r.id).length,
        goneByRules: mine.filter((c) => c.status === 'GoneByRules' && c.lastFoundRunId === r.id).length,
        unchecked: 0,
        fake: found.filter((c) => c.status === 'Fake').length,
        reusedPairs: Math.round(found.length * 0.8),
      };
    }
  }

  // Сценарий ТЗ: прошлой ночью не выгрузилась модель ОВ корпуса 2 — её коллизии «Не проверена».
  const model = db.models.find((m) => m.name === scenarioModelName)!;
  const part = clash.parts.find((p) => p.modelIds.includes(model.id))!;
  const lastRun = clash.runs.filter((r) => r.partId === part.id).at(-1)!;
  lastRun.uncheckedModels = [model.id];
  const candidates = clash.collisions.filter((c) => c.partId === part.id && c.b.modelId === model.id && c.a.discipline === 'КР');
  candidates.slice(0, 3).forEach((c, i) => {
    c.status = 'Unchecked';
    c.foundNow = false;
    c.scenario = i === 0 ? 'stays' : 'gone';
    c.assignee = 'SideB';
    c.feed.push({ at: lastRun.finishedAt!, kind: 'Status', userName: null, text: 'Модель не выгрузилась — коллизия не проверена', fromStatus: 'Active', toStatus: 'Unchecked', version: lastRun.version, depthMm: null });
    if (i === 0) {
      c.assignee = 'SideB';
      c.takenBy = orlov;
      c.takenAt = iso(now - 3 * DAY_MS);
      c.feed.push({ at: c.takenAt, kind: 'Assignee', userName: 'Дмитрий Орлов', text: 'Взял в работу', fromStatus: null, toStatus: null, version: null, depthMm: null, userId: orlov });
    }
  });
  lastRun.summary!.unchecked = clash.collisions.filter((c) => c.partId === part.id && c.status === 'Unchecked').length;
  clash.mySeenAt.set(orlov, iso(now - 2 * DAY_MS));
}

/** История коллизии: кто брал, кто отмечал фиктивной или исправленной, примечания. */
function decorate(db: DemoDb, rng: Rng, c: DemoCollision, staff: { id: string; displayName: string }[], designers: { id: string; displayName: string }[], runs: DemoApprovedRun[]): void {
  const later = (from: string) => iso(Date.parse(from) + rng.int(4, 120) * 3_600_000);
  const who = designers.length ? rng.pick(designers) : rng.pick(staff);
  const add = (at: string, kind: string, userId: string | null, text: string, from: CollisionStatus | null = null, to: CollisionStatus | null = null) =>
    c.feed.push({ at, kind, userName: userId ? (db.users.find((u) => u.id === userId)?.displayName ?? null) : null, text, fromStatus: from, toStatus: to, version: null, depthMm: null, userId });
  if (c.status !== 'New') add(runs.find((r) => r.id !== c.firstRunId && r.createdAt > c.createdAt)?.finishedAt ?? c.createdAt, 'Status', null, 'Найдена снова', 'New', 'Active');
  if (rng.chance(0.35) && c.status !== 'New') {
    c.takenBy = who.id;
    c.takenAt = later(c.createdAt);
    add(c.takenAt, 'Assignee', who.id, 'Взял в работу');
  }
  if (c.status === 'Fake') {
    const s = rng.pick(staff);
    add(later(c.createdAt), 'Status', s.id, rng.pick(['Отверстие в балке предусмотрено КР', 'Гильза заложена, пересечение допустимо', 'Элемент вне зоны проекта']), 'Active', 'Fake');
  }
  if (c.status === 'FixedPending') add(later(c.createdAt), 'Status', who.id, 'Перенёс трассу выше балки', 'Active', 'FixedPending');
  if (c.status === 'Fixed') add(c.updatedAt, 'Status', null, 'Пересечения больше нет', 'Active', 'Fixed');
  if (c.status === 'Returned') add(c.updatedAt, 'Status', null, 'Была исправлена, но пересечение вернулось', 'Fixed', 'Returned');
  if (c.status === 'GoneByRules') add(c.updatedAt, 'Status', null, 'Ушла после изменения правил проверки', 'Active', 'GoneByRules');
  if (c.status === 'Unchecked') add(c.updatedAt, 'Status', null, 'Модель не выгрузилась — коллизия не проверена', 'Active', 'Unchecked');
  if (rng.chance(0.12)) add(later(c.createdAt), 'Note', rng.pick([...staff, who]).id, rng.pick(['Согласовать с КР отверстие', 'Ждём ответа от смежников', 'Проверить на месте при авторском надзоре', 'Трасса уточняется']));
  c.feed.sort((x, y) => x.at.localeCompare(y.at));
  if (rng.chance(0.7)) c.seenBy.push(...staff.slice(0, 2).map((s) => s.id));
}
