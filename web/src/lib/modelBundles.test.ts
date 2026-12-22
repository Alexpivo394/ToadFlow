import { describe, expect, it } from 'vitest';
import { addBundle, bundlesOf, emptyConfig, removeBundle, replaceBundle, type ClashConfig, type ModelBundle } from './clashConfig';
import { bundleKey, mergeDraft, takeTheirs } from './draftMerge';

const parking: ModelBundle = { id: 'aaaaaaaa-0000-4000-8000-000000000001', name: 'Паркинг', modelKeys: ['ar-p', 'kr-p'] };
const podium: ModelBundle = { id: 'aaaaaaaa-0000-4000-8000-000000000002', name: 'Стилобат', modelKeys: ['ar-s'] };
const base: ClashConfig = { ...emptyConfig(), modelBundles: [parking, podium] };
const edit = (config: ClashConfig, bundle: ModelBundle): ClashConfig => replaceBundle(config, bundle.id, bundle);

describe('modelBundles', () => {
  it('modelBundles_missingField_readsEmpty', () => {
    const old = { groups: [], sets: [], matrix: [], exclusions: [], ignoreConnectedMep: true } as ClashConfig;
    expect(bundlesOf(old)).toEqual([]);
    expect(emptyConfig().modelBundles).toEqual([]);
  });

  it('modelBundles_add_numbersNameAndStartsEmpty', () => {
    const one = addBundle(emptyConfig());
    const two = addBundle(one);
    expect(bundlesOf(two).map((b) => b.name)).toEqual(['Связка 1', 'Связка 2']);
    expect(bundlesOf(two)[0].modelKeys).toEqual([]);
    expect(bundlesOf(two)[0].id).not.toBe(bundlesOf(two)[1].id);
  });

  it('modelBundles_replaceAndRemove', () => {
    const renamed = edit(base, { ...parking, name: 'Подземный паркинг' });
    expect(bundlesOf(renamed).map((b) => b.name)).toEqual(['Подземный паркинг', 'Стилобат']);
    expect(bundlesOf(removeBundle(renamed, parking.id))).toEqual([podium]);
  });

  it('modelBundles_merge_differentBundlesBothKept', () => {
    const server = edit(base, { ...parking, modelKeys: ['ar-p', 'kr-p', 'ov-p'] });
    const local = edit(base, { ...podium, name: 'Стилобат 2' });

    const merged = mergeDraft(base, server, local);

    expect(bundlesOf(merged).map((b) => [b.name, b.modelKeys.length])).toEqual([['Паркинг', 3], ['Стилобат 2', 1]]);
  });

  it('modelBundles_merge_untouchedConfigKeepsBundles', () => {
    expect(bundlesOf(mergeDraft(base, base, base))).toEqual([parking, podium]);
  });

  it('modelBundles_takeTheirs_replacesNamedBundle', () => {
    const server = edit(base, { ...parking, modelKeys: ['ar-p'] });
    const local = edit(base, { ...parking, modelKeys: ['ar-p', 'kr-p', 'vk-p'] });

    const taken = takeTheirs(local, server, [bundleKey(parking)]);

    expect(bundlesOf(taken)[0].modelKeys).toEqual(['ar-p']);
    expect(bundleKey(parking)).toBe('bundle:aaaaaaaa000040008000000000000001');
  });
});
