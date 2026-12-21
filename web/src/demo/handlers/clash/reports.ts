import type { CollisionStatus, ReportArchiveView, ReportLevelView, ReportRow, ReportRunView, ReportView } from '../../../api/types';
import type { DemoDb, DemoUser } from '../../db/types';
import type { Runtime } from '../../runtime';
import type { DemoApprovedRun, DemoCollision } from '../../seed/clash';
import { error, json, noContent, text, unavailableFile } from '../../server/http';
import { apply, filterOf, isOpen, modelName, noLevel, pairKey, row, sort, type Filter } from './common';
import { checkView, snapshotsOf } from './misc';

// Отчёты по утверждённому прогону: что изменилось и что открыто, уровни, HTML по паре, текст для мессенджера, архивы.
// Сверка с сервером: Clash/Reports/ReportEndpoints.cs, RunReports.cs, ReportChatMessage.cs, ReportArchiveEndpoints.cs.

const notable: CollisionStatus[] = ['Fixed', 'Returned', 'GoneByRules', 'Unchecked'];

/** Коллизии области отчёта: изменения прогона или открытые сейчас (RunReports.Scope). */
function scope(db: DemoDb, run: DemoApprovedRun, which: string): DemoCollision[] {
  const all = db.clash.collisions.filter((c) => c.partId === run.partId);
  if (which === 'open') return all;
  return all.filter((c) => c.firstRunId === run.id || c.feed.some((f) => f.at === run.finishedAt && f.toStatus && (notable.includes(f.toStatus) || (f.toStatus === 'Active' && f.fromStatus === 'FixedPending'))));
}

function filtered(db: DemoDb, run: DemoApprovedRun, which: string, f: Filter): DemoCollision[] {
  const effective = which !== 'open' && !f.status ? { ...f, status: 'all' } : f;
  return apply(db, scope(db, run, which), effective);
}

const levelOf = (c: DemoCollision) => c.b.level ?? c.a.level ?? noLevel;

function runView(db: DemoDb, r: DemoApprovedRun): ReportRunView {
  return {
    runId: r.id,
    partId: r.partId,
    version: r.version,
    finishedAt: r.finishedAt!,
    trigger: r.trigger ?? 'schedule',
    startedBy: r.startedBy ? (db.users.find((u) => u.id === r.startedBy)?.displayName ?? null) : null,
    searchSeconds: (Date.parse(r.finishedAt!) - Date.parse(r.createdAt)) / 1000,
    summary: r.summary,
    comparable: true,
  };
}

function view(db: DemoDb, r: DemoApprovedRun): ReportView | null {
  const part = db.clash.parts.find((p) => p.id === r.partId);
  if (!part || !r.summary) return null;
  const all = db.clash.collisions.filter((c) => c.partId === part.id);
  const changed = scope(db, r, 'changes');
  const pairs = new Map<string, { a: string; b: string; open: number; new: number; returned: number; fixed: number; fake: number }>();
  for (const c of all) {
    const k = pairKey(c);
    const [a, b] = k.split(' × ');
    const p = pairs.get(k) ?? { a, b, open: 0, new: 0, returned: 0, fixed: 0, fake: 0 };
    if (isOpen(c)) p.open++;
    if (c.firstRunId === r.id) p.new++;
    if (changed.includes(c) && c.status === 'Returned') p.returned++;
    if (changed.includes(c) && c.status === 'Fixed') p.fixed++;
    if (c.status === 'Fake') p.fake++;
    pairs.set(k, p);
  }
  const disciplines = new Map<string, { open: number; new: number; returned: number; fixed: number; pairs: Set<string> }>();
  for (const [k, p] of pairs)
    for (const d of new Set([p.a, p.b])) {
      const x = disciplines.get(d) ?? { open: 0, new: 0, returned: 0, fixed: 0, pairs: new Set<string>() };
      x.open += p.open;
      x.new += p.new;
      x.returned += p.returned;
      x.fixed += p.fixed;
      x.pairs.add(k);
      disciplines.set(d, x);
    }
  const newer = db.clash.runs.filter((x) => x.partId === r.partId && x.state === 'Succeeded' && x.finishedAt! > r.finishedAt!).at(-1);
  return {
    run: runView(db, r),
    check: checkView(db, part),
    summary: r.summary,
    models: part.modelIds.map((id) => {
      const m = db.models.find((x) => x.id === id)!;
      return { name: modelName(db, id), discipline: part.disciplineOverrides[id] ?? m.discipline, uploadedAt: snapshotsOf(db, id)[0]?.extractedAt ?? null, unchecked: r.uncheckedModels.includes(id) };
    }),
    pairs: [...pairs].map(([pair, p]) => ({ pair, label: pair, disciplineA: p.a, disciplineB: p.b, open: p.open, new: p.new, returned: p.returned, fixed: p.fixed, fake: p.fake })).sort((x, y) => y.open - x.open),
    disciplines: [...disciplines].map(([name, d]) => ({ name, open: d.open, new: d.new, returned: d.returned, fixed: d.fixed, pairs: [...d.pairs] })).sort((a, b) => a.name.localeCompare(b.name, 'ru')),
    newerRunId: newer?.id ?? null,
    newerRunAt: newer?.finishedAt ?? null,
  };
}

function reportRow(db: DemoDb, r: DemoApprovedRun, c: DemoCollision): ReportRow {
  const change = c.feed.filter((f) => f.at === r.finishedAt && f.toStatus).at(-1)?.toStatus ?? (c.firstRunId === r.id ? 'New' : null);
  const note = c.feed.filter((f) => f.kind === 'Note' || (f.kind === 'Status' && f.userName && f.text)).at(-1);
  return { collision: row(db, c), change, lastNote: note?.text ?? null, lastNoteBy: note?.userName ?? null, lastNoteAt: note?.at ?? null, level: levelOf(c) };
}

const escape = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!);
const statusText: Record<CollisionStatus, string> = { New: 'новая', Active: 'активная', Returned: 'вернулась', Fake: 'фиктивная', FixedPending: 'отмечена исправленной', Fixed: 'исправлена', GoneByRules: 'ушла по правилам', Unchecked: 'не проверена' };

/** Самодостаточный HTML-отчёт по паре разделов (без картинок — их рисует сервер). */
function html(db: DemoDb, v: ReportView, rows: ReportRow[], pair: string, web: string): string {
  const local = (iso: string) => new Date(Date.parse(iso) + 3 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');
  const tr = rows
    .map((r) => {
      const c = r.collision;
      return `<tr><td><a href="${escape(`${web}/clash/checks/${v.check.partId}?collision=${c.id}`)}">№${c.number}</a></td><td>${statusText[c.status]}</td><td>${escape(r.level)}</td><td>${c.depthMm.toFixed(0)}</td><td>${escape(`${c.modelNameA}: ${c.categoryA} · ${c.typeA ?? ''}`)} [${c.elementIdA}]</td><td>${escape(`${c.modelNameB}: ${c.categoryB} · ${c.typeB ?? ''}`)} [${c.elementIdB}]</td><td>${escape(r.lastNote ?? '')}</td></tr>`;
    })
    .join('\n');
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Коллизии ${escape(pair)} — ${escape(v.check.name)}</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;color:#1d1d1f}table{border-collapse:collapse;width:100%;font-size:13px}td,th{border-bottom:1px solid #ddd;padding:6px 8px;text-align:left}th{background:#f4f4f6}h1{font-size:20px}.muted{color:#777}</style></head>
<body><h1>Коллизии ${escape(pair)} · ${escape(v.check.object ?? '')} · ${escape(v.check.name)}</h1>
<p class="muted">Версия ${v.run.version}, прогон ${local(v.run.finishedAt)} · коллизий: ${rows.length} · демонстрационные данные</p>
<table><thead><tr><th>№</th><th>Статус</th><th>Уровень</th><th>Глубина, мм</th><th>Элемент A</th><th>Элемент B</th><th>Примечание</th></tr></thead><tbody>
${tr}
</tbody></table></body></html>`;
  void db;
}

export function registerClashReports({ db, router }: Runtime): void {
  const member = { role: 'Member' as const };
  const runOf = (id: string) => db.clash.runs.find((r) => r.id === id && r.state === 'Succeeded');
  router.on('GET', '/api/clash/reports/:runId', ({ params }) => {
    const r = runOf(params.runId);
    const v = r ? view(db, r) : null;
    return v ? json(v) : error(404, 'Не найдено');
  }, member);
  router.on('GET', '/api/clash/reports/:runId/collisions', ({ params, query }) => {
    const r = runOf(params.runId);
    if (!r) return error(404, 'Не найдено');
    const list = sort(filtered(db, r, query.get('scope') ?? 'changes', filterOf(query)), query.get('sort'));
    const page = Math.max(1, Number(query.get('page') ?? 1) || 1);
    const size = Math.min(Math.max(Number(query.get('pageSize') ?? 50) || 50, 1), 500);
    return json({ total: list.length, items: list.slice((page - 1) * size, page * size).map((c) => reportRow(db, r, c)) });
  }, member);
  router.on('GET', '/api/clash/reports/:runId/levels', ({ params, query }) => {
    const r = runOf(params.runId);
    if (!r) return error(404, 'Не найдено');
    const groups = new Map<string, ReportLevelView & { z: number }>();
    for (const c of filtered(db, r, query.get('scope') ?? 'changes', filterOf(query))) {
      const key = `${pairKey(c)}\u0000${levelOf(c)}`;
      const g = groups.get(key) ?? { pair: pairKey(c), level: levelOf(c), count: 0, z: c.point[2] };
      g.count++;
      g.z = Math.min(g.z, c.point[2]);
      groups.set(key, g);
    }
    return json([...groups.values()].sort((a, b) => a.pair.localeCompare(b.pair, 'ru') || a.z - b.z).map(({ z, ...g }) => (void z, g)));
  }, member);
  router.on('GET', '/api/clash/reports/:runId/chat', ({ params, query }) => {
    const base = query.get('baseUrl');
    if (!base || !/^https?:\/\//.test(base)) return error(400, 'Нужен адрес веба (baseUrl): абсолютный http или https');
    const r = runOf(params.runId);
    const v = r ? view(db, r) : null;
    if (!v) return error(404, 'Не найдено');
    const s = v.summary;
    const at = new Date(Date.parse(v.run.finishedAt) + 3 * 3_600_000).toISOString();
    const lines = [
      `Коллизии: ${v.check.object ? `${v.check.object} · ` : ''}${v.check.name} (v${v.run.version}), прогон ${at.slice(8, 10)}.${at.slice(5, 7)}.${at.slice(0, 4)} ${at.slice(11, 16)}`,
      `Новых ${s.new}, вернулись ${s.returned}, активных ${s.active}, исправлено ${s.fixed}`,
    ];
    const withNew = v.pairs.filter((p) => p.new > 0);
    if (withNew.length) lines.push(`Новые по разделам: ${withNew.map((p) => `${p.label} — ${p.new}`).join(', ')}`);
    if (s.unchecked > 0) {
      const models = v.models.filter((m) => m.unchecked).map((m) => m.name);
      lines.push(`Не проверено ${s.unchecked}${models.length ? `: не выгрузились ${models.join(', ')}` : ''}`);
    }
    lines.push(`Отчёт: ${base.replace(/\/$/, '')}/clash/reports/${v.run.runId}`);
    return json({ text: lines.join('\n') });
  }, member);
  router.on('GET', '/api/clash/reports/:runId/export.html/estimate', ({ params, query }) => {
    const f = filterOf(query);
    if (!f.pair) return error(400, 'HTML выгружается по паре; раздел или всё — архивом');
    const r = runOf(params.runId);
    if (!r) return error(404, 'Не найдено');
    const rows = filtered(db, r, query.get('scope') ?? 'changes', f).length;
    return json({ rows, bytes: 40_000 + rows * 1_400 });
  }, member);
  router.on('GET', '/api/clash/reports/:runId/export.html', ({ params, query }) => {
    const base = query.get('baseUrl');
    if (!base || !/^https?:\/\//.test(base)) return error(400, 'Нужен адрес веба (baseUrl): абсолютный http или https');
    const f = filterOf(query);
    if (!f.pair) return error(400, 'HTML выгружается по паре; раздел или всё — архивом');
    const r = runOf(params.runId);
    const v = r ? view(db, r) : null;
    if (!r || !v) return error(404, 'Не найдено');
    const rows = sort(filtered(db, r, query.get('scope') ?? 'changes', f), query.get('sort')).map((c) => reportRow(db, r, c));
    return text(html(db, v, rows, f.pair, base.replace(/\/$/, '')), 'text/html', `Коллизии ${f.pair} ${v.check.name}.html`);
  }, member);
  router.on('GET', '/api/clash/reports/:runId/export.xlsx', () => unavailableFile(), member);

  // Архивы отчётов: zip собирается на сервере — в демо его нет.
  const archives = new Map<string, (ReportArchiveView & { userId: string })[]>();
  router.on('POST', '/api/clash/reports/:runId/archive', ({ user, params, query }) => {
    const a = { id: db.rng.uuid(), runId: params.runId, discipline: query.get('discipline'), state: 'failed' as const, pairsDone: 0, pairsTotal: 0, queuePosition: 0, sizeBytes: null, expiresAt: null, error: 'В демо архив отчётов не собирается — поставьте ToadFlow', userId: user.id };
    archives.set(user.id, [a]);
    const { userId, ...v } = a;
    void userId;
    return json(v);
  }, member);
  router.on('GET', '/api/clash/report-archives/current', ({ user }) => json((archives.get(user.id) ?? []).map(({ userId, ...v }) => (void userId, v))), member);
  router.on('GET', '/api/clash/report-archives/:id/download', () => unavailableFile('zip'), member);
  router.on('DELETE', '/api/clash/report-archives/:id', ({ user }: { user: DemoUser }) => {
    archives.delete(user.id);
    return noContent();
  }, member);
}
