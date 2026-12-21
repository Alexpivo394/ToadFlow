import { defineConfig, devices } from '@playwright/test';

// Сквозной сценарий демо в настоящем браузере. Локально — установленный Edge (ничего не скачивать), на CI — Chromium Playwright.
const local = !process.env.CI;

export default defineConfig({
  testDir: 'e2e',
  testMatch: /.*\.spec\.ts/,
  // Запись роликов — только по npm run demo:record.
  testIgnore: process.env.DEMO_RECORD ? [] : [/record\.spec\.ts/],
  timeout: 420_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4180/demo/app/',
    ...(local ? { channel: 'msedge' } : {}),
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 }, ...(local ? { channel: 'msedge' } : {}) } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, ...(local ? { channel: 'msedge' } : {}) }, grep: /телефон/ },
  ],
  webServer: {
    command: 'npm run build:demo && npx vite preview --mode demo --port 4180 --strictPort',
    url: 'http://localhost:4180/demo/app/',
    // Сервер всегда свой: чужой предпросмотр мог раздавать старую сборку демо.
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
