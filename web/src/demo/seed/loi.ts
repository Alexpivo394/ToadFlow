import type { CheckProfile, CheckRule, LoiCatalogResult, LoiScheduleSettings } from '../../api/types';
import { createRng, type Rng } from '../db/rng';
import { DAY_MS, iso } from '../db/time';
import type { DemoDb, DemoJob, DemoModel } from '../db/types';

// LOI: профили проверки по разделам, каталоги категорий и параметров по версиям Revit, проверки заполнения за месяц.

export interface DemoLoiProfile {
  id: string;
  name: string;
  group: string;
  profile: CheckProfile;
  updatedAt: string;
  updatedBy: string;
}

/** Проверка модели — то, что сервер пишет в loi_checks (правила и параметры строятся из неё детерминированно). */
export interface DemoLoiCheck {
  id: string;
  modelId: string;
  checkedAt: string;
  source: 'Schedule' | 'Manual';
  userId: string | null;
  profileId: string;
  jobId: string | null;
  elements: number;
  /** Доля заполненных значений и полностью заполненных элементов. */
  fill: number;
  complete: number;
}

export interface DemoLoi {
  profiles: DemoLoiProfile[];
  catalogs: { revitYear: number; updatedAt: string; catalog: LoiCatalogResult }[];
  checks: DemoLoiCheck[];
  analytics: { enabled: boolean; retentionYears: number };
  overrides: { modelKey: string; modelName: string; byName: boolean; customer: string | null; object: string | null; discipline: string | null; part: string | null; updatedAt: string }[];
}

const rule = (title: string, categories: string[], parameters: string[]): CheckRule => ({
  Title: title,
  Filter: { Categories: categories, Mode: 'CategoriesOnly', Logic: 'And', Conditions: [] },
  Parameters: parameters,
});

const common = ['ADSK_Марка', 'ADSK_Наименование', 'ADSK_Код изделия'];

/** Правила по разделам: категории Revit по-русски и параметры ADSK — как в настоящих профилях ParamChecker. */
const rulesByDiscipline: Record<string, CheckRule[]> = {
  АР: [
    rule('Стены', ['Стены'], ['ADSK_Наименование', 'ADSK_Огнестойкость', 'ADSK_Группа модели', 'ADSK_Толщина']),
    rule('Двери и окна', ['Двери', 'Окна'], [...common, 'ADSK_Размер_Ширина', 'ADSK_Размер_Высота', 'ADSK_Огнестойкость']),
    rule('Помещения', ['Помещения'], ['ADSK_Номер помещения', 'ADSK_Наименование помещения', 'ADSK_Категория помещения', 'ADSK_Отделка потолка']),
    rule('Перекрытия и полы', ['Перекрытия'], ['ADSK_Наименование', 'ADSK_Толщина', 'ADSK_Группа модели']),
  ],
  КР: [
    rule('Несущие стены и колонны', ['Стены', 'Несущие колонны'], ['ADSK_Марка', 'ADSK_Класс бетона', 'ADSK_Огнестойкость', 'ADSK_Группа модели']),
    rule('Каркас', ['Каркас несущий'], [...common, 'ADSK_Класс бетона', 'ADSK_Масса']),
    rule('Фундаменты', ['Фундамент несущей конструкции'], ['ADSK_Марка', 'ADSK_Класс бетона', 'ADSK_Объём']),
  ],
  ОВ: [
    rule('Воздуховоды', ['Воздуховоды', 'Соединительные детали воздуховодов'], ['ADSK_Наименование', 'ADSK_Система', 'ADSK_Толщина стенки', 'ADSK_Изоляция']),
    rule('Оборудование', ['Оборудование'], [...common, 'ADSK_Завод-изготовитель', 'ADSK_Система', 'ADSK_Масса']),
    rule('Воздухораспределители', ['Воздухораспределители'], [...common, 'ADSK_Система']),
  ],
  ВК: [
    rule('Трубопроводы', ['Трубы', 'Соединительные детали трубопроводов'], ['ADSK_Наименование', 'ADSK_Система', 'ADSK_Материал', 'ADSK_Изоляция']),
    rule('Сантехника', ['Сантехнические приборы'], [...common, 'ADSK_Завод-изготовитель']),
    rule('Арматура', ['Арматура трубопроводов'], [...common, 'ADSK_Система']),
  ],
  ЭО: [
    rule('Светильники', ['Осветительные приборы'], [...common, 'ADSK_Номинальная мощность', 'ADSK_Группа']),
    rule('Кабельные лотки', ['Кабельные лотки', 'Соединительные детали кабельных лотков'], ['ADSK_Наименование', 'ADSK_Материал']),
  ],
  СС: [rule('Устройства', ['Устройства связи', 'Пожарная сигнализация'], [...common, 'ADSK_Завод-изготовитель', 'ADSK_Система'])],
  Общий: [rule('Все элементы', ['Оборудование', 'Стены'], ['ADSK_Наименование', 'ADSK_Группа модели'])],
};

/** Какому профилю отдать модель раздела. */
const profileOf: Record<string, string> = {
  АР: 'АР', КР: 'КР', ОВ: 'ОВ', ВК: 'ВК', ИТП: 'ОВ', ТМ: 'ОВ', АУПТ: 'ВК', ЭО: 'ЭО', ЭМ: 'ЭО', СС: 'СС', АПС: 'СС', ТХ: 'Общий', ГСН: 'Общий',
};

export function modelKey(m: DemoModel): string {
  return m.path.toLowerCase();
}

function seedProfiles(db: DemoDb, rng: Rng, loi: DemoLoi): void {
  const admin = db.demoUsers.Admin;
  for (const [code, rules] of Object.entries(rulesByDiscipline)) {
    const name = code === 'Общий' ? 'Общий минимум' : `${code} — стадия Р`;
    loi.profiles.push({
      id: rng.uuid(),
      name,
      group: code === 'Общий' ? '' : 'ГОСТ Р 21.101',
      profile: { Name: name, ViewName: 'Navisworks', WorksetKeyword: 'Связи', Rules: rules },
      updatedAt: iso(db.now().getTime() - rng.int(10, 90) * DAY_MS),
      updatedBy: admin,
    });
  }
  // Заказчик требует больше по АР — отдельная группа.
  loi.profiles.push({
    id: rng.uuid(),
    name: 'АР — требования ГК Норд',
    group: 'Заказчик ГК Норд',
    profile: { Name: 'АР — требования ГК Норд', ViewName: 'Navisworks', WorksetKeyword: 'Связи', Rules: [...rulesByDiscipline.АР, rule('Отделка', ['Стены'], ['ADSK_Отделка_Тип', 'ADSK_Отделка_Площадь'])] },
    updatedAt: iso(db.now().getTime() - 12 * DAY_MS),
    updatedBy: db.demoUsers.Operator,
  });
}

function routing(loi: DemoLoi): LoiScheduleSettings {
  const id = (code: string) => loi.profiles.find((p) => p.name.startsWith(code === 'Общий' ? 'Общий' : `${code} — стадия`))!.id;
  return {
    profileId: null,
    modelProfiles: [],
    disciplines: Object.entries(profileOf).map(([discipline, code]) => ({ discipline, profileId: id(code) })),
    fallbackProfileId: id('Общий'),
    viewName: null,
    worksetKeyword: null,
    skipLinks: true,
    problemsOnly: false,
    historyFile: '',
    analytics: true,
  };
}

export function profileForModel(db: DemoDb, m: DemoModel): DemoLoiProfile {
  const loi = db.loi;
  if (m.objectCode === 'ЖКС' && m.discipline === 'АР') return loi.profiles.find((p) => p.group === 'Заказчик ГК Норд')!;
  const code = profileOf[m.discipline] ?? 'Общий';
  return loi.profiles.find((p) => p.name.startsWith(code === 'Общий' ? 'Общий' : `${code} — стадия`))!;
}

/** Базовая заполненность модели и как она растёт к сроку сдачи. */
function modelCurve(m: DemoModel): { base: number; slope: number; dip: boolean } {
  const r = createRng(hash(m.id));
  const discipline = { АР: 0.74, КР: 0.8, ОВ: 0.66, ВК: 0.7, ЭО: 0.6, ЭМ: 0.62, СС: 0.55, АПС: 0.57 }[m.discipline] ?? 0.6;
  // У объектов свой характер: ЖК Северный начинал отстающим и догоняет к сдаче, школа давно в порядке.
  const object = ({ ЖКС: [-0.16, 0.007], ШК12: [0.08, 0.001], БЦС: [-0.02, 0.003], ПОЗ: [0.03, 0.002], ЛЦВ: [-0.07, 0.004] } as Record<string, [number, number]>)[m.objectCode] ?? [0, 0];
  return { base: Math.min(0.95, discipline + object[0] + r.gaussian(0, 0.07)), slope: object[1] + r.next() * 0.004, dip: r.chance(0.03) };
}

export function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

export function fillAt(m: DemoModel, at: number, now: number): number {
  const c = modelCurve(m);
  const daysAgo = (now - at) / DAY_MS;
  let f = c.base + c.slope * (30 - daysAgo);
  if (c.dip && daysAgo < 6) f -= 0.18; // кто-то перезалил модель и потерял параметры
  return Math.max(0.12, Math.min(0.99, f));
}

/** Запись проверки по заданию LOI (CheckRecorder на сервере). */
export function recordCheck(db: DemoDb, job: DemoJob, source: 'Schedule' | 'Manual' = 'Schedule', userId: string | null = null): DemoLoiCheck {
  const m = db.models.find((x) => x.id === job.modelId)!;
  const at = Date.parse(job.finishedAt ?? db.now().toISOString());
  const r = createRng(hash(job.id));
  const fill = Math.max(0.1, Math.min(0.995, fillAt(m, at, db.now().getTime()) + r.gaussian(0, 0.015)));
  const check: DemoLoiCheck = {
    id: r.uuid(),
    modelId: m.id,
    checkedAt: iso(at),
    source,
    userId,
    profileId: profileForModel(db, m).id,
    jobId: job.id,
    elements: Math.round(m.sizeMb * 9 + r.int(200, 900)),
    fill,
    complete: Math.max(0, fill - 0.12 - r.next() * 0.1),
  };
  db.loi.checks.push(check);
  return check;
}

export function seedLoi(db: DemoDb, rng: Rng): void {
  const loi: DemoLoi = { profiles: [], catalogs: [], checks: [], analytics: { enabled: true, retentionYears: 0 }, overrides: [] };
  db.loi = loi;
  seedProfiles(db, rng, loi);
  const settings = routing(loi);
  for (const s of db.schedules) if (s.moduleKind === 'loi') s.moduleSettings = settings;

  const categories = [...new Set(Object.values(rulesByDiscipline).flatMap((rs) => rs.flatMap((x) => x.Filter.Categories)))];
  const parameters = [...new Set(Object.values(rulesByDiscipline).flatMap((rs) => rs.flatMap((x) => x.Parameters)))];
  for (const year of [2022, 2023, 2024])
    loi.catalogs.push({
      revitYear: year,
      updatedAt: iso(db.now().getTime() - rng.int(3, 40) * DAY_MS),
      catalog: {
        categories: categories.map((name, i) => ({ key: `OST_${i}`, name, isModel: true })),
        parameters: [...parameters, 'Комментарии', 'Марка', 'Описание'].sort(),
        hasSharedParameterFile: true,
      },
    });

  // Проверки по прошлым заданиям LOI и несколько ручных из ToadTools.
  for (const job of db.jobs) if (job.moduleKind === 'loi' && (job.status === 'Succeeded' || job.status === 'Warning')) recordCheck(db, job);
  const designers = db.users.filter((u) => u.role === 'Designer');
  for (let i = 0; i < 40; i++) {
    const m = rng.pick(db.models);
    const at = db.now().getTime() - rng.int(1, 28) * DAY_MS - rng.int(9, 18) * 3_600_000;
    const fake = { id: rng.uuid(), modelId: m.id, finishedAt: iso(at) } as DemoJob;
    const check = recordCheck(db, fake, 'Manual', rng.pick(designers).id);
    check.jobId = null;
  }
  loi.checks.sort((a, b) => a.checkedAt.localeCompare(b.checkedAt));
  loi.overrides.push({
    modelKey: db.models[3].path.toLowerCase(),
    modelName: db.models[3].name.replace(/\.rvt$/i, ''),
    byName: false,
    customer: 'ГК Норд',
    object: 'ЖК Северный',
    discipline: 'АР',
    part: 'корпус 1',
    updatedAt: iso(db.now().getTime() - 15 * DAY_MS),
  });
}
