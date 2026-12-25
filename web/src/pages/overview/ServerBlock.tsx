import { Anchor, Group, Paper, Skeleton, Stack, Text } from '@mantine/core';
import { Link } from 'react-router';
import type { ServerStats } from '../../api/types';
import { t } from '../../i18n/ru';
import { formatBytes, formatRelative } from '../../lib/format';
import { useCanOpen } from '../../spaces/useSpaces';
import { loadStatus, share, useServerLoad } from './serverLoad';
import { ServerLoadTiles } from './ServerLoadTiles';

/** Сколько работает сервер: «12 д», «5 ч», «20 мин». */
function uptime(startedAt: string): string {
  const minutes = Math.max(0, Math.floor((Date.now() - new Date(startedAt).getTime()) / 60_000));
  if (minutes < 60) return `${minutes} мин`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} ч`;
  return `${Math.floor(minutes / 1440)} д`;
}

/** Сведения о сервере: версия, время работы, база, место на томах, память, рабочие процессы модулей. */
export function ServerFacts({ stats }: { stats: ServerStats }) {
  return (
    <Stack gap={4}>
      <Text size="sm">Версия {stats.version} · работает {uptime(stats.startedAt)}</Text>
      <Text size="sm">База {formatBytes(stats.databaseBytes)} · память сервера {formatBytes(stats.processMemoryBytes)}</Text>
      {stats.volumes.map((volume) => (
        <Text key={volume.name} size="sm" c={volume.freeBytes < volume.totalBytes * 0.1 ? 'red' : undefined}>
          {volume.name}: свободно {formatBytes(volume.freeBytes)} из {formatBytes(volume.totalBytes)}
        </Text>
      ))}
      {stats.workers.map((worker) => (
        <Text key={worker.module + worker.title} size="sm" c={worker.online ? undefined : 'red'}>
          {worker.title}: {worker.online ? 'в сети' : `не на связи${worker.lastSeenAt ? ` (последний раз ${formatRelative(worker.lastSeenAt)})` : ''}`}
        </Text>
      ))}
    </Stack>
  );
}

/** Кольцо занятости тома: зелёное, с 80 % — оранжевое, с 90 % — красное. */
function DiskRing({ used }: { used: number }) {
  const color = used >= 90 ? 'red' : used >= 80 ? 'orange' : 'green';
  const circumference = 2 * Math.PI * 15;
  return (
    <div style={{ position: 'relative', width: 64, height: 64, flexShrink: 0 }}>
      <svg viewBox="0 0 36 36" width={64} height={64} aria-hidden>
        <circle cx="18" cy="18" r="15" fill="none" stroke="var(--mantine-color-default-border)" strokeWidth="4" />
        <circle cx="18" cy="18" r="15" fill="none" stroke={`var(--mantine-color-${color}-6)`} strokeWidth="4" strokeLinecap="round"
          strokeDasharray={`${(used / 100) * circumference} ${circumference}`} transform="rotate(-90 18 18)" />
      </svg>
      <Text size="sm" fw={600} style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>{used} %</Text>
    </div>
  );
}

type Volume = ServerStats['volumes'][number];

const statusDot = { ok: 'live', warn: 'warn', bad: 'bad' } as const;

function Workers({ workers }: { workers: ServerStats['workers'] }) {
  return workers.map((worker) => (
    <Group key={worker.module + worker.title} gap={8} wrap="nowrap">
      <span className="ov-dot" data-tone={worker.online ? 'live' : 'bad'} />
      <div>
        <Text size="sm" fw={600}>{worker.title}</Text>
        <Text size="xs" c={worker.online ? 'dimmed' : 'red'}>
          {worker.online ? 'в сети' : `не на связи${worker.lastSeenAt ? ` ${formatRelative(worker.lastSeenAt)}` : ''}`}
        </Text>
      </div>
    </Group>
  ));
}

/**
 * Сервер на «Обзоре»: процессор, память, сеть и диск сейчас и за час, версия и время работы, рабочие процессы модулей. Показаний
 * машины нет (сервер не на Linux) — самый занятый том кольцом.
 */
export function ServerBlock({ stats }: { stats: ServerStats | undefined }) {
  const load = useServerLoad('hour', 5_000);
  const canOpen = useCanOpen();
  const fullest = stats?.volumes.filter((v) => v.totalBytes > 0)
    .reduce<Volume | null>((worst, v) => (!worst || v.freeBytes / v.totalBytes < worst.freeBytes / worst.totalBytes ? v : worst), null) ?? null;
  const diskUsed = fullest && share(fullest.totalBytes - fullest.freeBytes, fullest.totalBytes);
  const status = load.data ? loadStatus(load.data, diskUsed) : null;

  return (
    <Paper withBorder p="md" radius="lg" component="section" aria-label="Сервер">
      <Group justify="space-between" mb="sm" gap="xs">
        <Group gap={10}>
          <Text fw={650}>Сервер</Text>
          {status && (
            <Group gap={6}>
              <span className="ov-dot" data-tone={statusDot[status]} />
              <Text size="xs" c="dimmed">{t.serverLoad.status[status]}</Text>
            </Group>
          )}
        </Group>
        {stats && <Text size="xs" c="dimmed">{stats.version} · работает {uptime(stats.startedAt)}</Text>}
      </Group>
      {!stats ? <Text c="dimmed" size="sm">—</Text> : (
        <Stack gap="md">
          {load.isPending ? <Skeleton h={236} radius="md" /> : load.data ? <ServerLoadTiles load={load.data} volume={fullest} diskUsed={diskUsed} /> : fullest && (
            <Group gap="sm" wrap="nowrap">
              <DiskRing used={diskUsed ?? 0} />
              <div>
                <Text size="sm" fw={600}>{fullest.name}</Text>
                <Text size="xs" c="dimmed">свободно {formatBytes(fullest.freeBytes)} из {formatBytes(fullest.totalBytes)}</Text>
              </div>
            </Group>
          )}
          <Group justify="space-between" gap="lg">
            <Group gap="lg"><Workers workers={stats.workers} /></Group>
            {canOpen('/admin/server') && <Anchor component={Link} to="/admin/server" size="sm">{t.serverLoad.more}</Anchor>}
          </Group>
        </Stack>
      )}
    </Paper>
  );
}
