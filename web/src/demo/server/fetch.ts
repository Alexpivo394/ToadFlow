/** Что умеет отвечать на запросы: маршрутизатор демо или прокладка к текущему. */
export interface RequestHandler {
  handle(request: Request, rawBody?: unknown): Promise<Response>;
}

/**
 * Подменить fetch: всё, что идёт на /api/ этого же адреса, обрабатывает фальшивый сервер; остальное (статика демо) — настоящий fetch.
 * Возвращает функцию, которая вернёт прежний fetch.
 */
export function installFakeFetch(router: RequestHandler): () => void {
  const original = globalThis.fetch;
  const fake: typeof fetch = async (input, init) => {
    const request = input instanceof Request ? new Request(input, init) : new Request(absolute(String(input)), init);
    const url = new URL(request.url);
    if (url.origin === origin() && url.pathname.startsWith('/api/')) return router.handle(request, init?.body instanceof FormData ? init.body : undefined);
    return original(input, init);
  };
  globalThis.fetch = fake;
  return () => {
    globalThis.fetch = original;
  };
}

function origin(): string {
  return typeof location !== 'undefined' && location.origin && location.origin !== 'null' ? location.origin : 'http://demo.local';
}

function absolute(path: string): string {
  return new URL(path, origin() + '/').toString();
}
