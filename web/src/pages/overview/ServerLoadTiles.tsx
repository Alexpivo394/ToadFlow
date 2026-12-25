import type { ReactNode } from 'react';
import { Text } from '@mantine/core';
import type { ServerLoadPoint, ServerLoadView, ServerStats } from '../../api/types';
import { t } from '../../i18n/ru';
import { formatBytes } from '../../lib/format';
import { formatRate, loadSegments, rateMax, share, toneOf, type LoadTone } from './serverLoad';

const s = t.serverLoad;
const width = 200;
const height = 40;

interface Line {
  values: (number | null)[];
  color: string;
}

/** Мини-график за час от нуля: первая линия с заливкой, вторая — только линия. */
function Spark({ lines, max }: { lines: Line[]; max: number }) {
  return (
    <svg className="ov-load-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden>
      {lines.map(({ values, color }, i) => loadSegments(values, max, width, height).map(({ line, area }) => (
        <g key={`${color}${line}`}>
          {i === 0 && <path d={area} fill={color} opacity={0.16} />}
          <path d={line} fill="none" stroke={color} strokeWidth={1.75} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </g>
      )))}
    </svg>
  );
}

function Metric({ label, tone = 'ok', value, note, lines, max, hint }: {
  label: string; tone?: LoadTone; value: ReactNode; note: ReactNode; lines: Line[]; max: number; hint?: string;
}) {
  return (
    <div className="ov-load" role="group" aria-label={label} title={hint}>
      <Text size="xs" c="dimmed" fw={600}>{label}</Text>
      <div className="ov-load-value" data-tone={tone}>{value}</div>
      <Text size="xs" c="dimmed" className="ov-load-note">{note}</Text>
      <Spark lines={lines} max={max} />
    </div>
  );
}

const percent = (value: number | null) => (value == null ? '—' : `${Math.round(value)} %`);
const color = (name: string) => `var(--mantine-color-${name}-5)`;

/** Процессор, память, сеть и диск машины сервера: сейчас и за последний час. */
export function ServerLoadTiles({ load, volume, diskUsed }: { load: ServerLoadView; volume: ServerStats['volumes'][number] | null; diskUsed: number | null }) {
  const { now, points } = load;
  const ram = share(now.ramUsed, load.ramTotal);
  const noNet = now.netIn == null && now.netOut == null;
  const line = (name: string, of: (p: ServerLoadPoint) => number | null): Line => ({ color: color(name), values: points.map(of) });
  return (
    <div className="ov-loads">
      <Metric label={s.cpu} tone={toneOf(now.cpu)} value={percent(now.cpu)} note={s.cores(load.cores)} max={100} lines={[line('blue', (p) => p.cpu)]} />
      <Metric label={s.ram} tone={toneOf(ram)} value={percent(ram)} note={`${formatBytes(now.ramUsed)} ${s.of(formatBytes(load.ramTotal))}`}
        max={load.ramTotal} lines={[line('violet', (p) => p.ramUsed)]} />
      <Metric label={s.net} max={rateMax(points, (p) => p.netIn, (p) => p.netOut)} hint={noNet ? s.netHint : undefined}
        value={noNet ? '—' : <span title={s.series.netIn}>↓ {formatRate(now.netIn)}</span>}
        note={noNet ? s.noData : <span title={s.series.netOut}>↑ {formatRate(now.netOut)}</span>}
        lines={[line('teal', (p) => p.netIn), line('orange', (p) => p.netOut)]} />
      <Metric label={s.disk} tone={toneOf(diskUsed)} value={percent(diskUsed)} hint={volume?.name}
        note={<>{volume && <>{s.free(formatBytes(volume.freeBytes))}<br /></>}{s.series.read} {formatRate(now.diskRead)} · {s.series.write} {formatRate(now.diskWrite)}</>}
        max={rateMax(points, (p) => p.diskRead, (p) => p.diskWrite)} lines={[line('cyan', (p) => p.diskRead), line('orange', (p) => p.diskWrite)]} />
    </div>
  );
}
