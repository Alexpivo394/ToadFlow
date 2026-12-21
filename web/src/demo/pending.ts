// Маршруты API, которых фальшивый сервер ещё не знает: «METHOD /api/путь» как они приходят от страниц.
// Задачи модулей вычёркивают свои; в конце список пуст, и обход страниц требует, чтобы так и было.
export const pendingRoutes: string[] = [
  'GET /api/families/directions',
  'GET /api/families/directions/uncovered',
  'GET /api/families/requests',
  'GET /api/families/requests/assignees',
  'GET /api/families/requests/stats',
  'GET /api/usage/commands',
  'GET /api/usage/coverage',
  'GET /api/usage/filters',
  'GET /api/usage/machines',
  'GET /api/usage/service',
  'GET /api/usage/settings',
  'GET /api/usage/summary',
  'GET /api/usage/waits',
  'POST /api/usage/pageview',
];
