import { expect, test, type Page } from '@playwright/test';

import { go, open, role } from './demo';



/** «не проверено N» в шапке проверки, где лежат коллизии модели сценария. */
async function unchecked(page: Page): Promise<number> {
  await go(page, '/clash/checks');
  await page.getByRole('link', { name: 'ЖК Северный — корпуса 1–3' }).first().click();
  const chip = page.getByText(/не проверено \d+/).first();
  await expect(chip).toBeVisible();
  return Number((await chip.textContent())!.match(/\d+/)![0]);
}

const model = 'СПИ_ЖКС_К2_ОВ.rvt';

test('сценарий ТЗ: упавшая выгрузка → журнал → «Не проверена» → повтор → активна → сброс', async ({ page }) => {
  await open(page);

  // 1. Ночные задания: идёт выгрузка на коллизии, есть очередь.
  await go(page, '/farm/queue');
  await expect(page.getByText('Выгрузка на коллизии — ЖК Северный').first()).toBeVisible();

  // 2. Модель, которая не выгрузилась, и её журнал.
  await go(page, `/farm/queue/models?status=Failed&q=${encodeURIComponent('К2_ОВ')}`);
  await page.getByText(model).first().click();
  await expect(page.getByText(/модель повреждена/).first()).toBeVisible();

  // 3. Зависимые коллизии «Не проверена»: в проверке корпусов 1–3 и у проектировщика ОВ в «Моих».
  const before = await unchecked(page);
  expect(before).toBeGreaterThanOrEqual(3);
  await role(page, 'Проектировщик');
  await go(page, '/clash/my');
  await expect(page.getByText(/не проверен/i).first()).toBeVisible();

  // 4. Повтор модели координатором — задание проходит, коллизии перепроверяются.
  await role(page, 'Координатор');
  await go(page, `/farm/queue/models?status=Failed&q=${encodeURIComponent('К2_ОВ')}`);
  await page.getByText(model).first().click();
  await page.getByRole('button', { name: 'Повторить эту модель' }).click();
  await expect(page.getByText('Создан новый запуск для этой модели')).toBeVisible();
  // Повтор — новый запуск «… — повтор СПИ_ЖКС_К2_ОВ.rvt»: ждём, пока он пройдёт.
  await go(page, `/clash/setup/history?q=${encodeURIComponent('повтор')}&period=1d`);
  await expect(page.getByText(`повтор ${model}`).first()).toBeVisible();
  await expect(async () => {
    await go(page, '/clash/checks');
    await go(page, `/clash/setup/history?q=${encodeURIComponent('повтор')}&period=1d`);
    await expect(page.getByText('Завершён').first()).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 180_000, intervals: [5000] });
  await expect(async () => {
    expect(await unchecked(page)).toBeLessThanOrEqual(before - 3);
  }).toPass({ timeout: 120_000, intervals: [4000] });

  // 5. Сброс — всё как в начале.
  await page.getByRole('button', { name: 'Сбросить демо' }).click();
  await role(page, 'Администратор');
  await go(page, `/farm/queue/models?status=Failed&q=${encodeURIComponent('К2_ОВ')}`);
  await expect(page.getByText(model).first()).toBeVisible();
});

test('роли: проектировщик видит «Мои коллизии» и не видит администрирования', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('link', { name: /Админ/ })).toBeVisible();
  await role(page, 'Проектировщик');
  await go(page, '/clash/my');
  await expect(page.getByRole('heading', { name: /Мои коллизии/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Админ/ })).toHaveCount(0);
});

test('телефон: демо открывается и плашка видна', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('button', { name: 'Сбросить демо' })).toBeVisible();
});
