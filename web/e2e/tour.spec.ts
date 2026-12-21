import { expect, test } from '@playwright/test';
import { go, open, role } from './demo';

const pages: Record<string, string[]> = {
  Администратор: ['/', '/export/schedules', '/loi/analytics', '/clash/checks', '/clash/summary', '/families', '/families/requests', '/usage', '/farm/agents', '/admin/users', '/admin/server'],
  Координатор: ['/', '/clash/setup/parts', '/families/review', '/farm/queue'],
  Наблюдатель: ['/', '/clash/checks', '/loi/analytics', '/usage/machines'],
  Проектировщик: ['/clash/my', '/families', '/families/requests', '/loi/analytics'],
};

test('обход страниц под всеми ролями без ошибок', async ({ page }) => {
  const problems: string[] = [];
  let current = '';
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && problems.push(`${current} ${new URL(page.url()).pathname} console: ${m.text().slice(0, 300)}`));
  await open(page);
  for (const [who, paths] of Object.entries(pages)) {
    current = who;
    await role(page, who as never);
    for (const path of paths) {
      await go(page, path);
      await page.waitForTimeout(1200);
      const alerts = await page.getByRole('alert').allTextContents();
      for (const a of alerts) if (/Ошибка|Не найдено|Недостаточно прав|пока нет/i.test(a)) problems.push(`${who} ${path}: ${a.slice(0, 120)}`);
    }
  }
  expect(problems).toEqual([]);
});
