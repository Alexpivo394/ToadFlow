// Шина событий демо: то, что настоящий сервер шлёт через хабы SignalR.

export type HubName = '/hubs/ui' | '/hubs/me';
type Listener = (method: string, ...args: unknown[]) => void;

export class Bus {
  private readonly listeners = new Map<HubName, Set<Listener>>();
  /** Чей личный хаб слушается (текущий демо-пользователь). */
  constructor(private readonly currentUserId: () => string) {}

  subscribe(hub: HubName, fn: Listener): () => void {
    let set = this.listeners.get(hub);
    if (!set) this.listeners.set(hub, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  /** changed(entity, id) — общий хаб: страницы перечитывают затронутые данные. */
  changed(entity: string, id = ''): void {
    for (const fn of this.listeners.get('/hubs/ui') ?? []) fn('changed', entity, id);
  }

  /** notification — личный хаб: доходит только до того, кому адресовано. */
  notify(userId: string): void {
    if (userId !== this.currentUserId()) return;
    for (const fn of this.listeners.get('/hubs/me') ?? []) fn('notification');
  }
}
