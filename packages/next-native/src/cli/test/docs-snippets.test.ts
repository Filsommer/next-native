import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const pkg = fileURLToPath(new URL('../../../', import.meta.url));
const root = path.resolve(pkg, '../..');
const skill = path.join(pkg, 'skill/next-native');
const refs = path.join(skill, 'references');

function snippets(markdown: string) {
  return [...markdown.matchAll(/^([ \t]*)```(tsx?|jsx?|typescript|javascript)\b[^\n]*\n([\s\S]*?)^\1```[ \t]*\r?$/gm)]
    .map(([, , lang, code], i) => ({ code, lang: lang.replace('typescript', 'ts').replace('javascript', 'js'), i }));
}

// Supply only the surrounding app's values. Resolve React, Next, framework exports and third-party APIs for real.
function context(code: string): string {
  if (code.includes('resizeImage(file')) return 'declare const file: File, body: FormData;';
  if (code.includes('<Drawer.Root')) return 'declare const open: boolean, setOpen: (open: boolean) => void, title: string, children: React.ReactNode;';
  if (code.includes('db.rows') || code.includes('FeedSWR')) return `
    declare const db: { rows(query: { offset: number, limit: number }): Promise<{ id: string }[]> };
    declare function Row(props: { row: { id: string } }): React.ReactNode;`;
  if (code.includes('createPush(')) return 'declare function auth(): Promise<{ user: { id: string } } | null>; declare const userId: string;';
  if (code.includes('interface PushStore')) return 'import type { StoredSubscription } from "@next-native/push/server";';
  return '';
}

test('strict type check of skill and README JavaScript and TypeScript examples', () => {
  const sources = new Map<string, string>();
  const overlay = path.join(root, 'scripts/public-export/overlay/framework/README.md');
  const docs = [path.join(root, 'README.md'), path.join(pkg, 'README.md'), path.join(pkg, '../push/README.md'),
    ...(fs.existsSync(overlay) ? [overlay] : []),
    path.join(skill, 'SKILL.md'), ...fs.readdirSync(refs).filter((f) => f.endsWith('.md')).map((f) => path.join(refs, f))];
  for (const doc of docs) {
    const blocks = snippets(fs.readFileSync(doc, 'utf8'));
    if (path.basename(doc) === 'reorder.md') {
      // The item uses the hook and constants from the preceding example.
      blocks[0].code += '\n' + blocks[1].code;
      blocks.splice(1, 1);
    }
    for (const { code, lang, i } of blocks) {
      // Respect the file labels on the paired server/client snippets so imports cross the real module boundary.
      const label = /^\s*\/\/ (app\/feed\/actions\.tsx|components\/feed-list\.tsx)\s*$/m.exec(code)?.[1];
      const file = path.join(path.dirname(doc), label ?? `${path.basename(doc)}-${i + 1}.${lang}`);
      assert.ok(!sources.has(file), `duplicate snippet: ${file}`);
      sources.set(file, code + '\n' + context(code));
    }
  }
  sources.set(path.join(refs, 'account.ts'), 'export declare function saveMyName(name: string): Promise<void>;');
  assert.ok(sources.size >= 17, 'missing documented examples');
  const options: ts.CompilerOptions = {
    strict: true, noEmit: true, skipLibCheck: true, allowImportingTsExtensions: true,
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX, allowJs: true, checkJs: true, types: ['node', 'react'],
    moduleDetection: ts.ModuleDetectionKind.Force,
  };
  const host = ts.createCompilerHost(options);
  const { readFile, fileExists, directoryExists } = host;
  host.readFile = (file) => sources.get(file) ?? readFile(file);
  host.fileExists = (file) => sources.has(file) || fileExists(file);
  host.directoryExists = (dir) => directoryExists!(dir) || [...sources.keys()].some((file) => file.startsWith(dir + path.sep));
  const program = ts.createProgram([...sources.keys()], options, host);
  const errors = ts.getPreEmitDiagnostics(program).filter((d) => !d.file || sources.has(d.file.fileName));
  assert.equal(errors.length, 0, ts.formatDiagnostics(errors, host));
});
