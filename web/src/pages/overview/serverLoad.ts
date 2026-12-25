import { useApi } from '../../api/queries';
import type { ServerLoadPoint, ServerLoadView } from '../../api/types';
import { formatBytes } from '../../lib/format';

export type LoadTone = 'ok' | 'warn' | 'bad';

/** Порог заполненности и загрузки: с 80 % — внимание, с 90 % — плохо. */
export function toneOf(percent: number | null): LoadTone {
  if (percent == null || percent < 80) return 'ok';
  return percent < 90 ? 'warn' : 'bad';
}

export const share = (used: number, total: number): number | null => (total > 0 ? Math.round((used / total) * 100) : null);

export const formatRate = (bytesPerSecond: number | null): string => (bytesPerSecond == null ? '—' : `${formatBytes(bytesPerSecond)}/с`);

/** Как дела у машины. Процессор — по последней полной минуте: всплеск на пять секунд ещё не перегрузка. */
export function loadStatus(load: ServerLoadView, diskUsed: number | null): LoadTone {
  const cpu = load.points.length > 0 ? load.points[load.points.length - 1].cpu : load.now.cpu;
  const tones = [cpu, share(load.now.ramUsed, load.ramTotal), diskUsed].map(toneOf);
  return tones.includes('bad') ? 'bad' : tones.includes('warn') ? 'warn' : 'ok';
}

/** Линия мини-графика от нуля до `max`; null — разрыв. Каждый отрезок отдельно, чтобы закрасить под ним. */
export function loadSegments(values: (number | null)[], max: number, width: number, height: number): { line: string; area: string }[] {
  const x = (i: number) => Math.round((i / Math.max(1, values.length - 1)) * width * 10) / 10;
  const y = (v: number) => Math.round((height - 1 - Math.min(1, max > 0 ? v / max : 0) * (height - 3)) * 10) / 10;
  const segments: { line: string; area: string }[] = [];
  let from = -1;
  for (let i = 0; i <= values.length; i++) {
    const known = i < values.length && values[i] != null;
    if (known && from < 0) from = i;
    if (known || from < 0) continue;
    if (i - from > 1) {
      const line = values.slice(from, i).map((v, k) => `${k === 0 ? 'M' : 'L'}${x(from + k)} ${y(v!)}`).join(' ');
      segments.push({ line, area: `${line} L${x(i - 1)} ${height} L${x(from)} ${height}Z` });
    }
    from = -1;
  }
  return segments;
}

/** Верх шкалы для байт в секунду: не ниже 1 МБ/с, чтобы фоновый шорох не выглядел бурей. */
export const rateMax = (points: ServerLoadPoint[], ...of: ((p: ServerLoadPoint) => number | null)[]): number =>
  Math.max(1 << 20, ...points.flatMap((p) => of.map((f) => f(p) ?? 0)));

/** Нагрузка машины сервера; скрытая вкладка не опрашивает. data === null — показаний нет. */
export function useServerLoad(range: 'hour' | 'day', refetchInterval: number) {
  return useApi<ServerLoadView | null>(['server-load', range], `/api/overview/server-load?range=${range}`, { refetchInterval, keepPrevious: true });
}
