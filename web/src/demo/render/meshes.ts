// Сетки просмотрщика в формате TCV1 (web/src/lib/viewer.ts parseMeshes): на элемент — номер, число вершин и индексов,
// затем позиции float32 и индексы uint32. В демо каждый элемент — коробка по своему габариту.

const magic = 0x31564354; // "TCV1"

type Vec3 = [number, number, number];

/** Грани коробки: по два треугольника на сторону, вершины 0..7 — углы (бит 0 — x, бит 1 — y, бит 2 — z). */
const boxIndices = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];

export function encodeMeshes(items: { index: number; min: Vec3; max: Vec3 }[]): ArrayBuffer {
  const per = 12 + 8 * 12 + 36 * 4;
  const buffer = new ArrayBuffer(8 + items.length * per);
  const view = new DataView(buffer);
  view.setUint32(0, magic, true);
  view.setInt32(4, items.length, true);
  let at = 8;
  for (const { index, min, max } of items) {
    view.setInt32(at, index, true);
    view.setInt32(at + 4, 8, true);
    view.setInt32(at + 8, 36, true);
    at += 12;
    for (let corner = 0; corner < 8; corner++) {
      view.setFloat32(at, corner & 1 ? max[0] : min[0], true);
      view.setFloat32(at + 4, corner & 2 ? max[1] : min[1], true);
      view.setFloat32(at + 8, corner & 4 ? max[2] : min[2], true);
      at += 12;
    }
    for (const i of boxIndices) {
      view.setUint32(at, i, true);
      at += 4;
    }
  }
  return buffer;
}
