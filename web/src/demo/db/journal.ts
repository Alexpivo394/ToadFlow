import type { DemoDb, DemoUser } from './types';

export function nextId(db: DemoDb, kind: string): number {
  db.seq[kind] = (db.seq[kind] ?? 0) + 1;
  return db.seq[kind];
}

export function currentUser(db: DemoDb): DemoUser {
  return db.users.find((u) => u.id === db.currentUserId)!;
}

/** Строка журнала действий — как событие IDomainEvents на сервере: журнал и живые обновления. */
export function journal(db: DemoDb, actor: DemoUser | { kind: 'Agent' | 'System'; name: string }, kind: string, text: string): void {
  const isUser = 'role' in actor;
  db.events.push({
    id: nextId(db, 'event'),
    at: db.now().toISOString(),
    actorKind: isUser ? 'User' : actor.kind,
    actorName: isUser ? actor.displayName : actor.name,
    kind,
    text,
  });
  db.emit('events');
}
