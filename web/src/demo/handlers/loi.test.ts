import { beforeEach, describe, expect, it } from 'vitest';
import type { AnalyticsModelRow, AnalyticsOverview, LoiProfileDetails, LoiProfileSummary, LoiRoutingPreviewRow, ModelHistory, OverviewView } from '../../api/types';
import { getRuntime, resetRuntime, setRole } from '../runtime';
import { setLatency } from '../server/http';
import { call } from './testkit';

setLatency(0);

describe('LOI', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('профили по разделам, файл профиля — JSON ParamChecker', async () => {
    const list = (await call('GET', '/api/loi/profiles')).body as LoiProfileSummary[];
    expect(list.length).toBeGreaterThanOrEqual(6);
    const details = (await call('GET', `/api/loi/profiles/${list[0].id}`)).body as LoiProfileDetails;
    expect(details.profile.Rules.length).toBeGreaterThan(0);
    const file = await call('GET', `/api/loi/profiles/${list[0].id}/file`);
    expect(file.type).toContain('application/json');
    expect(JSON.parse(file.text).Profiles[0].Name).toBe(details.profile.Name);
  });

  it('профиль с тем же именем в той же группе — 409 текстом сервера', async () => {
    const [p] = (await call('GET', '/api/loi/profiles')).body as LoiProfileSummary[];
    const details = (await call('GET', `/api/loi/profiles/${p.id}`)).body as LoiProfileDetails;
    const r = await call('POST', '/api/loi/profiles', { profile: details.profile, group: p.group });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe(p.group ? `В группе «${p.group}» уже есть профиль «${p.name}»` : `Профиль «${p.name}» без группы уже есть`);
  });

  it('аналитика: обзор, модели, история, фильтр по объекту и разделу', async () => {
    const o = (await call('GET', '/api/loi/analytics/overview')).body as AnalyticsOverview;
    expect(o.models).toBeGreaterThan(200);
    expect(o.fillRate).toBeGreaterThan(0.5);
    expect(o.trend.length).toBeGreaterThan(3);
    const rows = (await call('GET', `/api/loi/analytics/models?object=${encodeURIComponent('ЖК Северный')}&discipline=ОВ`)).body as AnalyticsModelRow[];
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.every((r) => r.object === 'ЖК Северный' && r.discipline === 'ОВ')).toBe(true);
    const h = (await call('GET', `/api/loi/analytics/model?key=${encodeURIComponent(rows[0].modelKey)}`)).body as ModelHistory;
    expect(h.checks.length).toBeGreaterThan(1);
    expect(h.parameters.length).toBeGreaterThan(0);
  });

  it('CSV — заголовок как у сервера', async () => {
    const csv = await call('GET', '/api/loi/analytics/models.csv');
    expect(csv.type).toContain('text/csv');
    expect(csv.text.replace('\uFEFF', '').split('\r\n')[0]).toBe('Заказчик;Объект;Раздел;Часть;Модель;Путь;Проверена;Источник;Профиль;Элементов;Заполненность;Полнота;Изменение');
  });

  it('права: аналитика открыта проектировщику, настройки правит только администратор', async () => {
    setRole('Designer');
    expect((await call('GET', '/api/loi/analytics/overview')).status).toBe(200);
    setRole('Operator');
    expect((await call('PUT', '/api/loi/analytics/settings', { enabled: true, retentionYears: 1 })).status).toBe(403);
  });

  it('маршрутизация профилей по разделу из имени модели', async () => {
    const s = getRuntime().db.schedules.find((x) => x.moduleKind === 'loi')!;
    const rows = (await call('POST', '/api/loi/routing/preview', { settings: s.moduleSettings, scheduleId: null, models: [{ name: 'СПИ_ЖКС_К1_С1_ОВ.rvt', modelPath: '' }] })).body as LoiRoutingPreviewRow[];
    expect(rows[0].discipline).toBe('ОВ');
    expect(rows[0].via).toBe('Discipline');
    expect(rows[0].profileName).toBeTruthy();
  });

  it('плитка LOI на «Обзоре» и итог LOI у задания', async () => {
    const o = (await call('GET', '/api/overview')).body as OverviewView;
    expect(o.tiles.find((t) => t.module === 'loi')?.label).toBe('заполнено');
    const job = getRuntime().db.jobs.find((j) => j.moduleKind === 'loi' && j.status === 'Succeeded')!;
    const details = (await call('GET', `/api/runs/${job.runId}`)).body as { jobs: { id: string; result: { rules?: unknown[] } | null }[] };
    expect(details.jobs.find((j) => j.id === job.id)?.result?.rules?.length).toBeGreaterThan(0);
  });
});
