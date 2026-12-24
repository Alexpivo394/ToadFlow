import { Anchor, Group, Stack, Text } from '@mantine/core';
import { Link } from 'react-router';
import { useApi } from '../../api/queries';
import { QueryState } from '../../components/QueryState';
import { t } from '../../i18n/ru';
import type { ServerCase } from './api';
import { formatDuration, formatLatency, formatPercent } from './format';

/** «Что было на сервере» в случае ожидания: вывод словами и числа, из которых он сделан. */
export function WaitServer({ id }: { id: string }) {
  const path = `/api/usage/waits/cases/${id}/server`;
  const query = useApi<ServerCase>(['usage', 'case-server', id], path);
  return (
    <QueryState query={query}>
      {(c) => (
        <Stack gap={4} p="xs">
          <Group justify="space-between">
            <Text size="sm" fw={600}>{t.usage.onServer}{c.server ? ` · ${c.server.name}` : ''}</Text>
            {c.server && <Anchor component={Link} to={`/usage/servers/${c.server.id}`} size="sm">{t.usage.openServer}</Anchor>}
          </Group>
          {c.state !== 'Found' && <Text size="sm" c="dimmed">{t.usage.caseStates[c.state]}</Text>}
          {c.reasons.map((reason) => <Text key={reason} size="sm" fw={500}>{t.usage.reasons[reason]}</Text>)}
          {c.operation && (
            <Text size="sm">
              {t.usage.caseOperation(t.usage.serverKinds[c.operation.kind], formatDuration(c.operation.durationMs), formatDuration(c.operation.serverMs))}
              {c.operation.redos > 0 && `; ${c.operation.redoPerson ? t.usage.redo(c.operation.redoPerson.name, formatDuration(c.operation.redoMs))
                : t.usage.redoUnknown(formatDuration(c.operation.redoMs))}`}
            </Text>
          )}
          {c.stalls.map((s) => <Text key={s.id} size="sm">{t.usage.caseStall(s.method ?? '', formatDuration(s.durationMs))}</Text>)}
          {c.others.length > 0 && <Text size="sm">{t.usage.caseOthers([...new Set(c.others.map((o) => o.person.name))].join(', '))}</Text>}
          {c.load && <Text size="sm" c="dimmed">{t.usage.caseLoad(formatPercent(c.load.cpu), formatLatency(c.load.diskLatencyMs))}</Text>}
        </Stack>
      )}
    </QueryState>
  );
}
