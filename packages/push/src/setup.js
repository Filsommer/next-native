// next-native-push setup android|ios — the credential setup of docs/guides/push.md, one printed step at a time
// (research §7.2: "A, plus B's Google half").
//
// android: drives the developer's own `firebase` CLI (Google's client, the developer's login: no OAuth client of ours).
// It creates nothing without that login, and a project only with --create: the project (--project <id> chosen, or
// --create <id>; a Google Cloud project of that id without Firebase, e.g. left by projects:create's Terms error, gets
// Firebase added with projects:addfirebase), the Android app of next-native.config.json's applicationId (found, else registered), its
// google-services.json written beside next-native.config.json and turned into the build's resources (`android`). The
// server's service-account key is printed as a step, not created (a secret; company accounts may forbid it).
//
// ios: Apple's APNs key is made only in the developer portal (no official API creates one): the steps are printed;
// --key AuthKey_<KEY ID>.p8 (or APNS_KEY_FILE / APNS_KEY in the environment / .env.local) is checked (an EC P-256 key,
// its Key ID from the file name, a provider token signed and verified) and the server's environment lines printed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { androidConfig, parseDotenv } from './cli.js';
import { ID, loadKey, providerToken, verifyProviderToken } from './server/jwt.js';

const readConfig = (app) => {
  const file = path.join(app, 'next-native.config.json');
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
};

/** firebase-tools' --json output ({ status, result | error }), also when its logger wrote lines before it. */
function parseFirebaseJson(stdout) {
  const text = String(stdout ?? '').trim();
  const starts = [0];
  for (let i = text.indexOf('\n{'); i >= 0; i = text.indexOf('\n{', i + 1)) starts.push(i + 1);
  for (const s of starts) { try { return JSON.parse(text.slice(s)); } catch {} }
  return null;
}

// npm installs firebase.cmd on Windows. Run its JS directly, keeping display names out of cmd.exe.
function firebaseCommand(bin, env) {
  if (process.platform !== 'win32') return [bin];
  if (/\.js$/i.test(bin)) return [process.execPath, bin];
  if (!/^firebase(?:\.cmd)?$/i.test(path.basename(bin))) return [bin];
  const dirs = bin === 'firebase' ? (env.PATH ?? env.Path ?? '').split(';') : [path.dirname(path.resolve(bin))];
  for (const dir of dirs.filter(path.isAbsolute)) {
    const exe = path.join(dir, 'firebase.exe');
    if (bin === 'firebase' && fs.existsSync(exe)) return [exe];
    const modules = path.basename(dir) === '.bin' ? path.dirname(dir) : path.join(dir, 'node_modules');
    const js = path.join(modules, 'firebase-tools/lib/bin/firebase.js');
    if (fs.existsSync(js)) return [process.execPath, js];
  }
  return /\.cmd$/i.test(bin) ? [] : [bin];
}

/** Runs the firebase CLI; returns { ok, result, error, missing }. Every command is printed first. */
function firebaseRunner({ bin, env, say }) {
  const [command, ...prefix] = firebaseCommand(bin, env);
  return (args, { json = true } = {}) => {
    const full = [...args, ...(json ? ['--json'] : []), '--non-interactive'];
    say(`  $ firebase ${full.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
    const r = command && spawnSync(command, [...prefix, ...full], { encoding: 'utf8', env, timeout: 180_000 });
    if (!r || r.error?.code === 'ENOENT') return { ok: false, missing: true, error: `${bin} not found` };
    if (r.error) return { ok: false, error: r.error.message };
    if (!json) return { ok: r.status === 0, text: `${r.stdout}${r.stderr}`, error: r.status === 0 ? undefined : `${r.stdout}${r.stderr}`.trim() };
    const out = parseFirebaseJson(r.stdout);
    if (r.status === 0 && out?.status === 'success') return { ok: true, result: out.result };
    return { ok: false, error: String(out?.error ?? (`${r.stdout}${r.stderr}`.trim() || `exit ${r.status}`)) };
  };
}

/** `setup android`: returns the exit code; prints each step through `say`. */
export function setupAndroid({ app = process.cwd(), project, create, displayName, env = process.env, say = console.log } = {}) {
  const bin = env.FIREBASE_CLI || 'firebase';
  const firebase = firebaseRunner({ bin, env, say });
  const fail = (text) => { say(`  ✗ ${text}`); return 1; };
  const config = readConfig(app);
  const appId = config?.android?.applicationId ?? config?.ios?.bundleId;
  if (!appId) return fail('next-native.config.json has no android.applicationId / ios.bundleId (run this in the app\'s folder, or --app <dir>)');
  const name = displayName ?? config.name ?? appId;
  say(`Firebase for the Android app ${appId} (next-native.config.json ${config.android?.applicationId ? 'android.applicationId' : 'ios.bundleId'}), with your own firebase CLI and Google login.\n`);

  say('1. Your firebase CLI and Google login (this command never logs in for you)');
  const login = firebase(['login:list'], { json: false });
  if (login.missing) return fail(`no firebase CLI: npm install -g firebase-tools (Google's; or set FIREBASE_CLI to its path), then run this again`);
  const email = /Logged in as (\S+)/.exec(login.text ?? '')?.[1];
  if (!email) return fail(`not logged in: run \`firebase login\` (a browser opens Google's sign-in), then this command again${login.ok ? '' : ` (${login.error})`}`);
  say(`  ✓ logged in as ${email}`);

  say('2. The Firebase project');
  const terms = (id) => fail(`accept the Firebase Terms once for ${email}: open https://console.firebase.google.com/?forceCheckTos=true, then run  npx next-native push setup android --project ${id}  (no CLI or API can accept them; the Google Cloud project ${id} exists already: firebase-tools makes it before it adds Firebase)`);
  let taken = false;
  if (create) {
    say(`  creating ${create} (--create; free Spark plan, no billing account)`);
    const made = firebase(['projects:create', create, '--display-name', name.slice(0, 30)]);
    if (made.ok) {
      project = made.result?.projectId ?? create;
      say(`  ✓ created ${project}`);
    } else if (/Terms of Service|forceCheckTos/i.test(made.error)) return terms(create);
    else if (/already a project with ID/i.test(made.error)) {
      say(`  ${create} exists already (a Google Cloud project of yours, e.g. left by the Terms error, or another account's)`);
      project = create;
      taken = true;
    } else return fail(`firebase projects:create failed: ${made.error}`);
  }
  if (!create || taken) {
    const list = firebase(['projects:list']);
    if (!list.ok) return fail(`firebase projects:list failed: ${list.error}`);
    const ids = (list.result ?? []).map((p) => p.projectId);
    if (!project) {
      say(ids.length ? `  your projects: ${ids.join(', ')}` : '  you have no Firebase project yet');
      return fail(`choose one: --project <id> (an existing project), or --create <new-id> (6-30 lowercase letters, digits, hyphens; globally unique)`);
    }
    if (ids.includes(project)) say(`  ✓ ${project}`);
    else {
      // projects:list lists Firebase projects only: a Google Cloud project without Firebase (what projects:create
      // leaves when the Terms are not accepted yet, or one made in the Cloud console) gets Firebase added.
      say(`  ${project} is not a Firebase project of ${email}: adding Firebase to the Google Cloud project ${project}`);
      const added = firebase(['projects:addfirebase', project]);
      if (!added.ok) {
        if (/Terms of Service|forceCheckTos/i.test(added.error)) return terms(project);
        if (taken) return fail(`${create} is taken by a Google Cloud project you cannot add Firebase to (${added.error}): choose another --create <new-id> (globally unique)`);
        return fail(`${email} has no Firebase project ${project}${ids.length ? ` (it has ${ids.join(', ')})` : ''}, and no Google Cloud project ${project} of theirs takes Firebase (${added.error}): --project <one of yours>, or --create <new-id> makes one`);
      }
      say(`  ✓ added Firebase to ${project}`);
    }
  }

  say(`\n3. The Android app ${appId} in ${project}`);
  const apps = firebase(['apps:list', 'ANDROID', '--project', project]);
  if (!apps.ok) return fail(`firebase apps:list failed: ${apps.error}`);
  let fbApp = (apps.result ?? []).find((a) => a.packageName === appId);
  if (fbApp) say(`  ✓ registered already: ${fbApp.appId}`);
  else {
    const made = firebase(['apps:create', 'ANDROID', name, '--package-name', appId, '--project', project]);
    if (!made.ok) return fail(`firebase apps:create failed: ${made.error}`);
    fbApp = made.result;
    say(`  ✓ registered: ${fbApp?.appId}`);
  }

  say('\n4. google-services.json → the Android build');
  const sdk = firebase(['apps:sdkconfig', 'ANDROID', fbApp.appId, '--project', project]);
  if (!sdk.ok || !sdk.result?.fileContents) return fail(`firebase apps:sdkconfig failed: ${sdk.error ?? 'no file in its answer'}`);
  const file = path.join(app, 'google-services.json');
  fs.writeFileSync(file, sdk.result.fileContents.endsWith('\n') ? sdk.result.fileContents : `${sdk.result.fileContents}\n`);
  say(`  ✓ wrote google-services.json (client identifiers, not secrets: commit it)`);
  try { for (const l of androidConfig({ app })) say(`  ✓ ${l}`); } catch (e) { return fail(e.message); }

  say('\n5. The server\'s key (a secret: not created by this command)');
  say(`  Firebase console → Project settings → Service accounts → Generate new private key:
    https://console.firebase.google.com/project/${project}/settings/serviceaccounts/adminsdk
  (or: gcloud iam service-accounts keys create fcm-key.json --project ${project} \\
         --iam-account firebase-adminsdk-<…>@${project}.iam.gserviceaccount.com)
  then give the server its text, e.g. in .env.local:  FCM_SERVICE_ACCOUNT_FILE=/path/to/fcm-key.json
  and check it: npx next-native-push check --probe fcm`);
  return 0;
}

/** `setup ios`: returns the exit code; prints the portal steps, checks the key when there is one. */
export function setupIos({ app = process.cwd(), key, team, env = process.env, say = console.log } = {}) {
  const fail = (text) => { say(`  ✗ ${text}`); return 1; };
  const config = readConfig(app);
  const bundleId = config?.ios?.bundleId;
  if (!bundleId) return fail('next-native.config.json has no ios.bundleId (run this in the app\'s folder, or --app <dir>)');
  const vars = { ...['.env', '.env.local'].reduce((acc, f) => {
    const p = path.join(app, f);
    return fs.existsSync(p) ? { ...acc, ...parseDotenv(fs.readFileSync(p, 'utf8')) } : acc;
  }, {}), ...Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('APNS_'))) };
  const teamId = team ?? vars.APNS_TEAM_ID ?? config.ios.teamId ?? null;
  say(`APNs for the iOS app ${bundleId} (next-native.config.json ios.bundleId).\n`);

  say('1. An APNs auth key, once per team (only in Apple\'s developer portal, by the Account Holder or an Admin: no tool can create it)');
  say(`  a. https://developer.apple.com/account/resources/authkeys/add (Certificates, Identifiers & Profiles → Keys → +)
  b. a name (e.g. "Push"), tick "Apple Push Notifications service (APNs)", Configure:
     Environment "Sandbox & Production" (if only one is offered: one key of each, apns.keys in the sender),
     Key Restriction "Team Scoped (All Topics)"; Save, Continue, Register
  c. Download AuthKey_<KEY ID>.p8 (once only: keep it with your secrets, outside the app's repository)
  d. your Team ID: https://developer.apple.com/account → Membership details${teamId ? ` (${teamId} here)` : ''}
  The App ID's Push capability and the profiles: Xcode's automatic signing at \`next-native build ios --device\`
  (the package adds the aps-environment entitlement; ios.teamId in next-native.config.json, Xcode signed in to the team).`);

  say('\n2. The key file');
  let keyFile = key ? path.resolve(key) : vars.APNS_KEY_FILE ? path.resolve(app, vars.APNS_KEY_FILE) : null;
  let keyText = null;
  if (keyFile) {
    if (!fs.existsSync(keyFile)) return fail(`${keyFile} does not exist`);
    keyText = fs.readFileSync(keyFile, 'utf8');
  } else if (vars.APNS_KEY) keyText = vars.APNS_KEY;
  else return fail(`no key yet: after step 1, run  npx next-native-push setup ios --key ~/Downloads/AuthKey_<KEY ID>.p8${teamId ? '' : ' --team <TEAM ID>'}`);
  let keyObject;
  try { keyObject = loadKey(keyText); } catch (e) { return fail(`${keyFile ?? 'APNS_KEY'}: ${e.message.replace(/^push: apns\.key /, '')}`); }
  say(`  ✓ ${keyFile ?? 'APNS_KEY'} reads as an EC P-256 private key (an APNs auth key's type)`);
  const keyId = /AuthKey_([A-Z0-9]{10})\.p8$/.exec(keyFile ?? '')?.[1] ?? vars.APNS_KEY_ID ?? null;
  if (!keyId) return fail('the Key ID is not in the file name (AuthKey_<KEY ID>.p8): set APNS_KEY_ID (the key\'s page in the portal)');
  if (vars.APNS_KEY_ID && vars.APNS_KEY_ID !== keyId) return fail(`APNS_KEY_ID is ${vars.APNS_KEY_ID} but the file is the key ${keyId}`);
  say(`  ✓ Key ID ${keyId}${keyFile && /AuthKey_/.test(keyFile) ? ' (the file name)' : ''}`);
  if (!teamId) return fail('no Team ID: --team <TEAM ID> (developer.apple.com/account → Membership details), or ios.teamId in next-native.config.json');
  if (!ID.test(teamId)) return fail(`"${teamId}" is not a Team ID (10 capital letters and digits)`);
  verifyProviderToken(providerToken({ teamId, keyId, key: keyObject }, Math.floor(Date.now() / 1000)), keyObject);
  say(`  ✓ a provider token (ES256, team ${teamId}) signs and verifies with the key's public half`);
  if (keyFile && !path.relative(path.resolve(app), keyFile).startsWith('..')) say('  ! the key is inside the app\'s folder: keep it out of the repository (.gitignore) or move it');

  say('\n3. The server\'s environment (.env.local here; your host\'s secret settings in production)');
  const has = (k) => vars[k] && (k !== 'APNS_KEY_ID' || vars[k] === keyId);
  const lines = [has('APNS_TEAM_ID') ? null : `APNS_TEAM_ID=${teamId}`, has('APNS_KEY_ID') ? null : `APNS_KEY_ID=${keyId}`,
    has('APNS_KEY') || has('APNS_KEY_FILE') ? null : `APNS_KEY_FILE=${keyFile}`].filter(Boolean);
  say(lines.length ? lines.map((l) => `  ${l}`).join('\n') : '  ✓ set already');
  say('  (a host without files: APNS_KEY="<the .p8 file\'s text>")\n  then ask APNs whether it accepts the key (nothing is delivered): npx next-native-push check --probe sandbox');
  return 0;
}
