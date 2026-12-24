import { beforeEach, describe, expect, it } from 'vitest';
import type { ServerCard, ServerCase, ServerLoadView, ServerOperation, ServerRow, WaitCase, WaitsView } from '../../pages/usage/api';
import { getRuntime, resetRuntime, setRole } from '../runtime';
import { setLatency } from '../server/http';
import { call } from './testkit';

setLatency(0);

const get = async <T>(path: string) => (await call('GET', path)).body as T;

describe('серверы Revit', () => {
  beforeEach(() => {
    resetRuntime();
    setRole('Admin');
  });

  it('два сервера, у каждого операции и нагрузка', async () => {
    const servers = await get<ServerRow[]>('/api/usage/servers');
    expect(servers).toHaveLength(2);
    for (const s of servers) {
      expect(s.syncs).toBeGreaterThan(0);
      expect((await get<ServerOperation[]>(`/api/usage/servers/${s.id}/operations?kind=Sync`)).every((o) => s.years.includes(o.year))).toBe(true);
      const load = await get<ServerLoadView>(`/api/usage/servers/${s.id}/load`);
      expect(load.stepMinutes).toBe(60);
      expect(load.points.length).toBeGreaterThan(700);
    }
  });

  it('случай ожидания и карточка сервера говорят об одной операции', async () => {
    const waits = await get<WaitsView>('/api/usage/waits?group=server&kind=Sync');
    expect(waits.rows).toHaveLength(2);
    const [wait] = await get<WaitCase[]>(`/api/usage/waits/cases?group=server&key=${waits.rows[0].key}&kind=Sync`);
    const c = await get<ServerCase>(`/api/usage/waits/cases/${wait.id}/server`);
    expect(c.state).toBe('Found');
    expect(c.reasons.length).toBeGreaterThan(0);
    expect(wait.modelPath.toLowerCase()).toContain(`//${c.server!.name.toLowerCase()}/`);
    expect(c.operation!.durationMs).toBeLessThanOrEqual(wait.durationMs);
  });

  it('место и блокировка попадают в «Требует внимания»; отключённый сервер можно удалить', async () => {
    const overview = await get<{ attention: { text: string }[] }>('/api/overview');
    expect(overview.attention.filter((a) => a.text.startsWith('Сервер Revit RS-02'))).toHaveLength(2);
    const id = (await get<ServerRow[]>('/api/usage/servers'))[1].id;
    expect((await call('DELETE', `/api/usage/servers/${id}`)).status).toBe(409);
    expect((await call('POST', `/api/usage/servers/${id}/disable`)).status).toBe(204);
    expect((await get<ServerCard>(`/api/usage/servers/${id}`)).server.disabled).toBe(true);
    expect((await call('DELETE', `/api/usage/servers/${id}`)).status).toBe(204);
    expect(getRuntime().db.usage.operations.length).toBeGreaterThan(0);
  });

  it('после удаления сервера случай честно говорит, что агента нет', async () => {
    const [, second] = await get<ServerRow[]>('/api/usage/servers');
    const [operation] = await get<ServerOperation[]>(`/api/usage/servers/${second.id}/operations?kind=Sync`);
    await call('POST', `/api/usage/servers/${second.id}/disable`);
    await call('DELETE', `/api/usage/servers/${second.id}`);
    expect((await get<ServerCase>(`/api/usage/waits/cases/${operation.id}/server`)).state).toBe('NoServer');
  });
});
