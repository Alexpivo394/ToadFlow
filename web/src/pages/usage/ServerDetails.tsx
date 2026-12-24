import { Group, SimpleGrid, Stack, Table, Text } from '@mantine/core';
import { useNavigate } from 'react-router';
import { useApiMutation } from '../../api/queries';
import { RequireRole } from '../../auth/RequireRole';
import { HeaderHint } from '../../components/HeaderHint';
import { ConfirmButton } from '../../components/ui';
import { t } from '../../i18n/ru';
import { formatBytes, formatDateTime } from '../../lib/format';
import type { ServerCard } from './api';
import { formatDuration, formatMemory } from './format';
import { Block } from './parts';

/** Вкладка «Сервер»: железо, службы, что собирает агент и чем занят Revit Server; отключение и удаление — администратору. */
export function ServerDetails({ card }: { card: ServerCard }) {
  const { server } = card;
  const navigate = useNavigate();
  const disable = useApiMutation<void>('POST', () => `/api/usage/servers/${server.id}/disable`, { invalidate: ['usage'], success: t.usage.disabledDone });
  const remove = useApiMutation<void>('DELETE', () => `/api/usage/servers/${server.id}`, { invalidate: ['usage'], success: t.usage.deletedDone });
  const withYear = (name: string, year: number | null) => (year ? `${name} ${year}` : name);

  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Block title={t.usage.hardware}>
          <Facts rows={[
            [t.usage.cpu, `${card.cpu ?? '—'}${card.cores ? ` · ${card.cores} ядер` : ''}`],
            [t.usage.ram, formatMemory(card.ramMb)],
            [t.usage.os, card.os ?? '—'],
            ...server.disks.map((d) => [`Диск ${d.drive}`, t.usage.diskFree(formatBytes(d.freeBytes), formatBytes(d.totalBytes))]),
            [t.usage.logBytes, formatBytes(card.logBytes)],
            [t.usage.agent, server.agentVersion || '—'],
            [t.usage.lastSeen, formatDateTime(server.lastSeenAt)],
          ]} />
        </Block>
        <Stack gap="md">
          <Block title={t.usage.services}>
            <States rows={card.services.map((s) => ({ name: withYear(s.name, s.year), ok: s.running, text: s.running ? t.usage.running : t.usage.stopped }))} />
          </Block>
          <Block title={t.usage.collectors}>
            <States rows={card.collectors.map((c) => ({ name: withYear(t.usage.collectorNames[c.name] ?? c.name, c.year), ok: c.ok, text: c.ok ? t.usage.collecting : c.message ?? '—' }))} />
          </Block>
        </Stack>
      </SimpleGrid>
      {card.methods.length > 0 && (
        <Block title={t.usage.methods}>
          <Table.ScrollContainer minWidth={500}>
            <Table fz="sm" striped>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th><HeaderHint hint={t.hints.usage.methods}>{t.usage.method}</HeaderHint></Table.Th>
                  <Table.Th>{t.usage.count}</Table.Th><Table.Th>{t.usage.total}</Table.Th><Table.Th>{t.usage.avg}</Table.Th><Table.Th>{t.usage.maxTime}</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {card.methods.slice(0, 15).map((m) => (
                  <Table.Tr key={m.name}>
                    <Table.Td>{m.name}</Table.Td>
                    <Table.Td>{m.count.toLocaleString('ru-RU')}</Table.Td>
                    <Table.Td>{formatDuration(m.totalMs)}</Table.Td>
                    <Table.Td>{m.count ? `${Math.round(m.totalMs / m.count)} мс` : '—'}</Table.Td>
                    <Table.Td>{m.maxMs < 1000 ? `${m.maxMs} мс` : formatDuration(m.maxMs)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Block>
      )}
      <RequireRole role="Admin">
        <Group>
          {server.disabled ? (
            <ConfirmButton variant="light" question={t.usage.deleteQuestion} loading={remove.isPending}
              onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate('/usage/servers') })}>{t.usage.deleteServer}</ConfirmButton>
          ) : (
            <ConfirmButton variant="light" question={t.usage.disableQuestion} loading={disable.isPending} onConfirm={() => disable.mutate()}>{t.usage.disableServer}</ConfirmButton>
          )}
        </Group>
      </RequireRole>
    </Stack>
  );
}

function Facts({ rows }: { rows: string[][] }) {
  return (
    <Table fz="sm" withRowBorders={false}>
      <Table.Tbody>
        {rows.map(([label, value]) => <Table.Tr key={label}><Table.Td c="dimmed" w={190}>{label}</Table.Td><Table.Td>{value}</Table.Td></Table.Tr>)}
      </Table.Tbody>
    </Table>
  );
}

function States({ rows }: { rows: { name: string; ok: boolean; text: string }[] }) {
  if (rows.length === 0) return <Text size="sm" c="dimmed">—</Text>;
  return (
    <Table fz="sm" withRowBorders={false}>
      <Table.Tbody>
        {rows.map((r) => (
          <Table.Tr key={r.name}><Table.Td c="dimmed" w={190}>{r.name}</Table.Td><Table.Td><Text size="sm" c={r.ok ? 'teal' : 'red'}>{r.text}</Text></Table.Td></Table.Tr>
        ))}
      </Table.Tbody>
    </Table>
  );
}
