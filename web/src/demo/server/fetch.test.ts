import { afterEach, describe, expect, it, vi } from 'vitest';
import { DemoRouter } from './router';
import { installFakeFetch } from './fetch';
import { json, setLatency } from './http';

setLatency(0);

describe('installFakeFetch', () => {
  let restore: (() => void) | null = null;
  afterEach(() => restore?.());

  it('отдаёт /api маршрутизатору, остальное — настоящему fetch', async () => {
    const real = vi.fn(async () => new Response('real'));
    globalThis.fetch = real as unknown as typeof fetch;
    const r = new DemoRouter(() => ({ id: 'u', role: 'Admin' }));
    r.on('GET', '/api/x', () => json('fake'));
    restore = installFakeFetch(r);

    expect(await (await fetch('/api/x')).json()).toBe('fake');
    expect(await (await fetch('https://example.com/')).text()).toBe('real');
    expect(real).toHaveBeenCalledTimes(1);
  });

  it('возврат восстанавливает исходный fetch', () => {
    const real = vi.fn() as unknown as typeof fetch;
    globalThis.fetch = real;
    const undo = installFakeFetch(new DemoRouter(() => null));
    expect(globalThis.fetch).not.toBe(real);
    undo();
    expect(globalThis.fetch).toBe(real);
  });
});
