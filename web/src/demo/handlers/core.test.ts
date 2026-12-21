import { beforeEach, describe, expect, it } from 'vitest';
import type { UserView } from '../../api/types';
import { setLatency } from '../server/http';
import { getRuntime, resetRuntime, setRole } from '../runtime';

setLatency(0);

const call = async (method: string, path: string, json?: unknown) => {
  const res = await getRuntime().router.handle(
    new Request(`http://demo.local${path}`, { method, body: json === undefined ? undefined : JSON.stringify(json), headers: { 'Content-Type': 'application/json' } }),
  );
  return { status: res.status, body: res.status === 204 ? null : await res.json() };
};

describe('ядро: вход, роли, пользователи', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('me — текущая демо-роль, по умолчанию администратор', async () => {
    const me = (await call('GET', '/api/auth/me')).body as UserView;
    expect(me.role).toBe('Admin');
    setRole('Designer');
    expect(((await call('GET', '/api/auth/me')).body as UserView).role).toBe('Designer');
  });

  it('вход с любым паролем — текущим демо-пользователем', async () => {
    const r = await call('POST', '/api/auth/login', { login: 'x', password: 'y', remember: false });
    expect(r.status).toBe(200);
    expect(r.body.user.role).toBe('Admin');
    expect(typeof r.body.token).toBe('string');
  });

  it('список пользователей проектировщику — 403', async () => {
    setRole('Designer');
    expect((await call('GET', '/api/users')).status).toBe(403);
  });

  it('создание пользователя: занятый логин — 409 текстом сервера', async () => {
    const admin = (await call('GET', '/api/users')).body as UserView[];
    const r = await call('POST', '/api/users', { login: admin[0].login, displayName: 'Тест', password: '123456', role: 'Viewer' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe(`Логин «${admin[0].login}» уже занят`);
  });

  it('массово: координатор не отключает — 403', async () => {
    setRole('Operator');
    const r = await call('POST', '/api/users/bulk', { ids: [], action: 'Disable' });
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('Отключает и включает пользователей администратор');
  });

  it('правка меняет данные и пишет журнал', async () => {
    const before = getRuntime().db.events.length;
    const users = (await call('GET', '/api/users')).body as UserView[];
    const u = users.find((x) => x.role === 'Designer')!;
    await call('PUT', `/api/users/${u.id}/disciplines`, ['АР']);
    expect(getRuntime().db.users.find((x) => x.id === u.id)?.disciplines).toEqual(['АР']);
    expect(getRuntime().db.events.length).toBe(before + 1);
  });

  it('сервер, модули, настройки, справочник отвечают', async () => {
    expect((await call('GET', '/api/server')).body.version).toMatch(/^\d+\.\d+/);
    expect(((await call('GET', '/api/modules')).body as { enabled: boolean }[]).every((m) => m.enabled)).toBe(true);
    expect((await call('GET', '/api/settings')).body.timeZoneId).toBeTruthy();
    expect((await call('GET', '/api/naming')).body.separators).toBe('_');
  });

  it('сброс останавливает прежнюю симуляцию: активна одна', () => {
    const first = getRuntime();
    first.sim.start();
    const second = resetRuntime();
    second.sim.start();
    expect(first.sim.running).toBe(false);
    expect(second.sim.running).toBe(true);
    second.sim.stop();
  });
});
