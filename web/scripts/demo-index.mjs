// Демо открывается по адресу папки: точка входа сборки demo.html становится index.html.
import { renameSync } from 'node:fs';

renameSync('dist-demo/demo.html', 'dist-demo/index.html');
