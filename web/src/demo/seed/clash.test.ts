import { describe, expect, it } from 'vitest';
import { seed } from './index';

const now = new Date('2026-12-21T09:00:00Z');

describe('seed: коллизии', () => {
  const db = seed(now);
  const cs = db.clash.collisions;

  it('3500–4500 коллизий во всех восьми статусах', () => {
    expect(cs.length).toBeGreaterThanOrEqual(3500);
    expect(cs.length).toBeLessThanOrEqual(4500);
    for (const s of ['New', 'Active', 'Returned', 'Fake', 'FixedPending', 'Fixed', 'GoneByRules', 'Unchecked']) expect(cs.some((c) => c.status === s)).toBe(true);
  });

  it('сценарий: ≥3 «Не проверена» с моделью ОВ корпуса 2 в проверке КР × ОВ ЖК Северного, одна — у Орлова', () => {
    const model = db.models.find((m) => m.name === 'СПИ_ЖКС_К2_ОВ.rvt')!;
    const part = db.clash.parts.find((p) => p.object === 'ЖК Северный' && p.modelIds.includes(model.id))!;
    const unchecked = cs.filter((c) => c.partId === part.id && c.status === 'Unchecked' && c.b.modelId === model.id && c.a.discipline === 'КР');
    expect(unchecked.length).toBeGreaterThanOrEqual(3);
    expect(unchecked.find((c) => c.scenario === 'stays')?.takenBy).toBe(db.demoUsers.Designer);
    expect(unchecked.filter((c) => c.scenario === 'gone')).toHaveLength(2);
  });

  it('габариты A и B пересекаются на глубину коллизии', () => {
    for (const c of cs.slice(0, 500)) {
      const overlap = [0, 1, 2].map((i) => Math.min(c.a.max[i], c.b.max[i]) - Math.max(c.a.min[i], c.b.min[i]));
      expect(Math.min(...overlap)).toBeGreaterThan(0);
    }
  });

  it('детерминирован', () => {
    expect(seed(now).clash.collisions.slice(0, 50).map((c) => c.id)).toEqual(cs.slice(0, 50).map((c) => c.id));
  });
});
