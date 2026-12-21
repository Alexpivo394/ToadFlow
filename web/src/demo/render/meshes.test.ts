import { describe, expect, it } from 'vitest';
import { parseMeshes } from '../../lib/viewer';
import { encodeMeshes } from './meshes';

describe('сетки TCV1', () => {
  it('три коробки — три сетки по 8 вершин и 36 индексов', () => {
    const buf = encodeMeshes([
      { index: 0, min: [0, 0, 0], max: [1, 1, 1] },
      { index: 1, min: [1, 1, 1], max: [2, 3, 4] },
      { index: 5, min: [-1, -1, -1], max: [0, 0, 0] },
    ]);
    const m = parseMeshes(buf);
    expect([...m.keys()]).toEqual([0, 1, 5]);
    for (const mesh of m.values()) {
      expect(mesh.positions.length).toBe(24);
      expect(mesh.indices.length).toBe(36);
    }
    expect(Array.from(m.get(1)!.positions.slice(0, 3))).toEqual([1, 1, 1]);
  });
});
