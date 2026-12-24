import type { UserRole } from '../api/types';
import type { Runtime } from './runtime';

/** Страницы с параметрами для обхода: первые подходящие сущности из данных демо. Модули дописывают свои. */
export const extraPages: ((rt: Runtime, role: UserRole) => string[])[] = [
  ({ db }, role) => {
    if (role === 'Designer') return [];
    const of = (kind: string) => db.schedules.find((s) => s.moduleKind === kind)!;
    const runOf = (kind: string) => db.runs.find((r) => r.scheduleId === of(kind).id)!;
    const pages = [
      `/loi/schedules/${of('loi').id}`,
      `/loi/history/runs/${runOf('loi').id}`,
      `/clash/setup/schedules/${of('clash-extract').id}`,
      `/clash/setup/history/runs/${runOf('clash-extract').id}`,
    ];
    if (role !== 'Viewer') pages.push(`/export/schedules/${of('export').id}`, `/export/history/runs/${runOf('export').id}`, '/export/history/models');
    return pages;
  },
  ({ db }) => [`/clash/checks/${db.clash.parts[0].id}`, `/clash/reports/${db.clash.runs.filter((r) => r.partId === db.clash.parts[0].id).at(-1)!.id}`],
  ({ db }, role) => (role === 'Admin' || role === 'Operator' ? [`/clash/setup/parts/${db.clash.parts[0].id}`, `/clash/parts/${db.clash.parts[0].id}`] : []),
  (_rt, role) => (role === 'Designer' ? [] : ['operations', 'models', 'locks', 'errors', 'server'].map((tab) => `/usage/servers/7d0c1f6e-52a1-4f3b-9a51-0d1c5e2a7b02?tab=${tab}`)),
  ({ db }) => [`/families/requests/${db.families.requests[0].id}`, '/families/requests/new'],
];
