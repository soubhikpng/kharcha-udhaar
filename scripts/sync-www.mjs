import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const www = path.join(root, 'www');

const copyItems = [
  'index.html',
  'styles.css',
  'manifest.json',
  'sw.js',
  'js',
  'icons',
  'assets',
];

fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(www, { recursive: true });

for (const item of copyItems) {
  const src = path.join(root, item);
  const dst = path.join(www, item);
  if (fs.existsSync(src)) {
    fs.cpSync(src, dst, { recursive: true });
  }
}

console.log('Synced app-shell assets to www/');
