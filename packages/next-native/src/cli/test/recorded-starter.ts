import fs from 'node:fs';
import path from 'node:path';

// create-next-app@16.5.3 --yes --app --use-npm --skip-install. Record the sources we recognise,
// stand in for the two SVGs and the unrelated files that only have to exist.
export function recordedStarter(dir: string, src = false): string {
  const app = path.join(dir, src ? 'src/app' : 'app');
  fs.mkdirSync(app, { recursive: true });
  for (const file of ['page.tsx', 'globals.css']) {
    const name = file === 'page.tsx' ? 'page.tsx.txt' : file;
    fs.copyFileSync(new URL(`./create-next-app/${name}`, import.meta.url), path.join(app, file));
  }
  for (const file of ['layout.tsx', 'favicon.ico']) fs.writeFileSync(path.join(app, file), '');
  fs.mkdirSync(path.join(dir, 'public'));
  for (const file of ['next.svg', 'vercel.svg']) fs.writeFileSync(path.join(dir, 'public', file), '<svg/>');
  return app;
}
