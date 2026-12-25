// perf-drift-11: the iOS runtime loads some system frameworks only on first use
// (dlopen by path: WebKit for web islands, CoreLocation, AuthenticationServices …). A Swift `import` of one of them in
// release code makes the linker add it to every app's load commands, so dyld loads it at launch: an `import WebKit`
// for one `is WKWebView` check (vela-blur-saturation, 11-24) cost every app +5.8 MiB and +11 % launch instructions on
// the simulator. Release code reaches those frameworks by name (NSClassFromString, dlsym); DEBUG-only files may import.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';

const runtime = path.join(import.meta.dirname, '../../../ios/Runtime');
// the framework's modules (modules/*/ios): compiled into every debug build and a release that calls them
const modules = path.join(import.meta.dirname, '../../../modules');

function swiftFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? swiftFiles(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : []);
}

/** The modules a file imports outside `#if DEBUG` blocks (an import inside one is not compiled into release). */
export function releaseImports(source: string): string[] {
  const stack: boolean[] = []; // per open #if: whether it is a DEBUG-only branch
  const out: string[] = [];
  for (const raw of source.split('\n')) {
    const line = raw.trim();
    if (/^#if\b/.test(line)) stack.push(/^#if\s+DEBUG\b/.test(line));
    else if (/^#else\b/.test(line) && stack.length) stack[stack.length - 1] = false;
    else if (/^#elseif\b/.test(line) && stack.length) stack[stack.length - 1] = /^#elseif\s+DEBUG\b/.test(line);
    else if (/^#endif\b/.test(line)) stack.pop();
    else if (!stack.includes(true)) {
      // `;` separates statements on one line (`import UIKit; import WebKit`); a `//` comment ends the code.
      for (const stmt of line.replace(/\/\/.*$/, '').split(';')) {
        const m = /^(?:@[A-Za-z_]+(?:\([^)]*\))?\s+)*(?:(?:private|fileprivate|internal|package|public|open)\s+)?(?:@[A-Za-z_]+\s+)*import\s+(?:(?:class|struct|enum|protocol|func|var|let|typealias)\s+)?([A-Za-z_][A-Za-z0-9_]*)/.exec(stmt.trim());
        if (m) out.push(m[1]);
      }
    }
  }
  return out;
}

test('releaseImports skips DEBUG-only imports', () => {
  assert.deepEqual(releaseImports('import UIKit\n#if DEBUG\nimport WebKit\n#endif\n@preconcurrency import AVFAudio\n'), ['UIKit', 'AVFAudio']);
  assert.deepEqual(releaseImports('#if DEBUG\nimport A\n#else\nimport B\n#endif\n#if os(iOS)\nimport C\n#endif'), ['B', 'C']);
});

test('releaseImports reads access-level imports and `;`-separated statements (swiftc links each of these)', () => {
  assert.deepEqual(releaseImports('private import WebKit\ninternal import AVKit\npublic import A\nfileprivate import B\npackage import C'),
    ['WebKit', 'AVKit', 'A', 'B', 'C']);
  assert.deepEqual(releaseImports('import UIKit; import WebKit\n@preconcurrency internal import D;'), ['UIKit', 'WebKit', 'D']);
  assert.deepEqual(releaseImports('let x = 1 // import WebKit; import E\n// import F'), []);
});

test('iOS release code does not import a framework the runtime loads on first use (dyld would load it at every launch)', () => {
  const files = [...swiftFiles(runtime), ...swiftFiles(modules).filter((f) => f.includes(`${path.sep}ios${path.sep}`))];
  const lazy = new Set<string>();
  for (const f of files) {
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/"\/System\/Library\/Frameworks\/([A-Za-z]+)\.framework/g)) lazy.add(m[1]);
  }
  assert.ok(lazy.has('WebKit') && lazy.size >= 5, `found the lazily loaded frameworks: ${[...lazy].join(', ')}`);
  const offenders = files.flatMap((f) => releaseImports(fs.readFileSync(f, 'utf8'))
    .filter((m) => lazy.has(m)).map((m) => `${path.relative(path.dirname(runtime), f)}: import ${m}`));
  assert.deepEqual(offenders, [], 'reach these by name (NSClassFromString / dlsym), or import them only under #if DEBUG');
});
