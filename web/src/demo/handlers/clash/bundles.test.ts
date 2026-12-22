import { beforeEach, describe, expect, it } from 'vitest';
import { resetRuntime, type Runtime } from '../../runtime';
import { setLatency } from '../../server/http';
import { n } from '../../seed/clash';
import { configChanges } from './parts';
import { hitsFor } from './runs';

setLatency(0);
let rt: Runtime;

describe('демо: связки моделей', () => {
  beforeEach(() => {
    rt = resetRuntime();
  });

  it('связка снимает пары своих моделей, остальные остаются', () => {
    const part = rt.db.clash.parts[0];
    const config = part.versions.at(-1)!.config;
    const hits = hitsFor(rt.db, part, config);
    expect(hits.length).toBeGreaterThan(0);
    const { a, b } = hits[0].collision;

    const bundled = hitsFor(rt.db, part, { ...config, modelBundles: [{ id: 'b1', name: 'Паркинг', modelKeys: [n(a.modelId), n(b.modelId)] }] });

    expect(bundled.length).toBeLessThan(hits.length);
    expect(bundled.some((h) => [h.collision.a.modelId, h.collision.b.modelId].every((m) => m === a.modelId || m === b.modelId))).toBe(false);
    expect(hitsFor(rt.db, part, { ...config, modelBundles: [{ id: 'b1', name: 'Паркинг', modelKeys: [n(a.modelId)] }] }).length)
      .toBeGreaterThanOrEqual(bundled.length);
  });

  it('журнал называет связки', () => {
    const config = rt.db.clash.parts[0].versions.at(-1)!.config;
    const added = { ...config, modelBundles: [{ id: 'b1', name: 'Паркинг', modelKeys: ['x'] }] };

    expect(configChanges(config, added)).toContainEqual({ kind: 'BundleAdded', text: 'Добавлена связка «Паркинг»' });
    expect(configChanges(added, { ...added, modelBundles: [{ id: 'b1', name: 'Паркинг', modelKeys: ['x', 'y'] }] }))
      .toContainEqual({ kind: 'BundleChanged', text: 'Изменена связка «Паркинг»' });
    expect(configChanges(added, config)).toContainEqual({ kind: 'BundleRemoved', text: 'Удалена связка «Паркинг»' });
  });
});
