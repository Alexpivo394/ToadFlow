import { beforeEach, describe, expect, it } from 'vitest';
import type { FamilyCardView, FamilyFacets, FamilyPage, FamilyReviewItem, LibraryStatus } from '../../../pages/families/api';
import { getRuntime, resetRuntime, setRole } from '../../runtime';
import { setLatency } from '../../server/http';
import { call } from '../testkit';

setLatency(0);

describe('семейства: каталог, карточки, итерации, проверка', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('~220 семейств, поиск по словам имени и раздела, фасеты', async () => {
    expect(getRuntime().db.families.cards.length).toBeGreaterThanOrEqual(200);
    const all = (await call('GET', '/api/families/search?pageSize=200')).body as FamilyPage;
    expect(all.total).toBeGreaterThan(150);
    const doors = (await call('GET', `/api/families/search?q=${encodeURIComponent('дверь однопольная')}`)).body as FamilyPage;
    expect(doors.total).toBeGreaterThan(0);
    expect(doors.items.every((f) => f.name.toLowerCase().includes('двер') || f.relativePath.toLowerCase().includes('двер'))).toBe(true);
    const f = (await call('GET', '/api/families/facets')).body as FamilyFacets;
    expect(f.sections.length).toBeGreaterThanOrEqual(5);
  });

  it('пустой поиск без фильтров попадает в «Искали и не нашли»', async () => {
    await call('GET', `/api/families/search?q=${encodeURIComponent('лифт грузовой xyz')}`);
    const misses = (await call('GET', '/api/families/misses')).body as { query: string }[];
    expect(misses.some((m) => m.query === 'лифт грузовой xyz')).toBe(true);
  });

  it('карточка, на проверке, утверждение проектировщиком — 403', async () => {
    const hit = ((await call('GET', '/api/families/search?pageSize=1')).body as FamilyPage).items[0];
    const card = (await call('GET', `/api/families/${hit.id}`)).body as FamilyCardView;
    expect(card.versions.length).toBeGreaterThan(0);
    const review = (await call('GET', '/api/families/review')).body as FamilyReviewItem[];
    expect(review.length).toBeGreaterThan(0);
    setRole('Designer');
    expect((await call('POST', `/api/families/versions/${review[0].versionId}/approve`)).status).toBe(403);
    expect(((await call('GET', '/api/families/status')).body as LibraryStatus).configured).toBe(true);
  });

  it('финал итерации и его отмена — как на сервере (соседние итерации не трогаются)', async () => {
    const db = getRuntime().db;
    const card = db.families.cards.find((c) => c.iterations.filter((i) => !i.removedAt).length >= 2)!;
    const [first, second] = card.iterations.filter((i) => !i.removedAt);
    expect((await call('POST', `/api/families/iterations/${first.id}/final`, { comment: 'Согласовано с ГИП' })).status).toBe(200);
    expect((await call('POST', `/api/families/iterations/${second.id}/final`, { comment: 'Новый вариант' })).status).toBe(200);
    expect(first.isFinal && second.isFinal).toBe(true);
    expect((await call('DELETE', `/api/families/iterations/${first.id}/final`)).status).toBe(200);
    expect(first.isFinal).toBe(false);
    expect((await call('POST', `/api/families/iterations/${first.id}/final`, { comment: '' })).body.error).toBe('Напишите, что проделано в финальной версии');
  });
});
