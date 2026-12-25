// The app's Android targets (native/android/targets/<name>/, src/compiler/extension-targets.ts) as the build takes them.
// Android has no app extensions: a widget is a <receiver> of the app (its AppWidgetProvider, Kotlin compiled with the
// app's) with its <appwidget-provider> info and layouts from the folder's res/; a share target is an <activity-alias> of
// the app's activity with an ACTION_SEND filter and its route in a meta-data (modules/shared-data/android opens it).
// They join the manifest as a package's fragment does (native-packages.ts mergeManifests); an app without targets
// builds as before.
import fs from 'node:fs';
import path from 'node:path';
import { androidTargets, type AndroidTarget } from '../../compiler/extension-targets.ts';
import { xmlChildren, type ManifestElement } from '../../compiler/native-packages.ts';
import type { Project } from '../project.ts';
import { appLabel } from '../app-icon.ts';

export { androidTargets, type AndroidTarget };

/** The activity a share target's alias opens (build.ts SHELL_ACTIVITY; not imported: build.ts imports this file). */
const ACTIVITY = 'dev.nextnative.runtime.MainActivity';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pascal = (s: string) => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');

/** One target's <application> children. */
export function targetManifest(p: Project, t: AndroidTarget): string {
  const label = esc(t.label ?? appLabel(p));
  if (t.kind === 'widget') {
    return `<receiver android:name="${esc(t.provider!)}" android:label="${label}" android:exported="false">
      <intent-filter><action android:name="android.appwidget.action.APPWIDGET_UPDATE" /></intent-filter>
      <meta-data android:name="android.appwidget.provider" android:resource="@xml/${t.info}" />
    </receiver>`;
  }
  return `<activity-alias android:name="dev.nextnative.share.${pascal(t.name)}" android:targetActivity="${ACTIVITY}" android:label="${label}" android:exported="true">
      <intent-filter>
        <action android:name="android.intent.action.SEND" />
        <category android:name="android.intent.category.DEFAULT" />
${t.mimeTypes.map((m) => `        <data android:mimeType="${esc(m)}" />`).join('\n')}
      </intent-filter>
      <meta-data android:name="dev.nextnative.share.route" android:value="${esc(t.route!)}" />
    </activity-alias>`;
}

/** The targets as manifest fragments (mergeManifests' input, beside the packages' and their .aars'). */
export function androidTargetFragments(p: Project, targets = androidTargets(p.dir)): { pkg: string; top: ManifestElement[]; application: ManifestElement[] }[] {
  return targets.map((t) => ({ pkg: `native/android/targets/${t.name}`, top: [], application: xmlChildren(targetManifest(p, t)) }));
}

/** The targets' res folders (NN_EXTRA_RES). */
export const androidTargetResDirs = (targets: AndroidTarget[]) => targets.flatMap((t) => (t.res ? [t.res] : []));

/** The targets' files for the APK's hash (their Kotlin is in the app's Kotlin already): target.json and res/. */
export function androidTargetFiles(targets: AndroidTarget[]): string[] {
  return targets.flatMap((t) => (fs.readdirSync(t.dir, { recursive: true, withFileTypes: true }) as fs.Dirent[])
    .filter((e) => e.isFile() && !e.name.endsWith('.kt')).map((e) => path.join(e.parentPath, e.name)).sort());
}
