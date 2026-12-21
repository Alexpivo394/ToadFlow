// Ролик и снимки демо для сайта: прогоняет e2e/record.spec.ts с записью видео и кладёт результат в demo-media/.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

mkdirSync('demo-media', { recursive: true });
const run = spawnSync('npx playwright test e2e/record.spec.ts --project=desktop', { stdio: 'inherit', shell: true, env: { ...process.env, DEMO_RECORD: '1' } });
if (run.status !== 0) process.exit(run.status ?? 1);

const videos = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (name.endsWith('.webm')) videos.push(path);
  }
};
walk('test-results');
if (videos.length === 0) {
  console.error('Видео не записалось');
  process.exit(1);
}
copyFileSync(videos[0], 'demo-media/scenario.webm');
console.log('Готово: demo-media/scenario.webm и снимки экранов');
