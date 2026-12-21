import type { UserRole } from '../../api/types';
import { error, latency } from './http';

/** Кто делает запрос: в демо — текущий демо-пользователь. */
export interface RouterUser {
  id: string;
  role: UserRole;
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface Ctx<U extends RouterUser = RouterUser> {
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  user: U;
  request: Request;
}

export type Handler<U extends RouterUser = RouterUser> = (ctx: Ctx<U>) => Response | Promise<Response>;

/**
 * Политика маршрута — как на сервере: Member — любой вошедший (и проектировщик); Viewer/Operator/Admin — сотрудники по рангу,
 * проектировщик ниже Наблюдателя. Нет role — Viewer (так у сервера по умолчанию: маршруты модулей для сотрудников).
 */
export interface RouteOptions {
  role?: UserRole | 'Member';
  anonymous?: boolean;
}

interface Route {
  method: Method;
  pattern: string;
  segments: string[];
  /** Сколько сегментов-параметров: при равной длине побеждает более конкретный путь. */
  params: number;
  handler: Handler;
  options: RouteOptions;
}

const rank: Record<UserRole, number> = { Designer: -1, Viewer: 0, Operator: 1, Admin: 2 };

export class DemoRouter<U extends RouterUser = RouterUser> {
  private readonly routes: Route[] = [];
  /** Запросы без обработчика — «METHOD /api/путь»: их ловит обход страниц. */
  readonly unknown = new Set<string>();

  constructor(private readonly currentUser: () => U | null) {}

  on(method: Method, pattern: string, handler: Handler<U>, options: RouteOptions = {}): void {
    const segments = pattern.split('/').filter(Boolean);
    this.routes.push({
      method,
      pattern,
      segments,
      params: segments.filter((s) => s.startsWith(':')).length,
      handler: handler as unknown as Handler,
      options,
    });
    // Конкретные пути раньше шаблонов: /api/users/pending раньше /api/users/:id.
    this.routes.sort((a, b) => a.params - b.params);
  }

  /** <c>rawBody</c> — тело как его передала страница (FormData): разбор multipart из Request в тестовом окружении ненадёжен. */
  async handle(request: Request, rawBody?: unknown): Promise<Response> {
    const url = new URL(request.url, 'http://demo.local');
    const method = request.method.toUpperCase() as Method;
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    await latency();

    for (const route of this.routes) {
      if (route.method !== method || route.segments.length !== parts.length) continue;
      const params: Record<string, string> = {};
      let ok = true;
      for (let i = 0; i < parts.length; i++) {
        const seg = route.segments[i];
        if (seg.startsWith(':')) {
          // «:id:guid» — как ограничение маршрута {id:guid} у сервера: подходит только GUID.
          const [name, constraint] = seg.slice(1).split(':');
          if (constraint === 'guid' && !/^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(parts[i])) {
            ok = false;
            break;
          }
          params[name] = parts[i];
        } else if (seg !== parts[i]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;

      const user = this.currentUser();
      if (!route.options.anonymous) {
        if (!user) return error(401, 'Нужно войти');
        const need = route.options.role ?? 'Viewer';
        if (need !== 'Member' && rank[user.role] < rank[need]) return error(403, 'Недостаточно прав');
      }
      try {
        return await route.handler({ params, query: url.searchParams, body: rawBody !== undefined ? rawBody : await readBody(request), user: user as U, request });
      } catch (e) {
        // Ошибка в обработчике демо — как 500 сервера, с текстом: видно в интерфейсе и в тестах.
        console.error('[demo]', method, url.pathname, e);
        return error(500, `Ошибка демо: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    this.unknown.add(`${method} ${url.pathname}`);
    return error(501, 'В демо этого пока нет');
  }
}

async function readBody(request: Request): Promise<unknown> {
  if (request.method === 'GET' || request.method === 'HEAD') return undefined;
  const type = request.headers.get('Content-Type') ?? '';
  if (type.includes('multipart/form-data')) return request.formData();
  const raw = await request.text();
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}
