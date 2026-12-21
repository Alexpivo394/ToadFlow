import { beforeEach, describe, expect, it } from 'vitest';
import type { ReportLevelView, ReportPage, ReportView } from '../../../api/types';
import { resetRuntime, type Runtime } from '../../runtime';
import { setLatency } from '../../server/http';
import { call } from '../testkit';

setLatency(0);
let rt: Runtime;

describe('отчёты коллизий', () => {
  beforeEach(() => {
    rt = resetRuntime();
  });
  const lastRun = () => rt.db.clash.runs.filter((r) => r.partId === rt.db.clash.parts[0].id).at(-1)!;

  it('отчёт прогона: сводка, пары, разделы, модели с «не проверена»', async () => {
    const v = (await call('GET', `/api/clash/reports/${lastRun().id}`)).body as ReportView;
    expect(v.check.partId).toBe(rt.db.clash.parts[0].id);
    expect(v.pairs.length).toBeGreaterThan(0);
    expect(v.models.some((m) => m.unchecked)).toBe(true);
  });

  it('открытые: уровни и строки сходятся', async () => {
    const id = lastRun().id;
    const levels = (await call('GET', `/api/clash/reports/${id}/levels?scope=open`)).body as ReportLevelView[];
    const page = (await call('GET', `/api/clash/reports/${id}/collisions?scope=open&pageSize=500`)).body as ReportPage;
    expect(levels.reduce((s, l) => s + l.count, 0)).toBe(page.total);
  });

  it('HTML по паре — с номерами коллизий; без пары — 400; Excel — 400 «поставьте ToadFlow»', async () => {
    const id = lastRun().id;
    const v = (await call('GET', `/api/clash/reports/${id}`)).body as ReportView;
    const pair = v.pairs[0].pair;
    const page = (await call('GET', `/api/clash/reports/${id}/collisions?scope=open&pair=${encodeURIComponent(pair)}&pageSize=5`)).body as ReportPage;
    const html = await call('GET', `/api/clash/reports/${id}/export.html?scope=open&pair=${encodeURIComponent(pair)}&baseUrl=${encodeURIComponent('http://demo.local')}`);
    expect(html.type).toContain('text/html');
    expect(html.text).toContain(`№${page.items[0].collision.number}`);
    expect((await call('GET', `/api/clash/reports/${id}/export.html/estimate?scope=open`)).body.error).toBe('HTML выгружается по паре; раздел или всё — архивом');
    const xlsx = await call('GET', `/api/clash/reports/${id}/export.xlsx?scope=open&baseUrl=${encodeURIComponent('http://demo.local')}`);
    expect(xlsx.status).toBe(400);
    expect(xlsx.body.error).toBe('В демо выгрузка в Excel недоступна — поставьте ToadFlow');
  });

  it('текст для мессенджера', async () => {
    const r = await call('GET', `/api/clash/reports/${lastRun().id}/chat?baseUrl=${encodeURIComponent('http://demo.local/demo/app')}`);
    expect(r.body.text).toContain('Коллизии: ');
    expect(r.body.text).toContain(`Отчёт: http://demo.local/demo/app/clash/reports/${lastRun().id}`);
  });
});
