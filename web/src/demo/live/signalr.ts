// Прослойка вместо @microsoft/signalr в демо-сборке (алиас в vite.config.ts): хабов нет, события идут из шины симуляции.
import { getRuntime } from '../runtime';
import type { HubName } from './bus';

export enum LogLevel {
  Trace = 0,
  Debug = 1,
  Information = 2,
  Warning = 3,
  Error = 4,
  Critical = 5,
  None = 6,
}

type Handler = (...args: never[]) => void;

export class HubConnection {
  private readonly handlers = new Map<string, Handler[]>();
  private unsubscribe: (() => void) | null = null;

  constructor(readonly url: string) {}

  on(method: string, handler: Handler): void {
    this.handlers.set(method, [...(this.handlers.get(method) ?? []), handler]);
  }

  /** Переподключений в демо не бывает: связь не рвётся. */
  onreconnected(handler: () => void): void {
    void handler;
  }

  start(): Promise<void> {
    if (!this.unsubscribe)
      this.unsubscribe = getRuntime().bus.subscribe(this.url as HubName, (method, ...args) => {
        for (const h of this.handlers.get(method) ?? []) (h as (...a: unknown[]) => void)(...args);
      });
    return Promise.resolve();
  }

  stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    return Promise.resolve();
  }
}

export class HubConnectionBuilder {
  private url = '';
  withUrl(url: string, options?: unknown): this {
    void options;
    this.url = url;
    return this;
  }
  withAutomaticReconnect(options?: unknown): this {
    void options;
    return this;
  }
  configureLogging(level: LogLevel): this {
    void level;
    return this;
  }
  build(): HubConnection {
    return new HubConnection(this.url);
  }
}
