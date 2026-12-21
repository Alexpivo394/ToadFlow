// Обычная сборка не должна тащить код демо: ищем в dist текст плашки демо.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const marker = 'Интерактивный пример';
const found = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(js|html)$/.test(name) && readFileSync(path, 'utf8').includes(marker)) found.push(path);
  }
};
walk('dist');
if (found.length) {
  console.error(`Код демо попал в обычную сборку: ${found.join(', ')}`);
  process.exit(1);
}
console.log('Обычная сборка без кода демо.');
