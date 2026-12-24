import { Group, SegmentedControl } from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';
import { t } from '../../i18n/ru';
import { useUsageFilter, type UsagePeriod } from './useUsageFilter';

/** Период без отборов людей и машин: на экранах серверов отбирать по ним нечего. «2 дня» — график по пяти минутам, длиннее — по часам. */
export function PeriodBar() {
  const { filter, setFilter } = useUsageFilter();
  const range: [string | null, string | null] = [filter.from ?? null, filter.to ?? null];
  return (
    <Group gap="sm">
      <SegmentedControl aria-label={t.usage.period} value={filter.period}
        data={(['2d', '7d', '30d', '90d', 'custom'] as UsagePeriod[]).map((value) => ({ value, label: t.usage.periods[value] }))}
        onChange={(value) => setFilter({ period: value as UsagePeriod })} />
      {filter.period === 'custom' && (
        <DatePickerInput type="range" w={240} aria-label={t.usage.range} placeholder={t.usage.range} valueFormat="DD.MM.YYYY" value={range}
          onChange={([from, to]) => setFilter({ from: from ? String(from).slice(0, 10) : undefined, to: to ? String(to).slice(0, 10) : undefined })} />
      )}
    </Group>
  );
}
