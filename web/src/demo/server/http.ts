// Ответы фальшивого сервера — в тех же формах, что у настоящего: JSON, { error } с кодом, файлы.

let latencyRange: [number, number] = [60, 200];

/** Задержка ответа, мс: в демо — живая сеть, в тестах — 0. */
export function setLatency(min: number, max = min): void {
  latencyRange = [min, max];
}

export function latency(): Promise<void> {
  const [min, max] = latencyRange;
  if (max <= 0) return Promise.resolve();
  const ms = min + Math.random() * (max - min);
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function json(data: unknown, status = 200): Response {
  return new Response(data === undefined ? null : JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

/** Ошибка, как у сервера: тело { error }, веб показывает его текст. */
export function error(status: number, message: string, extra?: Record<string, unknown>): Response {
  return json({ error: message, ...extra }, status);
}

export function noContent(): Response {
  return new Response(null, { status: 204 });
}

export function binary(buffer: ArrayBuffer | Blob, type: string): Response {
  return new Response(buffer, { status: 200, headers: { 'Content-Type': type } });
}

export function text(body: string, type: string, fileName?: string): Response {
  const headers: Record<string, string> = { 'Content-Type': `${type}; charset=utf-8` };
  if (fileName) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`;
  return new Response(body, { status: 200, headers });
}

/** Файлы, которые в демо не отдаются (Excel, zip): понятная причина вместо пустоты. */
export function unavailableFile(kind = 'Excel'): Response {
  return error(400, `В демо выгрузка в ${kind} недоступна — поставьте ToadFlow`);
}
