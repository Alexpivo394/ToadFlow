import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AuthProvider } from '../../auth/AuthContext';
import { renderUi } from '../../test/renderApp';
import type { ServerCase } from './api';
import { WaitServer } from './WaitServer';

const none: ServerCase = { state: 'NoData', server: { id: 's1', name: 'RVT-SRV-01' }, operation: null, load: null, stalls: [], others: [], reasons: [] };
const render = (answer: ServerCase) => renderUi(<AuthProvider><WaitServer id="c1" /></AuthProvider>, { '/api/usage/waits/cases/c1/server': answer });

describe('WaitServer', () => {
  it('says there is no server data instead of blaming anyone', async () => {
    render(none);

    expect(await screen.findByText('Агент сервера за это время ничего не прислал.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Открыть сервер' }).getAttribute('href')).toBe('/usage/servers/s1');
  });

  it('explains the redo in words and numbers', async () => {
    render({
      ...none, state: 'Found', reasons: ['Redo'], load: { cpu: 18, cpuMax: 30, diskLatencyMs: 3, people: 41 },
      operation: {
        id: 'o', kind: 'Sync', year: 2024, startedAt: '2026-12-25T07:00:00Z', durationMs: 350_000, serverMs: 40_000, calls: 1, person: { id: null, name: 'i' },
        machine: { key: 'w', name: 'W' }, modelGuid: 'g', modelPath: null, outcome: 'Succeeded', redos: 1, redoMs: 65_000, redoPerson: { id: null, name: 'Петров' }, method: null,
      },
    });

    expect(await screen.findByText(/^Синхронизация переделывалась/)).toBeTruthy();
    expect(screen.getByText(/5 мин 50 с, из них сервер работал 40 с; переделка: Петров/)).toBeTruthy();
    expect(screen.getByText('Нагрузка: процессор 18 %, диск 3 мс')).toBeTruthy();
  });
});
