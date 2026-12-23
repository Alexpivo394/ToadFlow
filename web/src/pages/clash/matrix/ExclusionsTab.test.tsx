import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { configuration, draft, partResponses } from '../../../test/clashPart';
import { pickOption, renderApp } from '../../../test/renderApp';

type FetchMock = { mock: { calls: [string, RequestInit?][] } };
const calls = () => (fetch as unknown as FetchMock).mock.calls;

async function savedConfig() {
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  await waitFor(() => expect(calls().some(([url, init]) => url === '/api/clash/parts/p1/draft' && init?.method === 'PUT')).toBe(true));
  const [, init] = calls().find(([url, i]) => url === '/api/clash/parts/p1/draft' && i?.method === 'PUT')!;
  return JSON.parse(String(init!.body)).configuration;
}

const modelsInput = () => screen.getAllByLabelText('Модели связки').find((e) => e.tagName === 'INPUT' && (e as HTMLInputElement).type !== 'hidden')!;
const parking = { id: 'b-parking', name: 'Паркинг', modelKeys: ['m1', 'gone'] };
const withBundle = { ...partResponses, '/api/clash/parts/p1/draft': draft(1, { ...configuration, modelBundles: [parking] }) };

describe('Exclusions tab: model bundles', () => {
  it('Bundles_AddPickModels_SavedInConfiguration', async () => {
    renderApp('/clash/setup/parts/p1?tab=exclusions', partResponses);

    fireEvent.click(await screen.findByRole('button', { name: '+ Связка' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Имя связки' }), { target: { value: 'Паркинг' } });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Имя связки' }));
    await pickOption(modelsInput(), 'POL_K1_AR.rvt');
    await pickOption(modelsInput(), 'POL_K1_OV.rvt');

    const config = await savedConfig();
    expect(config.modelBundles).toHaveLength(1);
    expect(config.modelBundles[0].name).toBe('Паркинг');
    expect(config.modelBundles[0].modelKeys).toEqual(['m1', 'm2']);
  });

  it('Bundles_ModelNotInPart_ShownAndRemove', async () => {
    renderApp('/clash/setup/parts/p1?tab=exclusions', withBundle);

    expect(await screen.findByDisplayValue('Паркинг')).toBeTruthy();
    expect(screen.getAllByText('модель не в части').length).toBeGreaterThan(0);
    expect(screen.getAllByText('POL_K1_AR.rvt').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Удалить связку' }));
    expect((await savedConfig()).modelBundles).toEqual([]);
  });

  it('Bundles_Hint_Shown', async () => {
    renderApp('/clash/setup/parts/p1?tab=exclusions', partResponses);
    expect(await screen.findByText('Модели одной связки друг с другом не проверяются; с остальными моделями — как обычно.')).toBeTruthy();
  });

  it('BundleName_Typing_StaysLocalUntilPause', async () => {
    renderApp('/clash/setup/parts/p1?tab=exclusions', withBundle);

    const name = await screen.findByRole('textbox', { name: 'Имя связки' });
    fireEvent.change(name, { target: { value: 'Паркинг 2' } });
    // Буква видна сразу, а черновик (и вся вкладка с ним) не трогается, пока человек печатает.
    expect((name as HTMLInputElement).value).toBe('Паркинг 2');
    expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(true);

    await waitFor(() => expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(false));
    expect((await savedConfig()).modelBundles).toEqual([{ ...parking, name: 'Паркинг 2' }]);
  });

  it('BundleName_Blur_CommitsAtOnce_ResetRestores', async () => {
    renderApp('/clash/setup/parts/p1?tab=exclusions', withBundle);

    const name = await screen.findByRole('textbox', { name: 'Имя связки' });
    fireEvent.change(name, { target: { value: 'Другая' } });
    fireEvent.blur(name);
    expect((screen.getByRole('button', { name: 'Сохранить' }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Отменить правки' }));
    expect((screen.getByRole('textbox', { name: 'Имя связки' }) as HTMLInputElement).value).toBe('Паркинг');
  });
});
