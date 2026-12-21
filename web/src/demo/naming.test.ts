import { describe, expect, it } from 'vitest';
import { parseModelName, validateNaming } from './naming';
import { namingDefaults } from './seed/org';

describe('разбор имён моделей (как ModelNameParser сервера)', () => {
  const config = {
    ...namingDefaults(),
    entries: [...namingDefaults().entries, { field: 'object', tokens: 'ЖКС', value: 'ЖК Северный', customer: 'ГК Норд' }],
  };

  it('русские коды сравниваются с латиницей, корпус — по шаблону', () => {
    const r = parseModelName(config, 'СПИ_ЖКС_К1_АР.rvt');
    expect(r.object).toBe('ЖК Северный');
    expect(r.customer).toBe('ГК Норд');
    expect(r.discipline).toBe('АР');
    expect(r.part).toBe('корпус 1');
    expect(r.unrecognized).toEqual(['СПИ']);
  });

  it('путь и служебные куски отбрасываются', () => {
    const r = parseModelName(config, 'RSN://srv/ЖКС/СПИ_ЖКС_К2_ОВ_detached.rvt');
    expect(r.discipline).toBe('ОВ');
    expect(r.unrecognized).toEqual(['СПИ']);
  });

  it('ошибки настроек — текстами сервера', () => {
    expect(validateNaming({ ...config, separators: '' })).toContain('Укажите хотя бы один разделитель');
  });
});
