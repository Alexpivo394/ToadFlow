import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentView, FarmSummary, JobRow, LogLine, Page, RunDetails, ScheduleView } from '../../api/types';
import { getRuntime, resetRuntime, setRole } from '../runtime';
import { setLatency } from '../server/http';
import { call } from './testkit';

setLatency(0);

const scenarioModel = 'СПИ_ЖКС_К2_ОВ.rvt';

describe('ферма и выгрузка', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('данные: ~300 моделей, 4 агента, месяц истории', async () => {
    const db = getRuntime().db;
    expect(db.models.length).toBeGreaterThanOrEqual(280);
    expect(db.models.length).toBeLessThanOrEqual(320);
    const agents = (await call('GET', '/api/agents')).body as AgentView[];
    expect(agents.map((a) => a.machineName)).toEqual(['WS-01', 'WS-02', 'WS-03', 'WS-04']);
    expect(agents.find((a) => a.machineName === 'WS-04')?.state).toBe('Draining');
    const oldest = Math.min(...db.runs.map((r) => Date.parse(r.createdAt)));
    expect(db.now().getTime() - oldest).toBeGreaterThan(27 * 86_400_000);
  });

  it('последняя ночь не закончилась: есть в работе, в очереди и упавшая модель сценария', async () => {
    const running = (await call('GET', '/api/jobs?status=Running&pageSize=200')).body as Page<JobRow>;
    const queued = (await call('GET', '/api/jobs?status=Queued&pageSize=200')).body as Page<JobRow>;
    expect(running.total).toBeGreaterThan(0);
    expect(queued.total).toBeGreaterThan(0);
    const failed = (await call('GET', `/api/jobs?status=Failed&search=${encodeURIComponent('К2_ОВ')}`)).body as Page<JobRow>;
    const job = failed.items.find((j) => j.modelName === scenarioModel)!;
    expect(job.note).toContain('модель повреждена');
    const log = (await call('GET', `/api/jobs/${job.id}/log`)).body as LogLine[];
    expect(log.some((l) => l.text.includes('модель повреждена'))).toBe(true);
    const txt = await call('GET', `/api/jobs/${job.id}/log.txt`);
    expect(txt.type).toContain('text/plain');
    expect(txt.text).toContain('Итог: Failed');
  });

  it('фильтры и сортировка истории — как у сервера', async () => {
    const page = (await call('GET', '/api/jobs?page=2&pageSize=20&sort=name&dir=asc')).body as Page<JobRow>;
    expect(page.items).toHaveLength(20);
    const names = page.items.map((j) => j.modelName);
    expect([...names].sort()).toEqual(names);
    const bad = await call('GET', '/api/jobs?sort=nope');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('Неизвестная сортировка «nope». Допустимые: created, started, finished, duration, name, status');
  });

  it('повтор упавшей модели — новый запуск в очереди и событие', async () => {
    const emitted = vi.fn();
    getRuntime().bus.subscribe('/hubs/ui', emitted);
    const job = getRuntime().db.jobs.find((j) => j.modelName === scenarioModel && j.status === 'Failed')!;
    const r = await call('POST', `/api/jobs/${job.id}/retry`);
    expect(r.status).toBe(200);
    const details = (await call('GET', `/api/runs/${r.body.runId}`)).body as RunDetails;
    expect(details.run.state).toBe('Queued');
    expect(details.run.name).toContain(`повтор ${scenarioModel}`);
    expect(details.jobs.map((j) => j.status)).toEqual(['Queued']);
    expect(emitted).toHaveBeenCalledWith('changed', 'runs', r.body.runId);
  });

  it('повтор задания в работе — 409 текстом сервера', async () => {
    const running = getRuntime().db.jobs.find((j) => j.status === 'Running')!;
    const r = await call('POST', `/api/jobs/${running.id}/retry`);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('Модель ещё в работе');
  });

  it('Наблюдатель: запуск расписания — 403, расписаний выгрузки не видит', async () => {
    const schedule = getRuntime().db.schedules.find((s) => s.moduleKind === 'export')!;
    setRole('Viewer');
    expect((await call('POST', `/api/schedules/${schedule.id}/run`)).status).toBe(403);
    const list = (await call('GET', '/api/schedules')).body as ScheduleView[];
    expect(list.length).toBeGreaterThan(0);
    expect(list.some((s) => s.moduleKind === 'export')).toBe(false);
  });

  it('ручной запуск расписания ставит задания по моделям его папки', async () => {
    const schedule = getRuntime().db.schedules.find((s) => s.moduleKind === 'export')!;
    const r = await call('POST', `/api/schedules/${schedule.id}/run`);
    const details = (await call('GET', `/api/runs/${r.body.runId}`)).body as RunDetails;
    expect(details.jobs.length).toBeGreaterThan(5);
    expect(details.jobs.every((j) => j.status === 'Queued')).toBe(true);
    expect(details.run.triggeredBy).toBe('Ирина Соколова');
  });

  it('сохранение расписания: ошибки — одной строкой через «; »', async () => {
    const r = await call('POST', '/api/schedules', {
      name: '', moduleKind: 'export', sourceId: 'нет', outputFolderTemplate: '', selection: { models: [], folders: [] }, moduleSettings: {},
      recurrenceKind: 'Weekly', daysOfWeekMask: 0, timeOfDay: '01:00:00', intervalHours: null, onceAt: null, priority: 0, modelTimeoutMinutes: 40, maxRetries: 1, isEnabled: true,
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('Укажите название; Источник не найден; Укажите папку результатов; Отметьте хотя бы одну модель или папку; Отметьте хотя бы один день недели');
  });

  it('сводка фермы: очередь, 14 дней, ближайшие запуски', async () => {
    const s = (await call('GET', '/api/farm/summary')).body as FarmSummary;
    expect(s.kpi.queued).toBeGreaterThan(0);
    expect(s.daily).toHaveLength(14);
    expect(s.upcoming.length).toBeGreaterThan(0);
    expect(s.recentErrors.length).toBeGreaterThan(0);
  });
});
