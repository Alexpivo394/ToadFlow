import { beforeEach, describe, expect, it } from 'vitest';
import type { ApprovePreview, ApprovedVersionView, ClashPartSummary, ClashPartView, DraftRunSummary, DraftSummary, DraftView, HitPage, SetPreviewBatch, SetPreviewResult } from '../../../api/types';
import { getRuntime, resetRuntime, setRole, type Runtime } from '../../runtime';
import { setLatency } from '../../server/http';
import { call } from '../testkit';

setLatency(0);
let rt: Runtime;

describe('проверки: черновик, наборы, версии, утверждение, прогоны', () => {
  beforeEach(() => {
    rt = resetRuntime();
  });

  it('список и проверка с моделями', async () => {
    const list = (await call('GET', '/api/clash/parts')).body as ClashPartSummary[];
    expect(list).toHaveLength(6);
    expect(list[0].approvedVersion).toBe(3);
    const part = (await call('GET', `/api/clash/parts/${list[0].id}`)).body as ClashPartView;
    expect(part.models.length).toBeGreaterThan(5);
  });

  it('предпросмотр набора меняется вместе с условиями черновика', async () => {
    const id = rt.db.clash.parts[0].id;
    const draft = (await call('GET', `/api/clash/parts/${id}/draft`)).body as DraftView;
    const set = draft.configuration.sets[0];
    const before = (await call('POST', `/api/clash/parts/${id}/preview`, { configuration: draft.configuration, setId: set.id })).body as SetPreviewResult;
    expect(before.matched).toBeGreaterThan(0);
    const narrowed = structuredClone(draft.configuration);
    narrowed.sets[0].anyOf = [{ all: [{ property: { kind: 'category' }, operator: 'equals', value: 'Несущие колонны' }] }];
    const after = (await call('POST', `/api/clash/parts/${id}/preview`, { configuration: narrowed, setId: set.id })).body as SetPreviewResult;
    expect(after.matched).toBeLessThan(before.matched);
    const batch = (await call('POST', `/api/clash/parts/${id}/draft/sets/preview/batch`, { configuration: draft.configuration, setIds: [set.id] })).body as SetPreviewBatch;
    expect(batch.counts[set.id]).toBe(before.matched);
  });

  it('сохранение черновика с устаревшей версией — 409 с конфликтами', async () => {
    const id = rt.db.clash.parts[0].id;
    const draft = (await call('GET', `/api/clash/parts/${id}/draft`)).body as DraftView;
    const mine = structuredClone(draft.configuration);
    mine.sets[0].name = 'Мои балки';
    expect((await call('PUT', `/api/clash/parts/${id}/draft`, { baseVersion: draft.version, configuration: mine })).status).toBe(200);
    const theirs = structuredClone(draft.configuration);
    theirs.sets[0].name = 'Чужие балки';
    const r = await call('PUT', `/api/clash/parts/${id}/draft`, { baseVersion: draft.version, configuration: theirs });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('Эти элементы уже изменил другой пользователь');
    expect(r.body.conflicts.length).toBeGreaterThan(0);
  });

  it('прогон черновика доходит до результата за ≤ 40 тиков', async () => {
    const id = rt.db.clash.parts[0].id;
    const started = (await call('POST', `/api/clash/parts/${id}/draft/run`)).body as DraftRunSummary;
    expect(started.state).toBe('Queued');
    for (let i = 0; i < 40; i++) rt.sim.tick();
    const run = (await call('GET', `/api/clash/parts/${id}/draft/run`)).body as DraftRunSummary;
    expect(run.state).toBe('Succeeded');
    const s = (await call('GET', `/api/clash/parts/${id}/draft/summary`)).body as DraftSummary;
    expect(s.total).toBeGreaterThan(0);
    const hits = (await call('GET', `/api/clash/parts/${id}/draft/hits?pageSize=10`)).body as HitPage;
    expect(hits.items).toHaveLength(10);
  });

  it('утверждение: превью, новая версия и изменения; проектировщику — 403', async () => {
    const id = rt.db.clash.parts[0].id;
    const draft = (await call('GET', `/api/clash/parts/${id}/draft`)).body as DraftView;
    const changed = structuredClone(draft.configuration);
    changed.matrix[0].toleranceMm = 30;
    await call('PUT', `/api/clash/parts/${id}/draft`, { baseVersion: draft.version, configuration: changed });
    const preview = (await call('GET', `/api/clash/parts/${id}/approve/preview`)).body as ApprovePreview;
    expect(preview.changes.some((c) => c.kind === 'CellTolerance')).toBe(true);
    setRole('Designer');
    expect((await call('POST', `/api/clash/parts/${id}/approve`, { comment: 'x', run: false })).status).toBe(403);
    setRole('Operator');
    const v = (await call('POST', `/api/clash/parts/${id}/approve`, { comment: 'Допуск 30', run: false })).body as ApprovedVersionView;
    expect(v.version).toBe(4);
    expect((await call('GET', `/api/clash/parts/${id}/versions/4/changes`)).body.length).toBeGreaterThan(0);
    void getRuntime;
  });
});
