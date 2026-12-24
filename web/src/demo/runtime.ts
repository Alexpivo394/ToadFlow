import type { UserRole } from '../api/types';
import type { DemoDb, DemoUser } from './db/types';
import { registerCore } from './handlers/core';
import { registerExport } from './handlers/export';
import { registerFarm } from './handlers/farm';
import { registerClashCollisions } from './handlers/clash/collisions';
import { registerClashMisc } from './handlers/clash/misc';
import { registerClashMy } from './handlers/clash/my';
import { registerClashParts } from './handlers/clash/parts';
import { registerClashPipeline } from './handlers/clash/pipeline';
import { registerClashReports } from './handlers/clash/reports';
import { registerClashViewer } from './handlers/clash/viewer';
import { clashRunsStep } from './handlers/clash/runs';
import { registerFamiliesCatalog } from './handlers/families/catalog';
import { registerFamiliesRequests } from './handlers/families/requests';
import { registerLoi } from './handlers/loi';
import { registerOverview } from './handlers/overview';
import { registerRevitServers } from './handlers/revitServers';
import { registerUsage } from './handlers/usage';
import { Bus } from './live/bus';
import { seed } from './seed';
import { DemoRouter } from './server/router';
import { Sim } from './sim/engine';
import { farmStep } from './sim/farm';

export interface Runtime {
  db: DemoDb;
  router: DemoRouter<DemoUser>;
  bus: Bus;
  sim: Sim;
}

let current: Runtime | null = null;

/** Шина одна на всё время жизни вкладки: подписки страниц переживают сброс демо. */
const sharedBus = new Bus(() => current?.db.currentUserId ?? '');

/** Регистраторы модулей: каждый вешает свои маршруты и шаги симуляции. */
const modules: ((rt: Runtime) => void)[] = [registerCore, registerFarm, registerExport, registerOverview, registerLoi, registerClashCollisions, registerClashMy, registerClashMisc, registerClashParts, registerClashReports, registerClashViewer, registerClashPipeline, registerFamiliesCatalog, registerFamiliesRequests, registerUsage, registerRevitServers];

function create(): Runtime {
  // Часы демо идут по-настоящему, но данные отсчитываются от момента запуска.
  const db = seed(new Date());
  db.now = () => new Date();
  const bus = sharedBus;
  db.emit = (entity, id) => bus.changed(entity, id);
  db.notifyHub = (userId) => bus.notify(userId);
  const router = new DemoRouter<DemoUser>(() => db.users.find((u) => u.id === db.currentUserId && !u.isDisabled) ?? null);
  const rt: Runtime = { db, router, bus, sim: new Sim(db) };
  rt.sim.steps.push(farmStep, clashRunsStep);
  for (const register of modules) register(rt);
  return rt;
}

export function getRuntime(): Runtime {
  current ??= create();
  return current;
}

/** Сброс демо: новые данные, прежняя симуляция остановлена. */
export function resetRuntime(): Runtime {
  current?.sim.stop();
  current = create();
  return current;
}

export function setRole(role: UserRole): void {
  const rt = getRuntime();
  rt.db.currentUserId = rt.db.demoUsers[role];
}
