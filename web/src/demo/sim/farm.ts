import { DAY_MS, iso, nextRun } from '../db/time';
import type { DemoAgent, DemoDb, DemoJob } from '../db/types';
import { enqueueRun, finalLine, isFinal, refreshRun, stepsOf } from '../handlers/export';
import { exportResult, modelsOf } from '../seed/export';

// Ферма живёт сама: агенты шлют сердцебиение, свободные экземпляры Revit берут задания, задания проходят этапы и кончаются,
// расписания срабатывают. Очередь держится в коридоре: пустеет — срабатывает ближайшее подходящее расписание, переполнена —
// срабатывания пропускаются.

/** Сколько заданий в очереди терпимо: больше — срабатывания расписаний пропускаются. */
export const queueCeiling = 40;
/** Меньше — пора запустить что-нибудь из расписаний. */
export const queueFloor = 5;

const heartbeatEvery = 5;

export function farmStep(db: DemoDb, tick: number): void {
  const now = db.now().getTime();
  if (tick % heartbeatEvery === 0) heartbeat(db, now);
  advanceRunning(db, now);
  assignQueued(db, now);
  fireSchedules(db, now);
  if (tick % 60 === 0) trimHistory(db, now);
}

function heartbeat(db: DemoDb, now: number): void {
  for (const a of db.agents) {
    if (a.state === 'Offline' || a.state === 'Disabled') continue;
    const busy = a.instances.length;
    a.lastSeenAt = iso(now);
    a.cpuPercent = Math.min(98, Math.round(8 + busy * 28 + db.rng.next() * 10));
    a.ramUsedMb = Math.min(a.totalRamMb, Math.round(a.totalRamMb * 0.18 + busy * 11_000 + db.rng.next() * 1500));
  }
  db.emit('agents');
}

function advanceRunning(db: DemoDb, now: number): void {
  for (const job of db.jobs) {
    if (job.status !== 'Running') continue;
    const steps = stepsOf(job);
    const before = Math.floor(job.progress * steps.length);
    job.progress = Math.min(1, job.progress + 1 / Math.max(job.plannedSeconds, 5));
    const after = Math.floor(job.progress * steps.length);
    const log = db.jobLogs.get(job.id) ?? [];
    for (let i = before + 1; i <= Math.min(after, steps.length - 1); i++) log.push({ at: iso(now), stage: steps[i][0], text: steps[i][1] });
    db.jobLogs.set(job.id, log);
    const instance = db.agents.flatMap((a) => a.instances).find((i) => i.jobId === job.id);
    if (instance && after !== before && after < steps.length) {
      instance.stage = steps[after][0];
      instance.stageSince = iso(now);
    }
    if (job.cancelRequested) finish(db, job, now, 'Cancelled', 'отменено пользователем');
    else if (job.progress >= 1) finish(db, job, now, job.outcome, job.outcomeNote);
  }
}

function finish(db: DemoDb, job: DemoJob, now: number, status: DemoJob['status'], note: string | null): void {
  const agent = db.agents.find((a) => a.id === job.agentId);
  if (agent) agent.instances = agent.instances.filter((i) => i.jobId !== job.id);
  // Упавшее с запасом попыток уходит на повтор, как у сервера.
  if (status === 'Failed' && job.attempt < job.maxAttempts) {
    db.jobLogs.get(job.id)?.push({ at: iso(now), stage: 'Повтор', text: `${note} — попытка ${job.attempt + 1} из ${job.maxAttempts}` });
    Object.assign(job, { status: 'Queued', agentId: null, slot: null, startedAt: null, progress: 0 });
    // Вторая попытка обычно проходит.
    job.outcome = db.rng.chance(0.6) ? 'Succeeded' : 'Failed';
    db.emit('jobs', job.id);
    return;
  }
  job.status = status;
  job.finishedAt = iso(now);
  job.note = note;
  if (job.moduleKind === 'export' && status !== 'Cancelled') {
    const model = db.models.find((m) => m.id === job.modelId)!;
    const schedule = db.schedules.find((s) => s.id === db.runs.find((r) => r.id === job.runId)?.scheduleId);
    job.result = exportResult(job, model, now, schedule?.outputFolderTemplate ?? '\\\\fs-01\\Выгрузки\\{дата}');
  }
  db.jobLogs.get(job.id)?.push(finalLine(job));
  for (const hook of db.onJobFinished) hook(db, job);
  refreshRun(db, job.runId);
  db.emit('jobs', job.id);
  const run = db.runs.find((r) => r.id === job.runId);
  if (run && isFinal(job.status) && run.state !== 'Running' && run.state !== 'Queued') db.emit('runs', run.id);
  if (agent) db.emit('agents', agent.id);
}

function freeSlots(agent: DemoAgent, year: number): number {
  const limit = agent.limits.find((l) => l.year === year)?.maxInstances ?? 0;
  return limit - agent.instances.filter((i) => i.year === year).length;
}

function assignQueued(db: DemoDb, now: number): void {
  const queued = db.jobs.filter((j) => j.status === 'Queued' && j.revitYear !== null);
  if (queued.length === 0) return;
  queued.sort((a, b) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt));
  for (const agent of db.agents) {
    if (agent.state !== 'Online') continue;
    for (const { year } of agent.limits) {
      while (freeSlots(agent, year) > 0) {
        const index = queued.findIndex((j) => j.revitYear === year && j.status === 'Queued');
        if (index < 0) break;
        const job = queued[index];
        queued.splice(index, 1);
        const used = new Set(agent.instances.map((i) => i.slot));
        let slot = 1;
        while (used.has(slot)) slot++;
        Object.assign(job, { status: 'Running', agentId: agent.id, slot, attempt: job.attempt + 1, startedAt: iso(now), progress: 0 });
        const steps = stepsOf(job);
        db.jobLogs.set(job.id, [{ at: iso(now), stage: steps[0][0], text: steps[0][1] }]);
        agent.instances.push({ slot, year, pid: 3000 + db.rng.int(0, 9000), state: 'Busy', jobId: job.id, stage: steps[0][0], stageSince: iso(now), modelName: job.modelName });
        refreshRun(db, job.runId);
        db.emit('jobs', job.id);
        db.emit('agents', agent.id);
      }
    }
  }
}

function fireSchedules(db: DemoDb, now: number): void {
  const queued = db.jobs.reduce((n, j) => n + (j.status === 'Queued' ? 1 : 0), 0);
  for (const s of db.schedules) {
    if (!s.isEnabled || !s.nextRunAt || Date.parse(s.nextRunAt) > now) continue;
    // Срабатывание по времени; при переполненной очереди — пропуск (на ферме это «запуск ещё идёт»).
    if (queued + modelsOf(db, s).length <= queueCeiling + 20) enqueueRun(db, s, null);
    s.nextRunAt = nextRun(s, new Date(now))?.toISOString() ?? null;
    db.emit('schedules', s.id);
  }
  if (queued >= queueFloor) return;
  // Очередь почти пуста: ферма не должна стоять без дела, пока посетитель смотрит.
  const candidates = db.schedules.filter((s) => s.isEnabled && modelsOf(db, s).length + queued <= queueCeiling);
  if (candidates.length === 0) return;
  const s = candidates.reduce((a, b) => ((a.nextRunAt ?? '') <= (b.nextRunAt ?? '') ? a : b));
  enqueueRun(db, s, null);
}

function trimHistory(db: DemoDb, now: number): void {
  const edge = iso(now - 30 * DAY_MS);
  const old = new Set(db.runs.filter((r) => r.finishedAt && r.finishedAt < edge).map((r) => r.id));
  if (old.size === 0) return;
  db.runs = db.runs.filter((r) => !old.has(r.id));
  db.jobs = db.jobs.filter((j) => {
    if (!old.has(j.runId)) return true;
    db.jobLogs.delete(j.id);
    return false;
  });
}
