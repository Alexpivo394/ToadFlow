import { expect, type Page } from '@playwright/test';

/** Переход внутри приложения без перезагрузки: перезагрузка — это сброс демо. */
export async function go(page: Page, path: string): Promise<void> {
  await page.evaluate((to) => {
    window.history.pushState({}, '', `/demo/app${to}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

export async function role(page: Page, name: 'Администратор' | 'Координатор' | 'Наблюдатель' | 'Проектировщик'): Promise<void> {
  await page.getByRole('radiogroup', { name: 'Смотреть как' }).getByText(name, { exact: true }).click();
}

export async function open(page: Page): Promise<void> {
  await page.goto('./');
  await expect(page.getByText('Интерактивный пример · демонстрационные данные')).toBeVisible();
}

/** Пауза для зрителя ролика; в тесте — короткая. */
export const pause = (page: Page, ms: number) => page.waitForTimeout(process.env.DEMO_RECORD ? ms : 50);
