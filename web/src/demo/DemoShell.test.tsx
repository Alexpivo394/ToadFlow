import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { useEffect } from 'react';
import { DemoShell, demoBanner } from './DemoShell';

describe('DemoShell', () => {
  it('показывает плашку и ссылку «Поставить себе»', () => {
    render(<MantineProvider><DemoShell onRole={() => {}} onReset={() => {}} role="Admin" installUrl="https://example.com/install">{() => <div />}</DemoShell></MantineProvider>);
    expect(screen.getByText(demoBanner)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Поставить себе' }).getAttribute('href')).toBe('https://example.com/install');
  });

  it('смена роли и сброс пересоздают приложение', () => {
    let mounts = 0;
    function Probe() {
      useEffect(() => {
        mounts++;
      }, []);
      return null;
    }
    const roles: string[] = [];
    const { rerender } = render(
      <MantineProvider><DemoShell onRole={(r) => roles.push(r)} onReset={() => {}} role="Admin" installUrl="#">{() => <Probe />}</DemoShell></MantineProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Сбросить демо' }));
    rerender(<MantineProvider><DemoShell onRole={(r) => roles.push(r)} onReset={() => {}} role="Designer" installUrl="#">{() => <Probe />}</DemoShell></MantineProvider>);
    expect(mounts).toBe(3);
  });
});
