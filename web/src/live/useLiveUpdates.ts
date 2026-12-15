import { useEffect } from 'react';
import { HubConnectionBuilder, LogLevel } from '@microsoft/signalr';
import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { getToken } from '../api/client';

const clashLists = ['clash-list', 'clash-collisions', 'clash-my', 'clash-checks', 'clash-analytics', 'clash-overview'];

/** Какие запросы устаревают при изменении сущности на сервере; <c>id</c> — id сущности из события. */
const affected: Record<string, (id: string) => QueryKey[]> = {
  jobs: () => [['jobs'], ['runs'], ['overview'], ['overview-feed'], ['farm-summary']],
  runs: () => [['runs'], ['jobs'], ['overview'], ['overview-feed'], ['farm-summary'], ['schedules'], ['me-today']],
  agents: () => [['agents'], ['overview'], ['farm-summary']],
  schedules: () => [['schedules'], ['overview'], ['farm-summary']],
  // Черновик части и итог его прогона.
  'clash-parts': () => [['clash-parts']],
  // Ход прогона части — раз в несколько секунд: только состояние прогона, без списков.
  'clash-run-progress': (partId) => [['clash-parts', partId, 'run'], ['clash-collisions', partId, 'runs']],
  // Коллизии изменились (прогон, переходы, правки): все списки и счётчики коллизий.
  'clash-collisions': () => [...clashLists.map((key) => [key]), ['overview-feed']],
  // Библиотека семейств и заявки: свои списки и плитка «Обзора».
  families: () => [['families'], ['overview'], ['overview-feed']],
  // Журнал действий: новая строка может попасть в ленту «Обзора».
  events: () => [['events'], ['overview-feed']],
  'family-requests': () => [['family-requests'], ['overview']],
  // Ошибки модуля отметили решёнными: «Обзор» и «Для вас» у всех, у кого они открыты.
  overview: () => [['overview'], ['overview-feed'], ['me-today']],
};

/**
 * Тяжёлые запросы (весь «Обзор», сводка фермы) перечитываются не чаще раза в {@link heavyIntervalMs}: сердцебиение агента приходит
 * раз в 5 с, а ночью задания меняют статус десятками в минуту. Первое событие обновляет сразу, следующие за паузу — одним разом в её конце.
 */
const heavy = new Set(['overview', 'farm-summary']);
export const heavyIntervalMs = 15_000;

/** Паузы повторов первого подключения: потом — автоматическое переподключение SignalR. */
const startDelaysMs = [1_000, 2_000, 5_000, 10_000, 30_000];

/**
 * Живые обновления: сервер шлёт changed(entity, id), страница перезапрашивает затронутые данные. Первое подключение повторяется,
 * пока не удастся (сервер мог перезапускаться); после переподключения перечитывается всё — события за время обрыва потеряны.
 */
export function useLiveUpdates(enabled: boolean): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Тяжёлый ключ → конец паузы и отложено ли обновление на её конец.
    const throttled = new Map<string, { until: number; pending: boolean; timer: ReturnType<typeof setTimeout> | null }>();
    const invalidate = (queryKey: QueryKey) => {
      const name = queryKey.length === 1 && typeof queryKey[0] === 'string' ? queryKey[0] : null;
      if (name === null || !heavy.has(name)) {
        void queryClient.invalidateQueries({ queryKey });
        return;
      }
      const now = Date.now();
      const state = throttled.get(name);
      if (state && now < state.until) {
        if (!state.pending) {
          state.pending = true;
          state.timer = setTimeout(() => {
            state.pending = false;
            state.timer = null;
            state.until = Date.now() + heavyIntervalMs;
            void queryClient.invalidateQueries({ queryKey });
          }, state.until - now);
        }
        return;
      }
      throttled.set(name, { until: now + heavyIntervalMs, pending: false, timer: null });
      void queryClient.invalidateQueries({ queryKey });
    };
    const connection = new HubConnectionBuilder()
      .withUrl('/hubs/ui', { accessTokenFactory: () => getToken() ?? '' })
      .withAutomaticReconnect({ nextRetryDelayInMilliseconds: (context) => Math.min(30_000, 1000 * 2 ** context.previousRetryCount) })
      .configureLogging(LogLevel.Warning)
      .build();

    connection.on('changed', (entity: string, id: string) => {
      const keys = affected[entity]?.(id) ?? [[entity]];
      for (const queryKey of keys) invalidate(queryKey);
    });
    connection.onreconnected(() => void queryClient.invalidateQueries());

    const start = (attempt: number) => {
      connection.start().catch(() => {
        if (stopped) return;
        timer = setTimeout(() => start(attempt + 1), startDelaysMs[Math.min(attempt, startDelaysMs.length - 1)]);
      });
    };
    start(0);

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      for (const state of throttled.values()) if (state.timer) clearTimeout(state.timer);
      void connection.stop();
    };
  }, [enabled, queryClient]);
}
