import { beforeEach, describe, expect, it } from 'vitest';
import type { FeedItem, OverviewView } from '../../api/types';
import type { NotificationItem } from '../../notifications/api';
import { getRuntime, resetRuntime, setRole } from '../runtime';
import { setLatency } from '../server/http';
import { notify } from './overview';
import { call } from './testkit';

setLatency(0);

describe('«Обзор», лента, «Для вас», уведомления', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('«Обзор»: пульс фермы, плитка выгрузки, сервер', async () => {
    const o = (await call('GET', '/api/overview')).body as OverviewView;
    expect(o.pulse.queued).toBeGreaterThan(0);
    expect(o.pulse.revitTotal).toBeGreaterThan(0);
    expect(o.pulse.hourly).toHaveLength(24);
    expect(o.tiles.find((t) => t.module === 'export')?.label).toBe('за сутки');
    expect(o.server.version).toBeTruthy();
    expect(o.attention.some((a) => a.text.includes('на регистрацию'))).toBe(true);
  });

  it('«Решено» без примечания — 400 текстом сервера; с примечанием — строка уходит и попадает в ленту', async () => {
    const before = (await call('GET', '/api/overview')).body as OverviewView;
    const item = before.attention.find((a) => a.resolveKey)!;
    expect(item).toBeTruthy();
    const bad = await call('POST', `/api/overview/attention/${item.resolveKey}/resolve`, { note: '  ' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('Напишите, почему ошибки решены');
    expect((await call('POST', `/api/overview/attention/${item.resolveKey}/resolve`, { note: 'модели переоткрыли руками' })).status).toBe(204);
    const after = (await call('GET', '/api/overview')).body as OverviewView;
    expect(after.attention.some((a) => a.resolveKey === item.resolveKey)).toBe(false);
    const feed = (await call('GET', '/api/overview/feed')).body as FeedItem[];
    expect(feed.some((f) => f.text.includes('модели переоткрыли руками'))).toBe(true);
  });

  it('Наблюдатель не видит выгрузку ни в плитках, ни в ленте', async () => {
    setRole('Viewer');
    const o = (await call('GET', '/api/overview')).body as OverviewView;
    expect(o.tiles.some((t) => t.module === 'export')).toBe(false);
    const feed = (await call('GET', '/api/overview/feed')).body as FeedItem[];
    expect(feed.some((f) => f.module === 'export')).toBe(false);
  });

  it('уведомления: счётчик, прочитать одно и все, личный хаб', async () => {
    const db = getRuntime().db;
    let pinged = 0;
    getRuntime().bus.subscribe('/hubs/me', () => pinged++);
    notify(db, db.currentUserId, 'run.failed', 'Ошибки в расписании', 'Ночная выгрузка — ЖК Северный: 2 модели', '/export/history');
    expect(pinged).toBe(1);
    const count = (await call('GET', '/api/notifications/count')).body.unread as number;
    expect(count).toBeGreaterThan(0);
    const list = (await call('GET', '/api/notifications')).body as NotificationItem[];
    await call('POST', `/api/notifications/${list[0].id}/read`);
    expect((await call('GET', '/api/notifications/count')).body.unread).toBe(count - 1);
    await call('POST', '/api/notifications/read-all');
    expect((await call('GET', '/api/notifications/count')).body.unread).toBe(0);
    const bad = await call('PUT', '/api/notifications/settings', { muted: ['nope'] });
    expect(bad.body.error).toBe('Неизвестный вид уведомлений «nope»');
  });

  it('«Для вас»: ошибки расписаний, за которыми слежу', async () => {
    const today = (await call('GET', '/api/me/today')).body as { items: { text: string; count: number }[] };
    expect(today.items.some((i) => i.text.endsWith('расписания с ошибками за сутки'))).toBe(true);
  });
});
