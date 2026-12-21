import type { SetPreviewResult, UnassignedResult, ValueCount } from '../../../api/types';
import type { ClashConfig, Condition, PropertyRef, SelectionSet } from '../../../lib/clashConfig';
import { createRng } from '../../db/rng';
import type { DemoDb } from '../../db/types';
import { n, type DemoElement, type DemoPart } from '../../seed/clash';
import { hash } from '../../seed/loi';

// Наборы: инвентарь элементов моделей проверки и отбор элементов условиями набора.
// Сверка с сервером: Clash/Parts/SetPreviewEndpoints.cs, Viewer/SetScene.cs (почему элемент в наборе).

const fillers: Record<string, [string, string, string][]> = {
  КР: [['Каркас несущий', 'Балка прямоугольная', 'Б-1 300×600'], ['Несущие колонны', 'Колонна прямоугольная', 'К-1 400×400'], ['Перекрытия', 'Плита перекрытия', 'ПМ-1 220 мм'], ['Стены', 'Стена монолитная', 'СТм 200'], ['Лестницы', 'Лестница монолитная', 'ЛМ-1']],
  АР: [['Стены', 'Стена кладка', 'Кладка 250'], ['Двери', 'Дверь однопольная', 'ДО 900×2100'], ['Окна', 'Окно ПВХ', 'ОК 1500×1500'], ['Потолки', 'Подвесной потолок', 'Армстронг 600×600'], ['Помещения', 'Помещение', 'Помещение']],
  ОВ: [['Воздуховоды', 'Прямоугольный воздуховод', '500×300'], ['Соединительные детали воздуховодов', 'Отвод прямоугольный', '500×300 90°'], ['Воздухораспределители', 'Решётка', 'АМН 300×150'], ['Оборудование', 'Приточная установка', 'ПУ-1']],
  ВК: [['Трубы', 'Трубы стальные', 'Ду100'], ['Арматура трубопроводов', 'Кран шаровой', 'Ду50'], ['Сантехнические приборы', 'Унитаз', 'Унитаз подвесной'], ['Соединительные детали трубопроводов', 'Отвод', 'Ду100 90°']],
  ЭО: [['Кабельные лотки', 'Лоток перфорированный', '200×50'], ['Осветительные приборы', 'Светильник', 'Светильник LED 600×600'], ['Электрооборудование', 'Щит', 'ЩР-1']],
};

const cache = new WeakMap<DemoDb, Map<string, DemoElement[]>>();

/** Элементы модели: из коллизий плюс обычные элементы раздела, не попавшие ни в одну коллизию. */
export function inventory(db: DemoDb, modelId: string): DemoElement[] {
  let byModel = cache.get(db);
  if (!byModel) cache.set(db, (byModel = new Map()));
  const cached = byModel.get(modelId);
  if (cached) return cached;
  const model = db.models.find((m) => m.id === modelId)!;
  const seen = new Set<string>();
  const list: DemoElement[] = [];
  for (const c of db.clash.collisions)
    for (const e of [c.a, c.b])
      if (e.modelId === modelId && !seen.has(e.uniqueId)) {
        seen.add(e.uniqueId);
        list.push(e);
      }
  const r = createRng(hash(modelId));
  for (let i = 0; i < 60; i++) {
    const [category, family, type] = r.pick(fillers[model.discipline] ?? fillers.КР);
    const x = r.int(0, 60_000);
    const y = r.int(0, 24_000);
    const floor = r.int(1, 12);
    list.push({
      modelId,
      uniqueId: `${r.uuid()}-0000${r.int(1000, 9999)}`,
      elementId: r.int(200000, 3999999),
      discipline: model.discipline,
      category,
      family,
      type,
      level: `Этаж ${String(floor).padStart(2, '0')}`,
      workset: model.discipline === 'КР' ? 'Каркас' : model.discipline === 'АР' ? 'Архитектура' : `Сети ${model.discipline}`,
      min: [x, y, floor * 3300],
      max: [x + r.int(300, 3000), y + r.int(300, 3000), floor * 3300 + r.int(200, 2500)],
      setIds: [],
    });
  }
  byModel.set(modelId, list);
  return list;
}

/** Модели группы: по разделам или явным моделям источника группы. */
export function groupModels(db: DemoDb, part: DemoPart, config: ClashConfig, groupId: string): string[] {
  const g = config.groups.find((x) => x.id === groupId);
  if (!g) return [];
  return part.modelIds.filter((id) => {
    const m = db.models.find((x) => x.id === id)!;
    const discipline = part.disciplineOverrides[id] ?? m.discipline;
    return g.source.disciplines.includes(discipline) || g.source.modelKeys.includes(n(id));
  });
}

export function valueOf(db: DemoDb, e: DemoElement, p: PropertyRef): string | null {
  switch (p.kind) {
    case 'category':
      return e.category;
    case 'family':
      return e.family;
    case 'type':
      return e.type;
    case 'level':
      return e.level;
    case 'workset':
      return e.workset;
    case 'model':
      return n(e.modelId);
    case 'parameter':
      if (p.parameterName === 'ADSK_Система') return e.discipline === 'ОВ' ? 'П1' : e.discipline === 'ВК' ? 'В1' : null;
      if (p.parameterName === 'ADSK_Наименование') return e.type;
      return null;
  }
  void db;
  return null;
}

function matches(db: DemoDb, e: DemoElement, c: Condition): boolean {
  const v = valueOf(db, e, c.property);
  const text = (v ?? '').toLowerCase();
  const want = (c.value ?? '').toLowerCase();
  switch (c.operator) {
    case 'equals':
      return text === want;
    case 'notEquals':
      return text !== want;
    case 'contains':
      return text.includes(want);
    case 'notContains':
      return !text.includes(want);
    case 'greater':
      return Number(v) > Number(c.value);
    case 'less':
      return Number(v) < Number(c.value);
    case 'isEmpty':
      return !v;
    case 'isNotEmpty':
      return !!v;
    case 'oneOf':
      return (c.values ?? []).some((x) => x.toLowerCase() === text);
  }
}

/** Какие группы условий («любое из») отобрали элемент: номера с нуля. */
export function whyIn(db: DemoDb, e: DemoElement, set: SelectionSet): number[] {
  return set.anyOf.map((g, i) => (g.all.every((c) => matches(db, e, c)) ? i : -1)).filter((i) => i >= 0);
}

export function inSet(db: DemoDb, e: DemoElement, set: SelectionSet): boolean {
  return whyIn(db, e, set).length > 0;
}

export function groupElements(db: DemoDb, part: DemoPart, config: ClashConfig, groupId: string): DemoElement[] {
  return groupModels(db, part, config, groupId).flatMap((id) => inventory(db, id));
}

export function preview(db: DemoDb, part: DemoPart, config: ClashConfig, setId: string): SetPreviewResult | null {
  const set = config.sets.find((s) => s.id === setId);
  if (!set) return null;
  const all = groupElements(db, part, config, set.groupId);
  const byAnyOf = set.anyOf.map(() => 0);
  const matched: DemoElement[] = [];
  for (const e of all) {
    const why = whyIn(db, e, set);
    if (why.length) matched.push(e);
    for (const i of why) byAnyOf[i]++;
  }
  return {
    matched: matched.length,
    total: all.length,
    byAnyOf,
    sample: matched.slice(0, 20).map((e) => ({ modelKey: n(e.modelId), uniqueId: e.uniqueId, elementId: e.elementId, category: e.category, family: e.family, type: e.type })),
  };
}

export function values(db: DemoDb, part: DemoPart, config: ClashConfig, groupId: string, p: PropertyRef): ValueCount[] {
  const counts = new Map<string, number>();
  for (const e of groupElements(db, part, config, groupId)) {
    const v = valueOf(db, e, p);
    if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'ru'));
}

export function unassigned(db: DemoDb, part: DemoPart, config: ClashConfig, groupId: string): UnassignedResult {
  const sets = config.sets.filter((s) => s.groupId === groupId);
  const left = groupElements(db, part, config, groupId).filter((e) => !sets.some((s) => inSet(db, e, s)));
  const by = new Map<string, number>();
  for (const e of left) by.set(e.category, (by.get(e.category) ?? 0) + 1);
  return { count: left.length, byCategory: [...by].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count) };
}
