// instrumentation-client's modules see a browser window (instrumentation-browser-globals). Next runs the file after the
// document loaded, before hydration: analytics and monitoring SDKs started there read `window.document`
// (mixpanel-browser: `win.document.addEventListener` at import), test `typeof document`, wait for readyState
// "complete", reach the document through `GLOBAL_OBJ = globalThis` (Sentry). Islands have no `document` (their DOM
// checks keep the no-DOM path: island-document-leftovers §3), so every module of the file's import graph binds
// `window`, `self`, `globalThis` and `document` to the runtime's browser window and document instead
// (runtime/web/browser.js): module-level `var`s, which the build's `typeof document` / `document.<member>` defines and
// document-lite rewrites leave alone (they replace free names only, and skip these modules). A module an island also
// imports is one module: it sees the browser window too (posthog-js's `usePostHog()` is the instance the file started).
import { moduleRules } from './module-rules.ts';
import type { RolldownPlugin } from 'rolldown';
import { parseSync } from 'rolldown/utils';

// analytics-sdk-anywhere: an analytics / monitoring / experimentation SDK package sees the browser window wherever it is
// imported (an app's analytics module or provider that a client component imports: mixpanel-browser reads
// `win.document.addEventListener` at import, which threw at islands.js' top level). Its own modules only: UI libraries
// keep their no-DOM path, and its DOM recording stays inert (browser.js: inert elements and UI listeners). Package names
// (a scope's prefix ends in `/`); `dom.browser` in next-native.config.json adds an app's own. A whole vendor scope where
// its SDK reaches the document through its own helper packages (`@datadog/js-core`: `globalObject = globalThis`, read
// unbound it was the island global, whose dev `document` trap Datadog's monitor swallowed: nothing sent in dev). Not
// LogRocket: it reads bare DOM interfaces as it loads (`HTMLScriptElement.supports`), which no binding gives, and a
// listed SDK that throws at load stops dev's islands.js; unlisted, its importer stays a build-time web island
// (analytics-sdk-anywhere-fix). The versions each was verified with: verified.ts (`next-native check` warns outside them).
const BROWSER_SDKS = new RegExp(`^(?:${[
  'mixpanel-browser', 'posthog-js', '@posthog/', '@amplitude/', '@segment/', '@sentry/', '@sentry-internal/', '@datadog/',
  '@vercel/analytics', '@vercel/speed-insights', '@fullstory/', '@hotjar/browser', 'react-hotjar', 'react-gtm-module', 'react-ga', 'react-ga4',
  '@microsoft/clarity', 'plausible-tracker', '@heap/', 'heap-api', 'smartlook-client', '@intercom/',
  'react-facebook-pixel', '@openreplay/', '@growthbook/', '@statsig/', 'launchdarkly-js-client-sdk', 'flagsmith', '@optimizely/',
  '@rudderstack/', '@mparticle/', '@bugsnag/', 'rollbar', 'highlight.run', '@highlight-run/', '@elastic/apm-rum', '@elastic/apm-rum-core',
  '@newrelic/browser-agent', '@honeybadger-io/', '@grafana/faro-', '@opentelemetry/', 'web-vitals', '@logtail/browser', '@customerio/',
  '@appsignal/', 'raygun4js', 'trackjs', 'botid', '@hyperdx/', '@splunk/otel-web', '@june-so/', '@snowplow/', 'countly-sdk-web',
  '@aptabase/', '@jonkoops/matomo-tracker', '@firebase/analytics', 'fathom-client',
].map((n) => n.replace(/[.]/g, '\\.') + (n.endsWith('/') || n.endsWith('-') ? '[^/]+' : '')).join('|')})$`);
/** The npm package a module id belongs to (the last `node_modules` in its path: pnpm's store too), or null. */
export function packageOf(id: string): string | null {
  const parts = id.split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at < 0 || at + 1 >= parts.length - 1) return null;
  return parts[at + 1].startsWith('@') ? `${parts[at + 1]}/${parts[at + 2]}` : parts[at + 1];
}
/** The `dom.browser` entries each project's builds matched (warnUnmatchedBrowser). */
const MATCHED = new Map<string, Set<string>>();
/** Whether a module is an SDK package's that sees the browser window wherever it is imported (BROWSER_SDKS, `extra`:
 *  the app's `dom.browser`). An entry installed as a link (an npm workspace, a `file:` dependency, `npm link`) is
 *  matched by the real path of `node_modules/<name>` at or above `projectDir`: Rolldown resolves the link, so its
 *  modules' ids have no `node_modules/<name>` (its own dependencies, under its `node_modules`, are not it). */
export function browserPackage(extra: readonly string[] = [], projectDir?: string) {
  const rule = moduleRules(projectDir ?? process.cwd(), extra);
  const matched = projectDir ? MATCHED.get(projectDir) ?? MATCHED.set(projectDir, new Set()).get(projectDir)! : new Set<string>();
  const sdk = (id: string) => {
    const own = rule(id);
    if (own !== undefined) matched.add(own);
    return own === undefined ? BROWSER_SDKS.test(packageOf(id) ?? '') : !own.startsWith('!');
  };
  return Object.assign(sdk, { disabled: (id: string) => rule(id)?.startsWith('!') });
}
const warned = new Set<string>();
/** After a build of the whole app: one warning per `dom.browser` entry no module matched (a typo, a package the app
 *  does not import natively). */
export function warnUnmatchedBrowser(projectDir: string, extra: readonly string[]): void {
  for (const name of extra) {
    if (MATCHED.get(projectDir)?.has(name) || warned.has(projectDir + '\0' + name)) continue;
    warned.add(projectDir + '\0' + name);
    console.warn(`next-native: dom.browser names "${name}", but no module of that package is in the islands bundle: nothing sees the browser window for it (is it installed and imported by a client component? next-native.config.json)`);
  }
}

const NAMES = ['document', 'window', 'self', 'globalThis'] as const;
const VALUE: Record<(typeof NAMES)[number], string> = { document: '__nnBrowserDocument', window: '__nnBrowserWindow', self: '__nnBrowserWindow', globalThis: '__nnBrowserWindow' };
// a leading "use strict" (and other directives, the comments before them) must stay first
const DIRECTIVES = /^(?:\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)|\s*(['"])use [\w ]+\1;?)*/;

type Node = { type: string; [k: string]: any };
/** The names a pattern binds (`{ document }`, `[a, ...window]`, `self = 1`). */
const patternNames = (p: Node | null | undefined, out: Set<string>): void => {
  if (!p) return;
  if (p.type === 'Identifier') out.add(p.name);
  else if (p.type === 'ObjectPattern') for (const q of p.properties) patternNames(q.type === 'RestElement' ? q.argument : q.value, out);
  else if (p.type === 'ArrayPattern') for (const q of p.elements) patternNames(q, out);
  else if (p.type === 'RestElement') patternNames(p.argument, out);
  else if (p.type === 'AssignmentPattern') patternNames(p.left, out);
};

/** What a module declares at its top level, from the parse: the names (imports, var / let / const with their
 *  patterns, functions, classes, enums; not type-only imports) and the spans of TypeScript `declare`s of the browser
 *  names alone (`declare const window: any`: no binding, yet a `var` beside it would not parse); null when it does
 *  not parse here. */
export function moduleDeclarations(code: string, file = 'module.tsx'): { names: Set<string>; declares: [number, number][] } | null {
  const parsed = parseSync(file.replace(/\?.*$/, '').replace(/\.(mjs|cjs|js)$/, '.jsx'), code);
  if (parsed.errors.length) return null;
  const names = new Set<string>();
  const declares: [number, number][] = [];
  const declared = (d: Node | null | undefined, at: Node) => {
    if (!d) return;
    if (d.declare) {
      const own = new Set<string>();
      if (d.type === 'VariableDeclaration') for (const v of d.declarations) patternNames(v.id, own);
      if (own.size && [...own].every((n) => (NAMES as readonly string[]).includes(n))) declares.push([at.start, at.end]);
      else for (const n of own) names.add(n); // (with other names: the module keeps its own)
      return;
    }
    if (d.type === 'VariableDeclaration') for (const v of d.declarations) patternNames(v.id, names);
    else if ((d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration' || d.type === 'TSEnumDeclaration' || d.type === 'TSImportEqualsDeclaration') && d.id?.name) names.add(d.id.name);
  };
  for (const s of parsed.program.body as Node[]) {
    if (s.type === 'ImportDeclaration') { if (s.importKind !== 'type') for (const sp of s.specifiers ?? []) if (sp.importKind !== 'type') names.add(sp.local.name); }
    else if (s.type === 'ExportNamedDeclaration' || s.type === 'ExportDefaultDeclaration') declared(s.declaration, s);
    else declared(s, s);
  }
  return { names, declares };
}

/** The bindings for one module: a name it declares itself at its top level keeps its own (a redeclaration by `var`
 *  would not parse after an import, a let / const / class or a module's function; the module's own `var` wins anyway).
 *  Nested declarations of the names are the module's business. A module that does not parse here (the build reports
 *  it) falls back to its let / const / class texts. */
export function browserBindings(code: string, file?: string, own = moduleDeclarations(code, file)): string {
  const names = NAMES.filter((n) => own ? !own.names.has(n) : !new RegExp(String.raw`(?:^|[^\w$.])(?:let|const|class)\s+${n}\b`).test(code));
  return names.length ? `var ${names.map((n) => `${n} = ${VALUE[n]}`).join(', ')};` : '';
}

/** Prepends the bindings to every module `inScope` takes (absolute module ids: instrumentationScope in islands.ts,
 *  browserPackage). */
export function browserGlobals(inScope: (id: string) => boolean): RolldownPlugin {
  return {
    name: 'nn-instrumentation-browser-globals',
    transform: {
      filter: { id: /\.(?:[cm]?[jt]sx?)(?:\?.*)?$/ },
      handler(code, id) {
        if (!inScope(id)) return null;
        const own = moduleDeclarations(code, id);
        const decl = browserBindings(code, id, own);
        if (!decl) return null;
        // a TypeScript `declare` of the names goes (blanked: lines and columns stay)
        for (const [a, b] of (own?.declares ?? []).toReversed()) code = code.slice(0, a) + code.slice(a, b).replace(/[^\n]/g, ' ') + code.slice(b);
        const at = DIRECTIVES.exec(code)?.[0].length ?? 0;
        // on the first line's end: every other line keeps its number (stack traces, the dev overlay's code frame)
        return { code: code.slice(0, at) + ';' + decl + code.slice(at), map: null };
      },
    },
  };
}
