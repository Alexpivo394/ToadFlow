import { Anchor, Breadcrumbs, Group, Paper, SimpleGrid, Stack, Tabs, Text, Title } from '@mantine/core';
import { Link, useParams, useSearchParams } from 'react-router';
import { useApi } from '../../api/queries';
import { HeaderHint } from '../../components/HeaderHint';
import { QueryState } from '../../components/QueryState';
import { YearBadge } from '../../components/ui';
import { t } from '../../i18n/ru';
import type { ServerCard } from './api';
import { formatDuration, formatPercent } from './format';
import { PeriodBar } from './PeriodBar';
import { ServerDetails } from './ServerDetails';
import { ServerLoad } from './ServerLoad';
import { freeSpace, ServerState } from './ServersPage';
import { ServerErrors, ServerLocks, ServerModels, ServerOperations } from './ServerTabs';
import { useUsageFilter, withQuery } from './useUsageFilter';

const tabs = ['operations', 'models', 'locks', 'errors', 'server'];

/** Карточка сервера Revit: итоги, график нагрузки с ожиданиями людей и вкладки. */
export function ServerPage() {
  const { id = '' } = useParams();
  const { query } = useUsageFilter();
  const [params, setParams] = useSearchParams();
  const base = `/api/usage/servers/${encodeURIComponent(id)}`;
  const path = withQuery(base, query);
  const card = useApi<ServerCard>(['usage', 'servers', path], path, { keepPrevious: true, refetchInterval: 60_000 });
  const tab = tabs.includes(params.get('tab') ?? '') ? params.get('tab')! : 'operations';

  // Сортировка и страница — у каждой вкладки свои: со сменой вкладки прежние теряют смысл.
  const setTab = (value: string | null) => setParams((current) => {
    const next = new URLSearchParams(current);
    for (const key of ['page', 'sort', 'dir', 'q']) next.delete(key);
    if (value && value !== 'operations') next.set('tab', value);
    else next.delete('tab');
    return next;
  }, { replace: true });

  return (
    <Stack gap="md">
      <Breadcrumbs>
        <Anchor component={Link} to="/usage/servers" size="sm">{t.usage.servers}</Anchor>
        <Text size="sm">{card.data?.server.name ?? '…'}</Text>
      </Breadcrumbs>
      <PeriodBar />
      <QueryState query={card} title={t.usage.serverMissing}>
        {(c) => (
          <Stack gap="md">
            <Group gap="sm">
              <Title order={2}>{c.server.name}</Title>
              {c.server.years.map((year) => <YearBadge key={year} year={year} />)}
              <ServerState server={c.server} />
            </Group>
            <SimpleGrid cols={{ base: 2, sm: 4, lg: 7 }}>
              <Fact value={String(c.server.peopleNow ?? '—')} label={t.usage.peopleNow} hint={t.hints.usage.peopleNow} />
              <Fact value={String(c.server.syncs)} label={t.usage.syncs} hint={t.hints.usage.serverSyncs} />
              <Fact value={formatDuration(c.syncMedianMs)} label={t.usage.syncMedian} hint={t.hints.usage.serverMedian} />
              <Fact value={formatPercent(c.syncServerShare == null ? null : c.syncServerShare * 100)} label={t.usage.share} hint={t.hints.usage.serverShare} />
              <Fact value={String(c.redos)} label={t.usage.redos} hint={t.hints.usage.redos} />
              <Fact value={String(c.stalls)} label={t.usage.stalls} hint={t.hints.usage.stalls} />
              <Fact value={freeSpace(c.server.disks)} label={t.usage.freeSpace} />
            </SimpleGrid>
            <ServerLoad base={base} query={query} />
            <Tabs value={tab} onChange={setTab} keepMounted={false}>
              <Tabs.List mb="md">
                {tabs.map((key) => (
                  <Tabs.Tab key={key} value={key}>{t.usage.serverTabs[key]}{key === 'locks' && c.locks > 0 ? ` · ${c.locks}` : ''}</Tabs.Tab>
                ))}
              </Tabs.List>
              <Tabs.Panel value="operations"><ServerOperations base={base} query={query} /></Tabs.Panel>
              <Tabs.Panel value="models"><ServerModels base={base} query={query} /></Tabs.Panel>
              <Tabs.Panel value="locks"><ServerLocks base={base} /></Tabs.Panel>
              <Tabs.Panel value="errors"><ServerErrors base={base} query={query} /></Tabs.Panel>
              <Tabs.Panel value="server"><ServerDetails card={c} /></Tabs.Panel>
            </Tabs>
          </Stack>
        )}
      </QueryState>
    </Stack>
  );
}

function Fact({ value, label, hint }: { value: string; label: string; hint?: string }) {
  return (
    <Paper withBorder radius="md" p="sm">
      <Text fz={20} fw={700} lh={1.2}>{value}</Text>
      <Text size="xs" c="dimmed"><HeaderHint hint={hint}>{label}</HeaderHint></Text>
    </Paper>
  );
}
