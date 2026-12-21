import type {
  AgentState,
  GeneralSettings,
  InstalledRevit,
  InstanceStatus,
  JobResult,
  JobStatus,
  LogLine,
  ModuleSettings,
  NamingConfig,
  Preset,
  RecurrenceKind,
  RunState,
  Selection,
  Source,
  SystemEvent,
  UserRole,
  UserView,
  VersionLimit,
} from '../../api/types';
import type { RouterUser } from '../server/router';
import type { Rng } from './rng';

/** Пользователь демо: то, что сервер отдаёт как UserView, плюс пароль (проверяется только при смене пароля). */
export interface DemoUser extends RouterUser, UserView {
  password: string;
}

/** Модель Revit в источнике. */
export interface DemoModel {
  id: string;
  /** Имя файла с расширением: «СПИ_ЖКС_К1_АР.rvt». */
  name: string;
  path: string;
  sourceId: string;
  /** Папка в источнике (объект). */
  folder: string;
  objectCode: string;
  discipline: string;
  part: string;
  revitYear: number;
  sizeMb: number;
  /** Насколько модель капризна: доля падений выгрузки. */
  fragility: number;
  /** Модель сценария ТЗ: упала прошлой ночью, повтор проходит. */
  scenario?: 'recovers';
}

export interface DemoAgent {
  id: string;
  machineName: string;
  ip: string;
  agentVersion: string;
  totalRamMb: number;
  state: AgentState;
  isDraining: boolean;
  lastSeenAt: string;
  cpuPercent: number;
  ramUsedMb: number;
  revits: InstalledRevit[];
  limits: VersionLimit[];
  instances: InstanceStatus[];
}

export interface DemoSchedule {
  id: string;
  name: string;
  moduleKind: string;
  sourceId: string;
  outputFolderTemplate: string;
  selection: Selection;
  moduleSettings: ModuleSettings;
  recurrenceKind: RecurrenceKind;
  daysOfWeekMask: number;
  timeOfDay: string;
  intervalHours: number | null;
  onceAt: string | null;
  priority: number;
  modelTimeoutMinutes: number;
  maxRetries: number;
  isEnabled: boolean;
  nextRunAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  followers: string[];
  changes: { at: string; userId: string; summary: string }[];
}

export interface DemoRun {
  id: string;
  scheduleId: string | null;
  module: string | null;
  name: string;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  state: RunState;
  triggeredByUserId: string | null;
  warning: string | null;
  cancelRequested: boolean;
}

export interface DemoJob {
  id: string;
  runId: string;
  moduleKind: string;
  modelId: string;
  modelName: string;
  modelPath: string;
  status: JobStatus;
  revitYear: number | null;
  requiresNwc: boolean;
  requiresRvt: boolean;
  agentId: string | null;
  slot: number | null;
  attempt: number;
  maxAttempts: number;
  priority: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  note: string | null;
  result: JobResult | null;
  cancelRequested: boolean;
  /** Для симуляции: сколько секунд займёт и чем кончится. */
  plannedSeconds: number;
  outcome: 'Succeeded' | 'Warning' | 'Failed';
  /** Причина падения или предупреждения (текст итога). */
  outcomeNote: string | null;
  /** Ход выполнения 0..1 (для журнала живых заданий). */
  progress: number;
}

/** Сущность из быстрого поиска (GlobalSearch на сервере собирает их из источников модулей). */
export interface SearchHit {
  kind: string;
  title: string;
  subtitle: string | null;
  link: string;
}

/**
 * Всё состояние фальшивого сервера. Модули дописывают сюда свои поля (выгрузка, LOI, коллизии, семейства, аналитика).
 * Изменения публикуются через <c>emit</c> — так же, как сервер публикует события IDomainEvents.
 */
export interface DemoDb {
  /** Момент «сейчас»: в демо — настоящие часы, в тестах — подменяемые. */
  now: () => Date;
  /** Поток случайностей для симуляции (данные генерирует своё зерно). */
  rng: Rng;
  organization: string;
  users: DemoUser[];
  /** Демо-пользователь каждой роли. */
  demoUsers: Record<UserRole, string>;
  currentUserId: string;
  settings: GeneralSettings;
  naming: NamingConfig;
  /** Журнал действий (/api/events). */
  events: SystemEvent[];
  serverStartedAt: string;
  /** Источники быстрого поиска, по модулю. */
  search: ((q: string, user: DemoUser) => SearchHit[])[];
  models: DemoModel[];
  sources: Source[];
  agents: DemoAgent[];
  presets: Preset[];
  schedules: DemoSchedule[];
  runs: DemoRun[];
  jobs: DemoJob[];
  /** Журналы заданий, которые меняла симуляция; остальные строятся по заданию на лету. */
  jobLogs: Map<string, LogLine[]>;
  /** Итог задания по виду модуля: LOI, коллизии и т. п. дописывают свои. */
  resultFor: Record<string, (db: DemoDb, job: DemoJob) => JobResult | null>;
  /** Когда ошибки модуля отмечены решёнными («Решено» на «Обзоре»). */
  attentionResolved: Record<string, string>;
  notifications: { id: number; userId: string; kind: string; title: string; text: string; link: string | null; count: number; at: string; readAt: string | null }[];
  /** Виды уведомлений, которые пользователь выключил. */
  muted: Map<string, string[]>;
  /** Модули на «Обзоре» и в «Для вас». */
  overview: import('../handlers/overview').OverviewSource[];
  /** Что сделать, когда задание кончилось: итог LOI, слепок для коллизий и т. п. */
  onJobFinished: ((db: DemoDb, job: DemoJob) => void)[];
  loi: import('../seed/loi').DemoLoi;
  clash: import('../seed/clash').DemoClash;
  families: import('../seed/families').DemoFamilies;
  usage: import('../seed/usage').DemoUsage;
  /** Прогон нашёл новые коллизии: уведомления проектировщикам. */
  onCollisionsFound: ((db: DemoDb, found: import('../seed/clash').DemoCollision[]) => void)[];
  /** Утверждённый прогон закончился: сверка коллизий части (CollisionReconciler). */
  clashReconcile: ((db: DemoDb, part: import('../seed/clash').DemoPart, run: import('../seed/clash').DemoApprovedRun) => void)[];
  /** Счётчик для числовых идентификаторов. */
  seq: Record<string, number>;
  /** Модели, которые знает сервис (/api/naming/models): заполняет модуль выгрузки. */
  knownModels?: () => { name: string; path: string }[];
  /** Публикация изменения: сущность и id — как changed(entity, id) хаба SignalR. */
  emit: (entity: string, id?: string) => void;
  /** Уведомление пользователю (личный хаб). */
  notifyHub: (userId: string) => void;
}
