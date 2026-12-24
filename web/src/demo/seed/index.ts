import { createRng } from '../db/rng';
import type { DemoDb } from '../db/types';
import { seedClash } from './clash';
import { seedExport } from './export';
import { seedFamilies } from './families';
import { seedUsage } from './usage';
import { seedLoi } from './loi';
import { seedNotifications } from './notifications';
import { orgNaming, organization, seedOrg } from './org';

export const demoSeed = 20261221;

/** Все данные демо от момента <c>now</c>: одно зерно — одна и та же организация у всех. */
export function seed(now: Date, seedValue = demoSeed): DemoDb {
  const rng = createRng(seedValue);
  const clock = now.getTime();
  const db: DemoDb = {
    now: () => new Date(clock),
    rng: rng.fork('sim'),
    organization,
    users: [],
    demoUsers: { Admin: '', Operator: '', Viewer: '', Designer: '' },
    currentUserId: '',
    settings: {
      timeZoneId: 'Europe/Moscow',
      defaultModelTimeoutMinutes: 40,
      silenceTimeoutMinutes: 10,
      logRetentionDays: 30,
      recycleAfterModels: 20,
      recycleMemoryMb: 24_000,
      ramReserveMb: 4_096,
      ramPerJobMb: 12_000,
      agentsOfflineMinutes: 5,
    },
    naming: orgNaming(),
    events: [],
    serverStartedAt: new Date(clock - 6 * 86_400_000 - 3_600_000 * 5).toISOString(),
    search: [],
    models: [],
    sources: [],
    agents: [],
    presets: [],
    schedules: [],
    runs: [],
    jobs: [],
    jobLogs: new Map(),
    resultFor: {},
    attentionResolved: {},
    notifications: [],
    muted: new Map(),
    overview: [],
    onJobFinished: [],
    onCollisionsFound: [],
    usage: { machines: [], seat: new Map(), operations: [], commands: [], sessions: [], pageViews: [], settings: { retentionMonths: 13, serverSilentMinutes: 10, serverLowDiskPercent: 10, serverLowDiskGb: 10, serverLockMinutes: 30 } },
    families: { cards: [], issues: [], misses: [], settings: { root: '', reviewFolder: '', scanIntervalMinutes: 60, libraryAgentId: null }, lastScanAt: '', requests: [], directions: [], files: new Map() },
    clashReconcile: [],
    loi: { profiles: [], catalogs: [], checks: [], analytics: { enabled: true, retentionYears: 0 }, overrides: [] },
    clash: { parts: [], runs: [], collisions: [], templates: [], mySeenAt: new Map(), settings: { keepSnapshots: 3, staleDays: 14, overview: { stuckDays: 14 } }, draftRuns: [], presence: new Map() },
    seq: {},
    emit: () => {},
    notifyHub: () => {},
  };
  seedOrg(db, rng.fork('org'));
  seedExport(db, rng.fork('export'));
  seedLoi(db, rng.fork('loi'));
  seedClash(db, rng.fork('clash'));
  seedFamilies(db, rng.fork('families'));
  seedUsage(db, rng.fork('usage'));
  seedNotifications(db, rng.fork('notifications'));
  return db;
}
