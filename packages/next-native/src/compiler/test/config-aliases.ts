import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { buildIslands } from '../index.ts';
import { bundleText } from './jsc.ts';

// Run the same case in the workspace and installed. Neither charts directory has an index.
export async function checkConfigAliases(projectDir: string, build: typeof buildIslands, platform: 'ios' | 'android') {
  for (const [file, text] of Object.entries({
    'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['./*'] } } }),
    'next-native.config.json': JSON.stringify({ aliases: { '@/lib/data': './native/data.ts', '@/lib/charts': './native/charts' } }),
    'lib/data.ts': 'export const value = "data-is-web";\n',
    'native/data.ts': 'export const value = "data-is-native";\n',
    'lib/charts/bar.ts': 'export const bar = "bar-is-web";\n',
    'native/charts/bar.ts': 'export const bar = "bar-is-native";\n',
    'app/x.tsx': '"use client";\nimport { value } from "@/lib/data";\nimport { bar } from "@/lib/charts/bar";\nexport default function X() { return <p>{value + bar}</p>; }\n',
  })) {
    fs.mkdirSync(path.dirname(path.join(projectDir, file)), { recursive: true });
    fs.writeFileSync(path.join(projectDir, file), text);
  }
  const outFile = path.join(projectDir, 'out', platform, 'islands.js');
  const r = await build({ projectDir, outFile, mode: 'release', platform });
  assert.ok(r.ok, r.error);
  const code = bundleText(outFile);
  assert.ok(code.includes('data-is-native') && code.includes('bar-is-native'), 'the aliases');
  assert.ok(!code.includes('data-is-web') && !code.includes('bar-is-web'), 'not the tsconfig paths');
}
