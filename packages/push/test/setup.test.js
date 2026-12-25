import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setupAndroid, setupIos } from '../src/setup.js';

// A stand-in for Google's firebase CLI: answers as firebase-tools 15 does (--json: { status, result | error }) from a
// state file, and records each call. Nothing reaches Google.
const STUB = `#!/usr/bin/env node
const fs = require('fs');
const state = JSON.parse(fs.readFileSync(process.env.STUB_STATE, 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_STATE + '.calls', JSON.stringify(args) + '\\n');
const out = (o, code = 0) => { process.stdout.write(JSON.stringify(o, null, 2)); process.exit(code); };
const err = (e) => out({ status: 'error', error: e }, 1);
if (args[0] === '--version') { console.log('15.37.0'); process.exit(0); }
if (args[0] === 'login:list') { if (state.email) console.log('Logged in as ' + state.email); else console.log('⚠  No authorized accounts, run "firebase login"'); process.exit(0); }
if (!state.email) err('Failed to authenticate, have you run firebase login?');
const project = args[args.indexOf('--project') + 1];
const save = () => fs.writeFileSync(process.env.STUB_STATE, JSON.stringify(state));
switch (args[0]) {
  case 'projects:list': out({ status: 'success', result: state.projects.map((p) => ({ projectId: p, projectNumber: '1' })) });
  case 'projects:create': {
    // as firebase-tools 15.37's createFirebaseProjectAndLog: the Google Cloud project first (409 when the id exists,
    // any account's), then addFirebase (the Terms error leaves the Cloud project behind)
    const id = args[1];
    if ([...state.gcp, ...state.projects, ...state.taken].includes(id)) err('Failed to create project because there is already a project with ID ' + id + '. Please try again with a unique project ID.');
    state.gcp.push(id); save();
  } // falls through to addfirebase
  case 'projects:addfirebase': {
    const id = args[1];
    if (!state.gcp.includes(id) || state.projects.includes(id)) err('Failed to add Firebase to Google Cloud Platform project. See firebase-debug.log for more info.');
    if (state.tos) err('Failed to add Firebase to Google Cloud Platform project ' + id + ' because your account has not accepted the Firebase Terms of Service. Please accept the Terms of Service in the Firebase console at https://console.firebase.google.com/?forceCheckTos=true and try again.');
    state.projects.push(id); save();
    out({ status: 'success', result: { projectId: id, projectNumber: '123456789012' } });
  }
  case 'apps:list': out({ status: 'success', result: state.apps.filter((a) => a.project === project) });
  case 'apps:create': {
    const a = { project, appId: '1:123456789012:android:' + state.apps.length, packageName: args[args.indexOf('--package-name') + 1], platform: 'ANDROID', displayName: args[2] };
    state.apps.push(a); fs.writeFileSync(process.env.STUB_STATE, JSON.stringify(state)); out({ status: 'success', result: a });
  }
  case 'apps:sdkconfig': {
    const a = state.apps.find((x) => x.appId === args[2]);
    console.log('{ "this": "is the logger\\'s copy" }');
    out({ status: 'success', result: { fileName: 'google-services.json', fileContents: JSON.stringify({ project_info: { project_number: '123456789012', project_id: project, storage_bucket: project + '.firebasestorage.app' },
      client: [{ client_info: { mobilesdk_app_id: a.appId, android_client_info: { package_name: a.packageName } }, api_key: [{ current_key: 'AIzaSy-stub' }] }], configuration_version: '1' }, null, 2) } });
  }
}
err('unknown command ' + args[0]);
`;

function fixture(t, state, config = { name: 'My App', android: { applicationId: 'dev.example.app' } }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnpush-setup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, 'app');
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'a', dependencies: { '@next-native/push': '*' } }));
  fs.writeFileSync(path.join(app, 'next-native.config.json'), JSON.stringify(config));
  const bin = path.join(dir, 'firebase');
  fs.writeFileSync(bin, STUB, { mode: 0o755 });
  const stateFile = path.join(dir, 'state.json');
  fs.writeFileSync(stateFile, JSON.stringify({ projects: [], gcp: [], taken: [], apps: [], ...state }));
  const out = [];
  return {
    app, out,
    env: { PATH: process.env.PATH, FIREBASE_CLI: bin, STUB_STATE: stateFile },
    say: (l) => out.push(l),
    state: (patch) => { const s = { ...JSON.parse(fs.readFileSync(stateFile, 'utf8')), ...patch }; fs.writeFileSync(stateFile, JSON.stringify(s)); return s; },
    calls: () => (fs.existsSync(`${stateFile}.calls`) ? fs.readFileSync(`${stateFile}.calls`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
  };
}

test('setup android: no firebase CLI → install line, nothing run', (t) => {
  const f = fixture(t, {});
  assert.equal(setupAndroid({ app: f.app, env: { ...f.env, FIREBASE_CLI: '/nonexistent/firebase' }, say: f.say }), 1);
  assert.match(f.out.join('\n'), /npm install -g firebase-tools/);
});

test('setup android: Windows resolves a relative FIREBASE_CLI ending in firebase.cmd', (t) => {
  const f = fixture(t, {});
  const bin = path.join(f.app, 'tools & helpers/node_modules/.bin/firebase.cmd');
  const js = path.join(f.app, 'tools & helpers/node_modules/firebase-tools/lib/bin/firebase.js');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.mkdirSync(path.dirname(js), { recursive: true });
  fs.writeFileSync(bin, '@exit /b 1');
  const cwd = process.cwd();
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    process.chdir(f.app);
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    const env = { ...f.env, FIREBASE_CLI: path.relative(f.app, bin) };
    setupAndroid({ ...f, env });
    assert.match(f.out.join('\n'), /no firebase CLI/);
    fs.writeFileSync(js, STUB);
    setupAndroid({ ...f, env });
  } finally {
    Object.defineProperty(process, 'platform', platform);
    process.chdir(cwd);
  }
  assert.deepEqual(f.calls(), [['login:list', '--non-interactive']]);
});

test('setup android: not logged in → stops at the login step, creates nothing', (t) => {
  const f = fixture(t, {});
  assert.equal(setupAndroid({ app: f.app, create: 'my-new-proj', env: f.env, say: f.say }), 1);
  assert.match(f.out.join('\n'), /not logged in: run `firebase login`/);
  assert.deepEqual(f.calls().map((c) => c[0]), ['login:list']);
});

test('setup android: logged in without --project / --create → lists the projects, creates nothing', (t) => {
  const f = fixture(t, { email: 'dev@example.com', projects: ['shop-1'] });
  assert.equal(setupAndroid({ app: f.app, env: f.env, say: f.say }), 1);
  assert.match(f.out.join('\n'), /your projects: shop-1[\s\S]*--project <id>[\s\S]*--create <new-id>/);
  assert.ok(!f.calls().some((c) => /create/.test(c[0])));
});

test('setup android: --project of another account names the projects it has', (t) => {
  const f = fixture(t, { email: 'dev@example.com', projects: ['shop-1'] });
  assert.equal(setupAndroid({ app: f.app, project: 'nope', env: f.env, say: f.say }), 1);
  assert.match(f.out.join('\n'), /has no Firebase project nope \(it has shop-1\)/);
});

test('setup android: --create → project, app, google-services.json, the build resources, the key step', (t) => {
  const f = fixture(t, { email: 'dev@example.com' });
  assert.equal(setupAndroid({ app: f.app, create: 'my-app-123', env: f.env, say: f.say }), 0, f.out.join('\n'));
  const text = f.out.join('\n');
  assert.deepEqual(f.calls().map((c) => c[0]), ['login:list', 'projects:create', 'apps:list', 'apps:create', 'apps:sdkconfig']);
  assert.deepEqual(f.calls()[3].slice(0, 6), ['apps:create', 'ANDROID', 'My App', '--package-name', 'dev.example.app', '--project']);
  assert.match(text, /\$ firebase projects:create my-app-123 --display-name "My App" --json --non-interactive/);
  const gs = JSON.parse(fs.readFileSync(path.join(f.app, 'google-services.json'), 'utf8'));
  assert.equal(gs.project_info.project_id, 'my-app-123');
  assert.match(fs.readFileSync(path.join(f.app, 'native/android/res/values/google-services.xml'), 'utf8'), /nn_push_project_id[^>]*>my-app-123</);
  assert.match(text, /settings\/serviceaccounts\/adminsdk[\s\S]*check --probe fcm/);
});

test('setup android: an existing project + registered app → reuses both (run twice: same result)', (t) => {
  const f = fixture(t, { email: 'dev@example.com', projects: ['shop-1'], apps: [{ project: 'shop-1', appId: '1:1:android:abc', packageName: 'dev.example.app' }] });
  assert.equal(setupAndroid({ app: f.app, project: 'shop-1', env: f.env, say: f.say }), 0, f.out.join('\n'));
  assert.equal(setupAndroid({ app: f.app, project: 'shop-1', env: f.env, say: f.say }), 0);
  assert.ok(!f.calls().some((c) => c[0] === 'apps:create' || c[0] === 'projects:create'));
  assert.match(f.out.join('\n'), /registered already: 1:1:android:abc/);
});

test('setup android: Firebase terms not accepted → the console link, and the re-run is --project (the Cloud project exists)', (t) => {
  const f = fixture(t, { email: 'dev@example.com', tos: true });
  assert.equal(setupAndroid({ app: f.app, create: 'my-app-123', env: f.env, say: f.say }), 1);
  const text = f.out.join('\n');
  assert.match(text, /forceCheckTos=true, then run {2}npx next-native push setup android --project my-app-123 /);
  assert.match(text, /the Google Cloud project my-app-123 exists already/);
  assert.deepEqual(f.state({}).gcp, ['my-app-123']);
});

test('setup android: after the Terms, --project <id> adds Firebase to the Cloud project and goes on', (t) => {
  const f = fixture(t, { email: 'dev@example.com', tos: true });
  assert.equal(setupAndroid({ app: f.app, create: 'my-app-123', env: f.env, say: f.say }), 1);
  f.state({ tos: false });
  f.out.length = 0;
  assert.equal(setupAndroid({ app: f.app, project: 'my-app-123', env: f.env, say: f.say }), 0, f.out.join('\n'));
  assert.match(f.out.join('\n'), /\$ firebase projects:addfirebase my-app-123 --json --non-interactive\n {2}✓ added Firebase to my-app-123/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.app, 'google-services.json'), 'utf8')).project_info.project_id, 'my-app-123');
  assert.deepEqual(f.state({}).projects, ['my-app-123']);
});

test('setup android: after the Terms, --create <id> again (409) adds Firebase too', (t) => {
  const f = fixture(t, { email: 'dev@example.com', tos: true });
  assert.equal(setupAndroid({ app: f.app, create: 'my-app-123', env: f.env, say: f.say }), 1);
  f.state({ tos: false });
  f.out.length = 0;
  assert.equal(setupAndroid({ app: f.app, create: 'my-app-123', env: f.env, say: f.say }), 0, f.out.join('\n'));
  assert.match(f.out.join('\n'), /my-app-123 exists already[\s\S]*✓ added Firebase to my-app-123/);
});

test('setup android: --create of another account\'s id → choose another', (t) => {
  const f = fixture(t, { email: 'dev@example.com', taken: ['their-app'] });
  assert.equal(setupAndroid({ app: f.app, create: 'their-app', env: f.env, say: f.say }), 1);
  assert.match(f.out.join('\n'), /their-app is taken by a Google Cloud project you cannot add Firebase to .*: choose another --create <new-id>/);
  assert.ok(!f.calls().some((c) => c[0] === 'apps:create'));
});

test('setup android: --project of a Cloud project without Firebase (made in the Cloud console) → addfirebase', (t) => {
  const f = fixture(t, { email: 'dev@example.com', projects: ['shop-1'], gcp: ['cloud-only'] });
  assert.equal(setupAndroid({ app: f.app, project: 'cloud-only', env: f.env, say: f.say }), 0, f.out.join('\n'));
  assert.deepEqual(f.calls().map((c) => c[0]), ['login:list', 'projects:list', 'projects:addfirebase', 'apps:list', 'apps:create', 'apps:sdkconfig']);
});

const p8 = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' });

test('setup ios: no key → the portal steps and the --key line', (t) => {
  const f = fixture(t, {}, { ios: { bundleId: 'dev.example.app', teamId: 'ABCDE12345' } });
  assert.equal(setupIos({ app: f.app, env: {}, say: f.say }), 1);
  const text = f.out.join('\n');
  assert.match(text, /authkeys\/add[\s\S]*Sandbox & Production[\s\S]*Team Scoped/);
  assert.match(text, /no key yet: after step 1, run {2}npx next-native-push setup ios --key ~\/Downloads\/AuthKey_<KEY ID>\.p8$/m);
});

test('setup ios: a good .p8 → Key ID from its name, the env lines', (t) => {
  const f = fixture(t, {}, { ios: { bundleId: 'dev.example.app' } });
  const key = path.join(path.dirname(f.app), 'AuthKey_KEY1234567.p8');
  fs.writeFileSync(key, p8);
  assert.equal(setupIos({ app: f.app, key, team: 'ABCDE12345', env: {}, say: f.say }), 0, f.out.join('\n'));
  const text = f.out.join('\n');
  assert.match(text, /Key ID KEY1234567 \(the file name\)/);
  assert.match(text, /APNS_TEAM_ID=ABCDE12345\n {2}APNS_KEY_ID=KEY1234567\n {2}APNS_KEY_FILE=.*AuthKey_KEY1234567\.p8/);
  assert.doesNotMatch(text, /inside the app's folder/);
});

test('setup ios: not a P-256 key / no team → the fix', (t) => {
  const f = fixture(t, {}, { ios: { bundleId: 'dev.example.app' } });
  const rsa = path.join(f.app, 'AuthKey_KEY1234567.p8');
  fs.writeFileSync(rsa, generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
  assert.equal(setupIos({ app: f.app, key: rsa, env: {}, say: f.say }), 1);
  assert.match(f.out.join('\n'), /an APNs auth key is EC P-256/);
  fs.writeFileSync(rsa, p8);
  f.out.length = 0;
  assert.equal(setupIos({ app: f.app, key: rsa, env: {}, say: f.say }), 1);
  assert.match(f.out.join('\n'), /no Team ID: --team/);
  f.out.length = 0;
  assert.equal(setupIos({ app: f.app, key: rsa, team: 'ABCDE12345', env: {}, say: f.say }), 0);
  assert.match(f.out.join('\n'), /inside the app's folder/);
});
