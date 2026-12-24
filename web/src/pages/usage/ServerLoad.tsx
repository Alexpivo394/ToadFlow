import { useState } from 'react';
import { BarChart, LineChart } from '@mantine/charts';
import { SegmentedControl, Stack, Text } from '@mantine/core';
import { useApi } from '../../api/queries';
import { QueryState } from '../../components/QueryState';
import { t } from '../../i18n/ru';
import { formatDateTime } from '../../lib/format';
import type { ServerLoadPoint, ServerLoadView } from './api';
import { Block } from './parts';
import { withQuery } from './useUsageFilter';

const s = t.usage.loadSeries;
const digits = (value: number | null, by: number) => (value == null ? null : Math.round((value / by) * 100) / 100);

/** Показатели графика. Ось одна: у линий одного графика единица общая, разные величины — разные графики. */
const metrics = {
  cpu: { unit: ' %', series: [{ name: 'a', label: s.cpu, color: 'blue.6' }, { name: 'b', label: s.cpuMax, color: 'orange.6' }], of: (p: ServerLoadPoint) => [p.cpu, p.cpuMax] },
  ram: { unit: ' ГБ', series: [{ name: 'a', label: s.ramUsed, color: 'blue.6' }, { name: 'b', label: s.w3wp, color: 'orange.6' }],
    of: (p: ServerLoadPoint) => [digits(p.ramUsedMb, 1024), digits(p.w3wpMb, 1024)] },
  disk: { unit: ' мс', series: [{ name: 'a', label: s.disk, color: 'blue.6' }], of: (p: ServerLoadPoint) => [p.diskLatencyMs] },
  net: { unit: ' МБ/с', series: [{ name: 'a', label: s.netIn, color: 'blue.6' }, { name: 'b', label: s.netOut, color: 'orange.6' }],
    of: (p: ServerLoadPoint) => [digits(p.netIn, 1 << 20), digits(p.netOut, 1 << 20)] },
  calls: { unit: '', series: [{ name: 'a', label: s.calls, color: 'blue.6' }], of: (p: ServerLoadPoint) => [p.calls] },
} as const;

type Metric = keyof typeof metrics;

/** Нагрузка сервера и под ней, на той же оси времени, — сколько люди в это время ждали: видно, совпало ли. */
export function ServerLoad({ base, query }: { base: string; query: string }) {
  const [metric, setMetric] = useState<Metric>('cpu');
  const path = withQuery(`${base}/load`, query);
  const load = useApi<ServerLoadView>(['usage', 'servers', path], path, { keepPrevious: true });
  const { unit, series, of } = metrics[metric];

  return (
    <Block title={t.usage.loadTitle} actions={(
      <SegmentedControl size="xs" aria-label={t.usage.loadTitle} value={metric} onChange={(value) => setMetric(value as Metric)}
        data={(Object.keys(metrics) as Metric[]).map((value) => ({ value, label: t.usage.loadMetrics[value] }))} />
    )}>
      <QueryState query={load}>
        {({ points }) => points.every((p) => p.cpu == null && p.calls == null) ? <Text size="sm" c="dimmed">{t.usage.loadEmpty}</Text> : (
          <Stack gap="xs">
            <LineChart h={220} dataKey="at" withDots={false} connectNulls={false} strokeWidth={2} unit={unit} withLegend={series.length > 1} series={[...series]}
              curveType="linear" lineChartProps={{ syncId: 'server-load' }} xAxisProps={{ minTickGap: 48 }} yAxisProps={{ width: 70 }}
              data={points.map((p) => {
                const [a, b] = of(p);
                return { at: formatDateTime(p.at), a, b };
              })} />
            <Text size="sm" c="dimmed">{t.usage.waitsOver}</Text>
            <BarChart h={90} dataKey="at" barChartProps={{ syncId: 'server-load' }} xAxisProps={{ minTickGap: 48 }} yAxisProps={{ width: 70 }}
              series={[{ name: 'wait', label: t.usage.waits, color: 'grape.6' }]} valueFormatter={(v) => `${v.toLocaleString('ru-RU')} мин`}
              data={points.map((p) => ({ at: formatDateTime(p.at), wait: Math.round(p.waitMs / 6000) / 10 }))} />
          </Stack>
        )}
      </QueryState>
    </Block>
  );
}
