// Время демо: часовой пояс организации — Москва (UTC+3, без перехода на летнее время).

export const MSK_OFFSET_MS = 3 * 3_600_000;
export const DAY_MS = 86_400_000;

/** Локальная (московская) дата момента: { y, m, d, weekday Пн=0 }. */
export function localParts(at: Date): { y: number; m: number; d: number; mondayIndex: number } {
  const local = new Date(at.getTime() + MSK_OFFSET_MS);
  return { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate(), mondayIndex: (local.getUTCDay() + 6) % 7 };
}

/** Момент по московской дате и времени «HH:mm[:ss]». */
export function atLocal(y: number, m: number, d: number, timeOfDay: string): Date {
  const [hh, mm, ss] = timeOfDay.split(':').map(Number);
  return new Date(Date.UTC(y, m, d, hh, mm, ss || 0) - MSK_OFFSET_MS);
}

export interface RecurrenceRule {
  recurrenceKind: 'Weekly' | 'EveryNHours' | 'Once';
  daysOfWeekMask: number;
  timeOfDay: string;
  intervalHours: number | null;
  onceAt: string | null;
}

/** Следующий запуск после <c>after</c> — перенос Recurrence.Next сервера. */
export function nextRun(rule: RecurrenceRule, after: Date): Date | null {
  if (rule.recurrenceKind === 'Once') return rule.onceAt && Date.parse(rule.onceAt) > after.getTime() ? new Date(rule.onceAt) : null;
  const { y, m, d } = localParts(after);
  if (rule.recurrenceKind === 'Weekly') {
    if ((rule.daysOfWeekMask & 0b1111111) === 0) return null;
    for (let day = 0; day <= 7; day++) {
      const date = new Date(Date.UTC(y, m, d + day));
      const mondayIndex = (date.getUTCDay() + 6) % 7;
      if ((rule.daysOfWeekMask & (1 << mondayIndex)) === 0) continue;
      const candidate = atLocal(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), rule.timeOfDay);
      if (candidate > after) return candidate;
    }
    return null;
  }
  const hours = rule.intervalHours;
  if (!hours || hours < 1 || hours > 24) return null;
  for (let day = -1; day <= 1; day++) {
    const anchor = atLocal(y, m, d + day, rule.timeOfDay).getTime();
    const dayStart = atLocal(y, m, d + day, '00:00').getTime();
    for (let slot = anchor - DAY_MS; slot < anchor + DAY_MS; slot += hours * 3_600_000) {
      if (slot < dayStart || slot >= dayStart + DAY_MS) continue;
      if (slot > after.getTime()) return new Date(slot);
    }
  }
  return null;
}

/** Все запуски по правилу в промежутке (from, to]. */
export function occurrences(rule: RecurrenceRule, from: Date, to: Date): Date[] {
  const out: Date[] = [];
  let at: Date | null = from;
  while ((at = nextRun(rule, at)) && at <= to) out.push(at);
  return out;
}

export const iso = (ms: number) => new Date(ms).toISOString();
