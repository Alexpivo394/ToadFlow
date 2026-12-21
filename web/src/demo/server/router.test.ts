import { describe, expect, it } from 'vitest';
import { DemoRouter } from './router';
import { json, setLatency } from './http';

setLatency(0);

const viewer = { id: 'u1', role: 'Viewer' as const };
const designer = { id: 'u2', role: 'Designer' as const };

describe('DemoRouter', () => {
  it('подставляет параметры и запрос', async () => {
    const r = new DemoRouter(() => viewer);
    r.on('GET', '/api/jobs/:id/log', ({ params, query }) => json({ id: params.id, tail: query.get('tail') }));
    const res = await r.handle(new Request('http://x/api/jobs/42/log?tail=5'));
    expect(await res.json()).toEqual({ id: '42', tail: '5' });
  });

  it('разбирает JSON тела', async () => {
    const r = new DemoRouter(() => viewer);
    r.on('POST', '/api/echo', ({ body }) => json(body));
    const res = await r.handle(new Request('http://x/api/echo', { method: 'POST', body: JSON.stringify({ a: 1 }), headers: { 'Content-Type': 'application/json' } }));
    expect(await res.json()).toEqual({ a: 1 });
  });

  it('неизвестный маршрут — 501 и запись', async () => {
    const r = new DemoRouter(() => viewer);
    const res = await r.handle(new Request('http://x/api/nope/7', { method: 'POST' }));
    expect(res.status).toBe(501);
    expect(await res.json()).toEqual({ error: 'В демо этого пока нет' });
    expect([...r.unknown]).toEqual(['POST /api/nope/7']);
  });

  it('роль ниже требуемой — 403 «Недостаточно прав»', async () => {
    const r = new DemoRouter(() => viewer);
    r.on('POST', '/api/schedules/:id/run', () => json({}), { role: 'Operator' });
    const res = await r.handle(new Request('http://x/api/schedules/1/run', { method: 'POST' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Недостаточно прав' });
  });

  it('проектировщик ниже Наблюдателя на маршрутах сотрудников, но проходит на Member', async () => {
    const r = new DemoRouter(() => designer);
    r.on('GET', '/api/staff', () => json(1), { role: 'Viewer' });
    r.on('GET', '/api/member', () => json(2), { role: 'Member' });
    expect((await r.handle(new Request('http://x/api/staff'))).status).toBe(403);
    expect((await r.handle(new Request('http://x/api/member'))).status).toBe(200);
  });

  it('без входа — 401, кроме anonymous', async () => {
    const r = new DemoRouter(() => null);
    r.on('GET', '/api/a', () => json(1));
    r.on('POST', '/api/auth/login', () => json(2), { anonymous: true });
    expect((await r.handle(new Request('http://x/api/a'))).status).toBe(401);
    expect((await r.handle(new Request('http://x/api/auth/login', { method: 'POST' }))).status).toBe(200);
  });

  it(':id:guid подходит только GUID', async () => {
    const r = new DemoRouter(() => viewer);
    r.on('GET', '/api/families/:id:guid', ({ params }) => json(params.id));
    expect((await r.handle(new Request('http://x/api/families/requests'))).status).toBe(501);
    expect(await (await r.handle(new Request('http://x/api/families/0f8fad5b-d9cb-469f-a165-70867728950e'))).json()).toBe('0f8fad5b-d9cb-469f-a165-70867728950e');
  });

  it('конкретный путь важнее шаблона', async () => {
    const r = new DemoRouter(() => viewer);
    r.on('GET', '/api/users/:id', () => json('one'));
    r.on('GET', '/api/users/pending', () => json('pending'));
    expect(await (await r.handle(new Request('http://x/api/users/pending'))).json()).toBe('pending');
    expect(await (await r.handle(new Request('http://x/api/users/7'))).json()).toBe('one');
  });
});
