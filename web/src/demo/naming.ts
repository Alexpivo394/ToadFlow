import type { ModelClassification, NamingConfig, NamingEntry, NamingPattern } from '../api/types';

// Разбор имени модели — перенос ModelNameParser сервера (src/ToadFlow.Server/Naming/ModelNameParser.cs) один в один.

export const NamingFields = { object: 'object', discipline: 'discipline', part: 'part', ignore: 'ignore' } as const;
const builtIn = new Set<string>(Object.values(NamingFields));

const lookalikes: Record<string, string> = { А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', У: 'Y', Х: 'X' };
const translit: Record<string, string> = {
  А: 'A', Б: 'B', В: 'V', Г: 'G', Д: 'D', Е: 'E', Ё: 'E', Ж: 'ZH', З: 'Z', И: 'I', Й: 'Y', К: 'K', Л: 'L', М: 'M', Н: 'N', О: 'O',
  П: 'P', Р: 'R', С: 'S', Т: 'T', У: 'U', Ф: 'F', Х: 'KH', Ц: 'TS', Ч: 'CH', Ш: 'SH', Щ: 'SCH', Ъ: '', Ы: 'Y', Ь: '', Э: 'E', Ю: 'YU', Я: 'YA',
};

function convert(token: string, replace: (c: string) => string | undefined): string {
  let out = '';
  for (const c of token.toUpperCase()) {
    if (/\s/.test(c)) continue;
    out += replace(c) ?? c;
  }
  return out;
}

export const normalizeToken = (token: string) => convert(token, (c) => lookalikes[c]);

export function forms(token: string): string[] {
  const lookalike = normalizeToken(token);
  const tr = convert(token, (c) => (c in translit ? translit[c] : undefined));
  const list = /[A-Za-z]/.test(token) ? [lookalike, tr] : [tr, lookalike];
  return [...new Set(list.filter((f) => f.length > 0))];
}

/** Имя модели из пути: без папок и расширения (ModelNames.FromPath). */
export function modelNameFromPath(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  return name.replace(/\.(rvt|rfa|nwc|nwd)$/i, '');
}

const parts = (tokens: string) => tokens.split('+').map(forms).filter((f) => f.length > 0);

function compile(pattern: string, flags = ''): RegExp | null {
  try {
    return new RegExp(pattern.replace(/\(\?<([a-z]+)>/gi, '(?<$1>'), flags);
  } catch {
    return null;
  }
}

export function validateNaming(config: NamingConfig): string[] {
  const errors: string[] = [];
  if (config.separators.length === 0) errors.push('Укажите хотя бы один разделитель');
  for (const e of config.entries) {
    if (!e.field.trim()) errors.push(`У записи «${e.tokens}» не указано поле`);
    if (parts(e.tokens).length === 0) errors.push(`У записи «${e.value}» не указаны куски имени`);
    if (e.field !== NamingFields.ignore && !e.value.trim()) errors.push(`У записи «${e.tokens}» не указано значение`);
  }
  for (const p of [...config.patterns.map((x) => x.pattern), ...config.nameExpressions]) if (!compile(p)) errors.push(`Неверное регулярное выражение «${p}»`);
  return errors;
}

export function parseModelName(config: NamingConfig, nameOrPath: string): ModelClassification {
  const separators = config.separators.length > 0 ? [...config.separators] : ['_'];
  const entries = config.entries.filter((e) => e.tokens.trim()).map((e) => ({ parts: parts(e.tokens), entry: e }));
  const combined = entries.filter((e) => e.parts.length > 1).sort((a, b) => b.parts.length - a.parts.length);
  const single = new Map<string, NamingEntry>();
  const byField = new Map<string, NamingEntry>();
  const singles = entries.filter((e) => e.parts.length === 1);
  for (let form = 0; form < 2; form++)
    for (const { parts: p, entry } of singles.filter((e) => e.parts[0].length > form)) {
      if (!single.has(p[0][form])) single.set(p[0][form], entry);
      const key = `${entry.field}\u0000${p[0][form]}`;
      if (!byField.has(key)) byField.set(key, entry);
    }
  const patterns: [RegExp, NamingPattern][] = [];
  for (const p of config.patterns) {
    const r = compile(p.pattern);
    if (r) patterns.push([r, p]);
  }
  const name = modelNameFromPath(nameOrPath);

  for (const expression of config.nameExpressions) {
    const r = compile(expression, 'i');
    const m = r?.exec(name);
    if (!m) continue;
    const find = (field: string, text: string) => forms(text).map((f) => byField.get(`${field}\u0000${f}`)).find(Boolean);
    const group = (field: string) => {
      const v = m.groups?.[field];
      if (!v || !v.trim()) return null;
      return find(field, v)?.value ?? v.trim();
    };
    const obj = m.groups?.object ? find('object', m.groups.object) : undefined;
    return {
      customer: group('customer') ?? obj?.customer ?? null,
      object: group('object'),
      discipline: group('discipline'),
      part: group('part'),
      fields: {},
      unrecognized: [],
    };
  }

  const tokens = name.split(new RegExp(`[${separators.map((s) => s.replace(/[\\\]^-]/g, '\\$&')).join('')}]`)).map((t) => t.trim()).filter(Boolean);
  const tf = tokens.map(forms);
  const used = tokens.map(() => false);
  const values = new Map<string, string>();
  let customer: string | null = null;
  const assign = (entry: { field: string; customer?: string | null }, value: string) => {
    if (entry.field === NamingFields.ignore || values.has(entry.field)) return;
    values.set(entry.field, value);
    if (entry.field === NamingFields.object) customer ??= entry.customer?.trim() ? entry.customer : null;
  };
  for (const { parts: p, entry } of combined) {
    const positions: number[] = [];
    for (const part of p) {
      const pos = tokens.findIndex((_, i) => !used[i] && !positions.includes(i) && tf[i].some((f) => part.includes(f)));
      if (pos < 0) break;
      positions.push(pos);
    }
    if (positions.length < p.length) continue;
    for (const pos of positions) used[pos] = true;
    assign(entry, entry.value);
  }
  const unrecognized: string[] = [];
  tokens.forEach((token, i) => {
    if (used[i]) return;
    const entry = tf[i].map((f) => single.get(f)).find(Boolean);
    if (entry) {
      assign(entry, entry.value);
      return;
    }
    for (const [regex, pattern] of patterns)
      for (const f of tf[i]) {
        const m = regex.exec(f);
        if (m) {
          const value = pattern.value.length === 0 ? '' : pattern.value.replace(/\$(\d+)/g, (_, n: string) => m[Number(n)] ?? '');
          assign({ field: pattern.field }, value);
          return;
        }
      }
    unrecognized.push(token);
  });
  const fields: Record<string, string> = {};
  for (const [k, v] of values) if (!builtIn.has(k)) fields[k] = v;
  return {
    customer,
    object: values.get(NamingFields.object) ?? null,
    discipline: values.get(NamingFields.discipline) ?? null,
    part: values.get(NamingFields.part) ?? null,
    fields,
    unrecognized,
  };
}
