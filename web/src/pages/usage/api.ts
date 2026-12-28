/** Ответы модуля «Аналитика» (GET /api/usage/...). */

export interface UsageBasis {
  people: number;
  machines: number;
}

export interface UsagePerson {
  id: string;
  name: string;
}

export interface UsageMachineRef {
  key: string;
  name: string;
}

export interface UsageFilters {
  people: { id: string; name: string; disciplines: string[] }[];
  machines: UsageMachineRef[];
  disciplines: string[];
  revitYears: number[];
}

export type WaitGroup = 'model' | 'machine' | 'user' | 'server' | 'link';
export type OperationKind = 'Open' | 'Link' | 'Sync' | 'Save' | 'Reload';

export interface WaitRow {
  key: string;
  title: string;
  count: number;
  medianMs: number | null;
  p90Ms: number | null;
  totalMs: number;
  failed: number;
  /** Медиана по неделям периода; null — в неделю операций не было. */
  trend: (number | null)[];
}

export interface WaitsView {
  basis: UsageBasis;
  rows: WaitRow[];
}

export interface WaitCase {
  id: string;
  kind: OperationKind;
  startedAt: string;
  durationMs: number;
  outcome: 'Succeeded' | 'Failed' | 'Cancelled';
  user: UsagePerson;
  machine: UsageMachineRef;
  modelName: string;
  modelPath: string;
  hostModel: string | null;
  freeMemoryMb: number | null;
  fileSizeBytes: number | null;
}

export interface MachineRow {
  key: string;
  name: string;
  cpu: string | null;
  cores: number | null;
  ramMb: number | null;
  gpu: string | null;
  gpuMemoryMb: number | null;
  diskKind: 'Ssd' | 'Hdd' | 'Unknown';
  diskTotalGb: number | null;
  diskFreeGb: number | null;
  os: string | null;
  revitYears: number[];
  toadTools: string | null;
  lastSeenAt: string | null;
  lastUser: UsagePerson | null;
  openMedianMs: number | null;
  syncMedianMs: number | null;
  sessions: number;
  abnormal: number;
  activeHours: number;
}

export interface MachinesView {
  basis: UsageBasis;
  rows: MachineRow[];
}

export interface MachineCard extends MachineRow {
  firstSeenAt: string | null;
  users: { id: string; name: string; sessions: number }[];
  abnormalSessions: { id: string; startedAt: string; seenAt: string; user: UsagePerson }[];
  weeks: { start: string; openMedianMs: number | null; syncMedianMs: number | null }[];
}

export type CoverageState = 'Never' | 'Active' | 'Gone';

export interface CoverageRow {
  user: { id: string; name: string; role: string; disciplines: string[]; position: string | null };
  state: CoverageState;
  toadTools: string | null;
  outdated: boolean;
  lastSessionAt: string | null;
  machines: string[];
}

export interface CoverageView {
  minToadTools: string;
  latestToadTools: string | null;
  rows: CoverageRow[];
}

export type CommandSource = 'ToadTools' | 'Revit' | 'Addin';

export interface CommandRow {
  source: CommandSource;
  commandId: string;
  name: string;
  tab: string | null;
  count: number;
  people: number;
  failed: number;
  cancelled: number;
  avgMs: number | null;
}

export interface CommandsView {
  basis: UsageBasis;
  ribbonOnly: boolean;
  rows: CommandRow[];
  unused: { commandId: string; name: string; lastRunAt: string | null }[];
}

export interface CommandCard {
  name: string;
  weeks: { start: string; count: number; people: number }[];
  users: { id: string; name: string; count: number }[];
}

export interface ServiceView {
  basis: UsageBasis;
  web: {
    days: { day: string; people: number }[];
    spaces: { space: string; visits: number; people: number }[];
    pages: { space: string; page: string; visits: number; people: number }[];
    roles: { role: string; people: number; visits: number }[];
  };
  plugins: {
    areas: { area: string; calls: number; people: number }[];
    users: { id: string; name: string; areas: { area: string; calls: number }[] }[];
  };
}

export interface SummaryTotals {
  waitMs: number;
  abnormalSessions: number;
  people: number;
  toadToolsRuns: number;
}

export interface SummaryView {
  basis: UsageBasis;
  totals: SummaryTotals;
  previous: SummaryTotals;
  days: { day: string; openMs: number; linkMs: number; syncMs: number; saveMs: number }[];
  slowModels: { key: string; title: string; medianMs: number; count: number }[];
  slowMachines: { key: string; name: string; totalMs: number }[];
  crashingMachines: { key: string; name: string; abnormal: number }[];
}

export interface PersonView {
  user: { id: string; name: string; role: string; position: string | null; disciplines: string[] };
  machines: UsageMachineRef[];
  days: { day: string; activeSeconds: number; sessions: number }[];
  waits: { totalMs: number; rows: { kind: OperationKind; count: number; medianMs: number | null }[] };
  commands: { source: CommandSource; commandId: string; name: string; count: number }[];
  web: { space: string; visits: number }[];
  plugins: { area: string; calls: number }[];
}

export interface UsageSettings {
  retentionMonths: number;
  /** Когда писать о серверах Revit в «Требует внимания». */
  serverSilentMinutes: number;
  serverLowDiskPercent: number;
  serverLowDiskGb: number;
  serverLockMinutes: number;
}

// Серверы Revit

export interface ServerDisk {
  drive: string;
  totalBytes: number;
  freeBytes: number;
}

export interface ServerRow {
  id: string;
  name: string;
  years: number[];
  online: boolean;
  disabled: boolean;
  lastSeenAt: string | null;
  agentVersion: string;
  outdated: boolean;
  peopleNow: number | null;
  cpu: number | null;
  diskLatencyMs: number | null;
  disks: ServerDisk[];
  syncs: number;
}

export interface ServerCard {
  server: ServerRow;
  os: string | null;
  cpu: string | null;
  cores: number | null;
  ramMb: number | null;
  logBytes: number | null;
  infoAt: string | null;
  services: { name: string; year: number | null; running: boolean }[];
  collectors: { name: string; year: number | null; ok: boolean; message: string | null }[];
  syncMedianMs: number | null;
  /** Доля времени синхронизаций, когда работал сам сервер. */
  syncServerShare: number | null;
  redos: number;
  stalls: number;
  locks: number;
  methods: { name: string; count: number; totalMs: number; maxMs: number }[];
}

/** Точка графика; null — данных за промежуток нет. */
export interface ServerLoadPoint {
  at: string;
  cpu: number | null;
  cpuMax: number | null;
  ramUsedMb: number | null;
  w3wpMb: number | null;
  netIn: number | null;
  netOut: number | null;
  diskLatencyMs: number | null;
  calls: number | null;
  people: number | null;
  waitMs: number;
}

export interface ServerLoadView {
  stepMinutes: number;
  points: ServerLoadPoint[];
}

export type ServerOperationKind = 'Sync' | 'Reload' | 'Download' | 'Upload' | 'Stall';

/** Человек операции; id нет — ToadTools на этой машине не входил, имя — из лога Revit Server. */
export interface ServerPerson {
  id: string | null;
  name: string;
}

export interface ServerOperation {
  id: string;
  kind: ServerOperationKind;
  year: number;
  startedAt: string;
  durationMs: number;
  serverMs: number;
  calls: number;
  person: ServerPerson;
  machine: UsageMachineRef;
  modelGuid: string;
  modelPath: string | null;
  outcome: 'Succeeded' | 'Abandoned';
  redos: number;
  redoMs: number;
  redoPerson: ServerPerson | null;
  method: string | null;
}

export interface ServerModel {
  guid: string;
  year: number;
  path: string;
  sizeBytes: number;
  growthBytes: number | null;
  versions: number;
  syncs: number;
  authors: string[];
  modifiedAt: string | null;
  deletedAt: string | null;
}

export interface ServerLock {
  year: number;
  path: string;
  /** Заблокирована в админке Revit Server; иначе — незавершённая операция Revit. */
  admin: boolean;
  user: string | null;
  /** Флаги Revit Server: 0 — не указано, 1 — чтение, 2 — запись, 128 — совместная; null — агент 3.9.0 их не присылает. */
  options: number | null;
  /** 0 — данные модели, 1 — права на элементы. */
  lockType: number | null;
  since: string;
  seenAt: string;
}

export interface ServerError {
  year: number;
  source: string;
  kind: string;
  count: number;
  lastAt: string;
  text: string | null;
}

export type ServerReason = 'Stall' | 'Redo' | 'ServerBusy' | 'HighLoad' | 'Elsewhere';

/** Что было на сервере Revit во время ожидания человека. */
export interface ServerCase {
  state: 'NoServer' | 'NoData' | 'NoOperation' | 'Found';
  server: { id: string; name: string } | null;
  operation: ServerOperation | null;
  load: { cpu: number | null; cpuMax: number | null; diskLatencyMs: number | null; people: number | null } | null;
  stalls: ServerOperation[];
  others: ServerOperation[];
  reasons: ServerReason[];
}
