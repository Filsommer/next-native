// next-native.config.json `permissions` (SPEC §14): the device permissions an app's builds declare, each with the text
// the system's prompt shows. Only what the config names is declared: an app without `permissions.location` gets no
// location usage text (iOS) and no location permission (Android), and its geolocation requests fail with
// PERMISSION_DENIED (`next-native check` warns when the app's code uses navigator.geolocation without it). `motion`:
// iOS's DeviceMotionEvent.requestPermission() answers "denied" without it (check warns too). `microphone`: getUserMedia({audio})
// in native client components (web/media-recorder.js) and web islands (NSMicrophoneUsageDescription; RECORD_AUDIO +
// MODIFY_AUDIO_SETTINGS, which WebView's capture needs); without it the requests fail with NotAllowedError. `camera`: the
// prompt's text of the Camera module and `<input type="file" capture>` (iOS); a release build finds out by itself whether the
// app opens the camera (usesCamera), the key keeps it in where the code does not show it (markup that arrives at run time).
import type { Project } from './project.ts';
import { UserError } from './util/log.ts';

export interface PermissionsConfig {
  /** navigator.geolocation (when in use, never in the background): why the app wants the position, shown in iOS's
   *  prompt ("Show the stores near you."); Android's prompt has no text. */
  location?: string;
  /** devicemotion / deviceorientation: Core Motion needs no prompt, but Safari's DeviceMotionEvent.requestPermission()
   *  answers "granted" only for an app that declares the use (NSMotionUsageDescription); nothing on Android. */
  motion?: string;
  /** navigator.mediaDevices.getUserMedia({audio: true}) in a web island: why the app records, shown in iOS's prompt
   *  ("Record a voice message."); Android's prompt has no text. */
  microphone?: string;
  /** iOS's camera prompt ("Take a photo of your receipt."); without it "Take a photo to show in the app."; nothing on Android
   *  (the system camera app takes the photo). */
  camera?: string;
}

/** The app's `permissions`, checked. */
export function appPermissions(p: Project): PermissionsConfig {
  const c = (p.config as { permissions?: unknown }).permissions;
  if (c === undefined || c === null) return {};
  if (typeof c !== 'object' || Array.isArray(c)) throw new UserError('next-native.config.json: "permissions" must be an object, e.g. {"location": "Show the stores near you."}');
  const out: PermissionsConfig = {};
  for (const [k, v] of Object.entries(c)) {
    if (k !== 'location' && k !== 'motion' && k !== 'microphone' && k !== 'camera') throw new UserError(`next-native.config.json: unknown permission "${k}" (next-native knows "location", "motion", "microphone", "camera")`);
    if (typeof v !== 'string' || !v.trim()) throw new UserError(k === 'location'
      ? 'next-native.config.json: permissions.location must be the text iOS shows in its location prompt, e.g. "Show the stores near you."'
      : k === 'microphone'
        ? 'next-native.config.json: permissions.microphone must be the text iOS shows in its microphone prompt, e.g. "Record a voice message."'
        : k === 'camera' ? 'next-native.config.json: permissions.camera must be the text iOS shows in its camera prompt, e.g. "Take a photo of your receipt."'
        : 'next-native.config.json: permissions.motion must say why the app reads motion, e.g. "Tilt the card to see it move."');
    out[k as keyof PermissionsConfig] = v.trim().replace(/\s+/g, ' ');
  }
  return out;
}

const xml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Info.plist entries (build-direct.sh NN_PERMISSIONS, xcodebuild.ts): the usage texts. */
export function iosPermissionsPlist(p: Project): string {
  const c = appPermissions(p);
  return (c.location ? `<key>NSLocationWhenInUseUsageDescription</key><string>${xml(c.location)}</string>` : '')
    + (c.motion ? `<key>NSMotionUsageDescription</key><string>${xml(c.motion)}</string>` : '')
    + (c.microphone ? `<key>NSMicrophoneUsageDescription</key><string>${xml(c.microphone)}</string>` : '');
}

/** Whether the iOS app can open the camera: every dev / debug build; a release build whose code uses it (native-use.ts) or
 *  whose config has `permissions.camera`. Otherwise no camera code (NN_NO_CAMERA) and no usage text is in the app. */
export const usesCamera = (p: Project) => p.nativeUse?.camera !== false || !!appPermissions(p).camera;

/** Info.plist's camera and photo library texts, none in an app without the camera (PHPicker needs no text). */
export function iosCameraPlist(p: Project, taken: Record<string, unknown> = {}): string {
  const texts = { NSCameraUsageDescription: appPermissions(p).camera ?? 'Take a photo to show in the app.', NSPhotoLibraryUsageDescription: 'Pick a photo to show in the app.' };
  return usesCamera(p) ? Object.entries(texts).filter(([k]) => !(k in taken)).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('') : '';
}

/** Info.plist's add-only photo text, unless a package's Info.plist keys have it: the share sheet's Save Image
 *  (navigator.share's files, a download link's picture) asks for it, as Safari does; without it iOS asks for the whole
 *  library (web-share-files). Shown only when the user saves. */
export function iosSavePhotoPlist(taken: Record<string, unknown> = {}): string {
  return 'NSPhotoLibraryAddUsageDescription' in taken ? '' : '<key>NSPhotoLibraryAddUsageDescription</key><string>Save the images you share to your photos.</string>';
}

/** build-direct.mjs NN_PERMISSIONS: the permission kinds the manifest declares (comma-separated; motion and camera need none). */
export function androidPermissions(p: Project): string {
  return Object.keys(appPermissions(p)).filter((k) => k !== 'motion' && k !== 'camera').join(',');
}
