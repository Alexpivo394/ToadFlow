import { useState } from 'react';
import { LineChart } from '@mantine/charts';
import { Loader, SegmentedControl, SimpleGrid, Stack, Text } from '@mantine/core';
import type { ServerLoadPoint, ServerLoadView } from '../../api/types';
import { Panel } from '../../components/ui';
import { t } from '../../i18n/ru';
import { formatBytes, formatDateTime } from '../../lib/format';
import { formatRate, useServerLoad } from '../overview/serverLoad';

const s = t.serverLoad;
const scaled = (value: number | null, by: number) => (value == null ? null : Math.round((value / by) * 100) / 100);
const percent = (value: number | null) => (value == null ? '—' : `${String(value).replace('.', ',')} %`);

interface ChartProps {
  title: string;
  now: string;
  unit: string;
  names: [string, string];
  points: ServerLoadPoint[];
  of: (p: ServerLoadPoint) => [number | null, number | null];
  max?: number;
}

function Chart({ title, now, unit, names, points, of, max }: ChartProps) {
  const data = points.map((p) => {
    const [a, b] = of(p);
    return { at: formatDateTime(p.at), a, b };
  });
  return (
    <section aria-label={title}>
      <Text size="sm" fw={600}>{title}</Text>
      <Text size="xs" c="dimmed" mb="xs">{now}</Text>
      {data.every((d) => d.a == null && d.b == null) ? <Text size="sm" c="dimmed">{s.noData}</Text> : (
        <LineChart h={180} dataKey="at" data={data} unit={unit} withDots={false} connectNulls={false} strokeWidth={2} curveType="linear" withLegend
          series={[{ name: 'a', label: names[0], color: 'blue.6' }, { name: 'b', label: names[1], color: 'orange.6' }]}
          lineChartProps={{ syncId: 'machine-load' }} xAxisProps={{ minTickGap: 48 }} yAxisProps={{ width: 70, domain: [0, max ?? 'auto'] }} />
      )}
    </section>
  );
}

function Charts({ load }: { load: ServerLoadView }) {
  const { now, points } = load;
  const noNet = now.netIn == null && now.netOut == null;
  const gb = 1024 ** 3;
  const mb = 1024 ** 2;
  return (
    <Stack>
      {points.length < 2 && <Text size="sm" c="dimmed">{s.collecting}</Text>}
      <SimpleGrid cols={{ base: 1, md: 2 }} spacing="xl">
        <Chart title={s.cpu} unit=" %" names={[s.series.cpu, s.series.cpuMax]} points={points} max={100} of={(p) => [p.cpu, p.cpuMax]}
          now={`${percent(now.cpu)} · ${s.loadAverage(load.load1.toLocaleString('ru-RU'), s.cores(load.cores))}`} />
        <Chart title={s.ram} unit=" ГБ" names={[s.series.ram, s.series.swap]} points={points} max={Math.ceil(load.ramTotal / gb)}
          of={(p) => [scaled(p.ramUsed, gb), scaled(p.swapUsed, gb)]}
          now={`${formatBytes(now.ramUsed)} ${s.of(formatBytes(load.ramTotal))} · ${s.series.swap} ${formatBytes(now.swapUsed)} ${s.of(formatBytes(load.swapTotal))}`} />
        <Chart title={s.net} unit=" МБ/с" names={[s.series.netIn, s.series.netOut]} points={points} of={(p) => [scaled(p.netIn, mb), scaled(p.netOut, mb)]}
          now={noNet ? s.netHint : `${s.series.netIn} ${formatRate(now.netIn)} · ${s.series.netOut} ${formatRate(now.netOut)}`} />
        <Chart title={s.diskIo} unit=" МБ/с" names={[s.series.read, s.series.write]} points={points} of={(p) => [scaled(p.diskRead, mb), scaled(p.diskWrite, mb)]}
          now={`${s.series.read} ${formatRate(now.diskRead)} · ${s.series.write} ${formatRate(now.diskWrite)} · ${s.diskBusy(percent(now.diskBusy))}`} />
      </SimpleGrid>
    </Stack>
  );
}

/** Нагрузка машины сервера за час или сутки. */
export function ServerLoadCharts() {
  const [range, setRange] = useState<'hour' | 'day'>('hour');
  const load = useServerLoad(range, 15_000);
  return (
    <Panel title={s.title} actions={(
      <SegmentedControl size="xs" aria-label={s.title} value={range} onChange={(value) => setRange(value as 'hour' | 'day')}
        data={[{ value: 'hour', label: s.ranges.hour }, { value: 'day', label: s.ranges.day }]} />
    )}>
      {load.isPending ? <Loader size="sm" /> : load.data ? <Charts load={load.data} /> : <Text size="sm" c="dimmed">{s.unavailable}</Text>}
    </Panel>
  );
}
