import { StrictMode, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { MantineProvider } from '@mantine/core';
import { DatesProvider } from '@mantine/dates';
import { ModalsProvider } from '@mantine/modals';
import { Notifications } from '@mantine/notifications';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import dayjs from 'dayjs';
import 'dayjs/locale/ru';
import '@mantine/core/styles.css';
import '@mantine/dates/styles.css';
import '@mantine/charts/styles.css';
import '@mantine/notifications/styles.css';
import { appRoutes } from './App';
import { retryPolicy } from './api/queries';
import { theme } from './theme';

dayjs.locale('ru');

/**
 * Приложение целиком: провайдеры, свой кеш запросов и роутер. Обычный вход монтирует его один раз; демо пересоздаёт при смене
 * роли и сбросе (новый ключ — новый кеш, данные прежней роли не остаются).
 */
export function AppRoot({ basename }: { basename?: string }) {
  // Data router: без него нельзя остановить уход со страницы с несохранённым черновиком (useBlocker).
  const [router] = useState(() => createBrowserRouter(appRoutes(), basename ? { basename } : undefined));
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: retryPolicy, refetchOnWindowFocus: true } } }),
  );
  return (
    <DatesProvider settings={{ locale: 'ru', firstDayOfWeek: 1 }}>
      <QueryClientProvider client={queryClient}>
        <ModalsProvider>
          <RouterProvider router={router} />
        </ModalsProvider>
      </QueryClientProvider>
    </DatesProvider>
  );
}

/** Смонтировать в #root: тема и уведомления — общие на всё приложение (и на плашку демо). */
export function mount(node: ReactNode): void {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <MantineProvider theme={theme} defaultColorScheme="auto">
        <Notifications position="top-right" />
        {node}
      </MantineProvider>
    </StrictMode>,
  );
}
