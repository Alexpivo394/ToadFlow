import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AuthProvider } from '../../auth/AuthContext';
import { renderUi } from '../../test/renderApp';
import type { ServerRow } from './api';
import { ServersPage } from './ServersPage';

const user = (role: string) => ({ id: 'u1', login: 'u', displayName: role, role, isDisabled: false, lastLoginAt: null, disciplines: [] });
const gb = 1024 ** 3;
const server: ServerRow = {
  id: 's1', name: 'RVT-SRV-01', years: [2022, 2024], online: true, disabled: false, lastSeenAt: '2026-12-25T07:00:00Z', agentVersion: '3.9.0', outdated: false,
  peopleNow: 41, cpu: 18.4, diskLatencyMs: 2.54, syncs: 212,
  disks: [{ drive: 'C:', totalBytes: 200 * gb, freeBytes: 100 * gb }, { drive: 'D:', totalBytes: 1000 * gb, freeBytes: 38 * gb }],
};

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

function render(role: string, rows: ServerRow[]) {
  renderUi(<AuthProvider><ServersPage /><Where /></AuthProvider>, {
    '/api/auth/me': user(role),
    '/api/usage/servers': rows,
    'POST /api/usage/servers/registration-codes': { code: 'ABCD-1234', expiresAt: '2026-12-25T08:00:00Z' },
  }, '/usage/servers');
}

describe('ServersPage', () => {
  it('shows the state, the load and the disk closest to full; a row opens the card', async () => {
    render('Viewer', [server]);

    fireEvent.click(await screen.findByText('RVT-SRV-01'));

    expect(screen.getByText('в сети')).toBeTruthy();
    expect(screen.getByText('18 %')).toBeTruthy();
    expect(screen.getByText('2,5 мс')).toBeTruthy();
    expect(screen.getByText('D: 38 ГБ')).toBeTruthy();
    expect(screen.getByTestId('where').textContent).toBe('/usage/servers/s1');
  });

  it('a viewer cannot connect a server', async () => {
    render('Viewer', []);

    expect(await screen.findByText(/Серверов пока нет/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Подключить сервер' })).toBeNull();
  });

  it('an administrator gets a code', async () => {
    render('Admin', []);

    fireEvent.click(await screen.findByRole('button', { name: 'Подключить сервер' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Создать код' }));

    await waitFor(() => expect(screen.getByText('ABCD-1234')).toBeTruthy());
  });

  it('a silent server says so', async () => {
    render('Viewer', [{ ...server, online: false, disks: [], cpu: null, peopleNow: null }]);

    expect(await screen.findByText(/нет связи/)).toBeTruthy();
  });
});
