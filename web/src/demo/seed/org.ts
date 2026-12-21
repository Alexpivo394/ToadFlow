import type { NamingConfig, UserRole } from '../../api/types';
import type { Rng } from '../db/rng';
import type { DemoDb, DemoUser } from '../db/types';

// Вымышленная проектная организация. Любое совпадение с настоящими людьми и компаниями случайно.

export const organization = 'Северный проектный институт';

/** Объекты: код в имени модели, название, заказчик. */
export const objects = [
  { code: 'ЖКС', name: 'ЖК Северный', customer: 'ГК Норд', parts: ['К1', 'К2', 'К3', 'ПРК'] },
  { code: 'ШК12', name: 'Школа №12', customer: 'Управление образования', parts: ['БЛ1', 'БЛ2'] },
  { code: 'БЦС', name: 'БЦ Сфера', customer: 'Сфера Девелопмент', parts: ['К1', 'СТЛ'] },
  { code: 'ПОЗ', name: 'Поликлиника на Озёрной', customer: 'Минздрав области', parts: ['К1'] },
  { code: 'ЛЦВ', name: 'Логистический центр Восток', customer: 'Восток Логистик', parts: ['К1', 'К2', 'АБК'] },
] as const;

export const disciplines = ['АР', 'КР', 'ОВ', 'ВК', 'ЭО', 'СС'] as const;

const first = ['Алексей', 'Мария', 'Сергей', 'Елена', 'Андрей', 'Ольга', 'Николай', 'Татьяна', 'Игорь', 'Юлия', 'Максим', 'Наталья', 'Роман', 'Светлана', 'Артём', 'Ксения', 'Владимир', 'Дарья', 'Константин', 'Вера'];
const last = ['Морозов', 'Лебедев', 'Козлов', 'Новиков', 'Волков', 'Зайцев', 'Павлов', 'Семёнов', 'Голубев', 'Виноградов', 'Богданов', 'Воробьёв', 'Фёдоров', 'Михайлов', 'Беляев', 'Тарасов', 'Белов', 'Комаров', 'Орехов', 'Киселёв'];
const positions: Record<string, string> = {
  АР: 'Архитектор', КР: 'Конструктор', ОВ: 'Инженер ОВ', ВК: 'Инженер ВК', ЭО: 'Инженер-электрик', СС: 'Инженер СС',
};

const feminine = (lastName: string, firstName: string) => (/[ая]$/.test(firstName) ? lastName.replace(/(ов|ев|ёв|ин)$/, '$1а') : lastName);

const translitLogin: Record<string, string> = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
const toLogin = (firstName: string, lastName: string) =>
  [...(firstName[0] + '.' + lastName).toLowerCase()].map((c) => translitLogin[c] ?? c).join('');

/** Справочник именования по умолчанию (NamingDefaults.Create на сервере) — копия, без изменений. */
export function namingDefaults(): NamingConfig {
  const d: [string, string[]][] = [
    ['АР', ['AR', 'ARCH']], ['АС', ['AS']], ['КР', ['KR', 'STR']], ['КЖ', ['KZH', 'KJ']], ['КЖИ', ['KZHI']], ['КМ', ['KM']], ['КМД', ['KMD']],
    ['КД', ['KD']], ['ОВ', ['OV', 'HVAC']], ['ОВиК', ['OVIK']], ['ВК', ['VK']], ['НВК', ['NVK']], ['НВ', ['NV']], ['НК', ['NK']], ['ЭОМ', ['EOM']],
    ['ЭМ', ['EM']], ['ЭО', ['EO']], ['ЭН', ['EN']], ['ЭС', ['ES']], ['СС', ['SS']], ['СКС', ['SKS']], ['АПС', ['APS']], ['СОУЭ', ['SOUE']],
    ['ПТ', ['PT']], ['АПТ', ['APT']], ['АУПТ', ['AUPT']], ['АОВ', ['AOV']], ['АВК', ['AVK']], ['ИТП', ['ITP']], ['ТМ', ['TM']], ['ТС', ['TS']],
    ['ТХ', ['TH', 'TX']], ['ГП', ['GP']], ['ГСН', ['GSN']], ['ГСВ', ['GSV']],
  ];
  const parts: [string, string[]][] = [['стилобат', ['STIL', 'STILOBAT']], ['паркинг', ['PARK', 'PARKING']]];
  const stages: [string, string[]][] = [['П', ['P', 'PD']], ['Р', ['R', 'RD']]];
  return {
    separators: '_',
    entries: [
      ...d.flatMap(([value, tokens]) => tokens.map((t) => ({ field: 'discipline', tokens: t, value }))),
      ...parts.flatMap(([value, tokens]) => tokens.map((t) => ({ field: 'part', tokens: t, value }))),
      ...stages.flatMap(([value, tokens]) => tokens.map((t) => ({ field: 'Стадия', tokens: t, value }))),
      ...['CENTRAL', 'LOCAL', 'DETACHED', 'BACKUP'].map((t) => ({ field: 'ignore', tokens: t, value: '' })),
    ],
    patterns: [
      { field: 'part', pattern: '^(K|KORP|KOR)(\\d+)$', value: 'корпус $2' },
      { field: 'part', pattern: '^(K|KORP|KOR)(\\d+)-(K|KORP|KOR)?(\\d+)$', value: 'корпуса $2–$4' },
      { field: 'part', pattern: '^(S|SEK|SEC|SEKTS)(\\d+)$', value: 'секция $2' },
      { field: 'part', pattern: '^(S|SEK|SEC|SEKTS)(\\d+)-(S|SEK|SEC|SEKTS)?(\\d+)$', value: 'секции $2–$4' },
      { field: 'part', pattern: '^(B|BL|BLOK)(\\d+)$', value: 'блок $2' },
      { field: 'ignore', pattern: '^R(20)?\\d{2}$', value: '' },
      { field: 'ignore', pattern: '^(\\d{6}|\\d{8})$', value: '' },
      { field: 'ignore', pattern: '^V\\d+$', value: '' },
    ],
    nameExpressions: [],
  };
}

/** Справочник организации: стандартный плюс свои объекты и куски «ПРК» (паркинг), «СТЛ» (стилобат), «АБК». */
export function orgNaming(): NamingConfig {
  const base = namingDefaults();
  return {
    ...base,
    entries: [
      ...base.entries,
      ...objects.map((o) => ({ field: 'object', tokens: o.code, value: o.name, customer: o.customer })),
      { field: 'part', tokens: 'ПРК', value: 'паркинг' },
      { field: 'part', tokens: 'СТЛ', value: 'стилобат' },
      { field: 'part', tokens: 'АБК', value: 'АБК' },
      { field: 'part', tokens: 'СКЛ', value: 'склад' },
      { field: 'ignore', tokens: 'СПИ', value: '' },
    ],
  };
}

export function seedOrg(db: DemoDb, rng: Rng): void {
  const at = (daysAgo: number) => new Date(db.now().getTime() - daysAgo * 86_400_000).toISOString();
  const make = (displayName: string, role: UserRole, ds: string[], login: string, position: string | null): DemoUser => ({
    id: rng.uuid(),
    login,
    displayName,
    role,
    isDisabled: false,
    lastLoginAt: at(rng.int(0, 5) + rng.next()),
    isPending: false,
    position,
    email: `${login}@spi.example`,
    phone: `+7 900 ${rng.int(100, 999)}-${rng.int(10, 99)}-${rng.int(10, 99)}`,
    disciplines: [...ds].sort(),
    createdAt: at(rng.int(120, 700)),
    password: 'demo',
  });

  const demo = {
    Admin: make('Ирина Соколова', 'Admin', [], 'i.sokolova', 'BIM-менеджер'),
    Operator: make('Павел Ветров', 'Operator', [], 'p.vetrov', 'BIM-координатор'),
    Viewer: make('Анна Кравец', 'Viewer', [], 'a.kravets', 'Главный инженер проекта'),
    Designer: make('Дмитрий Орлов', 'Designer', ['ОВ', 'ВК'], 'd.orlov', 'Инженер ОВ'),
  } as const;
  db.users.push(demo.Admin, demo.Operator, demo.Viewer, demo.Designer);
  db.demoUsers = { Admin: demo.Admin.id, Operator: demo.Operator.id, Viewer: demo.Viewer.id, Designer: demo.Designer.id };
  db.currentUserId = demo.Admin.id;

  const used = new Set(db.users.map((u) => u.login));
  // Ещё два координатора и наблюдатель, остальные — проектировщики по разделам.
  const plan: [UserRole, string[]][] = [['Operator', []], ['Operator', []], ['Viewer', []]];
  for (let i = 0; i < 38; i++) plan.push(['Designer', [disciplines[i % disciplines.length]]]);
  for (const [role, ds] of plan) {
    let fn: string, ln: string, login: string;
    do {
      fn = rng.pick(first);
      ln = feminine(rng.pick(last), fn);
      login = toLogin(fn, ln);
    } while (used.has(login));
    used.add(login);
    const pos = role === 'Designer' ? positions[ds[0]] : role === 'Operator' ? 'BIM-координатор' : 'ГИП';
    db.users.push(make(`${fn} ${ln}`, role, ds, login, pos));
  }
  // Пара заявок на регистрацию и один отключённый — чтобы в «Пользователях» было что подтверждать.
  const pending = make('Глеб Рябинин', 'Designer', ['КР'], 'g.ryabinin', 'Конструктор');
  pending.isPending = true;
  pending.lastLoginAt = null;
  pending.createdAt = at(1);
  db.users.push(pending);
  db.users[db.users.length - 3].isDisabled = true;
}
