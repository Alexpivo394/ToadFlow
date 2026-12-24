import { useEffect, useState } from 'react';
import { Button, Group, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { useApi, useApiMutation } from '../../api/queries';
import { useAuth } from '../../auth/AuthContext';
import { Panel } from '../../components/ui';
import { t } from '../../i18n/ru';
import type { UsageSettings } from './api';

type Field = { key: keyof UsageSettings; label: string; hint?: string; min: number; max: number; error?: string };

const retention: Field = { key: 'retentionMonths', label: t.usage.retention, hint: t.usage.retentionHint, min: 1, max: 120, error: t.usage.retentionRange };
const servers: Field[] = [
  { key: 'serverSilentMinutes', label: t.usage.serverSilent, min: 3, max: 1440 },
  { key: 'serverLockMinutes', label: t.usage.serverLock, min: 1, max: 10_080 },
  { key: 'serverLowDiskPercent', label: t.usage.serverLowDisk, min: 0, max: 90 },
  { key: 'serverLowDiskGb', label: t.usage.serverLowDiskGb, min: 0, max: 10_000 },
];
const fields = [retention, ...servers];

const parse = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN);
const isValid = (field: Field, text: string) => parse(text) >= field.min && parse(text) <= field.max;

/** Настройки «Аналитики»: срок хранения и пороги для серверов Revit. Видят все, кому виден модуль, меняет администратор. */
export function SettingsPage() {
  const { can } = useAuth();
  const readOnly = !can('Admin');
  const saved = useApi<UsageSettings>(['usage', 'settings'], '/api/usage/settings');
  const [text, setText] = useState<Record<keyof UsageSettings, string> | null>(null);
  const save = useApiMutation<UsageSettings>('PUT', () => '/api/usage/settings', { invalidate: ['usage'], success: t.usage.saved });

  useEffect(() => {
    if (saved.data && text === null) setText(Object.fromEntries(fields.map((f) => [f.key, String(saved.data[f.key])])) as Record<keyof UsageSettings, string>);
  }, [saved.data, text]);

  const input = (field: Field) => (
    <TextInput key={field.key} label={field.label} description={field.hint} inputMode="numeric" disabled={readOnly || text === null} value={text?.[field.key] ?? ''}
      error={text && !isValid(field, text[field.key]) ? field.error ?? t.usage.range2(field.min, field.max) : null}
      onChange={(e) => {
        const value = e.currentTarget.value;
        setText((current) => current && { ...current, [field.key]: value });
      }} />
  );

  return (
    <Panel>
      <Stack gap="md" maw={560}>
        {input(retention)}
        <Text fw={600} size="sm" mt="sm">{t.usage.serverSettings}</Text>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>{servers.map(input)}</SimpleGrid>
        {!readOnly && (
          <Group>
            <Button disabled={!text || fields.some((f) => !isValid(f, text[f.key]))} loading={save.isPending}
              onClick={() => save.mutate(Object.fromEntries(fields.map((f) => [f.key, parse(text![f.key])])) as unknown as UsageSettings)}>{t.usage.save}</Button>
          </Group>
        )}
      </Stack>
    </Panel>
  );
}
