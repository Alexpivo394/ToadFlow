import { useState, type ReactNode } from 'react';
import { Anchor, Box, Button, Group, SegmentedControl, Text } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import type { UserRole } from '../api/types';

export const demoBanner = 'Интерактивный пример · демонстрационные данные';

const roles: { value: UserRole; label: string }[] = [
  { value: 'Admin', label: 'Администратор' },
  { value: 'Operator', label: 'Координатор' },
  { value: 'Viewer', label: 'Наблюдатель' },
  { value: 'Designer', label: 'Проектировщик' },
];

export interface DemoShellProps {
  role: UserRole;
  onRole: (role: UserRole) => void;
  onReset: () => void;
  installUrl: string;
  /** Приложение: пересоздаётся при смене роли и сбросе. */
  children: () => ReactNode;
}

/** Плашка демо поверх приложения: всегда видно, что это пример, а не подключённый сервер. */
export function DemoShell({ role, onRole, onReset, installUrl, children }: DemoShellProps) {
  const [generation, setGeneration] = useState(0);
  return (
    <>
      <Box
        component="header"
        px="md"
        py={6}
        style={{ position: 'sticky', top: 0, zIndex: 300, background: 'var(--mantine-color-green-9)', color: 'white' }}
      >
        <Group justify="space-between" gap="xs" wrap="wrap">
          <Text size="sm" fw={600}>
            {demoBanner}
          </Text>
          <Group gap="xs" wrap="wrap">
            <SegmentedControl size="xs" value={role} onChange={(v) => onRole(v as UserRole)} data={roles} aria-label="Смотреть как" />
            <Button
              size="xs"
              variant="white"
              color="dark"
              leftSection={<IconRefresh size={14} />}
              onClick={() => {
                onReset();
                setGeneration((g) => g + 1);
              }}
            >
              Сбросить демо
            </Button>
            <Anchor href={installUrl} target="_blank" rel="noreferrer" c="white" size="sm" fw={600} underline="always">
              Поставить себе
            </Anchor>
          </Group>
        </Group>
      </Box>
      <div key={`${role}:${generation}`}>{children()}</div>
    </>
  );
}
