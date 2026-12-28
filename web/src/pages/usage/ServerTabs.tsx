import { useState } from 'react';
import { Badge, Group, SegmentedControl, Select, Stack, Switch, Text } from '@mantine/core';
import { useApi } from '../../api/queries';
import { DataTable, type Column } from '../../components/DataTable';
import { QueryState } from '../../components/QueryState';
import { Empty, YearBadge } from '../../components/ui';
import { t } from '../../i18n/ru';
import { formatBytes, formatDateTime } from '../../lib/format';
import type { ServerError, ServerLock, ServerModel, ServerOperation, ServerPerson } from './api';
import { formatDuration } from './format';
import { Block, CsvButton, MachineLink, PersonLink } from './parts';
import { withQuery } from './useUsageFilter';

const modelName = (path: string | null) => path?.split('/').at(-1) ?? '—';

/** Человек операции: учётка — ссылкой, имя из лога — просто текстом. */
export const ServerPersonName = ({ person }: { person: ServerPerson }) =>
  person.id ? <PersonLink id={person.id} name={person.name} /> : <Text span size="sm">{person.name}</Text>;

/** Чем кончилась операция и что её задержало. */
export function operationNote(o: ServerOperation): string {
  const notes = [];
  if (o.kind === 'Stall' && o.method) notes.push(o.method);
  if (o.outcome === 'Abandoned') notes.push(t.usage.abandoned);
  if (o.redos > 0) notes.push(o.redoPerson ? t.usage.redo(o.redoPerson.name, formatDuration(o.redoMs)) : t.usage.redoUnknown(formatDuration(o.redoMs)));
  return notes.join('; ');
}

export function ServerOperations({ base, query }: { base: string; query: string }) {
  const [kind, setKind] = useState<string | null>(null);
  const [redos, setRedos] = useState(false);
  const [long, setLong] = useState(false);
  const path = withQuery(`${base}/operations`, query, { kind: kind ?? undefined, redos: redos ? 'true' : undefined, order: long ? 'long' : undefined });
  const operations = useApi<ServerOperation[]>(['usage', 'servers', path], path, { keepPrevious: true });

  const columns: Column<ServerOperation>[] = [
    { key: 'at', title: t.usage.when, render: (o) => formatDateTime(o.startedAt), sort: (o) => o.startedAt },
    { key: 'kind', title: t.usage.kind, render: (o) => t.usage.serverKinds[o.kind], sort: (o) => t.usage.serverKinds[o.kind] },
    { key: 'person', title: t.usage.person, render: (o) => <ServerPersonName person={o.person} />, sort: (o) => o.person.name },
    { key: 'machine', title: t.usage.machine, render: (o) => <MachineLink machineKey={o.machine.key} name={o.machine.name} />, sort: (o) => o.machine.name },
    { key: 'model', title: t.usage.model, render: (o) => <Text size="sm" title={o.modelPath ?? o.modelGuid}>{modelName(o.modelPath)}</Text>, sort: (o) => modelName(o.modelPath) },
    { key: 'duration', title: t.usage.duration, render: (o) => formatDuration(o.durationMs), sort: (o) => o.durationMs },
    { key: 'server', title: t.usage.serverTime, hint: t.hints.usage.serverTime, render: (o) => formatDuration(o.serverMs), sort: (o) => o.serverMs },
    { key: 'note', title: t.usage.outcome, render: (o) => <Text size="sm">{operationNote(o) || t.usage.outcomes.Succeeded}</Text> },
  ];

  return (
    <Block actions={(
      <Group gap="sm">
        <Select size="xs" w={220} aria-label={t.usage.kind} placeholder={t.usage.allOperations} clearable value={kind} onChange={setKind}
          data={Object.entries(t.usage.serverKinds).map(([value, label]) => ({ value, label }))} />
        <Switch size="xs" label={t.usage.onlyRedos} checked={redos} onChange={(e) => setRedos(e.currentTarget.checked)} />
        <Switch size="xs" label={t.usage.longest} checked={long} onChange={(e) => setLong(e.currentTarget.checked)} />
        <CsvButton fileName="операции-сервера"
          header={[t.usage.when, t.usage.kind, t.usage.person, t.usage.machine, t.usage.model, `${t.usage.duration}, с`, `${t.usage.serverTime}, с`, t.usage.outcome]}
          rows={() => (operations.data ?? []).map((o) => [formatDateTime(o.startedAt), t.usage.serverKinds[o.kind], o.person.name, o.machine.name, o.modelPath,
            Math.round(o.durationMs / 1000), Math.round(o.serverMs / 1000), operationNote(o)])} />
      </Group>
    )}>
      <QueryState query={operations}>
        {(rows) => (
          <Stack gap="xs">
            <DataTable rows={rows} columns={columns} rowKey={(o) => o.id} search={(o) => `${o.person.name} ${o.machine.name} ${o.modelPath ?? ''}`} />
            {rows.length === 500 && <Text size="xs" c="dimmed">{t.usage.latest500}</Text>}
          </Stack>
        )}
      </QueryState>
    </Block>
  );
}

const idleBefore = () => Date.now() - 90 * 86_400_000;

/** Отборы моделей; удалённые видны только в своём. */
export function pickModels(models: ServerModel[], filter: string): ServerModel[] {
  if (filter === 'deleted') return models.filter((m) => m.deletedAt);
  const alive = models.filter((m) => !m.deletedAt);
  if (filter === 'growing') return alive.filter((m) => (m.growthBytes ?? 0) > 0).sort((a, b) => b.growthBytes! - a.growthBytes!);
  if (filter === 'idle') return alive.filter((m) => m.modifiedAt && new Date(m.modifiedAt).getTime() < idleBefore());
  return alive;
}

const formatGrowth = (bytes: number | null) => (bytes == null ? '—' : bytes === 0 ? '0' : `${bytes > 0 ? '+' : '−'}${formatBytes(Math.abs(bytes))}`);

export function ServerModels({ base, query }: { base: string; query: string }) {
  const [filter, setFilter] = useState('all');
  const path = withQuery(`${base}/models`, query);
  const models = useApi<ServerModel[]>(['usage', 'servers', path], path, { keepPrevious: true });

  const columns: Column<ServerModel>[] = [
    {
      key: 'path', title: t.usage.model, sort: (m) => modelName(m.path),
      render: (m) => (
        <>
          <Text size="sm">{modelName(m.path)}{m.deletedAt && <Text span size="xs" c="red"> · {t.usage.deletedModel} {formatDateTime(m.deletedAt)}</Text>}</Text>
          <Text size="xs" c="dimmed">{m.path.split('/').slice(0, -1).join(' / ')}</Text>
        </>
      ),
    },
    { key: 'year', title: t.usage.serverYears, render: (m) => <YearBadge year={m.year} />, sort: (m) => m.year },
    { key: 'size', title: t.usage.size, render: (m) => formatBytes(m.sizeBytes), sort: (m) => m.sizeBytes },
    { key: 'growth', title: t.usage.growth, hint: t.hints.usage.growth, render: (m) => formatGrowth(m.growthBytes), sort: (m) => m.growthBytes },
    { key: 'syncs', title: t.usage.syncs, render: (m) => m.syncs || '—', sort: (m) => m.syncs },
    { key: 'versions', title: t.usage.versions, render: (m) => m.versions || '—', sort: (m) => m.versions },
    { key: 'authors', title: t.usage.authors, render: (m) => <Text size="sm" lineClamp={1} title={m.authors.join(', ')}>{m.authors.join(', ') || '—'}</Text>, sort: (m) => m.authors.length },
    { key: 'modified', title: t.usage.modified, render: (m) => formatDateTime(m.modifiedAt), sort: (m) => m.modifiedAt },
  ];

  return (
    <Block actions={(
      <SegmentedControl size="xs" aria-label={t.usage.model} value={filter} onChange={setFilter}
        data={Object.entries(t.usage.modelFilters).map(([value, label]) => ({ value, label }))} />
    )}>
      <QueryState query={models}>
        {(rows) => <DataTable rows={pickModels(rows, filter)} columns={columns} rowKey={(m) => `${m.year}-${m.guid}`} search={(m) => m.path} empty={t.usage.modelsEmpty} />}
      </QueryState>
    </Block>
  );
}

export function ServerLocks({ base }: { base: string }) {
  const locks = useApi<ServerLock[]>(['usage', 'servers', `${base}/locks`], `${base}/locks`, { refetchInterval: 60_000 });
  const columns: Column<ServerLock>[] = [
    { key: 'path', title: t.usage.model, render: (l) => <Text size="sm" title={l.path}>{modelName(l.path)}</Text>, sort: (l) => modelName(l.path) },
    {
      key: 'state', title: t.usage.lockState, hint: t.hints.usage.lockState, sort: (l) => (l.admin ? 0 : 1),
      render: (l) => <Badge size="sm" variant="light" color={l.admin ? 'red' : 'gray'}>{l.admin ? t.usage.lockStates.admin : t.usage.lockStates.operation}</Badge>,
    },
    { key: 'user', title: t.usage.lockedBy, render: (l) => l.user ?? '—', sort: (l) => l.user },
    { key: 'lockType', title: t.usage.lockType, hint: t.hints.usage.lockType, render: (l) => lockType(l) ?? '—', sort: lockType },
    { key: 'since', title: t.usage.lockedSince, hint: t.hints.usage.lockedSince, render: (l) => formatDateTime(l.since), sort: (l) => l.since },
    { key: 'for', title: t.usage.lockedFor, render: (l) => formatDuration(held(l)), sort: held },
  ];
  return (
    <Block>
      <QueryState query={locks}>
        {(rows) => rows.length === 0 ? <Empty>{t.usage.locksEmpty}</Empty> : <DataTable rows={rows} columns={columns} rowKey={(l) => `${l.year}-${l.admin}-${l.path}`} />}
      </QueryState>
    </Block>
  );
}

/** «Запись, совместная · права на элементы»; null — тип неизвестен. Настоящие серверы присылают 0 — «не указан». */
function lockType({ options, lockType: target }: ServerLock): string | null {
  const names = t.usage.lockTypes;
  if (options === 0) return names.notSet;
  const access = options === null ? null : options & 2 ? (options & 1 ? names.readWrite : names.write) : options & 1 ? names.read : null;
  if (options === null || access === null) return null;
  return `${access}${options & 128 ? `, ${names.shared}` : ''}${target === 1 ? ` · ${names.permissions}` : ''}`;
}

/** Сколько держали на момент последней проверки: жива ли блокировка сейчас, агент узнает на следующей. */
const held = (l: ServerLock) => Math.max(0, new Date(l.seenAt).getTime() - new Date(l.since).getTime());

export function ServerErrors({ base, query }: { base: string; query: string }) {
  const path = withQuery(`${base}/errors`, query);
  const errors = useApi<ServerError[]>(['usage', 'servers', path], path, { keepPrevious: true });
  const columns: Column<ServerError>[] = [
    {
      key: 'kind', title: t.usage.errorKind, sort: (e) => e.kind,
      render: (e) => (
        <>
          <Text size="sm">{t.usage.errorKinds[e.kind] ?? e.kind}</Text>
          {e.kind !== 'LogGap' && t.usage.errorKinds[e.kind] && <Text size="xs" c="dimmed">{e.kind}</Text>}
          {e.text && <Text size="xs" c="dimmed">{e.text}</Text>}
        </>
      ),
    },
    { key: 'source', title: t.usage.errorSource, render: (e) => `${e.source} ${e.year}`, sort: (e) => e.source },
    { key: 'count', title: t.usage.errorCount, render: (e) => e.count, sort: (e) => e.count },
    { key: 'last', title: t.usage.errorLast, render: (e) => formatDateTime(e.lastAt), sort: (e) => e.lastAt },
  ];
  return (
    <Block>
      <QueryState query={errors}>
        {(rows) => rows.length === 0 ? <Empty>{t.usage.errorsEmpty}</Empty>
          : <DataTable rows={rows} columns={columns} rowKey={(e) => `${e.year}-${e.source}-${e.kind}`} />}
      </QueryState>
    </Block>
  );
}
