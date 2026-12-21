import type { GeneralSettings, ModuleView, NamingConfig, ServerStats, UserCard, UserRole, UserView } from '../../api/types';
import { currentUser, journal } from '../db/journal';
import type { DemoDb, DemoUser, SearchHit } from '../db/types';
import { parseModelName, validateNaming } from '../naming';
import { namingDefaults } from '../seed/org';
import { error, json, noContent } from '../server/http';
import type { Runtime } from '../runtime';
import { demoVersion } from '../version';

// Ядро: вход, профиль, пользователи, общие настройки, сведения о сервере, модули, справочник имён, быстрый поиск.
// Сверка с сервером: Auth/AuthEndpoints.cs, Users/*.cs, Settings/GeneralSettings.cs, Naming/NamingEndpoints.cs, Search/GlobalSearch.cs.

const lastAdmin = 'Нельзя убрать последнего активного администратора';

export const moduleViews: ModuleView[] = [
  { name: 'export', title: 'Выгрузка', enabled: true },
  { name: 'loi', title: 'Проверка LOI', enabled: true },
  { name: 'clash', title: 'Коллизии', enabled: true },
  { name: 'families', title: 'Семейства', enabled: true },
  { name: 'usage', title: 'Аналитика', enabled: true },
];

/** Сведения о сервере (ServerStatsReader): страница «Сервер» и блок «Обзора». */
export function serverStats(db: DemoDb): ServerStats {
  const now = db.now().getTime();
  return {
    version: demoVersion,
    startedAt: db.serverStartedAt,
    databaseBytes: 3_870_000_000,
    volumes: [
      { name: 'Слепки моделей', freeBytes: 412_000_000_000, totalBytes: 1_000_000_000_000 },
      { name: 'База данных', freeBytes: 188_000_000_000, totalBytes: 250_000_000_000 },
    ],
    processMemoryBytes: 780_000_000,
    workers: [{ module: 'clash', title: 'Движок коллизий', lastSeenAt: new Date(now - 4_000).toISOString(), online: true }],
  };
}

export function userView(u: DemoUser): UserView {
  return {
    id: u.id,
    login: u.login,
    displayName: u.displayName,
    role: u.role,
    isDisabled: u.isDisabled,
    lastLoginAt: u.lastLoginAt,
    isPending: u.isPending,
    position: u.position ?? null,
    email: u.email ?? null,
    phone: u.phone ?? null,
    disciplines: u.disciplines ?? [],
    createdAt: u.createdAt,
  };
}

const ru = (a: string, b: string) => a.localeCompare(b, 'ru');

/** Разделы: из справочника имён (как Disciplines.ListAsync), без повторов, по алфавиту. */
export function knownDisciplines(db: DemoDb): string[] {
  const all = db.naming.entries.filter((e) => e.field === 'discipline').map((e) => (e.value.trim() ? e.value : e.tokens).trim());
  return [...new Set(all.filter(Boolean))].sort(ru);
}

function canonical(db: DemoDb, requested: string[] | undefined): { known: string[]; unknown: string[] } {
  const list = knownDisciplines(db);
  const known: string[] = [];
  const unknown: string[] = [];
  for (const name of (requested ?? []).map((d) => d?.trim() ?? '').filter(Boolean)) {
    const match = list.find((k) => k.toLowerCase() === name.toLowerCase());
    if (match) {
      if (!known.includes(match)) known.push(match);
    } else unknown.push(name);
  }
  return { known, unknown };
}

function loginError(login: string | undefined): string | null {
  if (!login?.trim()) return 'Укажите логин';
  const normalized = login.trim().toLowerCase();
  if (normalized.length > 64) return 'Логин — не длиннее 64 символов';
  if (!/^[a-z0-9._-]+$/.test(normalized)) return 'Логин — латинские буквы, цифры, точка, дефис и подчёркивание';
  return null;
}
const displayNameError = (name: string | undefined) => (!name?.trim() ? 'Укажите имя' : name.trim().length > 100 ? 'Имя — не длиннее 100 символов' : null);
const passwordError = (p: string | undefined) => (!p || p.length < 6 ? 'Пароль — не короче 6 символов' : null);
function contactsError(b: { position?: string | null; email?: string | null; phone?: string | null }): string | null {
  if ([b.position, b.email, b.phone].some((v) => (v ?? '').trim().length > 200)) return 'Должность, почта и телефон — не длиннее 200 символов';
  return b.email?.trim() && !b.email.includes('@') ? 'Почта указана неверно' : null;
}
const trimOrNull = (v: string | null | undefined) => (v?.trim() ? v.trim() : null);

const isLastActiveAdmin = (db: DemoDb, id: string) => db.users.every((u) => u.id === id || u.role !== 'Admin' || u.isDisabled);

export function registerCore({ db, router }: Runtime): void {
  const token = () => `demo.${db.currentUserId}`;
  const find = (id: string) => db.users.find((u) => u.id === id);

  // Вход: в демо любой пароль подходит — входит текущий демо-пользователь.
  router.on('POST', '/api/auth/login', () => json({ token: token(), user: userView(currentUser(db)), refreshToken: null }), { anonymous: true });
  router.on('POST', '/api/auth/refresh', () => error(401, 'Сессия истекла — войдите снова'), { anonymous: true });
  router.on('POST', '/api/auth/logout', () => noContent(), { anonymous: true });
  router.on('GET', '/api/auth/me', ({ user }) => json(userView(user)), { role: 'Member' });
  router.on('GET', '/api/auth/disciplines', () => json(knownDisciplines(db)), { anonymous: true });
  router.on(
    'POST',
    '/api/auth/register',
    () => error(400, 'В демо регистрация не нужна: вы уже вошли. Роль меняется на плашке сверху'),
    { anonymous: true },
  );

  // Профиль.
  router.on('GET', '/api/profile', ({ user }) => json(userView(user)), { role: 'Member' });
  router.on(
    'PUT',
    '/api/profile',
    ({ user, body }) => {
      const b = body as { displayName?: string; position?: string | null; email?: string | null; phone?: string | null };
      const e = displayNameError(b.displayName) ?? contactsError(b);
      if (e) return error(400, e);
      user.displayName = b.displayName!.trim();
      user.position = trimOrNull(b.position);
      user.email = trimOrNull(b.email);
      user.phone = trimOrNull(b.phone);
      journal(db, user, 'UserChanged', `${user.displayName} изменил(а) свой профиль`);
      db.emit('users', user.id);
      return json(userView(user));
    },
    { role: 'Member' },
  );
  router.on(
    'POST',
    '/api/profile/password',
    ({ user, body }) => {
      const b = body as { current?: string; new?: string };
      if (b.current !== user.password) return error(400, 'Текущий пароль неверный');
      const e = passwordError(b.new);
      if (e) return error(400, e);
      user.password = b.new!;
      return json({ token: token(), user: userView(user), refreshToken: null });
    },
    { role: 'Member' },
  );
  router.on(
    'GET',
    '/api/users/:id/card',
    ({ params }) => {
      const u = find(params.id);
      if (!u) return error(404, 'Не найдено');
      const card: UserCard = { id: u.id, displayName: u.displayName, position: u.position ?? null, email: u.email ?? null, phone: u.phone ?? null, disciplines: u.disciplines ?? [] };
      return json(card);
    },
    { role: 'Member' },
  );

  // Пользователи: список и заявки — координатор, создание/роль/пароль/удаление — администратор.
  router.on('GET', '/api/users', () => json([...db.users].sort((a, b) => ru(a.displayName, b.displayName)).map(userView)), { role: 'Operator' });
  router.on('GET', '/api/users/pending', () => json(db.users.filter((u) => u.isPending).sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? '')).map(userView)), {
    role: 'Operator',
  });
  router.on(
    'POST',
    '/api/users/:id/approve',
    ({ user, params, body }) => {
      const u = find(params.id);
      if (!u) return error(404, 'Не найдено');
      if (!u.isPending) return error(400, 'Заявки нет: пользователь уже подтверждён');
      const requested = (body as { disciplines?: string[] } | undefined)?.disciplines ?? u.disciplines;
      const { known, unknown } = canonical(db, requested);
      if (unknown.length) return error(400, `Нет таких разделов: ${unknown.join(', ')}`);
      u.isPending = false;
      u.disciplines = known;
      journal(db, user, 'UserChanged', `Подтверждена заявка ${u.displayName} (${u.login})`);
      db.emit('users', u.id);
      return json(userView(u));
    },
    { role: 'Operator' },
  );
  router.on(
    'POST',
    '/api/users/:id/reject',
    ({ user, params }) => {
      const u = find(params.id);
      if (!u) return error(404, 'Не найдено');
      if (!u.isPending) return error(400, 'Заявки нет: пользователь уже подтверждён');
      db.users.splice(db.users.indexOf(u), 1);
      journal(db, user, 'UserChanged', `Отклонена заявка ${u.displayName} (${u.login})`);
      db.emit('users', u.id);
      return noContent();
    },
    { role: 'Operator' },
  );
  router.on(
    'PUT',
    '/api/users/:id/disciplines',
    ({ user, params, body }) => {
      const u = find(params.id);
      if (!u) return error(404, 'Не найдено');
      const { known, unknown } = canonical(db, body as string[]);
      if (unknown.length) return error(400, `Нет таких разделов: ${unknown.join(', ')}`);
      u.disciplines = known;
      journal(db, user, 'UserChanged', `Разделы пользователя ${u.displayName}: ${known.join(', ') || 'нет'}`);
      db.emit('users', u.id);
      return json(userView(u));
    },
    { role: 'Operator' },
  );
  router.on(
    'PUT',
    '/api/users/:id/contacts',
    ({ user, params, body }) => {
      const b = body as { displayName?: string; position?: string | null; email?: string | null; phone?: string | null };
      const e = displayNameError(b.displayName) ?? contactsError(b);
      if (e) return error(400, e);
      const u = find(params.id);
      if (!u) return error(404, 'Не найдено');
      if (user.role !== 'Admin' && u.id !== user.id && (u.role === 'Admin' || u.role === 'Operator'))
        return error(403, 'Данные администратора и координатора меняет администратор');
      u.displayName = b.displayName!.trim();
      u.position = trimOrNull(b.position);
      u.email = trimOrNull(b.email);
      u.phone = trimOrNull(b.phone);
      journal(db, user, 'UserChanged', `Изменены имя и контакты пользователя ${u.displayName} (${u.login})`);
      db.emit('users', u.id);
      return json(userView(u));
    },
    { role: 'Operator' },
  );
  router.on(
    'POST',
    '/api/users/bulk',
    ({ user, body }) => {
      const b = body as { ids?: string[]; action: 'AddDiscipline' | 'RemoveDiscipline' | 'Disable' | 'Enable'; discipline?: string };
      const byDiscipline = b.action === 'AddDiscipline' || b.action === 'RemoveDiscipline';
      if (!byDiscipline && user.role !== 'Admin') return error(403, 'Отключает и включает пользователей администратор');
      let discipline: string | null = null;
      if (byDiscipline) {
        if (!b.discipline?.trim()) return error(400, 'Укажите раздел');
        const { known, unknown } = canonical(db, [b.discipline]);
        if (unknown.length) return error(400, `Нет такого раздела: ${b.discipline.trim()}`);
        discipline = known[0];
      }
      const ids = new Set(b.ids ?? []);
      const users = db.users.filter((u) => ids.has(u.id)).sort((x, y) => ru(x.displayName, y.displayName));
      let activeAdmins = db.users.filter((u) => u.role === 'Admin' && !u.isDisabled && !u.isPending).length;
      const changed: DemoUser[] = [];
      const skipped: string[] = [];
      for (const u of users) {
        const ds = u.disciplines ?? [];
        if (u.isPending) skipped.push(`${u.displayName}: заявка ещё не подтверждена`);
        else if (b.action === 'AddDiscipline' && !ds.includes(discipline!)) {
          u.disciplines = [...ds, discipline!];
          changed.push(u);
        } else if (b.action === 'RemoveDiscipline' && ds.includes(discipline!)) {
          u.disciplines = ds.filter((d) => d !== discipline);
          changed.push(u);
        } else if (b.action === 'Disable' && !u.isDisabled) {
          if (u.id === user.id) skipped.push(`${u.displayName}: нельзя отключить себя`);
          else if (u.role === 'Admin' && activeAdmins <= 1) skipped.push(`${u.displayName}: последний активный администратор`);
          else {
            if (u.role === 'Admin') activeAdmins--;
            u.isDisabled = true;
            changed.push(u);
          }
        } else if (b.action === 'Enable' && u.isDisabled) {
          u.isDisabled = false;
          changed.push(u);
        }
      }
      if (changed.length) {
        const what = { AddDiscipline: `добавлен раздел ${discipline}`, RemoveDiscipline: `убран раздел ${discipline}`, Disable: 'отключены', Enable: 'включены' }[b.action];
        journal(db, user, 'UserChanged', `Пользователи (${changed.length}): ${what} — ${changed.map((u) => u.displayName).join(', ')}`);
        db.emit('users');
      }
      return json({ changed: changed.length, skipped });
    },
    { role: 'Operator' },
  );
  router.on(
    'POST',
    '/api/users',
    ({ user, body }) => {
      const b = body as { login?: string; displayName?: string; role: UserRole; password?: string };
      const e = loginError(b.login) ?? displayNameError(b.displayName) ?? passwordError(b.password);
      if (e) return error(400, e);
      const login = b.login!.trim().toLowerCase();
      if (db.users.some((u) => u.login === login)) return error(409, `Логин «${login}» уже занят`);
      const u: DemoUser = {
        id: db.rng.uuid(),
        login,
        displayName: b.displayName!.trim(),
        role: b.role,
        isDisabled: false,
        lastLoginAt: null,
        isPending: false,
        position: null,
        email: null,
        phone: null,
        disciplines: [],
        createdAt: db.now().toISOString(),
        password: b.password!,
      };
      db.users.push(u);
      journal(db, user, 'UserChanged', `Добавлен пользователь ${u.displayName} (${u.login}), роль ${u.role}`);
      db.emit('users', u.id);
      return json(userView(u), 201);
    },
    { role: 'Admin' },
  );
  router.on(
    'PUT',
    '/api/users/:id',
    ({ user, params, body }) => {
      const b = body as { displayName?: string; role: UserRole; isDisabled: boolean };
      if (!b.displayName?.trim()) return error(400, 'Укажите имя');
      const u = find(params.id);
      if (!u) return error(404, 'Не найдено');
      const losesAdmin = u.role === 'Admin' && !u.isDisabled && (b.role !== 'Admin' || b.isDisabled);
      if (losesAdmin && isLastActiveAdmin(db, u.id)) return error(409, lastAdmin);
      u.displayName = b.displayName.trim();
      u.role = b.role;
      u.isDisabled = b.isDisabled;
      journal(db, user, 'UserChanged', `Изменён пользователь ${u.displayName}: роль ${u.role}${u.isDisabled ? ', отключён' : ''}`);
      db.emit('users', u.id);
      return json(userView(u));
    },
    { role: 'Admin' },
  );
  router.on(
    'POST',
    '/api/users/:id/password',
    ({ user, params, body }) => {
      const e = passwordError((body as { password?: string }).password);
      if (e) return error(400, e);
      const u = find(params.id);
      if (!u) return error(404, 'Не найдено');
      u.password = (body as { password: string }).password;
      journal(db, user, 'UserChanged', `Сброшен пароль пользователя ${u.displayName}`);
      return noContent();
    },
    { role: 'Admin' },
  );
  router.on(
    'DELETE',
    '/api/users/:id',
    ({ user, params }) => {
      const u = find(params.id);
      if (!u) return error(404, 'Не найдено');
      if (Object.values(db.demoUsers).includes(u.id)) return error(409, 'Демо-пользователя удалить нельзя — он нужен для переключения ролей');
      if (u.role === 'Admin' && !u.isDisabled && isLastActiveAdmin(db, u.id)) return error(409, lastAdmin);
      db.users.splice(db.users.indexOf(u), 1);
      journal(db, user, 'UserChanged', `Удалён пользователь ${u.displayName} (${u.login})`);
      db.emit('users', u.id);
      return noContent();
    },
    { role: 'Admin' },
  );

  // Общие настройки: читают все сотрудники (нужны «Обзору»), правит администратор.
  router.on('GET', '/api/settings', () => json(db.settings));
  router.on(
    'PUT',
    '/api/settings',
    ({ user, body }) => {
      db.settings = { ...db.settings, ...(body as GeneralSettings) };
      journal(db, user, 'SettingsChanged', 'Изменены общие настройки');
      db.emit('settings');
      return json(db.settings);
    },
    { role: 'Admin' },
  );

  // Сервер и модули.
  router.on('GET', '/api/server', () => json(serverStats(db)), { role: 'Operator' });
  router.on('GET', '/api/modules', () => json(moduleViews), { role: 'Member' });

  // Справочник именования моделей.
  router.on('GET', '/api/naming', () => json(db.naming), { role: 'Operator' });
  router.on('GET', '/api/naming/defaults', () => json(namingDefaults()), { role: 'Operator' });
  router.on(
    'POST',
    '/api/naming/preview',
    ({ body }) => {
      const b = body as { config?: NamingConfig | null; names?: string[] };
      const config = b.config ?? db.naming;
      const errors = validateNaming(config);
      if (errors.length) return error(400, errors.join('; '), { errors });
      return json((b.names ?? []).filter((n) => n?.trim()).slice(0, 2000).map((n) => ({ name: n.trim(), result: parseModelName(config, n.trim()) })));
    },
    { role: 'Operator' },
  );
  router.on('GET', '/api/naming/models', () => json(db.knownModels?.() ?? []), { role: 'Operator' });
  router.on(
    'PUT',
    '/api/naming',
    ({ user, body }) => {
      const config = body as NamingConfig;
      const errors = validateNaming(config);
      if (errors.length) return error(400, errors.join('; '), { errors });
      db.naming = config;
      journal(db, user, 'CatalogChanged', `Изменён справочник именования моделей: записей ${config.entries.length}`);
      return json(config);
    },
    { role: 'Admin' },
  );

  // Быстрый поиск: источники модулей, не больше 5 на вид (GlobalSearch.PerKind).
  db.search.push((q, user) => {
    if (user.role !== 'Admin') return [];
    const s = q.toLowerCase();
    return db.users
      .filter((u) => !u.isPending && (u.displayName.toLowerCase().includes(s) || u.login.includes(s)))
      .sort((a, b) => ru(a.displayName, b.displayName))
      .map((u): SearchHit => ({ kind: 'user', title: u.displayName, subtitle: u.login, link: `/admin/users?q=${u.login}` }));
  });
  router.on(
    'GET',
    '/api/search',
    ({ user, query }) => {
      const q = (query.get('q') ?? '').trim();
      if (q.length < 2 && !(q.length > 0 && /^\d+$/.test(q))) return json([]);
      const hits = db.search.flatMap((source) => source(q, user));
      const perKind = new Map<string, number>();
      return json(hits.filter((h) => (perKind.set(h.kind, (perKind.get(h.kind) ?? 0) + 1).get(h.kind) ?? 0) <= 5));
    },
    { role: 'Member' },
  );
}
