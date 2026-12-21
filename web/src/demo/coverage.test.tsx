import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { render, waitFor, cleanup } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { MantineProvider } from '@mantine/core';
import { DatesProvider } from '@mantine/dates';
import { ModalsProvider } from '@mantine/modals';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { appRoutes } from '../App';
import { setToken } from '../api/client';
import type { UserRole } from '../api/types';
import type { AuthState } from '../auth/AuthContext';
import { allSpaces } from '../spaces/registry';
import { visiblePages } from '../spaces/useSpaces';
import { theme } from '../theme';
import { extraPages } from './coverage-pages';
import { pendingRoutes } from './pending';
import { getRuntime, resetRuntime, setRole, type Runtime } from './runtime';
import { installFakeFetch } from './server/fetch';
import { setLatency } from './server/http';

vi.mock('@microsoft/signalr', () => import('./live/signalr'));

setLatency(0);

// Обход: каждая страница, видимая роли, открывается без запросов, которых фальшивый сервер не знает, и без сообщений об ошибке.

const rank: Record<UserRole, number> = { Designer: 0, Viewer: 0, Operator: 1, Admin: 2 };

function authOf(rt: Runtime, role: UserRole): AuthState {
  const user = rt.db.users.find((u) => u.id === rt.db.demoUsers[role])!;
  return {
    user,
    loading: false,
    login: async () => {},
    logout: () => {},
    refresh: async () => {},
    can: (r) => rank[role] >= rank[r],
    canWork: true,
    isStaff: role !== 'Designer',
    disciplines: user.disciplines ?? [],
  };
}


function pagesFor(rt: Runtime, role: UserRole): string[] {
  const auth = authOf(rt, role);
  const menu = allSpaces.flatMap((space) => visiblePages(space, auth).map((p) => p.to));
  return [...new Set(['/', '/profile', ...menu, ...extraPages.flatMap((f) => f(rt, role))])];
}

let inflight = 0;
let restore: () => void;

beforeAll(() => {
  resetRuntime();
  setToken('demo');
  restore = installFakeFetch({
    handle: async (request, rawBody) => {
      inflight++;
      try {
        return await getRuntime().router.handle(request, rawBody);
      } finally {
        inflight--;
      }
    },
  });
});
afterAll(() => restore());

async function settle() {
  // Тишина в сети два замера подряд — страница дорисовалась.
  let quiet = 0;
  await waitFor(
    () => {
      quiet = inflight === 0 ? quiet + 1 : 0;
      if (quiet < 3) throw new Error('ещё грузится');
    },
    { timeout: 8000, interval: 60 },
  );
}

const roles: UserRole[] = ['Admin', 'Operator', 'Viewer', 'Designer'];

it('все маршруты, которые зовут страницы, есть в фальшивом сервере', () => {
  expect(pendingRoutes).toEqual([]);
});

describe.each(roles)('обход страниц: %s', (role) => {
  const rt0 = (() => {
    resetRuntime();
    return getRuntime();
  })();
  const pages = pagesFor(rt0, role);

  it.each(pages)('%s', async (path) => {
    setRole(role);
    const rt = getRuntime();
    rt.router.unknown.clear();
    const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
    const view = render(
      <MantineProvider theme={theme}>
        <DatesProvider settings={{ locale: 'ru' }}>
          <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <ModalsProvider>
              <RouterProvider router={router} />
            </ModalsProvider>
          </QueryClientProvider>
        </DatesProvider>
      </MantineProvider>,
    );
    await settle();
    const missing = [...rt.router.unknown].map((r) => r.replace(/\/[0-9a-f-]{36}(?=\/|$)/g, '/:id').replace(/\/\d+(?=\/|$)/g, '/:n')).filter((r) => !pendingRoutes.includes(r));
    const errors = [...view.container.querySelectorAll('[role="alert"]')].map((a) => a.textContent ?? '').filter((t) => /Ошибка|не найдено|Недостаточно прав/i.test(t));
    // Страница упала целиком — экран аварии React Router.
    if (/Unexpected Application Error/.test(view.container.textContent ?? '')) errors.push(view.container.textContent!.slice(0, 300));
    view.unmount();
    cleanup();
    expect({ path, missing: [...new Set(missing)], errors }).toEqual({ path, missing: [], errors: [] });
  });
});
