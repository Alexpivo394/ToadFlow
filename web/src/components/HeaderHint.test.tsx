import { fireEvent, render, screen } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { describe, expect, it } from 'vitest';
import { theme } from '../theme';
import { HeaderHint } from './HeaderHint';

const renderHint = (hint?: string) =>
  render(<MantineProvider theme={theme}><HeaderHint hint={hint}>Полнота</HeaderHint></MantineProvider>);

describe('HeaderHint', () => {
  it('HeaderHint_Hover_ShowsHint', async () => {
    renderHint('Доля элементов, у которых заполнено всё');
    fireEvent.mouseEnter(screen.getByText('Полнота'));
    expect(await screen.findByText('Доля элементов, у которых заполнено всё')).toBeTruthy();
  });

  it('HeaderHint_Focus_ShowsHint', async () => {
    renderHint('Пояснение');
    fireEvent.focus(screen.getByText('Полнота'));
    expect(await screen.findByText('Пояснение')).toBeTruthy();
  });

  it('HeaderHint_NoHint_PlainText', () => {
    renderHint();
    expect(screen.getByText('Полнота').getAttribute('tabindex')).toBeNull();
  });
});
