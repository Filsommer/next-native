import { closest } from './util/args.ts';
import { log, style, UserError } from './util/log.ts';

const usage = `Usage: next-native <command> [options]
       next-native --version | -v

  dev <targets> [--port 3000] [--companion-port 3101]   one next dev + every target in one process (Ctrl-C stops all)
               targets: ios [--sim <udid>|--device [name|id]] [--slim] [--headless]
                        android [--device [serial|name]] [--engine hermes|none] [--hermes-variant debugOptimized|release]
                                [--no-build-server]
               e.g. dev ios · dev android · dev ios android · dev ios --device android --device (the phones)
               no --device: a simulator / the online emulator (boots one if no devices are online); bare --device: the connected phone;
               --host <name|IPv4>   hostname or IPv4 address the iPhone uses to reach this Mac (ios --device)
               next dev: this app's running one is used, else a free port from --port; companion: a free one from 3101
               --no-prewarm: next dev compiles each page on its first visit only (default: the pages the app links to, in the background)
  go           [--ios|--android] [--port 3000] [--companion-port 3101]   try the app in Next Native Go on a phone (still
               being built; no native build): next dev on the LAN, the URL and its QR code for the Go app (also: dev --go)
  build ios    [--release|--debug] [--sim [udid]|--device [id]] [--skip-next-build] [--server-deployment] [--bundle-only]
               [--allow-unsigned-server]: release builds stop when the https serverUrl's deployment is not signed with
               updates.publicKeys (the app would never update over the air; docs/guides/ota-signing.md); this flag goes on
               --archive [--no-export]: the App Store .xcarchive, then its .ipa (never uploaded; docs/guides/store-release.md)
  run ios      [--release] [--sim <udid>] [--device [id]] [--skip-next-build]
  preview ios|android [--sim <udid>] [--device [id]] [--serial <id>] [--host <name|IPv4>] [--port <n>] [--skip-next-build]
               the production build (next build + next start on this Mac) in a release app beside the dev build
  bench ios    [--runs 20] [--sim <udid>] [--device [id]] [--expo-app <ExpoBaseline.app>] [--skip-next-build]
  build android  [--release|--debug] [--aab] [--skip-next-build] [--server-deployment] [--bundle-only] [--allow-unsigned-server]
                 release builds sign with android.signing / NN_KEYSTORE (the upload key; passwords from NN_KEYSTORE_PASS)
  run android    [--release] [--device [serial|name]] [--skip-next-build]
  bench android  [--runs 30] [--device <serial|name>] [--compile speed-profile|verify] [--expo <pkg,…>] [--expo-apk <apk,…>]
                 [--expo-aab <aab,…>] [--exclude <path in the APK>] [--no-floor] [--skip-next-build] [--label <text>]
  inspect      [--visible] [--json]                 the view tree; one element: <id> | --at x,y | --pick [--open]; --ui
               --highlight on|off [--at x,y]         outline every element by how it is rendered (the dev button's Highlight;
                                                    --at: what the element there is, as a tap on it shows)
  tap          <id> | --text <text> | --testid <id> | --at x,y   a touch there, also inside web islands (--text: what
               the element shows, a submit input's value)
  type         <id> <text>                          the words after the id joined by spaces (quote to keep runs of spaces)
  dialog       [accept|dismiss] [--text <text>]     answer the app's alert()/confirm()/prompt(); @next-native/core/alert: --text <button index>
  scroll       <dy>                                 points, negative = up (scroll -300)
  screenshot   [--out <file.png>] [--scale <n>] [--status-bar] [--sim <udid> [--headless]]   the app's windows; --status-bar:
               the simulator's / Android device's own capture (status bar, home indicator; not on an iPhone)
  navigate     <path>                               quote a path with ? or & (zsh globs ?, & backgrounds): '/search?q=a&p=2'
  reload
  logs         [--follow] [--device ios|android|web|<name>] [--since <seq>] [--json]   the session's log, one target's
  mcp          stdio MCP server for agents (claude mcp add next-native -- npx next-native mcp)
  doctor       [--signing-probe|--no-signing-probe] [--verbose]  check setup, add upgrade and device examples with --verbose
  check        [dir] [--json] [--strict] [--all]    potential native differences in the source, per file:line
               (CSS and Tailwind classes, HTML elements, DOM APIs, libraries), with the consequence and the fix; no build
  create       <dir> [--no-install] [create-next-app options]  a new app: runs the official create-next-app, adds
               next-native, installs and runs init: npx @next-native/core create my-app
  init         [--no-agents] [--verbose]  after npm install @next-native/core: next.config wrapped in withNextNative,
               .next-native/ ignored, the agent skill in AGENTS.md + .claude/skills + .agents/skills
  vendor       [--dir vendor/next-native] [--no-install]   keep next-native inside the app instead of the registry: the
               installed package copied there with VENDORED.json (sha256 of every file), package.json "file:./vendor/next-native",
               re-installed with the app's package manager · --verify: the copy against VENDORED.json · --update [version|tgz]
               [--yes]: replace it (the diff first; default: the latest release)
  link         init for an app outside a next-native checkout: + "@next-native/core": "file:…" (README: Using a next-native checkout)
  publish      [ios] [android] [--dist-dir <dir>] [--key <key>] [--pinnable]   write OTA update files for a Next.js build
  ota          keygen | sign [ios] [android] [--rollback] | verify   OTA signing keys (docs/guides/ota-signing.md)
  push         setup ios|android · check [--probe sandbox|production|fcm] · android   the app's @next-native/push CLI
               (docs/guides/push.md): the APNs key's steps + its check, Firebase with your own firebase CLI login

Agent commands (inspect … logs, mcp) talk to the running \`dev\` session; --device ios|android|<name> picks a target
of a session with several, --companion <url> another session. Monorepos: run in the app's folder or pass --app <name>
(any command). build, run, preview and bench stop on a Next version next-native does not support (doctor names the range);
--allow-unsupported-next (or NN_ALLOW_UNSUPPORTED_NEXT=1) goes on. Add --verbose to any command for build output and stacks.`;

type Command = (argv: string[]) => Promise<void>;
const agent = (name: string) => async (): Promise<Command> => {
  const { agentCommand } = await import('./commands/agent.ts');
  return (argv) => agentCommand(name, argv);
};

const commands: Record<string, () => Promise<Command>> = {
  dev: async () => (await import('./commands/dev.ts')).dev,
  go: async () => (await import('./commands/go.ts')).go,
  build: async () => (await import('./commands/build.ts')).build,
  run: async () => (await import('./commands/run.ts')).runCommand,
  preview: async () => (await import('./commands/preview.ts')).preview,
  bench: async () => (await import('./commands/bench.ts')).bench,
  doctor: async () => {
    log.info(style.bold('Next Native doctor'));
    return (await import('./commands/doctor.ts')).doctor;
  },
  check: async () => (await import('./commands/check.ts')).check,
  link: async () => async (argv) => (await import('./link.ts')).link((await import('./project.ts')).loadProject().dir, { agents: !argv.includes('--no-agents'), command: 'link' }),
  create: async () => (await import('./create.ts')).create,
  init: async () => async (argv) => (await import('./link.ts')).link((await import('./project.ts')).loadProject().dir, { agents: !argv.includes('--no-agents'), command: 'init', verbose: argv.includes('--verbose') }),
  mcp: async () => (await import('./commands/mcp.ts')).mcp,
  publish: async () => (await import('./commands/publish.ts')).publish,
  ota: async () => (await import('./commands/ota.ts')).ota,
  push: async () => (await import('./commands/push.ts')).push,
  vendor: async () => (await import('./commands/vendor.ts')).vendor,
  ...Object.fromEntries(['inspect', 'tap', 'type', 'dialog', 'scroll', 'screenshot', 'navigate', 'reload', 'logs'].map((n) => [n, agent(n)])),
};

// `--app <dir|name>` (a monorepo's app) for every command: loadProject reads it from NN_APP
const args = process.argv.slice(2);
const appFlag = args.findIndex((a) => a === '--app' || a.startsWith('--app='));
if (appFlag >= 0) {
  const [flag, value] = args.splice(appFlag, args[appFlag] === '--app' ? 2 : 1);
  const app = flag === '--app' ? value : flag.slice(6);
  if (!app?.trim() || (flag === '--app' && app.startsWith('-'))) {
    log.error(args[0] === 'create' ? 'create already uses the App Router. Omit --app and run again.' : '--app requires an app directory or package name');
    process.exit(1);
  }
  process.env.NN_APP = app;
}
// `--allow-unsupported-next`: build, run, preview and bench go on with a Next outside the supported range (link.ts requireSupportedNext)
const anyNext = args.indexOf('--allow-unsupported-next');
if (anyNext >= 0) { args.splice(anyNext, 1); process.env.NN_ALLOW_UNSUPPORTED_NEXT = '1'; }
const [name, ...argv] = args;
const load = name ? commands[name] : undefined;
if (!load) {
  if (name === '-v' || name === '--version') {
    const { packageStamp, stampLabel } = await import('./version.ts');
    console.log(stampLabel(packageStamp()));
    process.exit(0);
  }
  const help = !name || ['-h', '--help', 'help'].includes(name);
  if (help) console.log(usage);
  else log.error(`unknown command "${name}"${closest(name, Object.keys(commands)) ? `: did you mean ${closest(name, Object.keys(commands))}?` : ''} (next-native --help lists them)`);
  process.exit(help ? 0 : 1);
}

// `<command> --help` prints the usage and runs nothing: init / link / create / push ignored the flag and ran (init --help
// wrapped an app's next.config, vela-eap-revamp-ios); the parseArgs commands refused it as an unknown option
if (argv.some((a) => a === '-h' || a === '--help')) {
  console.log(usage);
  process.exit(0);
}

try {
  // the package against the one the app's outputs were made with (version.ts; dev checks once it knows its next dev)
  if (['build', 'run', 'preview', 'bench'].includes(name)) {
    const p = (await import('./project.ts')).loadProject();
    (await import('./link.ts')).requireSupportedNext(p.dir, name);
    if (name !== 'bench') (await import('./version.ts')).checkPackage(p, { verbose: argv.includes('--verbose') });
  }
  await (await load())(argv);
  // a one-shot report ends once it is written: the app's own tools it loaded may keep handles open (fumadocs-mdx's
  // next.config starts its file watcher in development; check-accuracy: shadcn-v4 never exited)
  if (name === 'check') await new Promise<void>((done) => process.stdout.write('', () => done())).then(() => process.exit());
} catch (e) {
  const err = e as Error & { code?: string };
  const verbose = argv.includes('--verbose');
  if (err.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
    // node:util's text ("To specify a positional argument starting with a '-', …") is not the fix: the flag's spelling is
    const flag = /'(-[^']*)'/.exec(err.message)?.[1] ?? '';
    const known = [...new Set(usage.match(/--[a-z][\w-]*/g))];
    const near = closest(flag.split('=')[0], known);
    log.error(`unknown option ${flag} for ${name}${near ? `: did you mean ${near}?` : ''} (next-native --help lists every command's options)`);
  } else if (err.code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE') {
    log.error(`${err.message} (next-native --help)`);
  } else if (!verbose && (await import('./util/native-binding.ts')).isMissingBinding(err)) {
    // rolldown's own text blames an npm bug; the cause is the Node the app was installed with (util/native-binding.ts)
    log.error((await import('./util/native-binding.ts')).missingBindingFix(process.env.NN_APP ?? process.cwd()));
  } else {
    log.error(verbose && !(err instanceof UserError) ? String(err.stack) : err.message);
    // not one of the CLI's own messages (an exception from Node or a tool): say where to look next
    if (!(err instanceof UserError) && !verbose) console.error(`  ${style.dim(name === 'doctor' ? '--verbose prints the stack' : 'next-native doctor checks the setup; --verbose prints the stack')}`);
  }
  process.exit(1);
}

