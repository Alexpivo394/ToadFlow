import { Box } from '@mantine/core';
import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import './Splitter.css';

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function read(key: string, fallback: number, min: number, max: number): number {
  try {
    const stored = Number(localStorage.getItem(key));
    return localStorage.getItem(key) !== null && Number.isFinite(stored) ? clamp(stored, min, max) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Размер зоны, который человек меняет «ручкой» и который помнится в браузере (`localStorage`, ключ `key`). Возвращает размер,
 * установку (с ограничением от `min` до `max`) и сброс к `fallback` — запись из памяти убирается.
 */
export function useStoredSize(key: string, fallback: number, min: number, max: number): [number, (value: number) => void, () => void] {
  const [size, setSize] = useState(() => read(key, fallback, min, max));
  const resize = useCallback((value: number) => {
    const next = clamp(value, min, max);
    setSize(next);
    try {
      localStorage.setItem(key, String(next));
    } catch {
      // хранилище недоступно — размер действует до перезагрузки страницы
    }
  }, [key, min, max]);
  const reset = useCallback(() => {
    setSize(fallback);
    try {
      localStorage.removeItem(key);
    } catch {
      // нечего убирать
    }
  }, [key, fallback]);
  return [size, resize, reset];
}

/** Шаг стрелок клавиатуры, пикселей. */
const KeyStep = 16;

/**
 * «Ручка» между зонами: тянется мышью или пальцем, двигается стрелками, двойной щелчок возвращает размер по умолчанию.
 * `vertical` — вертикальная полоса между столбцами (меняет ширину), `horizontal` — горизонтальная между верхом и низом (высоту).
 * `scale` — сколько пикселей в единице `value` (для долей высоты — высота контейнера); по умолчанию `value` в пикселях.
 */
export function Splitter({ direction, label, value, onResize, onReset, scale = 1 }: {
  direction: 'vertical' | 'horizontal';
  label: string;
  value: number;
  onResize: (value: number) => void;
  onReset: () => void;
  scale?: number;
}) {
  const start = useRef<{ at: number; value: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const vertical = direction === 'vertical';
  const position = (e: PointerEvent) => (vertical ? e.clientX : e.clientY);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    start.current = { at: position(e), value };
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (start.current) onResize(start.current.value + (position(e) - start.current.at) / scale);
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    start.current = null;
    setDragging(false);
    e.currentTarget.releasePointerCapture?.(e.pointerId);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = KeyStep / scale;
    const grow = vertical ? 'ArrowRight' : 'ArrowDown';
    const shrink = vertical ? 'ArrowLeft' : 'ArrowUp';
    if (e.key !== grow && e.key !== shrink) return;
    e.preventDefault();
    onResize(value + (e.key === grow ? step : -step));
  };

  return (
    <Box className="tf-splitter" role="separator" aria-label={label} aria-orientation={vertical ? 'vertical' : 'horizontal'} aria-valuenow={Math.round(value * (scale === 1 ? 1 : 100))}
      tabIndex={0} title={`${label}: потяните, чтобы изменить; двойной щелчок — как было`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={onReset} onKeyDown={key}
      style={{
        flexShrink: 0, alignSelf: 'stretch', touchAction: 'none', cursor: vertical ? 'col-resize' : 'row-resize',
        [vertical ? 'width' : 'height']: 6,
        background: dragging ? 'var(--mantine-primary-color-light)' : undefined,
        borderLeft: vertical ? '1px solid var(--mantine-color-default-border)' : undefined,
        borderTop: vertical ? undefined : '1px solid var(--mantine-color-default-border)',
      }} />
  );
}

/**
 * Столбец из двух частей одна над другой с «ручкой» между ними: доля верхней части помнится по `storageKey`. Доля, а не пиксели —
 * чтобы раскладка оставалась той же при другой высоте окна.
 */
export function SplitColumn({ storageKey, label, top, bottom, fallback = 0.6 }: {
  storageKey: string;
  label: string;
  top: ReactNode;
  bottom: ReactNode;
  fallback?: number;
}) {
  const [share, resize, reset] = useStoredSize(storageKey, fallback, 0.2, 0.85);
  const [height, setHeight] = useState(1);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    setHeight(element.clientHeight || 1);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight || 1));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={measure} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      <div style={{ flex: `0 0 ${share * 100}%`, minHeight: 0 }}>{top}</div>
      <Splitter direction="horizontal" label={label} value={share} scale={height} onResize={resize} onReset={reset} />
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }} data-testid="card-column">{bottom}</div>
    </div>
  );
}
