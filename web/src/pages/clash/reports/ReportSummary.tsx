import { Paper, SimpleGrid, Spoiler, Stack, Table, Text, UnstyledButton } from '@mantine/core';
import type { ReportView } from '../../../api/types';
import { Panel } from '../../../components/ui';
import { formatFullDateTime } from '../../../lib/format';
import { HeaderHint } from '../../../components/HeaderHint';
import { t } from '../../../i18n/ru';

const n = (value: number) => value.toLocaleString('ru-RU');

function Tile({ label, value, color, help }: { label: string; value: number; color?: string; help?: string }) {
  return (
    <Paper withBorder p="xs" radius="md">
      <Text fw={700} size="xl" c={color}>{n(value)}</Text>
      <Text size="xs" c="dimmed"><HeaderHint hint={help}>{label}</HeaderHint></Text>
    </Paper>
  );
}

/** «Сводка» отчёта: модели (свёрнуто), плитки и таблица пар в порядке справочника; щелчок по паре выбирает её. */
export function ReportSummary({ view, onPair }: { view: ReportView; onPair: (pair: string) => void }) {
  const s = view.summary;
  return (
    <Stack gap="sm">
      <Panel>
        <Spoiler maxHeight={0} showLabel={`Модели (${view.models.length})`} hideLabel="Скрыть модели">
          <Stack gap={2}>
            {view.models.map((m) => (
              <Text key={m.name} size="sm" c={m.unchecked ? 'red' : undefined}>
                {m.name} · {m.discipline} · выгружена {formatFullDateTime(m.uploadedAt)}{m.unchecked ? ' · не выгрузилась, не проверена' : ''}
              </Text>
            ))}
          </Stack>
        </Spoiler>
        <SimpleGrid cols={{ base: 2, sm: 4, lg: 7 }} mt="sm" data-testid="report-tiles">
          <Tile label="Новых" help={t.hints.clash.new} value={s.new} color="red" />
          <Tile label="Вернулись" help={t.hints.clash.returned} value={s.returned} color="grape" />
          <Tile label="Активных" help={t.hints.clash.active} value={s.active} color="orange" />
          <Tile label="Исправлено" help={t.hints.clash.fixed} value={s.fixed} color="green" />
          <Tile label="Ушли из-за правил" help={t.hints.clash.gone} value={s.goneByRules} />
          <Tile label="Не проверено" help={t.hints.clash.unchecked} value={s.unchecked} color="yellow.8" />
          <Tile label="Фиктивных" help={t.hints.clash.fake} value={s.fake} />
        </SimpleGrid>
      </Panel>

      {view.pairs.length > 0 && (
        <Panel>
          <Table highlightOnHover>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Пара разделов</Table.Th>
                <Table.Th ta="right"><HeaderHint hint={t.hints.clash.open}>Открытых сейчас</HeaderHint></Table.Th>
                <Table.Th ta="right"><HeaderHint hint={t.hints.clash.new}>Новых</HeaderHint></Table.Th>
                <Table.Th ta="right"><HeaderHint hint={t.hints.clash.returned}>Вернулись</HeaderHint></Table.Th>
                <Table.Th ta="right"><HeaderHint hint={t.hints.clash.fixed}>Исправлено</HeaderHint></Table.Th>
                <Table.Th ta="right"><HeaderHint hint={t.hints.clash.fake}>Фиктивных</HeaderHint></Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody data-testid="report-pairs">
              {view.pairs.map((p) => (
                <Table.Tr key={p.pair}>
                  <Table.Td>
                    <UnstyledButton onClick={() => onPair(p.pair)}><Text size="sm" c="blue">{p.label}</Text></UnstyledButton>
                  </Table.Td>
                  <Table.Td ta="right">{n(p.open)}</Table.Td>
                  <Table.Td ta="right">{n(p.new)}</Table.Td>
                  <Table.Td ta="right">{n(p.returned)}</Table.Td>
                  <Table.Td ta="right">{n(p.fixed)}</Table.Td>
                  <Table.Td ta="right">{n(p.fake)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Panel>
      )}
    </Stack>
  );
}
