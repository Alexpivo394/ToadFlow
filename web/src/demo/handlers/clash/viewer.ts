import type { ViewerElementProperties, ViewerElementView, ViewerSceneView } from '../../../api/types';
import type { ClashConfig } from '../../../lib/clashConfig';
import { createRng } from '../../db/rng';
import type { DemoDb } from '../../db/types';
import { renderBoxesPng } from '../../render/collisionImage';
import { encodeMeshes } from '../../render/meshes';
import type { Runtime } from '../../runtime';
import { n, type DemoCollision, type DemoElement, type Vec3 } from '../../seed/clash';
import { hash } from '../../seed/loi';
import { binary, error, json } from '../../server/http';
import { modelName } from './common';
import { inSet, groupElements } from './sets';

// 3D и картинки коллизий: сцена вокруг точки коллизии (A, B и окружение), сетки-коробки, свойства элементов, PNG.
// Сверка с сервером: Clash/Viewer/ViewerEndpoints.cs, Viewer/SetScene.cs, Images/ImageEndpoints.cs.

interface Picked {
  e: DemoElement;
  role: 'A' | 'B' | 'context' | 'set';
}

/** Окружение коллизии: плиты над и под, колонна, стена — детерминированно по коллизии. */
function context(c: DemoCollision): DemoElement[] {
  const r = createRng(hash(c.id));
  const [x, y, z] = c.point;
  const floor = Math.floor(z / 3300) * 3300;
  const make = (category: string, family: string, type: string, min: Vec3, max: Vec3, discipline: string): DemoElement => ({
    modelId: c.a.modelId,
    uniqueId: `${r.uuid()}-ctx`,
    elementId: r.int(200000, 3999999),
    discipline,
    category,
    family,
    type,
    level: c.a.level,
    workset: 'Каркас',
    min,
    max,
    setIds: [],
  });
  return [
    make('Перекрытия', 'Плита перекрытия', 'ПМ-1 220 мм', [x - 3000, y - 3000, floor + 3300 - 220], [x + 3000, y + 3000, floor + 3300], 'КР'),
    make('Перекрытия', 'Плита перекрытия', 'ПМ-1 220 мм', [x - 3000, y - 3000, floor - 220], [x + 3000, y + 3000, floor], 'КР'),
    make('Несущие колонны', 'Колонна прямоугольная', 'К-1 400×400', [x + r.int(1200, 2500), y - 200, floor], [x + r.int(2600, 2900), y + 200, floor + 3080], 'КР'),
    make('Стены', 'Стена кладка', 'Кладка 250', [x - 3000, y + r.int(1500, 2500), floor], [x + 3000, y + 2800, floor + 3080], 'АР'),
  ];
}

const relative = (v: Vec3, o: Vec3): [number, number, number] => [v[0] - o[0], v[1] - o[1], v[2] - o[2]];

function elementView(db: DemoDb, p: Picked, index: number, origin: Vec3): ViewerElementView {
  return {
    index,
    role: p.role,
    modelId: n(p.e.modelId),
    modelName: modelName(db, p.e.modelId),
    discipline: p.e.discipline,
    uniqueId: p.e.uniqueId,
    elementId: p.e.elementId,
    category: p.e.category,
    family: p.e.family,
    type: p.e.type,
    level: p.e.level,
    min: relative(p.e.min, origin),
    max: relative(p.e.max, origin),
    triangles: 12,
    mesh: true,
  };
}

function collisionScene(db: DemoDb, c: DemoCollision, radius: number, runId: string, number: number): { view: ViewerSceneView; picked: Picked[] } {
  const picked: Picked[] = [{ e: c.a, role: 'A' }, { e: c.b, role: 'B' }, ...context(c).map((e) => ({ e, role: 'context' as const }))];
  const view: ViewerSceneView = {
    runId,
    number,
    x: c.point[0],
    y: c.point[1],
    z: c.point[2],
    radiusMm: radius,
    depthMm: c.depthMm,
    elements: picked.map((p, i) => elementView(db, p, i, c.point)),
    meshTriangles: picked.length * 12,
    truncated: false,
    total: 0,
  };
  return { view, picked };
}

function meshes(view: ViewerSceneView, part: string | null): ArrayBuffer {
  const wanted = view.elements.filter((e) => (part === 'pair' ? e.role === 'A' || e.role === 'B' || e.role === 'set' : part === 'context' ? e.role === 'context' : true));
  return encodeMeshes(wanted.map((e) => ({ index: e.index, min: e.min as Vec3, max: e.max as Vec3 })));
}

function properties(db: DemoDb, e: DemoElement): ViewerElementProperties {
  return {
    modelName: modelName(db, e.modelId),
    discipline: e.discipline,
    uniqueId: e.uniqueId,
    elementId: e.elementId,
    category: e.category,
    family: e.family,
    type: e.type,
    level: e.level,
    workset: e.workset,
    parameters: [
      { name: 'ADSK_Наименование', text: e.type, number: null },
      { name: 'ADSK_Марка', text: e.type?.split(' ')[0] ?? null, number: null },
      { name: 'Смещение от уровня', text: `${Math.round(e.min[2] % 3300)} мм`, number: Math.round(e.min[2] % 3300) },
      { name: 'Рабочий набор', text: e.workset, number: null },
    ],
  };
}

const radiusOf = (q: URLSearchParams) => Math.min(Math.max(Number(q.get('radius') ?? 2000) || 2000, 500), 10_000);

/** Сцена набора: элементы набора возле образца (или первые) и окружение. */
function setScene(db: DemoDb, partId: string, body: { configuration: ClashConfig; setId: string; focus?: { model: string; uniqueId: string } }): ViewerSceneView | null {
  const part = db.clash.parts.find((p) => p.id === partId);
  const set = body.configuration.sets.find((s) => s.id === body.setId);
  if (!part || !set) return null;
  const members = groupElements(db, part, body.configuration, set.groupId).filter((e) => inSet(db, e, set));
  const focus = (body.focus && members.find((e) => n(e.modelId) === body.focus!.model.replace(/-/g, '') && e.uniqueId === body.focus!.uniqueId)) ?? members[0];
  if (!focus) return { runId: partId, number: 0, x: 0, y: 0, z: 0, radiusMm: 6000, depthMm: 0, elements: [], meshTriangles: 0, truncated: false, total: 0 };
  const o: Vec3 = [(focus.min[0] + focus.max[0]) / 2, (focus.min[1] + focus.max[1]) / 2, (focus.min[2] + focus.max[2]) / 2];
  const dist = (e: DemoElement) => Math.hypot(e.min[0] - o[0], e.min[1] - o[1], e.min[2] - o[2]);
  const near = [...members].sort((a, b) => dist(a) - dist(b)).slice(0, 40);
  const picked: Picked[] = near.map((e) => ({ e, role: 'set' }));
  return {
    runId: partId,
    number: 0,
    x: o[0],
    y: o[1],
    z: o[2],
    radiusMm: 6000,
    depthMm: 0,
    elements: picked.map((p, i) => elementView(db, p, i, o)),
    meshTriangles: picked.length * 12,
    truncated: members.length > near.length,
    total: members.length,
  };
}

export function registerClashViewer({ db, router }: Runtime): void {
  const member = { role: 'Member' as const };
  const find = (id: string) => db.clash.collisions.find((c) => c.id === id);
  const hit = (runId: string, number: number) => db.clash.draftRuns.find((r) => r.id === runId)?.hits.find((h) => h.number === number)?.collision;

  router.on('GET', '/api/clash/collisions/:id/scene', ({ params, query }) => {
    const c = find(params.id);
    return c ? json(collisionScene(db, c, radiusOf(query), c.lastFoundRunId, c.number).view) : error(404, 'Не найдено');
  }, member);
  router.on('GET', '/api/clash/collisions/:id/meshes', ({ params, query }) => {
    const c = find(params.id);
    return c ? binary(meshes(collisionScene(db, c, radiusOf(query), c.lastFoundRunId, c.number).view, query.get('part')), 'application/octet-stream') : error(404, 'Не найдено');
  }, member);
  router.on('GET', '/api/clash/collisions/:id/elements/:modelId/:uniqueId', ({ params }) => {
    const c = find(params.id);
    if (!c) return error(404, 'Не найдено');
    const e = collisionScene(db, c, 2000, '', 0).picked.find((p) => p.e.uniqueId === params.uniqueId)?.e;
    return e ? json(properties(db, e)) : error(404, 'Элемента нет в слепке модели');
  }, member);
  router.on('GET', '/api/clash/collisions/:id/image', async ({ params }) => {
    const c = find(params.id);
    if (!c) return error(404, 'Не найдено');
    const boxes = [
      ...context(c).map((e) => ({ min: relative(e.min, c.point), max: relative(e.max, c.point), color: '#9aa1ab' })),
      { min: relative(c.a.min, c.point), max: relative(c.a.max, c.point), color: '#3b82f6' },
      { min: relative(c.b.min, c.point), max: relative(c.b.max, c.point), color: '#f59f00' },
    ];
    return binary(await renderBoxesPng(boxes, { w: 480, h: 320 }), 'image/png');
  }, member);

  router.on('GET', '/api/clash/runs/:runId/hits/:number/scene', ({ params, query }) => {
    const c = hit(params.runId, Number(params.number));
    return c ? json(collisionScene(db, c, radiusOf(query), params.runId, Number(params.number)).view) : error(404, 'Не найдено');
  });
  router.on('GET', '/api/clash/runs/:runId/hits/:number/meshes', ({ params, query }) => {
    const c = hit(params.runId, Number(params.number));
    return c ? binary(meshes(collisionScene(db, c, radiusOf(query), params.runId, Number(params.number)).view, query.get('part')), 'application/octet-stream') : error(404, 'Не найдено');
  });
  router.on('GET', '/api/clash/runs/:runId/elements/:modelId/:uniqueId', ({ params }) => {
    const run = db.clash.draftRuns.find((r) => r.id === params.runId);
    const e = run?.hits.flatMap((h) => [h.collision.a, h.collision.b]).find((x) => x.uniqueId === params.uniqueId);
    return e ? json(properties(db, e)) : error(404, 'Элемента нет в слепке модели');
  });

  router.on('POST', '/api/clash/parts/:id/draft/sets/scene', ({ params, body }) => {
    const v = setScene(db, params.id, body as Parameters<typeof setScene>[2]);
    return v ? json(v) : error(400, 'Набора нет в черновике');
  });
  router.on('POST', '/api/clash/parts/:id/draft/sets/meshes', ({ params, body }) => {
    const v = setScene(db, params.id, body as Parameters<typeof setScene>[2]);
    return v ? binary(meshes(v, null), 'application/octet-stream') : error(400, 'Набора нет в черновике');
  });
}
