import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getRuntime, resetRuntime, setRole } from '../runtime';
import { HubConnectionBuilder, LogLevel } from './signalr';

describe('прослойка SignalR', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('changed из шины доходит до подписчика /hubs/ui, после stop — нет', async () => {
    const conn = new HubConnectionBuilder().withUrl('/hubs/ui', {}).withAutomaticReconnect().configureLogging(LogLevel.Warning).build();
    const handler = vi.fn();
    conn.on('changed', handler);
    await conn.start();
    getRuntime().bus.changed('jobs', '1');
    expect(handler).toHaveBeenCalledWith('jobs', '1');
    await conn.stop();
    getRuntime().bus.changed('jobs', '2');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('notification другого пользователя до /hubs/me не доходит', async () => {
    const conn = new HubConnectionBuilder().withUrl('/hubs/me').build();
    const handler = vi.fn();
    conn.on('notification', handler);
    await conn.start();
    const db = getRuntime().db;
    getRuntime().bus.notify(db.demoUsers.Operator);
    expect(handler).not.toHaveBeenCalled();
    getRuntime().bus.notify(db.currentUserId);
    expect(handler).toHaveBeenCalledTimes(1);
    setRole('Operator');
    getRuntime().bus.notify(db.demoUsers.Operator);
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it('после сброса подписка слушает новую шину', async () => {
    const conn = new HubConnectionBuilder().withUrl('/hubs/ui').build();
    const handler = vi.fn();
    conn.on('changed', handler);
    await conn.start();
    resetRuntime();
    getRuntime().bus.changed('agents');
    expect(handler).toHaveBeenCalledWith('agents', '');
  });
});
