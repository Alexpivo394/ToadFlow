import { expect, test } from '@playwright/test';
import { go, open, pause, role } from './demo';

// Ролик и снимки для сайта: тот же сценарий, медленнее, с паузами для зрителя. Запуск — npm run demo:record.

const model = 'СПИ_ЖКС_К2_ОВ.rvt';
const shot = (name: string) => `demo-media/${name}.png`;

test.use({ viewport: { width: 1920, height: 1080 }, video: { mode: 'on', size: { width: 1920, height: 1080 } } });

test('запись сценария', async ({ page }) => {
  await open(page);
  await pause(page, 2500);
  await page.screenshot({ path: shot('overview') });

  await go(page, '/farm/queue');
  await expect(page.getByText('Выгрузка на коллизии — ЖК Северный').first()).toBeVisible();
  await pause(page, 2500);
  await page.screenshot({ path: shot('jobs') });

  await go(page, `/farm/queue/models?status=Failed&q=${encodeURIComponent('К2_ОВ')}`);
  await page.getByText(model).first().click();
  await expect(page.getByText(/модель повреждена/).first()).toBeVisible();
  await page.getByText(/модель повреждена/).first().scrollIntoViewIfNeeded();
  await pause(page, 3000);
  await page.screenshot({ path: shot('job-log') });

  await role(page, 'Проектировщик');
  await go(page, '/clash/my');
  await expect(page.getByText(/не проверен/i).first()).toBeVisible();
  await pause(page, 2500);
  await page.screenshot({ path: shot('collision-unchecked') });
  await page.getByText(/не проверен/i).first().click();
  await pause(page, 4000);
  await page.screenshot({ path: shot('collision-3d') });

  await role(page, 'Координатор');
  await go(page, `/farm/queue/models?status=Failed&q=${encodeURIComponent('К2_ОВ')}`);
  await page.getByText(model).first().click();
  await pause(page, 1500);
  await page.getByRole('button', { name: 'Повторить эту модель' }).click();
  await pause(page, 2000);
  await go(page, `/clash/setup/history?q=${encodeURIComponent('повтор')}&period=1d`);
  await expect(async () => {
    await go(page, '/clash/checks');
    await go(page, `/clash/setup/history?q=${encodeURIComponent('повтор')}&period=1d`);
    await expect(page.getByText('Завершён').first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 180_000, intervals: [5000] });
  await pause(page, 30_000);
  await go(page, '/clash/checks');
  await page.getByRole('link', { name: 'ЖК Северный — корпуса 1–3' }).first().click();
  await pause(page, 3000);
  await page.screenshot({ path: shot('after-retry') });
});
