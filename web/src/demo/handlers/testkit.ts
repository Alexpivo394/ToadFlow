import { getRuntime } from '../runtime';

/** Запрос к фальшивому серверу из тестов: статус и разобранное тело. */
export async function call(method: string, path: string, json?: unknown): Promise<{ status: number; body: any; text: string; type: string }> {
  const res = await getRuntime().router.handle(
    new Request(`http://demo.local${path}`, {
      method,
      body: json === undefined ? undefined : JSON.stringify(json),
      headers: { 'Content-Type': 'application/json' },
    }),
  );
  const type = res.headers.get('Content-Type') ?? '';
  const text = res.status === 204 ? '' : await res.text();
  return { status: res.status, body: type.includes('json') && text ? JSON.parse(text) : null, text, type };
}
