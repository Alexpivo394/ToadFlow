import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useVisiblePoll } from './useVisiblePoll';

function show(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('useVisiblePoll', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    show('visible');
  });
  afterEach(() => {
    show('visible');
    vi.useRealTimers();
  });

  it('опрашивает раз в интервал, пока вкладка видна', () => {
    const tick = vi.fn();
    renderHook(() => useVisiblePoll(true, 1000, tick));
    vi.advanceTimersByTime(3000);
    expect(tick).toHaveBeenCalledTimes(3);
  });

  it('в скрытой вкладке не опрашивает, а при показе — сразу', () => {
    const tick = vi.fn();
    renderHook(() => useVisiblePoll(true, 1000, tick));
    show('hidden');
    vi.advanceTimersByTime(5000);
    expect(tick).not.toHaveBeenCalled();
    show('visible');
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('показ вкладки сразу после опроса лишнего запроса не делает', () => {
    const tick = vi.fn();
    renderHook(() => useVisiblePoll(true, 1000, tick));
    vi.advanceTimersByTime(1000);
    show('hidden');
    vi.advanceTimersByTime(200);
    show('visible');
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it('выключенный не опрашивает и после размонтирования останавливается', () => {
    const tick = vi.fn();
    const off = renderHook(() => useVisiblePoll(false, 1000, tick));
    vi.advanceTimersByTime(3000);
    off.unmount();
    const on = renderHook(() => useVisiblePoll(true, 1000, tick));
    on.unmount();
    vi.advanceTimersByTime(3000);
    show('hidden');
    show('visible');
    expect(tick).not.toHaveBeenCalled();
  });
});
