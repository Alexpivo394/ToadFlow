import type { DemoDb } from '../db/types';

/** Симуляция фермы: тикает раз в секунду и двигает очередь. Шаги тика добавляют модули. */
export class Sim {
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Шаги тика: агенты, задания, расписания, конвейер коллизий. */
  readonly steps: ((db: DemoDb, tick: number) => void)[] = [];
  private count = 0;

  constructor(private readonly db: DemoDb) {}

  get running(): boolean {
    return this.timer !== null;
  }

  start(intervalMs = 1000): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  tick(): void {
    this.count++;
    for (const step of this.steps) step(this.db, this.count);
  }
}
