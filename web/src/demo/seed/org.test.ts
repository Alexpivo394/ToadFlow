import { describe, expect, it } from 'vitest';
import { seed } from './index';

const now = new Date('2026-12-21T09:00:00Z');

describe('seed: организация', () => {
  it('детерминирован: одно зерно и момент — одинаковые данные', () => {
    expect(JSON.stringify(seed(now))).toBe(JSON.stringify(seed(now)));
  });

  it('людей не меньше 40, у каждой демо-роли есть пользователь', () => {
    const db = seed(now);
    expect(db.users.length).toBeGreaterThanOrEqual(40);
    for (const role of ['Admin', 'Operator', 'Viewer', 'Designer'] as const) expect(db.demoUsers[role]).toBeTruthy();
    expect(db.users.find((u) => u.id === db.demoUsers.Designer)?.disciplines).toEqual(['ВК', 'ОВ']);
  });

  it('нет следов настоящего прода', () => {
    const text = JSON.stringify(seed(now)).toLowerCase();
    expect(text).not.toContain('vsapp04');
    expect(text).not.toContain('rilyd');
  });
});
