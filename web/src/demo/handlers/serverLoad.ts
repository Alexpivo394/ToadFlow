import type { ServerLoadPoint, ServerLoadView } from '../../api/types';

// Нагрузка машины сервера (Overview/ServerLoadHistory.cs): плавные волны и всплески прогонов коллизий. Значение зависит только от
// времени, поэтому график за час едет влево, а не прыгает при каждом опросе.

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const RAM = 32 * GB;

/** Ровный шум 0…1 по номеру шага. */
const noise = (n: number) => {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
};

function pointAt(at: number, step: number): ServerLoadPoint {
  const n = Math.floor(at / step);
  const minutes = at / 60_000;
  const wave = (Math.sin(minutes / 9) + 1) / 2;
  const burst = Math.max(0, Math.sin(minutes / 4.3) - 0.72) * 3; // прогон коллизий
  const cpu = Math.round((9 + wave * 14 + burst * 52 + noise(n) * 7) * 10) / 10;
  return {
    at: new Date(at).toISOString(),
    cpu,
    cpuMax: Math.min(100, Math.round((cpu + 6 + noise(n + 7) * 12) * 10) / 10),
    ramUsed: Math.round((11.5 + wave * 1.6 + burst * 4) * GB),
    swapUsed: Math.round(0.2 * GB),
    netIn: Math.round((1.2 + wave * 6 + noise(n + 1) * 5) * MB),
    netOut: Math.round((0.6 + noise(n + 2) * 2.4) * MB),
    diskRead: Math.round((0.8 + burst * 60 + noise(n + 3) * 6) * MB),
    diskWrite: Math.round((2 + wave * 9 + noise(n + 4) * 6) * MB),
    diskBusy: Math.round((3 + burst * 30 + noise(n + 5) * 5) * 10) / 10,
  };
}

export function serverLoad(now: number, range: 'hour' | 'day'): ServerLoadView {
  const step = range === 'hour' ? 60_000 : 300_000;
  const count = range === 'hour' ? 60 : 288;
  const last = Math.floor(now / step) * step;
  const points = Array.from({ length: count }, (_, i) => pointAt(last - (count - i) * step, step));
  const current = pointAt(now, 5_000);
  return { cores: 12, load1: Math.round((current.cpu! / 100) * 12 * 100) / 100, ramTotal: RAM, swapTotal: 4 * GB, now: current, points };
}
