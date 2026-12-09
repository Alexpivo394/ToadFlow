import { Text, Tooltip } from '@mantine/core';
import type { ReactNode } from 'react';

/**
 * Заголовок-термин с пояснением: подчёркнут пунктиром, пояснение всплывает при наведении и при фокусе с клавиатуры. Без
 * `hint` — просто текст.
 */
export function HeaderHint({ hint, children }: { hint?: string; children: ReactNode }) {
  if (!hint) return <>{children}</>;
  return (
    <Tooltip label={hint} multiline w={300} withArrow openDelay={300} events={{ hover: true, focus: true, touch: true }}>
      <Text span inherit tabIndex={0} style={{ textDecoration: 'underline dotted', textUnderlineOffset: 3, cursor: 'help' }}>
        {children}
      </Text>
    </Tooltip>
  );
}
