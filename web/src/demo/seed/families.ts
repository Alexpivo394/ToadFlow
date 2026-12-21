import type {
  CardState,
  FamiliesSettings,
  FamilyContent,
  FamilyIssue,
  FamilyIterationView,
  FamilyVersionView,
} from '../../pages/families/api';
import type { Rng } from '../db/rng';
import { DAY_MS, iso } from '../db/time';
import type { DemoDb } from '../db/types';

// Библиотека семейств: ~220 семейств по папкам, версии и проверка, итерации, случаи, промахи поиска, заявки (задача 16).

export interface DemoFamily {
  id: string;
  name: string;
  section: string;
  relativePath: string;
  category: string;
  placement: string;
  revitYear: number;
  state: CardState;
  content: FamilyContent;
  description: string | null;
  tags: string[];
  manufacturer: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  versions: (FamilyVersionView & { authorId: string | null })[];
  loadCount: number;
  lastLoadedAt: string | null;
  loadedProjects: string[];
  coordinatorsOnly: boolean;
  silent: boolean;
  iterations: FamilyIterationView[];
}

export interface DemoMiss {
  query: string;
  userIds: string[];
  count: number;
  lastAt: string;
  requestId: string | null;
}

export interface DemoFamilies {
  cards: DemoFamily[];
  issues: FamilyIssue[];
  misses: DemoMiss[];
  settings: FamiliesSettings;
  lastScanAt: string;
  requests: import('../handlers/families/requests').DemoRequest[];
  directions: import('../../pages/families/api').Direction[];
  files: Map<string, { blob: Blob; fileName: string; contentType: string }>;
}

/** Папки библиотеки: категория Revit, размещение, заготовки имён и параметров. */
const catalog: { section: string; category: string; placement: string; names: string[]; params: string[]; types: (i: number) => string }[] = [
  { section: 'Окна', category: 'Окна', placement: 'Основа стены', names: ['Окно ПВХ одностворчатое', 'Окно ПВХ двухстворчатое', 'Окно ПВХ трёхстворчатое', 'Окно алюминиевое витражное', 'Окно мансардное', 'Окно противопожарное'], params: ['ADSK_Размер_Ширина', 'ADSK_Размер_Высота', 'ADSK_Марка', 'Сопротивление теплопередаче'], types: (i) => `ОК ${1200 + i * 300}×1500` },
  { section: 'Двери', category: 'Двери', placement: 'Основа стены', names: ['Дверь однопольная', 'Дверь двупольная', 'Дверь противопожарная EI60', 'Дверь входная металлическая', 'Дверь раздвижная', 'Ворота секционные', 'Люк ревизионный'], params: ['ADSK_Размер_Ширина', 'ADSK_Размер_Высота', 'ADSK_Огнестойкость', 'ADSK_Марка'], types: (i) => `ДО ${800 + i * 100}×2100` },
  { section: 'Оборудование ОВ', category: 'Оборудование', placement: 'Свободное', names: ['Приточная установка', 'Вытяжной вентилятор канальный', 'Фанкойл кассетный', 'Радиатор стальной панельный', 'Конвектор внутрипольный', 'Клапан противопожарный', 'Решётка вентиляционная', 'Диффузор потолочный'], params: ['ADSK_Наименование', 'ADSK_Завод-изготовитель', 'ADSK_Система', 'ADSK_Номинальная мощность', 'ADSK_Масса'], types: (i) => `Типоразмер ${i + 1}` },
  { section: 'Сантехника', category: 'Сантехнические приборы', placement: 'Основа стены', names: ['Унитаз подвесной', 'Унитаз напольный', 'Раковина', 'Писсуар', 'Ванна', 'Душевой поддон', 'Трап', 'Мойка кухонная'], params: ['ADSK_Наименование', 'ADSK_Завод-изготовитель', 'ADSK_Код изделия'], types: (i) => `Модель ${String.fromCharCode(65 + i)}` },
  { section: 'Арматура трубопроводов', category: 'Арматура трубопроводов', placement: 'Свободное', names: ['Кран шаровой', 'Задвижка клиновая', 'Обратный клапан', 'Фильтр сетчатый', 'Балансировочный клапан', 'Водомерный узел'], params: ['ADSK_Наименование', 'ADSK_Условный диаметр', 'ADSK_Давление', 'ADSK_Система'], types: (i) => `Ду${[15, 20, 25, 32, 40, 50, 65, 80, 100][i % 9]}` },
  { section: 'Электрика', category: 'Осветительные приборы', placement: 'Грань', names: ['Светильник LED 600×600', 'Светильник линейный', 'Светильник аварийный', 'Прожектор', 'Розетка', 'Выключатель', 'Щит распределительный'], params: ['ADSK_Наименование', 'ADSK_Номинальная мощность', 'ADSK_Степень защиты', 'ADSK_Группа'], types: (i) => `${18 + i * 6} Вт` },
  { section: 'Мебель', category: 'Мебель', placement: 'Свободное', names: ['Стол офисный', 'Стул', 'Шкаф', 'Стеллаж', 'Парта школьная', 'Кровать больничная', 'Диван'], params: ['ADSK_Наименование', 'ADSK_Размер_Ширина', 'ADSK_Размер_Глубина'], types: (i) => `${1200 + i * 200} мм` },
  { section: 'Аннотации', category: 'Типовые аннотации', placement: 'Вид', names: ['Марка помещения', 'Марка двери', 'Марка окна', 'Выноска многострочная', 'Отметка уровня', 'Ось'], params: ['ADSK_Марка'], types: () => 'Стандарт' },
];

const manufacturers = ['Rehau', 'Grundfos', 'Systemair', 'Kermi', 'Danfoss', 'Geberit', 'Световые технологии', null, null];
const projects = ['ЖК Северный', 'Школа №12', 'БЦ Сфера', 'Поликлиника на Озёрной', 'Логистический центр Восток'];

const hex = (rng: Rng) => Array.from({ length: 16 }, () => rng.int(0, 15).toString(16)).join('');

export function seedFamilies(db: DemoDb, rng: Rng): void {
  const now = db.now().getTime();
  const staff = db.users.filter((u) => u.role === 'Operator' || u.role === 'Admin');
  const fam: DemoFamilies = {
    cards: [],
    issues: [],
    misses: [],
    settings: { root: '\\\\fs-01\\Библиотека семейств', reviewFolder: '_На проверке', scanIntervalMinutes: 60, libraryAgentId: db.agents[0].id, autoAcceptDays: 5, iterationsFolder: '_Итерации' },
    lastScanAt: iso(now - 38 * 60_000),
    requests: [],
    directions: [],
    files: new Map(),
  };
  db.families = fam;
  for (const group of catalog) {
    const count = Math.max(group.names.length, Math.round(220 / catalog.length));
    for (let i = 0; i < count; i++) {
      const base = group.names[i % group.names.length];
      const variant = Math.floor(i / group.names.length);
      const name = variant === 0 ? base : `${base} ${['тип 2', 'усиленный', 'компакт', 'премиум'][variant - 1] ?? `тип ${variant + 1}`}`;
      const file = `СПИ_${name.replace(/\s+/g, '_')}`;
      const year = rng.weighted([[2022, 3], [2023, 4], [2024, 3]] as const);
      const created = now - rng.int(30, 700) * DAY_MS;
      const state: CardState = rng.chance(0.04) ? 'InReview' : rng.chance(0.03) ? 'Archived' : 'Approved';
      const relativePath = state === 'InReview' ? `${fam.settings.reviewFolder}/${file}.rfa` : `${group.section}/${file}.rfa`;
      const typeCount = group.section === 'Аннотации' ? 1 : rng.int(2, 9);
      const content: FamilyContent = {
        category: group.category,
        placement: group.placement,
        revitYear: year,
        types: Array.from({ length: typeCount }, (_, k) => ({ name: group.types(k), values: Object.fromEntries(group.params.map((p) => [p, p.includes('Размер') ? String(600 + k * 150) : p.includes('Марка') ? `М-${k + 1}` : '—'])) })),
        parameters: group.params.map((p) => ({ name: p, isShared: p.startsWith('ADSK'), sharedGuid: p.startsWith('ADSK') ? rng.uuid() : null, isInstance: rng.chance(0.4), group: 'Данные', dataType: p.includes('Размер') ? 'Длина' : 'Текст' })),
        typesFromCatalog: typeCount > 6,
      };
      const versionCount = state === 'InReview' ? 1 : rng.int(1, 4);
      const versions: DemoFamily['versions'] = [];
      for (let v = 0; v < versionCount; v++) {
        const seen = created + (v / versionCount) * (now - created) * 0.9;
        const last = v === versionCount - 1;
        versions.push({
          id: rng.uuid(),
          hash: hex(rng),
          revitYear: year,
          state: state === 'InReview' && last ? 'InReview' : 'Approved',
          note: v === 0 ? 'Первая версия' : rng.pick(['Исправлены типоразмеры', 'Добавлены параметры ADSK', 'Обновлена геометрия', 'Перевод на Revit ' + year]),
          relativePath,
          seenAt: iso(seen),
          readState: 'Done',
          readError: null,
          hasPreview: group.section !== 'Аннотации',
          isCurrent: last,
          authorName: null,
          comment: v === 0 ? null : 'Комментарий автора',
          iterationId: null,
          silent: false,
          authorId: rng.pick(staff).id,
        });
      }
      // Новая версия-кандидат у части утверждённых — для «На проверке».
      if (state === 'Approved' && rng.chance(0.03))
        versions.push({ id: rng.uuid(), hash: hex(rng), revitYear: year, state: 'InReview', note: 'Кандидат', relativePath: `${fam.settings.reviewFolder}/${file}.rfa`, seenAt: iso(now - rng.int(1, 6) * DAY_MS), readState: 'Done', readError: null, hasPreview: true, isCurrent: false, authorName: null, comment: 'Обновил параметры по требованию ГК Норд', iterationId: null, silent: false, authorId: rng.pick(staff).id });
      fam.cards.push({
        id: rng.uuid(),
        name,
        section: state === 'InReview' ? '' : group.section,
        relativePath,
        category: group.category,
        placement: group.placement,
        revitYear: year,
        state,
        content,
        description: rng.chance(0.4) ? `${name} для жилых и общественных зданий` : null,
        tags: rng.chance(0.3) ? [rng.pick(['типовое', 'ГК Норд', 'BIM-стандарт', 'проверено'])] : [],
        manufacturer: group.section.startsWith('Оборуд') || group.section === 'Сантехника' ? rng.pick(manufacturers) : null,
        createdAt: iso(created),
        updatedAt: versions.at(-1)!.seenAt,
        archivedAt: state === 'Archived' ? iso(now - rng.int(5, 90) * DAY_MS) : null,
        versions,
        loadCount: state === 'Approved' ? Math.round(Math.abs(rng.gaussian(25, 40))) : 0,
        lastLoadedAt: iso(now - rng.int(0, 60) * DAY_MS),
        loadedProjects: projects.filter(() => rng.chance(0.3)),
        coordinatorsOnly: false,
        silent: false,
        iterations: [],
      });
    }
  }
  // Итерации (проектные варианты) у шести семейств.
  for (const card of fam.cards.filter((c) => c.state === 'Approved' && c.section === 'Оборудование ОВ').slice(0, 6)) {
    for (const [k, name] of ['Вариант А', 'Вариант Б', 'Вариант В'].slice(0, rng.int(2, 3)).entries()) {
      const id = rng.uuid();
      const versionId = rng.uuid();
      card.versions.push({ id: versionId, hash: hex(rng), revitYear: card.revitYear, state: 'Approved', note: `Итерация «${name}»`, relativePath: `${fam.settings.iterationsFolder}/${card.name}/${name}/${card.name}.rfa`, seenAt: iso(now - (10 - k) * DAY_MS), readState: 'Done', readError: null, hasPreview: true, isCurrent: false, authorName: null, comment: null, iterationId: id, silent: false, authorId: rng.pick(staff).id });
      card.iterations.push({
        id,
        name,
        comment: rng.pick(['Компактный корпус под потолок', 'Вариант с увеличенным расходом', 'Под заказ ГК Норд']),
        currentVersionId: versionId,
        relativePath: `${fam.settings.iterationsFolder}/${card.name}/${name}/${card.name}.rfa`,
        fullPath: `${fam.settings.root}\\${fam.settings.iterationsFolder}\\${card.name}\\${name}\\${card.name}.rfa`,
        coordinatorsOnly: k === 2,
        isFinal: false,
        finalVersionId: null,
        finalComment: null,
        finalByName: null,
        finalAt: null,
        removedAt: null,
        createdAt: iso(now - (12 - k) * DAY_MS),
        updatedAt: iso(now - (10 - k) * DAY_MS),
        revitYear: card.revitYear,
        currentHash: card.versions.at(-1)!.hash,
        previewHash: card.versions.at(-1)!.hash,
        currentReadState: 'Done',
        content: card.content,
      });
    }
  }
  const finalCard = fam.cards.find((c) => c.iterations.length > 0)!;
  const fi = finalCard.iterations[0];
  Object.assign(fi, { isFinal: true, finalVersionId: fi.currentVersionId, finalComment: 'Согласовано с ГИП', finalByName: 'Павел Ветров', finalAt: iso(now - 3 * DAY_MS) });

  // Случаи библиотеки.
  const sample = (k: number) => fam.cards[(k * 37) % fam.cards.length];
  fam.issues.push(
    { id: rng.uuid(), kind: 'NameConflict', cardId: sample(1).id, cardName: sample(1).name, relativePath: `Двери/${sample(1).name} (копия).rfa`, text: 'Два файла с одним именем семейства в разных папках', createdAt: iso(now - 4 * DAY_MS), resolvedAt: null },
    { id: rng.uuid(), kind: 'Unreadable', cardId: null, cardName: null, relativePath: 'Окна/Окно_старое_R2019.rfa', text: 'Файл не открылся: сохранён в Revit 2019 и повреждён', createdAt: iso(now - 9 * DAY_MS), resolvedAt: null },
    { id: rng.uuid(), kind: 'UnreviewedChange', cardId: sample(2).id, cardName: sample(2).name, relativePath: sample(2).relativePath, text: 'Файл в библиотеке изменили в обход проверки', createdAt: iso(now - 1 * DAY_MS), resolvedAt: null },
    { id: rng.uuid(), kind: 'Duplicate', cardId: sample(3).id, cardName: sample(3).name, relativePath: `Мебель/${sample(3).name}_1.rfa`, text: 'Точная копия другого семейства библиотеки', createdAt: iso(now - 20 * DAY_MS), resolvedAt: iso(now - 18 * DAY_MS) },
  );
  // Что искали и не нашли.
  const designers = db.users.filter((u) => u.role === 'Designer');
  for (const [query, count] of [['лифт', 7], ['пандус', 4], ['табличка эвакуационная', 3], ['кондиционер настенный', 5], ['решётка ливневая', 2]] as const)
    fam.misses.push({ query, userIds: designers.slice(0, Math.min(count, 4)).map((u) => u.id), count, lastAt: iso(now - rng.int(0, 10) * DAY_MS), requestId: null });
}
