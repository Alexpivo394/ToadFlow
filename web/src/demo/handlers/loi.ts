import type {
  AnalyticsFilters,
  AnalyticsModelRow,
  AnalyticsOverview,
  AnalyticsParameterRow,
  CheckProfile,
  GroupStats,
  LoiJobResult,
  LoiProfileDetails,
  LoiProfileSummary,
  LoiRoutingPreviewRow,
  LoiScheduleSettings,
  ModelHistory,
  OverviewTile,
  TrendPoint,
} from '../../api/types';
import { createRng } from '../db/rng';
import { journal } from '../db/journal';
import { DAY_MS, MSK_OFFSET_MS } from '../db/time';
import type { DemoDb, DemoJob, DemoModel } from '../db/types';
import { modelNameFromPath, parseModelName } from '../naming';
import type { Runtime } from '../runtime';
import { hash, modelKey, recordCheck, type DemoLoiCheck, type DemoLoiProfile } from '../seed/loi';
import { error, json, noContent, text } from '../server/http';
import { userName } from './export';
import { countByDay } from './overview';

// LOI: профили, каталоги, маршрутизация профилей, аналитика заполнения.
// Сверка с сервером: Loi/LoiEndpoints.cs, Loi/ProfileRouting.cs, Loi/Analytics/AnalyticsQueryEndpoints.cs, AnalyticsAdminEndpoints.cs, LoiOverview.cs.

const none = '(нет)';
const ratio = (part: number, total: number) => (total === 0 ? null : part / total);

/** Где модель стоит в аналитике: разбор имени и ручная поправка (CheckRecorder.PlaceAsync). */
function place(db: DemoDb, m: DemoModel) {
  const key = modelKey(m);
  const o = db.loi.overrides.find((x) => x.modelKey === key || (x.byName && x.modelName.toLowerCase() === modelNameFromPath(m.name).toLowerCase()));
  const parsed = parseModelName(db.naming, m.path);
  return {
    customer: o?.customer ?? parsed.customer,
    object: o?.object ?? parsed.object,
    discipline: o?.discipline ?? parsed.discipline,
    part: o?.part ?? parsed.part,
    fields: parsed.fields,
  };
}

interface Light {
  check: DemoLoiCheck;
  model: DemoModel;
  key: string;
  customer: string | null;
  object: string | null;
  discipline: string | null;
  part: string | null;
  fields: Record<string, string>;
  profileName: string;
  fingerprint: string;
  values: number;
  filled: number;
  completeElements: number;
}

/** Правила и параметры проверки — детерминированно из самой проверки (вместо loi_check_rules/parameters). */
export function checkDetails(db: DemoDb, check: DemoLoiCheck) {
  const profile = db.loi.profiles.find((p) => p.id === check.profileId)!;
  const r = createRng(hash(check.id));
  const rules = profile.profile.Rules.map((rule, position) => {
    const elements = Math.max(4, Math.round((check.elements / profile.profile.Rules.length) * (0.5 + r.next())));
    const parameters = rule.Parameters.map((name) => {
      const total = elements;
      const rate = Math.max(0, Math.min(1, check.fill + r.gaussian(0, 0.12)));
      const filled = Math.round(total * rate);
      const missing = r.chance(0.15) ? Math.round((total - filled) * r.next()) : 0;
      return { name, filled, empty: total - filled - missing, missing, total, fillRate: ratio(filled, total) };
    });
    const values = parameters.reduce((s, p) => s + p.total, 0);
    const filled = parameters.reduce((s, p) => s + p.filled, 0);
    const completeElements = Math.round(elements * Math.max(0, Math.min(...parameters.map((p) => p.fillRate ?? 0)) - 0.02));
    return {
      position,
      title: rule.Title,
      elements,
      completeElements,
      completeness: ratio(completeElements, elements),
      values,
      filled,
      empty: parameters.reduce((s, p) => s + p.empty, 0),
      missing: parameters.reduce((s, p) => s + p.missing, 0),
      fillRate: ratio(filled, values),
      parameters,
    };
  });
  return { profile, rules };
}

const fingerprint = (p: DemoLoiProfile) => hash(JSON.stringify(p.profile)).toString(16).padStart(8, '0');

const lightCache = new WeakMap<DemoLoiCheck, { key: string; value: Light }>();

/** Проверка с итогами и местом модели; считается один раз, пока не поменялись профиль, справочник или поправки. */
function light(db: DemoDb, check: DemoLoiCheck): Light {
  const profile = db.loi.profiles.find((p) => p.id === check.profileId);
  const key = `${profile?.updatedAt}|${db.naming.entries.length}|${db.loi.overrides.length}|${db.loi.overrides.map((o) => o.updatedAt).join()}`;
  const cached = lightCache.get(check);
  if (cached?.key === key) return cached.value;
  const value = computeLight(db, check);
  lightCache.set(check, { key, value });
  return value;
}

function computeLight(db: DemoDb, check: DemoLoiCheck): Light {
  const model = db.models.find((m) => m.id === check.modelId)!;
  const { profile, rules } = checkDetails(db, check);
  return {
    check,
    model,
    key: modelKey(model),
    ...place(db, model),
    profileName: profile.name,
    fingerprint: fingerprint(profile),
    values: rules.reduce((s, x) => s + x.values, 0),
    filled: rules.reduce((s, x) => s + x.filled, 0),
    completeElements: rules.reduce((s, x) => s + x.completeElements, 0),
  };
}

function row(latest: Light, previous: Light | null): AnalyticsModelRow {
  return {
    modelKey: latest.key,
    modelName: modelNameFromPath(latest.model.name),
    modelPath: latest.model.path,
    customer: latest.customer,
    object: latest.object,
    discipline: latest.discipline,
    part: latest.part,
    checkedAt: latest.check.checkedAt,
    source: latest.check.source,
    profileName: latest.profileName,
    elements: latest.check.elements,
    fillRate: ratio(latest.filled, latest.values),
    completeness: ratio(latest.completeElements, latest.check.elements),
    previousFillRate: previous ? ratio(previous.filled, previous.values) : null,
    profileChanged: previous !== null && previous.fingerprint !== latest.fingerprint,
    fields: latest.fields,
  };
}

/** Состояние аналитики под фильтром (StateAsync): проверки в периоде, последние по моделям и строки моделей. */
function state(db: DemoDb, q: URLSearchParams) {
  const value = (k: string) => {
    const v = q.get(k);
    return !v?.trim() || v === none ? null : v;
  };
  const isNone = (k: string) => q.get(k) === none;
  const to = q.get('to');
  const from = q.get('from');
  const search = q.get('search')?.trim().toLowerCase();
  const source = q.get('source');
  let checks = db.loi.checks.filter((c) => !to || Date.parse(c.checkedAt) <= Date.parse(to)).map((c) => light(db, c));
  const match = (k: 'customer' | 'object' | 'discipline' | 'part') => (l: Light) => (value(k) ? l[k] === value(k) : isNone(k) ? l[k] === null : true);
  checks = checks.filter(
    (l) =>
      match('customer')(l) && match('object')(l) && match('discipline')(l) && match('part')(l) &&
      (!value('profile') || l.profileName === value('profile')) &&
      (!source || l.check.source === source) &&
      (!search || l.model.name.toLowerCase().includes(search)),
  );
  for (const f of q.getAll('field')) {
    const [name, v] = f.split('=', 2).map((x) => x?.trim());
    if (!name || !v) continue;
    checks = checks.filter((l) => (v === none ? !(name in l.fields) : l.fields[name]?.toLowerCase() === v.toLowerCase()));
  }
  const inPeriod = from ? checks.filter((l) => Date.parse(l.check.checkedAt) >= Date.parse(from)) : checks;
  const byModel = new Map<string, Light[]>();
  for (const l of checks) (byModel.get(l.key) ?? byModel.set(l.key, []).get(l.key)!).push(l);
  const latest: Light[] = [];
  const rows: AnalyticsModelRow[] = [];
  for (const list of byModel.values()) {
    list.sort((a, b) => b.check.checkedAt.localeCompare(a.check.checkedAt));
    if (from && Date.parse(list[0].check.checkedAt) < Date.parse(from)) continue;
    latest.push(list[0]);
    rows.push(row(list[0], list[1] ?? null));
  }
  return { inPeriod, latest, rows };
}

const ru = (a: string | null, b: string | null) => (a ?? '').localeCompare(b ?? '', 'ru');

function group(latest: Light[], key: (l: Light) => string | null): GroupStats[] {
  const groups = new Map<string | null, Light[]>();
  for (const l of latest) (groups.get(key(l)) ?? groups.set(key(l), []).get(key(l))!).push(l);
  return [...groups]
    .map(([k, g]) => ({
      key: k,
      customer: g.find((x) => x.customer)?.customer ?? null,
      models: g.length,
      fillRate: ratio(g.reduce((s, x) => s + x.filled, 0), g.reduce((s, x) => s + x.values, 0)),
      completeness: ratio(g.reduce((s, x) => s + x.completeElements, 0), g.reduce((s, x) => s + x.check.elements, 0)),
    }))
    .sort((a, b) => (a.fillRate ?? 2) - (b.fillRate ?? 2));
}

function trend(checks: Light[], bucket: (at: string) => string, series: (l: Light) => string | null): TrendPoint[] {
  const groups = new Map<string, Light[]>();
  for (const l of checks) {
    const k = `${bucket(l.check.checkedAt)}\u0000${series(l) ?? ''}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(l);
  }
  return [...groups]
    .map(([k, g]) => {
      const [b, s] = k.split('\u0000');
      return {
        bucket: b,
        series: series(g[0]) === null ? null : s,
        checks: g.length,
        fillRate: ratio(g.reduce((x, l) => x + l.filled, 0), g.reduce((x, l) => x + l.values, 0)),
        completeness: ratio(g.reduce((x, l) => x + l.completeElements, 0), g.reduce((x, l) => x + l.check.elements, 0)),
      };
    })
    .sort((a, b) => a.bucket.localeCompare(b.bucket));
}

function parameters(db: DemoDb, latest: Light[], top: number | null): AnalyticsParameterRow[] {
  const byName = new Map<string, { checkId: string; model: string; filled: number; empty: number; missing: number }[]>();
  for (const l of latest)
    for (const rule of checkDetails(db, l.check).rules)
      for (const p of rule.parameters) (byName.get(p.name) ?? byName.set(p.name, []).get(p.name)!).push({ checkId: l.check.id, model: modelNameFromPath(l.model.name), ...p });
  const rows = [...byName].map(([name, list]): AnalyticsParameterRow => {
    const total = list.reduce((s, p) => s + p.filled + p.empty + p.missing, 0);
    const perModel = new Map<string, { model: string; filled: number; total: number }>();
    for (const p of list) {
      const m = perModel.get(p.checkId) ?? { model: p.model, filled: 0, total: 0 };
      m.filled += p.filled;
      m.total += p.filled + p.empty + p.missing;
      perModel.set(p.checkId, m);
    }
    const worst = [...perModel.values()]
      .map((m) => ({ model: m.model, rate: ratio(m.filled, m.total) ?? 1 }))
      .filter((m) => m.rate < 1)
      .sort((a, b) => a.rate - b.rate)
      .slice(0, 3)
      .map((m) => m.model);
    return {
      name,
      models: perModel.size,
      total,
      filled: list.reduce((s, p) => s + p.filled, 0),
      empty: list.reduce((s, p) => s + p.empty, 0),
      missing: list.reduce((s, p) => s + p.missing, 0),
      fillRate: ratio(list.reduce((s, p) => s + p.filled, 0), total),
      worstModels: worst,
    };
  });
  const sorted = rows.filter((r) => r.total > 0).sort((a, b) => (a.fillRate ?? 0) - (b.fillRate ?? 0) || b.total - a.total);
  return top === null ? sorted : sorted.slice(0, top);
}

/** Итог LOI у задания: из проверки, записанной по нему. */
export function loiResult(db: DemoDb, job: DemoJob): LoiJobResult | null {
  const check = db.loi.checks.find((c) => c.jobId === job.id);
  if (!check) return null;
  const l = light(db, check);
  const { rules } = checkDetails(db, check);
  return {
    version: 1,
    modelName: modelNameFromPath(l.model.name),
    modelPath: l.model.path,
    profileName: l.profileName,
    profileFingerprint: l.fingerprint,
    viewName: 'Navisworks',
    checkedAt: check.checkedAt,
    durationSeconds: job.startedAt && job.finishedAt ? (Date.parse(job.finishedAt) - Date.parse(job.startedAt)) / 1000 : 60,
    reportPath: `\\\\fs-01\\LOI\\${l.object ?? 'Без объекта'}\\${check.checkedAt.slice(0, 10)}\\${modelNameFromPath(l.model.name)}.xlsx`,
    elements: check.elements,
    completeElements: l.completeElements,
    completeness: ratio(l.completeElements, check.elements),
    values: l.values,
    filled: l.filled,
    empty: rules.reduce((s, r) => s + r.empty, 0),
    missing: rules.reduce((s, r) => s + r.missing, 0),
    fillRate: ratio(l.filled, l.values),
    rules: rules.map(({ position, ...r }) => {
      void position;
      return r;
    }),
  };
}

function summary(db: DemoDb, p: DemoLoiProfile): LoiProfileSummary {
  return {
    id: p.id,
    name: p.name,
    group: p.group,
    ruleCount: p.profile.Rules.length,
    viewName: p.profile.ViewName,
    worksetKeyword: p.profile.WorksetKeyword,
    updatedAt: p.updatedAt,
    updatedBy: userName(db, p.updatedBy) ?? '—',
    problems: p.profile.Rules.filter((r) => r.Parameters.length === 0).map((r) => `Правило «${r.Title}»: не выбраны параметры`),
  };
}

function loiTile(db: DemoDb): OverviewTile | null {
  const latestFill = (to: number | null) => {
    const q = new URLSearchParams();
    if (to !== null) q.set('to', new Date(to).toISOString());
    const s = state(db, q);
    return { rate: ratio(s.latest.reduce((x, l) => x + l.filled, 0), s.latest.reduce((x, l) => x + l.values, 0)), objects: new Set(s.latest.map((l) => l.object).filter(Boolean)).size };
  };
  const now = db.now().getTime();
  const current = latestFill(null);
  if (current.rate === null) return { module: 'loi', value: '—', label: 'данных пока нет', trend: null, lines: [], link: '/loi/analytics' };
  const week = latestFill(now - 7 * DAY_MS);
  const change = week.rate === null ? null : Math.round((current.rate - week.rate) * 100);
  const checkedDay = db.jobs.filter((j) => j.moduleKind === 'loi' && j.finishedAt && Date.parse(j.finishedAt) >= now - DAY_MS && (j.status === 'Succeeded' || j.status === 'Warning')).length;
  const series = countByDay(db, []).map((_, i, all) => {
    const end = Date.UTC(new Date(now + MSK_OFFSET_MS).getUTCFullYear(), new Date(now + MSK_OFFSET_MS).getUTCMonth(), new Date(now + MSK_OFFSET_MS).getUTCDate()) - MSK_OFFSET_MS - (all.length - 2 - i) * DAY_MS;
    const r = latestFill(Math.min(end, now)).rate;
    return r === null ? 0 : Math.round(r * 1000) / 10;
  });
  return {
    module: 'loi',
    value: `${Math.round(current.rate * 100)} %`,
    label: 'заполнено',
    trend: change === null ? null : change > 0 ? `▲ ${change}` : change < 0 ? `▼ ${-change}` : '0',
    lines: [`объектов: ${current.objects}`],
    link: '/loi/analytics',
    series,
    highlight: checkedDay === 0 ? null : `${checkedDay % 10 === 1 && checkedDay % 100 !== 11 ? 'проверена' : 'проверено'} ${checkedDay} ${checkedDay % 10 === 1 && checkedDay % 100 !== 11 ? 'модель' : [2, 3, 4].includes(checkedDay % 10) && ![12, 13, 14].includes(checkedDay % 100) ? 'модели' : 'моделей'}`,
  };
}

function choose(db: DemoDb, s: LoiScheduleSettings, name: string, path: string): { profileId: string | null; discipline: string | null; via: LoiRoutingPreviewRow['via'] } {
  const model = modelNameFromPath(name).toLowerCase();
  const exception = s.modelProfiles.find((m) => modelNameFromPath(m.model).toLowerCase() === model);
  if (exception) return { profileId: exception.profileId, discipline: null, via: 'Model' };
  if (s.profileId) return { profileId: s.profileId, discipline: null, via: 'Schedule' };
  const known = db.models.find((m) => (path && m.path.toLowerCase() === path.toLowerCase()) || modelNameFromPath(m.name).toLowerCase() === model);
  const discipline = known ? place(db, known).discipline : parseModelName(db.naming, path || name).discipline;
  const routed = discipline ? s.disciplines.find((d) => d.discipline.trim().toLowerCase() === discipline.toLowerCase()) : undefined;
  if (routed) return { profileId: routed.profileId, discipline, via: 'Discipline' };
  return s.fallbackProfileId ? { profileId: s.fallbackProfileId, discipline, via: 'Fallback' } : { profileId: null, discipline, via: 'None' };
}

export function registerLoi({ db, router }: Runtime): void {
  db.resultFor.loi = loiResult;
  db.onJobFinished.push((d, job) => {
    if (job.moduleKind === 'loi' && (job.status === 'Succeeded' || job.status === 'Warning') && d.loi.analytics.enabled) recordCheck(d, job);
  });
  db.overview.push({ module: 'loi', tile: loiTile });

  const find = (id: string) => db.loi.profiles.find((p) => p.id === id);
  router.on('GET', '/api/loi/profiles', () => json([...db.loi.profiles].sort((a, b) => ru(a.group, b.group) || ru(a.name, b.name)).map((p) => summary(db, p))));
  router.on('GET', '/api/loi/profiles/:id', ({ params }) => {
    const p = find(params.id);
    if (!p) return error(404, 'Не найдено');
    const details: LoiProfileDetails = { id: p.id, name: p.name, group: p.group, updatedAt: p.updatedAt, updatedBy: userName(db, p.updatedBy) ?? '—', profile: p.profile, problems: summary(db, p).problems };
    return json(details);
  });
  router.on('GET', '/api/loi/profiles/:id/file', ({ params }) => {
    const p = find(params.id);
    if (!p) return error(404, 'Не найдено');
    return text(JSON.stringify({ Profiles: [{ ...p.profile, Models: [], IsEnabled: true }] }, null, 2), 'application/json', `${p.name.replace(/[<>:"/\\|?*]/g, '_')}.json`);
  });
  const save = (userId: string, id: string | null, body: unknown) => {
    const b = body as { profile?: CheckProfile; group?: string | null };
    if (!b.profile || !Array.isArray(b.profile.Rules)) return error(400, 'Профиль не прочитан: нет правил');
    const name = (b.profile.Name ?? '').trim();
    const group = (b.group ?? '').trim();
    if (!name) return error(400, 'Укажите название профиля');
    if (db.loi.profiles.some((p) => p.group === group && p.name === name && p.id !== id))
      return error(409, group ? `В группе «${group}» уже есть профиль «${name}»` : `Профиль «${name}» без группы уже есть`);
    let p = id ? find(id) : undefined;
    if (id && !p) return error(404, 'Не найдено');
    if (!p) db.loi.profiles.push((p = { id: db.rng.uuid(), name, group, profile: b.profile, updatedAt: '', updatedBy: userId }));
    Object.assign(p, { name, group, profile: { ...b.profile, Name: name, Models: [], IsEnabled: true }, updatedAt: db.now().toISOString(), updatedBy: userId });
    journal(db, db.users.find((u) => u.id === userId)!, 'CatalogChanged', `${id ? 'Изменён' : 'Добавлен'} профиль проверки LOI «${p.group ? `${p.group} / ` : ''}${p.name}»`);
    db.emit('loi-profiles', p.id);
    return json(summary(db, p), id ? 200 : 201);
  };
  router.on('POST', '/api/loi/profiles', ({ user, body }) => save(user.id, null, body), { role: 'Operator' });
  router.on('PUT', '/api/loi/profiles/:id', ({ user, params, body }) => save(user.id, params.id, body), { role: 'Operator' });
  router.on(
    'DELETE',
    '/api/loi/profiles/:id',
    ({ user, params }) => {
      const p = find(params.id);
      if (!p) return error(404, 'Не найдено');
      const used = db.schedules.some((s) => {
        const ls = s.moduleSettings as LoiScheduleSettings;
        return s.moduleKind === 'loi' && (ls.profileId === p.id || ls.fallbackProfileId === p.id || ls.disciplines?.some((d) => d.profileId === p.id) || ls.modelProfiles?.some((m) => m.profileId === p.id));
      });
      if (used) return error(409, 'Профиль используется в расписаниях — сначала поменяйте его там');
      db.loi.profiles.splice(db.loi.profiles.indexOf(p), 1);
      journal(db, user, 'CatalogChanged', `Удалён профиль проверки LOI «${p.name}»`);
      return noContent();
    },
    { role: 'Operator' },
  );
  router.on(
    'POST',
    '/api/loi/profiles/import',
    ({ user, body }) => {
      const b = body as { json?: string; group?: string | null };
      let profiles: CheckProfile[];
      try {
        const parsed = JSON.parse(b.json ?? '') as { Profiles?: CheckProfile[] } | CheckProfile;
        profiles = 'Profiles' in parsed && Array.isArray(parsed.Profiles) ? parsed.Profiles : 'Rules' in parsed ? [parsed as CheckProfile] : [];
      } catch (e) {
        return error(400, `Файл не прочитан: ${e instanceof Error ? e.message : 'не JSON'}`);
      }
      if (profiles.length === 0) return error(400, 'В файле нет профилей');
      const group = (b.group ?? '').trim();
      const taken = new Set(db.loi.profiles.filter((p) => p.group === group).map((p) => p.name));
      const created = profiles.map((profile) => {
        let name = profile.Name?.trim() || 'Профиль';
        for (let n = 2; taken.has(name); n++) name = `${profile.Name?.trim() || 'Профиль'} (${n})`;
        taken.add(name);
        const p: DemoLoiProfile = { id: db.rng.uuid(), name, group, profile: { ...profile, Name: name, Models: [], IsEnabled: true }, updatedAt: db.now().toISOString(), updatedBy: user.id };
        db.loi.profiles.push(p);
        return p;
      });
      journal(db, user, 'CatalogChanged', `Загружены профили проверки LOI из файла ParamChecker: ${created.map((p) => `«${p.name}»`).join(', ')}`);
      return json({ created: created.map((p) => summary(db, p)), warnings: [] });
    },
    { role: 'Operator' },
  );
  router.on(
    'PUT',
    '/api/loi/profile-groups',
    ({ user, body }) => {
      const from = ((body as { from?: string }).from ?? '').trim();
      const to = ((body as { to?: string }).to ?? '').trim();
      if (from === to) return noContent();
      const moving = db.loi.profiles.filter((p) => p.group === from);
      if (moving.length === 0) return error(404, 'Не найдено');
      const taken = new Set(db.loi.profiles.filter((p) => p.group === to).map((p) => p.name));
      const clashes = moving.map((p) => p.name).filter((n) => taken.has(n)).sort();
      if (clashes.length) return error(409, `В группе «${to || 'без группы'}» уже есть профили: ${clashes.join(', ')}`);
      for (const p of moving) p.group = to;
      journal(db, user, 'CatalogChanged', `Группа профилей LOI «${from || 'без группы'}» → «${to || 'без группы'}»: профилей ${moving.length}`);
      return noContent();
    },
    { role: 'Operator' },
  );
  router.on('GET', '/api/loi/catalog', () => {
    const years = [...new Set(db.agents.filter((a) => a.state !== 'Disabled').flatMap((a) => a.limits.filter((l) => l.maxInstances > 0).map((l) => l.year)))].sort();
    return json({
      catalogs: [...db.loi.catalogs].sort((a, b) => b.revitYear - a.revitYear).map((c) => ({ revitYear: c.revitYear, updatedAt: c.updatedAt, categories: c.catalog.categories.length, parameters: c.catalog.parameters.length, hasSharedParameterFile: c.catalog.hasSharedParameterFile })),
      agentYears: years,
    });
  });
  router.on('GET', '/api/loi/catalog/:year', ({ params }) => {
    const c = db.loi.catalogs.find((x) => x.revitYear === Number(params.year));
    return c ? json(c) : error(404, 'Не найдено');
  });
  router.on(
    'POST',
    '/api/loi/catalog/refresh',
    ({ user, body }) => {
      const years = [...new Set(db.agents.flatMap((a) => a.limits.filter((l) => l.maxInstances > 0).map((l) => l.year)))];
      const year = (body as { revitYear?: number | null }).revitYear ?? Math.max(...years);
      if (!years.includes(year)) return error(409, `Нет агента 1.1 или новее с Revit ${year}`);
      const c = db.loi.catalogs.find((x) => x.revitYear === year);
      if (c) c.updatedAt = db.now().toISOString();
      journal(db, user, 'RunChanged', `Обновлён каталог категорий и параметров Revit ${year}`);
      return json({ runId: db.rng.uuid() });
    },
    { role: 'Operator' },
  );
  router.on('GET', '/api/loi/disciplines', () => {
    const fromNaming = db.naming.entries.filter((e) => e.field === 'discipline').map((e) => e.value);
    return json([...new Set([...fromNaming, ...db.models.map((m) => m.discipline)].map((d) => d.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ru')));
  });
  router.on('POST', '/api/loi/routing/preview', ({ body }) => {
    const b = body as { settings: LoiScheduleSettings; scheduleId?: string | null; models: { name: string; modelPath: string }[] };
    const models = [...(b.models ?? [])];
    const schedule = b.scheduleId ? db.schedules.find((s) => s.id === b.scheduleId) : null;
    if (schedule) for (const m of db.models.filter((x) => schedule.selection.folders.some((f) => f.folderPath === x.folder))) models.push({ name: m.name, modelPath: m.path });
    const seen = new Set<string>();
    const rows: LoiRoutingPreviewRow[] = [];
    for (const m of models.sort((a, b2) => a.name.localeCompare(b2.name, 'ru'))) {
      const key = (m.modelPath || m.name).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const c = choose(db, b.settings, m.name, m.modelPath);
      rows.push({ name: m.name, modelPath: m.modelPath, discipline: c.discipline, profileId: c.profileId, profileName: c.profileId ? (find(c.profileId)?.name ?? null) : null, via: c.via });
    }
    return json(rows);
  });

  // Аналитика: чтение открыто проектировщику (MapMemberEndpoints), правка — администратору.
  const member = { role: 'Member' as const };
  router.on('GET', '/api/loi/analytics/settings', () => json(db.loi.analytics), member);
  router.on(
    'PUT',
    '/api/loi/analytics/settings',
    ({ user, body }) => {
      const b = body as { enabled: boolean; retentionYears: number };
      if (b.retentionYears < 0 || b.retentionYears > 100) return error(400, 'Срок хранения аналитики — от 0 (всегда) до 100 лет');
      db.loi.analytics = { enabled: b.enabled, retentionYears: b.retentionYears };
      journal(db, user, 'SettingsChanged', `Аналитика LOI: ${b.enabled ? 'включена' : 'выключена'}`);
      return json(db.loi.analytics);
    },
    { role: 'Admin' },
  );
  router.on(
    'GET',
    '/api/loi/analytics/filters',
    () => {
      const all = db.loi.checks.map((c) => light(db, c));
      const distinct = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, 'ru'));
      const objects = new Map<string, string | null>();
      for (const l of all) if (l.object && !objects.get(l.object)) objects.set(l.object, l.customer);
      const filters: AnalyticsFilters = {
        customers: distinct(all.map((l) => l.customer)),
        objects: [...objects].map(([name, customer]) => ({ name, customer })).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
        disciplines: distinct(all.map((l) => l.discipline)),
        parts: distinct(all.map((l) => l.part)),
        profiles: distinct(all.map((l) => l.profileName)),
        first: db.loi.checks[0]?.checkedAt ?? null,
        last: db.loi.checks.at(-1)?.checkedAt ?? null,
        fields: {},
      };
      return json(filters);
    },
    member,
  );
  router.on(
    'GET',
    '/api/loi/analytics/overview',
    ({ query }) => {
      const s = state(db, query);
      const first = s.inPeriod.length ? Math.min(...s.inPeriod.map((l) => Date.parse(l.check.checkedAt))) : db.now().getTime();
      const last = s.inPeriod.length ? Math.max(...s.inPeriod.map((l) => Date.parse(l.check.checkedAt))) : db.now().getTime();
      const span = (query.get('to') ? Date.parse(query.get('to')!) : last) - (query.get('from') ? Date.parse(query.get('from')!) : first);
      const weekly = span > 62 * DAY_MS;
      const bucket = (at: string) => {
        const d = new Date(Date.parse(at) + MSK_OFFSET_MS);
        const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
        return new Date(weekly ? day - ((d.getUTCDay() + 6) % 7) * DAY_MS : day).toISOString().slice(0, 10);
      };
      const counts = new Map<string | null, number>();
      for (const l of s.latest) counts.set(l.object, (counts.get(l.object) ?? 0) + 1);
      const top = new Set([...counts].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k]) => k));
      const matrix = new Map<string, Light[]>();
      for (const l of s.latest) {
        const k = `${l.object ?? ''}\u0000${l.discipline ?? ''}`;
        (matrix.get(k) ?? matrix.set(k, []).get(k)!).push(l);
      }
      const view: AnalyticsOverview = {
        models: s.latest.length,
        checks: s.inPeriod.length,
        manualChecks: s.inPeriod.filter((l) => l.check.source === 'Manual').length,
        fillRate: ratio(s.latest.reduce((x, l) => x + l.filled, 0), s.latest.reduce((x, l) => x + l.values, 0)),
        completeness: ratio(s.latest.reduce((x, l) => x + l.completeElements, 0), s.latest.reduce((x, l) => x + l.check.elements, 0)),
        byObject: group(s.latest, (l) => l.object),
        byDiscipline: group(s.latest, (l) => l.discipline),
        matrix: [...matrix.values()].map((g) => ({ object: g[0].object, discipline: g[0].discipline, models: g.length, fillRate: ratio(g.reduce((x, l) => x + l.filled, 0), g.reduce((x, l) => x + l.values, 0)) })),
        granularity: weekly ? 'week' : 'day',
        trend: trend(s.inPeriod, bucket, () => null),
        trendByObject: trend(s.inPeriod.filter((l) => top.has(l.object)), bucket, (l) => l.object ?? none),
        worstModels: s.rows.filter((r) => r.fillRate !== null).sort((a, b) => a.fillRate! - b.fillRate!).slice(0, 10),
        worstParameters: parameters(db, s.latest, 10),
      };
      return json(view);
    },
    member,
  );
  const sortedRows = (q: URLSearchParams) => state(db, q).rows.sort((a, b) => ru(a.object, b.object) || ru(a.discipline, b.discipline) || ru(a.modelName, b.modelName));
  router.on('GET', '/api/loi/analytics/models', ({ query }) => json(sortedRows(query)), member);
  router.on('GET', '/api/loi/analytics/parameters', ({ query }) => json(parameters(db, state(db, query).latest, null)), member);
  router.on(
    'GET',
    '/api/loi/analytics/model',
    ({ query }) => {
      const key = query.get('key') ?? '';
      const checks = db.loi.checks.filter((c) => modelKey(db.models.find((m) => m.id === c.modelId)!) === key).sort((a, b) => a.checkedAt.localeCompare(b.checkedAt));
      if (checks.length === 0) return error(404, 'Не найдено');
      const lights = checks.map((c) => light(db, c));
      const latest = lights.at(-1)!;
      const details = checks.map((c) => checkDetails(db, c));
      const history: ModelHistory = {
        model: row(latest, lights.at(-2) ?? null),
        checks: lights.map((l) => ({
          id: l.check.id,
          checkedAt: l.check.checkedAt,
          source: l.check.source,
          userName: l.check.userId ? (userName(db, l.check.userId) ?? 'удалённый пользователь') : null,
          profileName: l.profileName,
          profileFingerprint: l.fingerprint,
          elements: l.check.elements,
          fillRate: ratio(l.filled, l.values),
          completeness: ratio(l.completeElements, l.check.elements),
        })),
        rules: details.flatMap((d, i) => d.rules.map((r) => ({ checkId: checks[i].id, position: r.position, title: r.title, elements: r.elements, fillRate: r.fillRate, completeness: r.completeness }))).sort((a, b) => a.position - b.position),
        parameters: details.at(-1)!.rules.flatMap((r) => r.parameters.map((p) => ({ rule: r.title, name: p.name, filled: p.filled, empty: p.empty, missing: p.missing, fillRate: p.fillRate }))).sort((a, b) => (a.fillRate ?? 1) - (b.fillRate ?? 1)),
      };
      return json(history);
    },
    member,
  );
  router.on(
    'GET',
    '/api/loi/analytics/models.csv',
    ({ query }) => {
      const csv = (v: string | null) => (v === null ? '' : /[;"\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      const pct = (v: number | null) => (v === null ? '' : (v * 100).toFixed(1).replace('.', ','));
      let out = 'Заказчик;Объект;Раздел;Часть;Модель;Путь;Проверена;Источник;Профиль;Элементов;Заполненность;Полнота;Изменение\r\n';
      for (const r of sortedRows(query))
        out +=
          [csv(r.customer), csv(r.object), csv(r.discipline), csv(r.part), csv(r.modelName), csv(r.modelPath), new Date(Date.parse(r.checkedAt)).toISOString().slice(0, 16).replace('T', ' '),
            r.source === 'Manual' ? 'вручную' : 'по расписанию', csv(r.profileName), String(r.elements), pct(r.fillRate), pct(r.completeness),
            r.fillRate !== null && r.previousFillRate !== null ? pct(r.fillRate - r.previousFillRate) : ''].join(';') + '\r\n';
      return text('\uFEFF' + out, 'text/csv', 'LOI_модели.csv');
    },
    member,
  );
  router.on(
    'POST',
    '/api/loi/analytics/reclassify',
    ({ user }) => {
      journal(db, user, 'SettingsChanged', `Аналитика LOI: модели переразобраны по справочнику (${db.models.length})`);
      return json({ models: db.models.length });
    },
    { role: 'Admin' },
  );
  router.on('GET', '/api/loi/models/overrides', ({ query }) => {
    const key = query.get('key');
    return json(db.loi.overrides.filter((o) => !key || o.modelKey === key).sort((a, b) => a.modelName.localeCompare(b.modelName, 'ru')));
  });
  router.on(
    'PUT',
    '/api/loi/models/overrides',
    ({ body }) => {
      const b = body as { modelPath: string; modelName: string; customer: string | null; object: string | null; discipline: string | null; part: string | null };
      if (!b.modelPath?.trim() && !b.modelName?.trim()) return error(400, 'Укажите модель');
      const key = (b.modelPath?.trim() || b.modelName).toLowerCase();
      const existing = db.loi.overrides.find((o) => o.modelKey === key);
      const value = { modelKey: key, modelName: modelNameFromPath(b.modelName || b.modelPath), byName: !b.modelPath?.trim(), customer: b.customer, object: b.object, discipline: b.discipline, part: b.part, updatedAt: db.now().toISOString() };
      if (existing) Object.assign(existing, value);
      else db.loi.overrides.push(value);
      return json(value);
    },
    { role: 'Admin' },
  );
  router.on(
    'DELETE',
    '/api/loi/models/overrides',
    ({ query }) => {
      const key = query.get('key');
      db.loi.overrides = db.loi.overrides.filter((o) => o.modelKey !== key);
      return noContent();
    },
    { role: 'Admin' },
  );
}
