/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { configDefaults } from 'vitest/config';

/**
 * Демо открывается по адресу папки, как обычный сайт: после сборки demo.html становится index.html (scripts/demo-index.mjs), а сервер разработки
 * и предпросмотр отдают его на любой адрес внутри base (маршруты приложения).
 */
function demoEntry(): Plugin {
  type Req = { url?: string; headers: Record<string, string | string[] | undefined> };
  // Страница (не файл статики) внутри base — точка входа демо; маршруты приложения разбирает его роутер.
  const fallback = (base: string, entry: string) => (req: unknown, _res: unknown, next: () => void) => {
    const r = req as Req;
    if (r.url?.startsWith(base) && String(r.headers.accept ?? '').includes('text/html')) r.url = base + entry;
    next();
  };
  return {
    name: 'toadflow-demo-entry',
    configureServer(server) {
      server.middlewares.use(fallback(server.config.base, 'demo.html'));
    },
    configurePreviewServer(server) {
      server.middlewares.use(fallback(server.config.base, 'index.html'));
    },
  };
}

// В разработке API и хабы проксируются на локальный сервер (dotnet run --project src/ToadFlow.Server.Host).
// Режим demo — отдельная сборка: вход demo.html, сервер подменён фальшивым внутри вкладки, SignalR — прослойкой.
export default defineConfig(({ mode }) => {
  const demo = mode === 'demo';
  return {
    plugins: demo ? [react(), demoEntry()] : [react()],
    base: demo ? (loadEnv(mode, '.', 'VITE_').VITE_DEMO_BASE || '/demo/app/') : '/',
    resolve: demo ? { alias: { '@microsoft/signalr': '/src/demo/live/signalr.ts' } } : undefined,
    build: {
      outDir: demo ? 'dist-demo' : 'dist',
      rollupOptions: {
        input: demo ? 'demo.html' : 'index.html',
        output: {
          // Графики и календари — отдельными чанками: они нужны только сводке, аналитике и формам с датами.
          manualChunks: (id: string) => {
            if (/node_modules[\/](recharts|@mantine[\/]charts|d3-|victory-vendor)/.test(id)) return 'charts';
            if (/node_modules[\/]@mantine[\/]dates/.test(id)) return 'dates';
            return undefined;
          },
        },
      },
    },
    server: demo
      ? { port: 5174 }
      : {
          port: 5173,
          proxy: {
            '/api': 'http://localhost:5000',
            '/hubs': { target: 'http://localhost:5000', ws: true },
          },
        },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      // Сценарии e2e — для Playwright (npm run e2e:demo), vitest их не запускает.
      exclude: [...configDefaults.exclude, 'e2e/**'],
    },
  };
});
