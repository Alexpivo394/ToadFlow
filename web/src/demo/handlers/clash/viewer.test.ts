import { beforeEach, describe, expect, it } from 'vitest';
import type { ViewerSceneView } from '../../../api/types';
import { parseMeshes } from '../../../lib/viewer';
import { getRuntime, resetRuntime } from '../../runtime';
import { setLatency } from '../../server/http';
import { call } from '../testkit';

setLatency(0);

describe('3D и картинки коллизий', () => {
  beforeEach(() => {
    resetRuntime();
  });

  it('сцена: A, B и окружение; сетки по частям сходятся со сценой', async () => {
    const c = getRuntime().db.clash.collisions[0];
    const scene = (await call('GET', `/api/clash/collisions/${c.id}/scene?radius=2000`)).body as ViewerSceneView;
    expect(scene.elements.map((e) => e.role).slice(0, 2)).toEqual(['A', 'B']);
    expect(scene.elements.some((e) => e.role === 'context')).toBe(true);
    expect(scene.meshTriangles).toBe(scene.elements.reduce((s, e) => s + e.triangles, 0));
    const res = await getRuntime().router.handle(new Request(`http://demo.local/api/clash/collisions/${c.id}/meshes?radius=2000&part=pair`));
    const pair = parseMeshes(await res.arrayBuffer());
    expect([...pair.keys()]).toEqual([0, 1]);
  });

  it('картинка — 200 и image/png', async () => {
    const c = getRuntime().db.clash.collisions[0];
    const res = await getRuntime().router.handle(new Request(`http://demo.local/api/clash/collisions/${c.id}/image?v=1`));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('image/png');
  });

  it('свойства элемента A', async () => {
    const c = getRuntime().db.clash.collisions[0];
    const r = await call('GET', `/api/clash/collisions/${c.id}/elements/${c.a.modelId}/${c.a.uniqueId}`);
    expect(r.body.category).toBe(c.a.category);
  });
});
