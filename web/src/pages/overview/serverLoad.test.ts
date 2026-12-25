import { describe, expect, it } from 'vitest';
import type { ServerLoadPoint, ServerLoadView } from '../../api/types';
import { formatRate, loadSegments, loadStatus, rateMax, toneOf } from './serverLoad';

const point = (cpu: number | null, extra: Partial<ServerLoadPoint> = {}): ServerLoadPoint => ({
  at: '2026-12-25T10:00:00Z', cpu, cpuMax: cpu, ramUsed: 40, swapUsed: 0, netIn: null, netOut: null, diskRead: 0, diskWrite: 0, diskBusy: 0, ...extra,
});
const view = (now: ServerLoadPoint, points: ServerLoadPoint[] = []): ServerLoadView => ({ cores: 4, load1: 0, ramTotal: 100, swapTotal: 0, now, points });

describe('serverLoad', () => {
  it('thresholds are 80 and 90 percent', () => {
    expect([null, 79, 80, 89, 90].map(toneOf)).toEqual(['ok', 'ok', 'warn', 'warn', 'bad']);
  });

  it('a five-second CPU burst is not an overload, a whole busy minute is', () => {
    expect(loadStatus(view(point(100), [point(20)]), 30)).toBe('ok');
    expect(loadStatus(view(point(20), [point(95)]), 30)).toBe('bad');
    expect(loadStatus(view(point(100)), 30)).toBe('bad');
  });

  it('memory and disk count too, the worst wins', () => {
    expect(loadStatus(view(point(5, { ramUsed: 85 })), 30)).toBe('warn');
    expect(loadStatus(view(point(5, { ramUsed: 85 })), 95)).toBe('bad');
    expect(loadStatus(view(point(null)), null)).toBe('ok');
  });

  it('gaps break the line instead of drawing zero', () => {
    expect(loadSegments([0, 100, null, 50, null, 0, 0], 100, 60, 21).map((s) => s.line)).toEqual(['M0 20 L10 2', 'M50 20 L60 20']);
    expect(loadSegments([], 100, 60, 21)).toEqual([]);
  });

  it('rates', () => {
    expect(formatRate(null)).toBe('—');
    expect(formatRate(4.2 * 1024 ** 2)).toBe('4,2 МБ/с');
    expect(rateMax([point(1, { netIn: 5000 })], (p) => p.netIn)).toBe(1 << 20);
    expect(rateMax([point(1, { netIn: 5 << 20 })], (p) => p.netIn, (p) => p.netOut)).toBe(5 << 20);
  });
});
