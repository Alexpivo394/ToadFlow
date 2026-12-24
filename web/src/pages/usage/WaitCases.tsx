import { Fragment, useState } from 'react';
import { Button, Table, Text } from '@mantine/core';
import { useApi } from '../../api/queries';
import { QueryState } from '../../components/QueryState';
import { formatDateTime } from '../../lib/format';
import { t } from '../../i18n/ru';
import type { WaitCase, WaitGroup } from './api';
import { formatDuration, formatMemory } from './format';
import { MachineLink, PersonLink } from './parts';
import { withQuery } from './useUsageFilter';
import { WaitServer } from './WaitServer';
import { HeaderHint } from '../../components/HeaderHint';

const outcomeColor: Record<string, string> = { Succeeded: 'teal', Failed: 'red', Cancelled: 'gray' };

/** Отдельные случаи строки «Ожидания»: кто, когда, сколько, на какой машине, сколько было свободной памяти. До 200 последних. */
export function WaitCases({ group, rowKey, kind, query }: { group: WaitGroup; rowKey: string; kind?: string; query: string }) {
  const path = withQuery('/api/usage/waits/cases', query, { group, key: rowKey, kind });
  const [open, setOpen] = useState<string | null>(null);
  const cases = useApi<WaitCase[]>(['usage', 'cases', path], path);
  return (
    <QueryState query={cases}>
      {(rows) => (
        <Table.ScrollContainer minWidth={700}>
          <Table striped fz="sm">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>{t.usage.when}</Table.Th>
                <Table.Th>{t.usage.kind}</Table.Th>
                <Table.Th>{t.usage.duration}</Table.Th>
                <Table.Th>{t.usage.outcome}</Table.Th>
                <Table.Th>{t.usage.person}</Table.Th>
                <Table.Th>{t.usage.machine}</Table.Th>
                <Table.Th>{t.usage.title}</Table.Th>
                <Table.Th><HeaderHint hint={t.hints.usage.freeMemory}>{t.usage.freeMemory}</HeaderHint></Table.Th>
                <Table.Th />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {rows.map((c) => (
                <Fragment key={c.id}>
                  <Table.Tr>
                    <Table.Td>{formatDateTime(c.startedAt)}</Table.Td>
                    <Table.Td>{t.usage.kinds[c.kind]}</Table.Td>
                    <Table.Td>{formatDuration(c.durationMs)}</Table.Td>
                    <Table.Td><Text size="sm" c={c.outcome === 'Succeeded' ? undefined : outcomeColor[c.outcome]}>{t.usage.outcomes[c.outcome]}</Text></Table.Td>
                    <Table.Td><PersonLink id={c.user.id} name={c.user.name} /></Table.Td>
                    <Table.Td><MachineLink machineKey={c.machine.key} name={c.machine.name} /></Table.Td>
                    <Table.Td>
                      <Text size="sm" title={c.modelPath}>{c.modelName}</Text>
                      {c.hostModel && <Text size="xs" c="dimmed">{t.usage.hostModel}: {c.hostModel}</Text>}
                    </Table.Td>
                    <Table.Td>{formatMemory(c.freeMemoryMb)}</Table.Td>
                    <Table.Td>
                      {c.modelPath.toLowerCase().startsWith('rsn://') && (
                        <Button size="compact-xs" variant="default" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
                          {t.usage.server}
                        </Button>
                      )}
                    </Table.Td>
                  </Table.Tr>
                  {open === c.id && <Table.Tr><Table.Td colSpan={9}><WaitServer id={c.id} /></Table.Td></Table.Tr>}
                </Fragment>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </QueryState>
  );
}
