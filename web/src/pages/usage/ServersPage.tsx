import { useState } from 'react';
import { Anchor, Button, Code, Group, List, Modal, Stack, Text } from '@mantine/core';
import { useNavigate } from 'react-router';
import { useApi, useApiMutation } from '../../api/queries';
import { RequireRole } from '../../auth/RequireRole';
import { DataTable, type Column } from '../../components/DataTable';
import { QueryState } from '../../components/QueryState';
import { CopyTextButton, YearBadge } from '../../components/ui';
import { t } from '../../i18n/ru';
import { formatBytes, formatDateTime, formatRelative } from '../../lib/format';
import type { ServerDisk, ServerRow } from './api';
import { formatLatency, formatPercent } from './format';
import { Block } from './parts';
import { PeriodBar } from './PeriodBar';
import { useUsageFilter, withQuery } from './useUsageFilter';

/** «Серверы»: машины с Revit Server, на которых стоит агент, — живы ли, кто работает и чем заняты. */
export function ServersPage() {
  const { query } = useUsageFilter();
  const path = withQuery('/api/usage/servers', query);
  const servers = useApi<ServerRow[]>(['usage', 'servers', path], path, { keepPrevious: true, refetchInterval: 60_000 });
  const [connecting, setConnecting] = useState(false);
  const navigate = useNavigate();

  const columns: Column<ServerRow>[] = [
    { key: 'name', title: t.usage.server, render: (r) => <Text size="sm" fw={500}>{r.name}</Text>, sort: (r) => r.name },
    { key: 'years', title: t.usage.serverYears, render: (r) => <Group gap={4}>{r.years.map((y) => <YearBadge key={y} year={y} />)}</Group> },
    { key: 'state', title: t.usage.state, render: (r) => <ServerState server={r} />, sort: (r) => (r.online ? 0 : 1) },
    { key: 'people', title: t.usage.peopleNow, hint: t.hints.usage.peopleNow, render: (r) => r.peopleNow ?? '—', sort: (r) => r.peopleNow },
    { key: 'cpu', title: t.usage.cpuNow, hint: t.hints.usage.cpuNow, render: (r) => formatPercent(r.cpu), sort: (r) => r.cpu },
    { key: 'latency', title: t.usage.diskLatency, hint: t.hints.usage.diskLatency, render: (r) => formatLatency(r.diskLatencyMs), sort: (r) => r.diskLatencyMs },
    { key: 'free', title: t.usage.freeSpace, render: (r) => freeSpace(r.disks), sort: (r) => tightest(r.disks)?.freeBytes ?? null },
    { key: 'syncs', title: t.usage.syncs, hint: t.hints.usage.serverSyncs, render: (r) => r.syncs, sort: (r) => r.syncs },
    {
      key: 'agent', title: t.usage.agent, sort: (r) => r.agentVersion,
      render: (r) => <Text size="sm">{r.agentVersion || '—'}{r.outdated && <Text span size="xs" c="orange"> · {t.usage.outdated}</Text>}</Text>,
    },
  ];

  const connect = <RequireRole role="Admin"><Button size="xs" onClick={() => setConnecting(true)}>{t.usage.connectServer}</Button></RequireRole>;
  return (
    <Stack gap="md">
      <PeriodBar />
      <QueryState query={servers}>
        {(rows) => (
          <Block actions={connect}>
            {rows.length === 0 ? <Text size="sm">{t.usage.serversEmpty}</Text>
              : <DataTable rows={rows} columns={columns} rowKey={(r) => r.id} onRowClick={(r) => navigate(`/usage/servers/${r.id}`)} />}
          </Block>
        )}
      </QueryState>
      {connecting && <ConnectServerModal onClose={() => setConnecting(false)} />}
    </Stack>
  );
}

/** Состояние агента цветом и словом: цвет один различают не все. */
export function ServerState({ server }: { server: ServerRow }) {
  const state = server.disabled ? 'disabled' : server.online ? 'online' : 'offline';
  return (
    <Text span size="sm" c={{ disabled: 'dimmed', online: 'teal', offline: 'red' }[state]} style={{ whiteSpace: 'nowrap' }}>
      {t.usage.serverStates[state]}{state === 'offline' && server.lastSeenAt ? ` · ${formatRelative(server.lastSeenAt)}` : ''}
    </Text>
  );
}

/** Диск, на котором меньше всего места в долях: он и станет проблемой первым. */
const tightest = (disks: ServerDisk[]) => [...disks].sort((a, b) => a.freeBytes / a.totalBytes - b.freeBytes / b.totalBytes)[0];

export function freeSpace(disks: ServerDisk[]) {
  const disk = tightest(disks);
  return disk ? `${disk.drive} ${formatBytes(disk.freeBytes)}` : '—';
}

function ConnectServerModal({ onClose }: { onClose: () => void }) {
  const create = useApiMutation<void, { code: string; expiresAt: string }>('POST', () => '/api/usage/servers/registration-codes');
  const text = t.usage.connect;
  return (
    <Modal opened onClose={onClose} title={text.title} size="lg">
      <List type="ordered" spacing="sm">
        <List.Item>
          {text.install}
          <Anchor href="https://github.com/Alexpivo394/ToadFlow/releases" target="_blank">{text.releases}</Anchor>,{' '}
          <Anchor href="https://github.com/Alexpivo394/ToadFlow/wiki/Revit-Server-Agent" target="_blank">{text.wiki}</Anchor>.
        </List.Item>
        <List.Item>
          {text.code}{' '}
          {create.data ? (
            <Group gap="xs" mt={6}>
              <Code fz="lg">{create.data.code}</Code>
              <CopyTextButton value={create.data.code} label={text.copy} copiedLabel={text.copied} />
              <Text size="xs" c="dimmed">{text.until(formatDateTime(create.data.expiresAt))}</Text>
            </Group>
          ) : (
            <Button size="compact-sm" mt={6} onClick={() => create.mutate()} loading={create.isPending}>{text.create}</Button>
          )}
        </List.Item>
        <List.Item>{text.done}</List.Item>
      </List>
    </Modal>
  );
}
