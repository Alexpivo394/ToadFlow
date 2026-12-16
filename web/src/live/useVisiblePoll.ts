import { useEffect, useRef } from 'react';

/**
 * Опрос раз в `intervalMs`, только пока вкладка видна. Свёрнутая или фоновая вкладка сервер не трогает: забытые на ночь страницы
 * иначе перечитывают данные круглые сутки. Вкладку показали снова — опрос сразу, если с прошлого прошло не меньше интервала.
 */
export function useVisiblePoll(enabled: boolean, intervalMs: number, tick: () => void): void {
  const latest = useRef(tick);
  useEffect(() => {
    latest.current = tick;
  });

  useEffect(() => {
    if (!enabled) return;
    let last = Date.now();
    const run = () => {
      last = Date.now();
      latest.current();
    };
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') run();
    }, intervalMs);
    const shown = () => {
      if (document.visibilityState === 'visible' && Date.now() - last >= intervalMs) run();
    };
    document.addEventListener('visibilitychange', shown);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [enabled, intervalMs]);
}
