import type { CommandSource, MachineRow, OperationKind, UsageSettings } from '../../pages/usage/api';
import type { Rng } from '../db/rng';
import { DAY_MS, iso } from '../db/time';
import type { DemoDb } from '../db/types';

// Аналитика работы: рабочие станции, сессии Revit, ожидания (открытие, связи, синхронизация, сохранение), команды за 30 дней.

export interface DemoOperation {
  id: string;
  kind: OperationKind;
  at: number;
  durationMs: number;
  outcome: 'Succeeded' | 'Failed' | 'Cancelled';
  userId: string;
  machine: string;
  modelId: string;
  hostModelId: string | null;
  freeMemoryMb: number;
}

export interface DemoCommandRun {
  source: CommandSource;
  commandId: string;
  name: string;
  tab: string | null;
  at: number;
  userId: string;
  durationMs: number;
  outcome: 'Succeeded' | 'Failed' | 'Cancelled';
}

export interface DemoUsage {
  machines: (Omit<MachineRow, 'lastUser' | 'openMedianMs' | 'syncMedianMs' | 'sessions' | 'abnormal' | 'activeHours'> & { firstSeenAt: string; slow: number })[];
  /** Чей компьютер: пользователь → ключ машины. */
  seat: Map<string, string>;
  operations: DemoOperation[];
  commands: DemoCommandRun[];
  sessions: { id: string; userId: string; machine: string; startedAt: number; endedAt: number; abnormal: boolean }[];
  pageViews: { userId: string; at: number; space: string; page: string }[];
  settings: UsageSettings;
}

export const toadToolsCommands: [string, string, string][] = [
  ['collisions', 'Коллизии', 'Коллизии'], ['paramchecker', 'Проверка параметров', 'Проверки'], ['families', 'Семейства', 'Семейства'], ['smarttags', 'Умные марки', 'Оформление'],
  ['createspaces', 'Пространства из помещений', 'ОВ'], ['cabletrays', 'Кабельные лотки', 'ЭО'], ['worksetcheck', 'Проверка рабочих наборов', 'Проверки'], ['writedash', 'Прочерки в пустых', 'Оформление'],
  ['doorside', 'Сторона открывания', 'АР'], ['quantitycheck', 'Проверка количеств', 'Проверки'], ['modeltransplanter', 'Перенос модели', 'Модель'], ['aerodynamics', 'Аэродинамика', 'ОВ'],
];
const revitCommands: [string, string][] = [['ID_SYNC', 'Синхронизация'], ['ID_FILE_SAVE', 'Сохранить'], ['ID_VIEW_3D', '3D-вид'], ['ID_EDIT_ALIGN', 'Выровнять'], ['ID_OBJECTS_WALL', 'Стена'], ['ID_MANAGE_LINKS', 'Управление связями']];

export function seedUsage(db: DemoDb, rng: Rng): void {
  const now = db.now().getTime();
  const people = db.users.filter((u) => !u.isPending && !u.isDisabled && (u.role === 'Designer' || u.role === 'Operator'));
  const usage: DemoUsage = { machines: [], seat: new Map(), operations: [], commands: [], sessions: [], pageViews: [], settings: { retentionMonths: 13, serverSilentMinutes: 10, serverLowDiskPercent: 10, serverLowDiskGb: 10, serverLockMinutes: 30 } };
  db.usage = usage;
  const cpus = ['Intel Core i7-12700', 'Intel Core i9-13900', 'AMD Ryzen 9 7900X', 'Intel Core i5-10400', 'Intel Xeon W-2245'];
  for (let i = 0; i < 32; i++) {
    const old = i % 9 === 4;
    const name = `PC-${String(101 + i)}`;
    usage.machines.push({
      key: name.toLowerCase(),
      name,
      cpu: old ? 'Intel Core i5-7400' : rng.pick(cpus),
      cores: old ? 4 : rng.pick([8, 12, 16, 24]),
      ramMb: old ? 16_384 : rng.pick([32_768, 65_536, 65_536, 131_072]),
      gpu: old ? 'Intel HD 630' : rng.pick(['NVIDIA RTX A2000', 'NVIDIA RTX 3060', 'NVIDIA Quadro P2000']),
      gpuMemoryMb: old ? 1024 : rng.pick([6144, 8192, 12288]),
      diskKind: old ? 'Hdd' : 'Ssd',
      diskTotalGb: rng.pick([512, 1024, 2048]),
      diskFreeGb: old ? rng.int(8, 30) : rng.int(80, 700),
      os: 'Windows 11 Pro 23H2',
      revitYears: old ? [2022] : [2022, 2023, 2024],
      toadTools: old ? '4.6.0' : rng.pick(['4.10.2', '4.10.2', '4.9.0']),
      lastSeenAt: iso(now - rng.int(0, 3) * DAY_MS),
      firstSeenAt: iso(now - rng.int(60, 300) * DAY_MS),
      slow: old ? 2.6 : 0.8 + rng.next() * 0.5,
    });
  }
  people.forEach((u, i) => usage.seat.set(u.id, usage.machines[i % usage.machines.length].key));

  const durations: Record<OperationKind, number> = { Open: 95_000, Link: 25_000, Sync: 40_000, Save: 15_000, Reload: 20_000 };
  for (const u of people) {
    const machine = usage.machines.find((m) => m.key === usage.seat.get(u.id))!;
    const models = db.models.filter((m) => (u.disciplines ?? []).includes(m.discipline) || u.role === 'Operator');
    const mine = models.length ? models : db.models;
    for (let d = 30; d >= 0; d--) {
      const day = now - d * DAY_MS;
      const weekday = new Date(day + 3 * 3_600_000).getUTCDay();
      if (weekday === 0 || weekday === 6 || rng.chance(0.08)) continue;
      const start = day - (day % DAY_MS) + 6 * 3_600_000 + rng.int(0, 90) * 60_000;
      const end = start + rng.int(6, 9) * 3_600_000;
      const abnormal = rng.chance(machine.slow > 2 ? 0.08 : 0.015);
      usage.sessions.push({ id: rng.uuid(), userId: u.id, machine: machine.key, startedAt: start, endedAt: end, abnormal });
      const model = rng.pick(mine);
      const ops: OperationKind[] = ['Open', 'Link', 'Link', ...Array.from({ length: rng.int(3, 7) }, () => 'Sync' as const), 'Save', 'Save'];
      ops.forEach((kind, k) => {
        const big = model.sizeMb / 300;
        usage.operations.push({
          id: rng.uuid(),
          kind,
          at: start + k * ((end - start) / ops.length),
          durationMs: Math.round(durations[kind] * machine.slow * (0.5 + big) * (0.6 + rng.next() * 0.9)),
          outcome: rng.chance(0.02) ? 'Failed' : 'Succeeded',
          userId: u.id,
          machine: machine.key,
          modelId: kind === 'Link' ? rng.pick(db.models.filter((m) => m.objectCode === model.objectCode)).id : model.id,
          hostModelId: kind === 'Link' ? model.id : null,
          freeMemoryMb: Math.round((machine.ramMb ?? 32_768) * (0.15 + rng.next() * 0.4)),
        });
      });
      for (let c = 0; c < rng.int(3, 10); c++) {
        const tt = rng.chance(0.55);
        const [commandId, name, tab] = tt ? rng.pick(toadToolsCommands) : [...rng.pick(revitCommands), null];
        usage.commands.push({ source: tt ? 'ToadTools' : 'Revit', commandId, name, tab, at: start + rng.int(0, end - start), userId: u.id, durationMs: rng.int(300, 40_000), outcome: rng.chance(0.03) ? 'Failed' : rng.chance(0.05) ? 'Cancelled' : 'Succeeded' });
      }
      if (rng.chance(0.6)) usage.pageViews.push({ userId: u.id, at: start + rng.int(0, 3_600_000), space: rng.pick(['clash', 'loi', 'families', 'overview']), page: rng.pick(['Мои коллизии', 'Проверки', 'Аналитика', 'Каталог']) });
    }
  }
}
