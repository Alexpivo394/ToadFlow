import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AuthProvider } from '../../auth/AuthContext';
import { renderUi } from '../../test/renderApp';
import type { ServerCard, ServerModel, ServerOperation } from './api';
import { ServerPage } from './ServerPage';
import { operationNote, pickModels } from './ServerTabs';

const user = (role: string) => ({ id: 'u1', login: 'u', displayName: role, role, isDisabled: false, lastLoginAt: null, disciplines: [] });

const card: ServerCard = {
  server: { id: 's1', name: 'RVT-SRV-01', years: [2024], online: true, disabled: false, lastSeenAt: '2026-12-25T07:00:00Z', agentVersion: '3.9.0', outdated: false,
    peopleNow: 41, cpu: 18, diskLatencyMs: 2, disks: [], syncs: 212 },
  os: 'Windows Server 2019', cpu: 'Xeon', cores: 8, ramMb: 65536, logBytes: 1024 ** 3, infoAt: null,
  services: [{ name: 'IIS', year: null, running: true }, { name: 'AutoSync', year: 2024, running: false }],
  collectors: [{ name: 'log', year: 2024, ok: true, message: null }, { name: 'models', year: 2024, ok: false, message: 'Нет доступа к папке' }],
  syncMedianMs: 38_000, syncServerShare: 0.42, redos: 7, stalls: 1, locks: 1, methods: [{ name: 'LockData', count: 10, totalMs: 5000, maxMs: 900 }],
};

const operation: ServerOperation = {
  id: 'o1', kind: 'Sync', year: 2024, startedAt: '2026-12-25T07:00:00Z', durationMs: 370_000, serverMs: 40_000, calls: 90, person: { id: null, name: 'ivanov' },
  machine: { key: 'ws-01', name: 'WS-01' }, modelGuid: 'g', modelPath: 'Дом/АР.rvt', outcome: 'Succeeded', redos: 1, redoMs: 65_000,
  redoPerson: { id: 'u2', name: 'Петров' }, method: null,
};

const model = (patch: Partial<ServerModel>): ServerModel => ({
  guid: 'g', year: 2024, path: 'Дом/АР.rvt', sizeBytes: 100, growthBytes: 0, versions: 1, syncs: 1, authors: [], modifiedAt: new Date().toISOString(), deletedAt: null, ...patch,
});

function render(path: string, role = 'Viewer', answer: ServerCard = card) {
  const requested: string[] = [];
  const log = (value: unknown) => (url: string) => {
    requested.push(url);
    return value;
  };
  renderUi(<AuthProvider><Routes><Route path="/usage/servers/:id" element={<ServerPage />} /></Routes></AuthProvider>, {
    '/api/auth/me': user(role),
    '/api/usage/servers/s1': answer,
    '/api/usage/servers/s1/load': { stepMinutes: 60, points: [] },
    '/api/usage/servers/s1/operations': log([operation]),
    '/api/usage/servers/s1/models': [model({ path: 'Дом/КР.rvt' })],
    '/api/usage/servers/s1/locks': [
      { year: 2024, path: 'Дом/КР.rvt', admin: true, user: null, options: null, lockType: null, since: '2026-12-25T06:00:00Z', seenAt: '2026-12-25T06:30:00Z' },
      { year: 2024, path: 'Дом/ОВ.rvt', admin: false, user: 'sidorov', options: 130, lockType: 0, since: '2026-12-25T06:00:00Z', seenAt: '2026-12-25T06:45:00Z' },
      { year: 2024, path: 'Дом/АР.rvt', admin: false, user: 'petrova', options: 0, lockType: 0, since: '2026-12-25T06:00:00Z', seenAt: '2026-12-25T06:01:00Z' },
    ],
    '/api/usage/servers/s1/errors': [{ year: 2024, source: 'ModelService', kind: 'ModelMissingException', count: 3, lastAt: '2026-12-25T06:00:00Z', text: null }],
  }, path);
  return requested;
}

describe('ServerPage', () => {
  it('shows totals and an operation with the redo explained', async () => {
    render('/usage/servers/s1');

    expect(await screen.findByRole('heading', { name: 'RVT-SRV-01' })).toBeTruthy();
    expect(screen.getByText('42 %')).toBeTruthy();
    expect(screen.getByText('Блокировки · 1')).toBeTruthy();
    expect(await screen.findByText('6 мин 10 с')).toBeTruthy();
    expect(screen.getByText('переделка: Петров сохранил(а) раньше, потеряно 1 мин 05 с')).toBeTruthy();
    expect(screen.getByText('За этот период нагрузки нет: агент ещё не работал.')).toBeTruthy();
  });

  it('only redos is asked from the server, not filtered from the first 500', async () => {
    const requested = render('/usage/servers/s1');
    await screen.findByText('6 мин 10 с');

    fireEvent.click(screen.getByLabelText('Только с переделкой'));

    await waitFor(() => expect(requested.some((url) => url.includes('redos=true'))).toBe(true));
  });

  it('attention links open their tabs', async () => {
    render('/usage/servers/s1?tab=locks');

    expect(await screen.findByText('sidorov')).toBeTruthy();
    expect(screen.getByText('45 мин 00 с')).toBeTruthy();
    expect(screen.getByText('Запись, совместная')).toBeTruthy();
    expect(screen.getByText('не указан')).toBeTruthy();
    expect(screen.getAllByText('Заблокирована')).toHaveLength(1);
    expect(screen.getAllByText('Операция Revit')).toHaveLength(2);
  });

  it('errors are explained in words', async () => {
    render('/usage/servers/s1?tab=errors');

    expect(await screen.findByText('Модели с таким путём на сервере нет')).toBeTruthy();
  });

  it('the server tab tells which service is down and which collector fails', async () => {
    render('/usage/servers/s1?tab=server');

    expect(await screen.findByText('остановлена')).toBeTruthy();
    expect(screen.getByText('Нет доступа к папке')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Отключить агента' })).toBeNull();
  });

  it('an administrator deletes only a disabled server', async () => {
    render('/usage/servers/s1?tab=server', 'Admin', { ...card, server: { ...card.server, disabled: true } });

    expect(await screen.findByRole('button', { name: 'Удалить сервер' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Отключить агента' })).toBeNull();
  });
});

describe('server models and notes', () => {
  const old = new Date(Date.now() - 100 * 86_400_000).toISOString();
  const models = [model({ guid: 'a', growthBytes: 5 }), model({ guid: 'b', growthBytes: 50 }), model({ guid: 'c', modifiedAt: old }), model({ guid: 'd', deletedAt: old })];

  it.each([
    ['all', ['a', 'b', 'c']],
    ['growing', ['b', 'a']],
    ['idle', ['c']],
    ['deleted', ['d']],
  ])('filter %s', (filter, expected) => {
    expect(pickModels(models, filter).map((m) => m.guid)).toEqual(expected);
  });

  it('an abandoned operation and an unknown redo author are named', () => {
    expect(operationNote({ ...operation, outcome: 'Abandoned', redoPerson: null })).toBe('не сохранено; переделка, потеряно 1 мин 05 с');
  });
});
