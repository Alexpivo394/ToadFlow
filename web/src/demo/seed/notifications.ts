import type { Rng } from '../db/rng';
import type { DemoDb } from '../db/types';

// Уведомления, что уже лежат в колокольчиках демо-пользователей к началу визита.
export function seedNotifications(db: DemoDb, rng: Rng): void {
  const now = db.now().getTime();
  const add = (userId: string, kind: string, title: string, text: string, link: string | null, hoursAgo: number, read: boolean) =>
    db.notifications.push({
      id: db.notifications.length + 1,
      userId,
      kind,
      title,
      text,
      link,
      count: 1,
      at: new Date(now - hoursAgo * 3_600_000).toISOString(),
      readAt: read ? new Date(now - (hoursAgo - 0.5) * 3_600_000).toISOString() : null,
    });
  const { Admin, Operator } = db.demoUsers;
  const pending = db.users.find((u) => u.isPending);
  if (pending) add(Admin, 'user.pending', 'Новая заявка на регистрацию', `${pending.displayName} просит доступ`, '/admin/users', 20, false);
  for (const userId of [Admin, Operator]) {
    add(userId, 'run.failed', 'Ошибки в расписании', 'Выгрузка на коллизии — ЖК Северный: модель повреждена', '/clash/setup/history?status=Failed', 4, false);
    for (let i = 0; i < 6; i++) {
      const s = rng.pick(db.schedules);
      add(userId, 'run.failed', 'Ошибки в расписании', `${s.name}: 1 модель с ошибкой`, null, 30 + i * 26, true);
    }
  }
  db.seq.notification = db.notifications.length;
}
