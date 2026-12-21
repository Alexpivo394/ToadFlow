// Прослойка вместо @microsoft/signalr в демо-сборке (алиас в vite.config.ts): хабов нет, события идут из симуляции.
// Пока — заглушка с тем же экспортом; наполняется шиной событий.

export enum LogLevel {
  Trace = 0,
  Debug = 1,
  Information = 2,
  Warning = 3,
  Error = 4,
  Critical = 5,
  None = 6,
}

type Listener = (...args: never[]) => void;

export class HubConnection {
  constructor(readonly url: string) {}
  on(method: string, handler: Listener): void {
    void method;
    void handler;
  }
  onreconnected(handler: () => void): void {
    void handler;
  }
  start(): Promise<void> {
    return Promise.resolve();
  }
  stop(): Promise<void> {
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
