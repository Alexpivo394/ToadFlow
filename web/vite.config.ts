/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// В разработке API и хабы проксируются на локальный сервер (dotnet run --project src/ToadFlow.Server.Host).
// Режим demo — отдельная сборка: вход demo.html, сервер подменён фальшивым внутри вкладки, SignalR — прослойкой.
export default defineConfig(({ mode }) => {
  const demo = mode === 'demo';
  return {
    plugins: [react()],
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
    },
  };
});
