import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import { liveHub, renderApp } from '../../../test/renderApp';

// WebGL в jsdom нет: заглушка сцены умеет «щёлкнуть» первый элемент.
vi.mock('../viewer/ClashViewer', () => ({ default: (props: { onPick: (i: number) => void }) => <button onClick={() => props.onPick(0)}>щёлкнуть элемент</button> }));

type FetchMock = { mock: { calls: [string, RequestInit?][] } };
const calls = () => (fetch as unknown as FetchMock).mock.calls;
const posts = (path: string) => calls().filter(([url, init]) => url === path && init?.method === 'POST');
const myCalls = () => calls().filter(([url]) => url.startsWith('/api/clash/my?')).map(([url]) => new URL(url, 'http://x').searchParams);

const designer = (disciplines: string[]) => ({
  id: 'u1', login: 'ovk', displayName: 'Ольга', role: 'Designer', isDisabled: false, lastLoginAt: null, isPending: false,
  position: null, email: null, phone: null, disciplines, createdAt: '2026-10-01T00:00:00Z',
});

const collision = (n: number, assignee = 'Both') => ({
  id: `c${n}`, number: n, status: 'New', assignee, foundNow: true, depthMm: 40, x: 0, y: 0, z: 0,
  modelA: 'm1', modelNameA: 'DON_K1_KR.rvt', uniqueIdA: `ua${n}`, elementIdA: 1000 + n, disciplineA: 'КР', categoryA: 'OST_Walls', familyA: 'Стена', typeA: '200', levelA: 'Этаж 1',
  modelB: 'm2', modelNameB: 'DON_K1_OVK.rvt', uniqueIdB: `ub${n}`, elementIdB: 2000 + n, disciplineB: 'ОВК', categoryB: 'OST_DuctCurves', familyB: 'Воздуховод', typeB: '500x300', levelB: 'Этаж 1',
  checks: ['k'], firstVersion: 1, lastFoundVersion: 1, suggestedPredecessorId: null, suggestedPredecessorNumber: null,
});

const row = (n: number, assignee = 'Both') => ({
  collision: collision(n, assignee), partId: 'p1', partName: 'Корпус 1', object: 'DON', part: 'корпус 1',
  unseen: n === 1, mineToFix: assignee !== 'SideA', takenBy: assignee === 'SideA' ? 'Пётр' : null, takenAt: assignee === 'SideA' ? '2026-10-30T10:00:00Z' : null,
});

const element = { index: 0, role: 'A', modelId: 'm1', modelName: 'DON_K1_KR.rvt', discipline: 'КР', uniqueId: 'ua1', elementId: 1001, category: 'OST_Walls',
  family: 'Стена', type: '200', level: 'Этаж 1', min: [0, 0, 0], max: [1, 1, 1], triangles: 12, mesh: true };
const scene = { runId: 'r1', number: 1, x: 0, y: 0, z: 0, radiusMm: 5000, depthMm: 30, elements: [element], meshTriangles: 12, truncated: false };

function responses(disciplines = ['ОВК']) {
  let taken = false; // «Беру» переносит №2 в «Мне править»
  return {
    '/api/auth/me': designer(disciplines),
    '/api/clash/checks': [{ partId: 'p1', name: 'Корпус 1', object: 'DON', part: 'корпус 1', version: 1, lastRunAt: null, lastRun: null, open: 2, models: [] }],
    '/api/clash/my/summary': { disciplines, toFix: taken ? 2 : 1, takenByOther: taken ? 0 : 1, newSinceVisit: 1, previousSeenAt: null, newForMe: 1 },
    '/api/clash/my/facets': { pairs: [{ value: 'КР × ОВК', count: 2 }], levels: [{ value: 'Этаж 1', count: 2 }], models: [], categories: [] },
    'POST /api/clash/collisions/c1/seen': null,
    'POST /api/clash/collisions/c2/seen': null,
    '/api/clash/parts/p1/approved/collisions': { total: 1, items: [] },
    '/api/clash/my': (url: string) => {
      const scope = new URL(url, 'http://x').searchParams.get('scope');
      if (disciplines.length === 0) return { total: 0, items: [] };
      if (scope === 'taken') return taken ? { total: 0, items: [] } : { total: 1, items: [row(2, 'SideA')] };
      return { total: taken ? 2 : 1, items: taken ? [row(1), row(2, 'SideB')] : [row(1)] };
    },
    '/api/clash/collisions/c1': { collision: collision(1), feed: [] },
    '/api/clash/collisions/c2': () => ({ collision: collision(2, taken ? 'SideB' : 'SideA'), feed: [] }),
    '/api/clash/collisions/c1/scene': scene,
    '/api/clash/collisions/c2/scene': scene,
    '/api/clash/collisions/c1/meshes': new ArrayBuffer(4),
    '/api/clash/collisions/c2/meshes': new ArrayBuffer(4),
    'POST /api/clash/collisions/c2/take': () => { taken = true; return null; },
    'POST /api/clash/collisions/c1/assignee': null,
    '/api/clash/collisions/c1/elements/m1/ua1': { modelName: 'DON_K1_KR.rvt', discipline: 'КР', uniqueId: 'ua1', elementId: 1001, category: 'OST_Walls',
      family: 'Стена', type: '200', level: 'Этаж 1', workset: 'Несущие', parameters: [{ name: 'Марка', text: 'С-1', number: null }] },
  };
}

describe('My collisions', () => {
  it('MyPage_ToFixByDefault_CountersSwitchScope', async () => {
    renderApp('/clash/my', responses());

    expect(await screen.findByRole('button', { name: 'Коллизия 1' })).toBeTruthy();
    expect(myCalls()[0].get('scope')).toBe('tofix');

    fireEvent.click(await screen.findByRole('button', { name: /Взяла другая сторона/ }));
    expect(await screen.findByRole('button', { name: 'Коллизия 2' })).toBeTruthy();
    expect(screen.getByText(/взял Пётр/)).toBeTruthy();
  });

  it('My_CountersSwitchList_NewForMe', async () => {
    renderApp('/clash/my', responses());

    fireEvent.click(await screen.findByRole('button', { name: 'Новые для меня: 1' }));

    await waitFor(() => expect(myCalls().some((p) => p.get('since') === 'unseen' && p.get('scope') === 'all')).toBe(true));
    expect(posts('/api/clash/my/visit')).toHaveLength(0); // заход больше не отмечается
    expect(screen.getByRole('button', { name: 'Мне править: 1' })).toBeTruthy();
  });

  it('MyPage_NoDisciplines_ShowsHint', async () => {
    renderApp('/clash/my', responses([]));

    expect(await screen.findByText('Разделы не указаны — попросите координатора указать их в профиле')).toBeTruthy();
  });

  it('MyPage_TakeMovesRowToMine', async () => {
    renderApp('/clash/my', responses());
    fireEvent.click(await screen.findByRole('button', { name: /Взяла другая сторона/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Коллизия 2' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Беру' }));

    await waitFor(() => expect(posts('/api/clash/collisions/c2/take')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: /Мне править/ }));
    expect(await screen.findByRole('button', { name: 'Коллизия 2' })).toBeTruthy();
  });

  /** Свойства элемента 3D — через маршрут коллизии: маршрут прогона проектировщику закрыт. */
  it('MyPage_ElementPropertiesViaCollision', async () => {
    renderApp('/clash/my?collision=c1', responses());

    fireEvent.click(await screen.findByRole('button', { name: 'щёлкнуть элемент' }));
    // Свойства свёрнуты (W-2): под сценой — строка выбранного элемента, панель — по «Свойства».
    fireEvent.click(screen.getByRole('button', { name: 'Свойства' }));

    expect(await screen.findByText('Несущие')).toBeTruthy();
    expect(calls().some(([url]) => url.startsWith('/api/clash/runs/'))).toBe(false);
  });

  it('CollisionCard_HandOverRequiresSide_NoteOptional', async () => {
    renderApp('/clash/my?collision=c1', responses());
    fireEvent.click(await screen.findByRole('button', { name: 'Передать…' }));

    const send = screen.getByRole('button', { name: 'Передать' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    // Стороны — разделами пары КР × ОВК, а не «сторона A / B».
    expect(screen.getByRole('radio', { name: 'ОВК' })).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'КР' }));
    expect(send.disabled).toBe(false);
    fireEvent.change(screen.getByLabelText('Примечание к передаче'), { target: { value: 'Стену двигает КР' } });
    fireEvent.click(send);

    await waitFor(() => expect(posts('/api/clash/collisions/c1/assignee')).toHaveLength(1));
    expect(JSON.parse(String(posts('/api/clash/collisions/c1/assignee')[0][1]!.body))).toEqual({ assignee: 'SideA', note: 'Стену двигает КР' });
  });

  it('CollisionCard_OtherDiscipline_OnlyNote', async () => {
    renderApp('/clash/my?collision=c1', responses(['АР']));

    expect(await screen.findByLabelText('Примечание')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Передать…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Фиктивная…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Исправлена (ожидает подтверждения)' })).toBeNull();
    expect(screen.getByText('Статус и «кто правит» меняет проектировщик раздела этой коллизии или координатор')).toBeTruthy();
  });
});

vi.setConfig({ testTimeout: 15_000 });

describe('My collisions: unseen mark', () => {
  it('My_OpenCollision_ClearsUnseenWithoutRefetch', async () => {
    renderApp('/clash/my', responses());

    expect(await screen.findByRole('img', { name: /Вы ещё не открывали эту коллизию/ })).toBeTruthy();
    expect(screen.getByText('ещё не открывали')).toBeTruthy(); // подпись счётчика «Новые для меня»
    const before = myCalls().length;
    fireEvent.click(screen.getByRole('button', { name: 'Коллизия 1' }));

    await waitFor(() => expect(posts('/api/clash/collisions/c1/seen')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('img', { name: /Вы ещё не открывали эту коллизию/ })).toBeNull());
    expect(myCalls().length).toBe(before); // строки не перезапрашиваются и не прыгают
  });

  // Наблюдатель отрабатывает коллизии своего раздела, как проектировщик.
  it('My_Viewer_HasBulk', async () => {
    renderApp('/clash/my', { ...responses(), '/api/auth/me': { ...designer(['ОВК']), role: 'Viewer' } });

    expect(await screen.findByRole('button', { name: 'Коллизия 1' })).toBeTruthy();
    expect(screen.queryAllByRole('checkbox', { name: /^Выделить №/ }).length).toBeGreaterThan(0);
  });
});

describe('My collisions without live updates', () => {
  /** Проектировщику хаб закрыт: «Мои» перечитываются раз в минуту. */
  it('My_Designer_PollsEveryMinute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    liveHub.reset();
    try {
      renderApp('/clash/my', responses());
      await screen.findByRole('button', { name: 'Коллизия 1' });
      const summaries = () => (fetch as unknown as { mock: { calls: [string][] } }).mock.calls.filter(([url]) => url === '/api/clash/my/summary').length;
      const before = summaries();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(61_000);
      });

      expect(summaries()).toBeGreaterThan(before);
      expect(liveHub.starts).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('My: lighter rows', () => {
  it('My_ProjectAndPartInGroupHeading', async () => {
    renderApp('/clash/my', {
      ...responses(),
      '/api/clash/my': { total: 2, items: [row(1), row(2, 'SideB')] },
    });

    expect(await screen.findByRole('button', { name: 'Коллизия 2' })).toBeTruthy();
    expect(screen.getAllByTestId('list-heading').map((h) => h.textContent)).toEqual(['DON · Корпус 1']);
    expect(screen.queryByText('Корпус 1 · DON')).toBeNull();
  });
});
