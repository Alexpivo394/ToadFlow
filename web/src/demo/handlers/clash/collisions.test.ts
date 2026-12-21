import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckView, CollisionCard, CollisionFacets, CollisionPage, CollisionSummary, KeyGroupPage, MyCollisionPage, MySummary, ElementGroupPage, BulkResult } from '../../../api/types';
import { getRuntime, resetRuntime, setRole } from '../../runtime';
import { setLatency } from '../../server/http';
import { call } from '../testkit';

setLatency(0);

const part = () => getRuntime().db.clash.parts[0];

describe('коллизии: списки, фасеты, группировки, отработка', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('по умолчанию — открытые; status=all — все; фильтр по статусу', async () => {
    const id = part().id;
    const all = getRuntime().db.clash.collisions.filter((c) => c.partId === id);
    const open = all.filter((c) => ['New', 'Active', 'Returned', 'FixedPending', 'Unchecked'].includes(c.status));
    expect(((await call('GET', `/api/clash/parts/${id}/approved/collisions?pageSize=10`)).body as CollisionPage).total).toBe(open.length);
    expect(((await call('GET', `/api/clash/parts/${id}/approved/collisions?status=all`)).body as CollisionPage).total).toBe(all.length);
    expect(((await call('GET', `/api/clash/parts/${id}/approved/collisions?status=Fake`)).body as CollisionPage).total).toBe(all.filter((c) => c.status === 'Fake').length);
  });

  it('поиск по номеру, сортировка по глубине', async () => {
    const id = part().id;
    const page = (await call('GET', `/api/clash/parts/${id}/approved/collisions?status=all&q=17`)).body as CollisionPage;
    expect(page.items.some((r) => r.number === 17)).toBe(true);
    const deep = (await call('GET', `/api/clash/parts/${id}/approved/collisions?sort=depth&pageSize=5`)).body as CollisionPage;
    const depths = deep.items.map((r) => r.depthMm);
    expect([...depths].sort((a, b) => b - a)).toEqual(depths);
  });

  it('фасеты: фасет не сужается своим же фильтром', async () => {
    const id = part().id;
    const f = (await call('GET', `/api/clash/parts/${id}/approved/facets`)).body as CollisionFacets;
    const level = f.levels[0].value;
    const narrowed = (await call('GET', `/api/clash/parts/${id}/approved/facets?level=${encodeURIComponent(level)}`)).body as CollisionFacets;
    expect(narrowed.levels).toEqual(f.levels);
    expect(narrowed.models.reduce((s, m) => s + m.count, 0)).toBeLessThan(f.models.reduce((s, m) => s + m.count, 0));
  });

  it('сводка и группировки', async () => {
    const id = part().id;
    const s = (await call('GET', `/api/clash/parts/${id}/approved/summary`)).body as CollisionSummary;
    expect(s.checks.length).toBe(5);
    for (const by of ['check', 'pair', 'level', 'model']) {
      const g = (await call('GET', `/api/clash/parts/${id}/approved/collisions?group=${by}`)).body as KeyGroupPage;
      expect(g.by).toBe(by);
      expect(g.items.length).toBeGreaterThan(0);
    }
    const noCheck = await call('GET', `/api/clash/parts/${id}/approved/collisions?group=setpair`);
    expect(noCheck.body.error).toBe('Выберите проверку: пары наборов считаются внутри неё');
    const sp = (await call('GET', `/api/clash/parts/${id}/approved/collisions?group=setpair&check=${encodeURIComponent(s.checks[0].key)}`)).body as KeyGroupPage;
    expect(sp.items.length).toBeGreaterThan(0);
    const el = (await call('GET', `/api/clash/parts/${id}/approved/collisions?group=element&side=ОВ`)).body as ElementGroupPage;
    expect(el.items.length).toBeGreaterThan(0);
  });

  it('«Мои» проектировщика — только его разделы; сводка', async () => {
    setRole('Designer');
    const my = (await call('GET', '/api/clash/my?pageSize=200')).body as MyCollisionPage;
    expect(my.total).toBeGreaterThan(0);
    expect(my.items.every((r) => ['ОВ', 'ВК'].includes(r.collision.disciplineA) || ['ОВ', 'ВК'].includes(r.collision.disciplineB))).toBe(true);
    const s = (await call('GET', '/api/clash/my/summary')).body as MySummary;
    expect(s.disciplines).toEqual(['ВК', 'ОВ']);
    expect(s.toFix).toBeGreaterThan(0);
  });

  it('права: чужой раздел проектировщику — 403; Fixed → Active — 409; фиктивная без примечания — 400', async () => {
    const db = getRuntime().db;
    const foreign = db.clash.collisions.find((c) => c.a.discipline === 'КР' && c.b.discipline === 'ОВ' && false) ?? db.clash.collisions.find((c) => c.a.discipline === 'АР' && c.b.discipline === 'ЭО');
    const notMine = db.clash.collisions.find((c) => !['ОВ', 'ВК'].includes(c.a.discipline) && !['ОВ', 'ВК'].includes(c.b.discipline));
    setRole('Designer');
    if (notMine) expect((await call('POST', `/api/clash/collisions/${notMine.id}/status`, { status: 'FixedPending' })).status).toBe(403);
    void foreign;
    setRole('Operator');
    const fixed = db.clash.collisions.find((c) => c.status === 'Fixed')!;
    const r = await call('POST', `/api/clash/collisions/${fixed.id}/status`, { status: 'FixedPending' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('Исправленной можно отметить только открытую коллизию');
    const active = db.clash.collisions.find((c) => c.status === 'Active')!;
    const fake = await call('POST', `/api/clash/collisions/${active.id}/status`, { status: 'Fake', note: '' });
    expect(fake.body.error).toBe('Для фиктивной коллизии нужно примечание: почему она фиктивная');
  });

  it('смена статуса пишет ленту и публикует changed(clash-collisions)', async () => {
    const seen = vi.fn();
    getRuntime().bus.subscribe('/hubs/ui', seen);
    const active = getRuntime().db.clash.collisions.find((c) => c.status === 'Active')!;
    expect((await call('POST', `/api/clash/collisions/${active.id}/status`, { status: 'FixedPending', note: 'Перенёс' })).status).toBe(200);
    const card = (await call('GET', `/api/clash/collisions/${active.id}`)).body as CollisionCard;
    expect(card.collision.status).toBe('FixedPending');
    expect(card.feed[0].toStatus).toBe('FixedPending');
    expect(seen).toHaveBeenCalledWith('changed', 'clash-collisions', expect.any(String));
  });

  it('массово: примечание к выбранным', async () => {
    const id = part().id;
    const ids = getRuntime().db.clash.collisions.filter((c) => c.partId === id).slice(0, 3).map((c) => c.id);
    const r = (await call('POST', '/api/clash/collisions/bulk', { partId: id, action: 'Note', note: 'Разобрать на планёрке', ids })).body as BulkResult;
    expect(r.done).toBe(3);
  });

  it('проверки: список с открытыми и моделями', async () => {
    const checks = (await call('GET', '/api/clash/checks')).body as CheckView[];
    expect(checks).toHaveLength(6);
    expect(checks.every((c) => c.open > 0 && c.models.length > 0)).toBe(true);
  });
});
