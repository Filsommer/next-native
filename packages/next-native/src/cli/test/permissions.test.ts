// next-native.config.json `permissions` (src/cli/permissions.ts): what an app's Info.plist and AndroidManifest get, only
// when it declares them, and the config's checks.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { renderManifest } from '../../../android/scripts/build-direct.mjs';
import { androidPermissions, appPermissions, iosCameraPlist, iosPermissionsPlist, usesCamera } from '../permissions.ts';
import { fillPlist } from '../ios/xcodebuild.ts';
import type { NNConfig, Project } from '../project.ts';
import { macOnly } from './host.ts';

const project = (permissions?: unknown): Project => ({ dir: '/x', appName: 'App', out: '/x/.next-native',
  config: { name: 'App', ios: { bundleId: 'dev.x', teamId: null, minIOS: '17.0' }, serverUrl: null, initialRoute: '/', ...(permissions === undefined ? {} : { permissions }) } as NNConfig });

test('permissions: none declared → no usage text, no manifest permission', () => {
  assert.equal(iosPermissionsPlist(project()), '');
  assert.equal(androidPermissions(project()), '');
  const manifest = renderManifest({ applicationId: 'dev.x', label: 'X', activity: 'A', config: 'release', permissions: [] });
  assert.doesNotMatch(manifest, /LOCATION/);
});

test('permissions.location → NSLocationWhenInUseUsageDescription (escaped, one line) and both location permissions', { skip: macOnly }, () => {
  const p = project({ location: 'Stores near you\n & "deals" <here>' });
  assert.equal(iosPermissionsPlist(p), '<key>NSLocationWhenInUseUsageDescription</key><string>Stores near you &amp; "deals" &lt;here&gt;</string>');
  const template = fs.readFileSync(new URL('../../../ios/Templates/Info.plist.in', import.meta.url), 'utf8')
    .replace('__LAUNCH_SCREEN__', '<key>UILaunchScreen</key><dict/>').replace('__ORIENTATIONS__', '<string>UIInterfaceOrientationPortrait</string>')
    .replace('__PERMISSIONS__', iosPermissionsPlist(p)); // as xcodebuild.ts fills it
  const file = path.join(os.tmpdir(), `nn-plist-perm-${process.pid}.plist`);
  fs.writeFileSync(file, fillPlist(template, { EXEC: 'App', BUNDLE_ID: 'dev.x', APP_NAME: 'App', PLATFORM: 'iPhoneOS', MIN_IOS: '17.0', NATIVE_HASH: 'h', LOCAL_NETWORKING: 'true' }));
  try {
    assert.equal(execFileSync('plutil', ['-extract', 'NSLocationWhenInUseUsageDescription', 'raw', '-o', '-', file], { encoding: 'utf8' }).trim(), 'Stores near you & "deals" <here>');
    assert.throws(() => execFileSync('plutil', ['-extract', 'NSLocationAlwaysAndWhenInUseUsageDescription', 'raw', '-o', '-', file], { stdio: 'ignore' }), 'no background location');
  } finally { fs.rmSync(file, { force: true }); }
  assert.equal(androidPermissions(p), 'location');
  const manifest = renderManifest({ applicationId: 'dev.x', label: 'X', activity: 'A', config: 'release', permissions: ['location'] });
  assert.match(manifest, /<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" \/>\s*<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" \/>/);
  assert.doesNotMatch(manifest, /BACKGROUND_LOCATION/);
});

test('permissions.motion → NSMotionUsageDescription, nothing in the Android manifest', () => {
  const p = project({ motion: 'Tilt the card', location: 'Stores' });
  assert.equal(iosPermissionsPlist(p), '<key>NSLocationWhenInUseUsageDescription</key><string>Stores</string><key>NSMotionUsageDescription</key><string>Tilt the card</string>');
  assert.equal(androidPermissions(p), 'location');
  assert.equal(androidPermissions(project({ motion: 'Tilt' })), '');
  assert.throws(() => appPermissions(project({ motion: '' })), /permissions.motion must say why/);
});

test('permissions.microphone → NSMicrophoneUsageDescription, RECORD_AUDIO + MODIFY_AUDIO_SETTINGS (web islands\' getUserMedia)', () => {
  const p = project({ microphone: 'Record a voice message' });
  assert.equal(iosPermissionsPlist(p), '<key>NSMicrophoneUsageDescription</key><string>Record a voice message</string>');
  assert.equal(androidPermissions(p), 'microphone');
  const manifest = renderManifest({ applicationId: 'dev.x', label: 'X', activity: 'A', config: 'release', permissions: ['microphone'] });
  assert.match(manifest, /<uses-permission android:name="android.permission.RECORD_AUDIO" \/>\s*<uses-permission android:name="android.permission.MODIFY_AUDIO_SETTINGS" \/>/);
  assert.doesNotMatch(renderManifest({ applicationId: 'dev.x', label: 'X', activity: 'A', config: 'release', permissions: [] }), /RECORD_AUDIO/);
  assert.throws(() => appPermissions(project({ microphone: true })), /permissions.microphone must be the text iOS shows in its microphone prompt/);
});

test('permissions: a wrong value is a clear error', () => {
  assert.throws(() => appPermissions(project({ location: true })), /permissions.location must be the text iOS shows/);
  assert.throws(() => appPermissions(project({ location: '  ' })), /permissions.location must be the text/);
  assert.throws(() => appPermissions(project({ bluetooth: 'x' })), /unknown permission "bluetooth" \(next-native knows "location", "motion", "microphone", "camera"\)/);
  assert.throws(() => appPermissions(project(['location'])), /"permissions" must be an object/);
});

test('the camera texts: in every app but a release build whose code opens no camera; permissions.camera sets the text and keeps it', () => {
  const text = '<key>NSCameraUsageDescription</key><string>Take a photo to show in the app.</string><key>NSPhotoLibraryUsageDescription</key><string>Pick a photo to show in the app.</string>';
  const none = { calls: () => false, camera: false, barcode: false, review: false };
  assert.equal(iosCameraPlist(project()), text);
  assert.equal(iosCameraPlist({ ...project(), nativeUse: none }), '');
  assert.equal(usesCamera({ ...project(), nativeUse: none }), false);
  assert.match(iosCameraPlist({ ...project({ camera: 'Scan a receipt' }), nativeUse: none }), /<key>NSCameraUsageDescription<\/key><string>Scan a receipt<\/string>/);
  assert.equal(androidPermissions(project({ camera: 'Scan a receipt' })), '');
  assert.doesNotMatch(iosCameraPlist(project(), { NSCameraUsageDescription: 'a package' }), /NSCamera/); // a package's own text
  assert.throws(() => appPermissions(project({ camera: '' })), /permissions.camera must be the text iOS shows in its camera prompt/);
});
