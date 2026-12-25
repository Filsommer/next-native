// Play In-App Review for @next-native/core/app-store's requestReview (modules/app-store/android
// ): com.google.android.play:review 2.0.2 and its closure (core-common 2.0.4, Play
// services' basement / tasks and 19 AndroidX artifacts, at the versions @next-native/push pins: an app with both links
// each file once), pinned and checksummed, joined as a package of the app (cli/native-packages.ts androidPackageInputs:
// the .aars' classes, resources, manifests and R8 rules; core-common's PlayCoreDialogWrapperActivity) with the glue
// modules/app-store/android/play/NNPlayReview.kt. Only a release whose bundle calls requestReview links it
// (compiler/native-use.ts `review`; no bundle read: every module, so this too): ~170 KB and a longer R8 pass, and Play
// shows the prompt only to an app installed from Play, so debug shells and other apps carry none of it
// (AppStoreModule then resolves false).
import path from 'node:path';
import type { NativePackage } from '../../compiler/native-packages.ts';
import { pkgDir } from '../project.ts';

const GOOGLE = 'https://dl.google.com/dl/android/maven2';
/** [file name, url, sha256] */
export const PLAY_REVIEW_ARTIFACTS: [string, string, string][] = [
  ['activity-1.0.0.aar', `${GOOGLE}/androidx/activity/activity/1.0.0/activity-1.0.0.aar`, 'd1bc9842455c2e534415d88c44df4d52413b478db9093a1ba36324f705f44c3d'],
  ['annotation-experimental-1.3.0.aar', `${GOOGLE}/androidx/annotation/annotation-experimental/1.3.0/annotation-experimental-1.3.0.aar`, 'abfd29c8556e5bd0325a9f769ab9e9d154ff4a5515c476cdd5a2a8285b1b19dc'],
  ['annotation-jvm-1.8.1.jar', `${GOOGLE}/androidx/annotation/annotation-jvm/1.8.1/annotation-jvm-1.8.1.jar`, '9aab326d9492800991854360ac248f493ce7f7c3183519309b78ace9e240f6f6'],
  ['core-common-2.1.0.jar', `${GOOGLE}/androidx/arch/core/core-common/2.1.0/core-common-2.1.0.jar`, 'fe1237bf029d063e7f29fe39aeaf73ef74c8b0a3658486fc29d3c54326653889'],
  ['core-runtime-2.1.0.aar', `${GOOGLE}/androidx/arch/core/core-runtime/2.1.0/core-runtime-2.1.0.aar`, 'dd77615bd3dd275afb11b62df25bae46b10b4a117cd37943af45bdcbf8755852'],
  ['collection-1.1.0.jar', `${GOOGLE}/androidx/collection/collection/1.1.0/collection-1.1.0.jar`, '632a0e5407461de774409352940e292a291037724207a787820c77daf7d33b72'],
  ['concurrent-futures-1.1.0.jar', `${GOOGLE}/androidx/concurrent/concurrent-futures/1.1.0/concurrent-futures-1.1.0.jar`, '0ce067c514a0d1049d1bebdf709e344ed3266fe9744275682937cdcb13334e9e'],
  ['core-1.9.0.aar', `${GOOGLE}/androidx/core/core/1.9.0/core-1.9.0.aar`, '8bda3ee3a88887d54f6679fb6b6cd788629f73234ac91c8bbed924e721ec85b8'],
  ['customview-1.0.0.aar', `${GOOGLE}/androidx/customview/customview/1.0.0/customview-1.0.0.aar`, '20e5b8f6526a34595a604f56718da81167c0b40a7a94a57daa355663f2594df2'],
  ['fragment-1.1.0.aar', `${GOOGLE}/androidx/fragment/fragment/1.1.0/fragment-1.1.0.aar`, 'a14c8b8f2153f128e800fbd266a6beab1c283982a29ec570d2cc05d307d81496'],
  ['lifecycle-common-2.3.1.jar', `${GOOGLE}/androidx/lifecycle/lifecycle-common/2.3.1/lifecycle-common-2.3.1.jar`, '15848fb56db32f4c7cdc72b324003183d52a4884d6bf09be708ac7f587d139b5'],
  ['lifecycle-livedata-core-2.0.0.aar', `${GOOGLE}/androidx/lifecycle/lifecycle-livedata-core/2.0.0/lifecycle-livedata-core-2.0.0.aar`, 'fde334ec7e22744c0f5bfe7caf1a84c9d717327044400577bdf9bd921ec4f7bc'],
  ['lifecycle-livedata-2.0.0.aar', `${GOOGLE}/androidx/lifecycle/lifecycle-livedata/2.0.0/lifecycle-livedata-2.0.0.aar`, 'c82609ced8c498f0a701a30fb6771bb7480860daee84d82e0a81ee86edf7ba39'],
  ['lifecycle-runtime-2.3.1.aar', `${GOOGLE}/androidx/lifecycle/lifecycle-runtime/2.3.1/lifecycle-runtime-2.3.1.aar`, 'dd294f4a689c71ff877fd41f3b67a3a62f7760d44ce420e6130f1fc3569d8f00'],
  ['lifecycle-viewmodel-2.1.0.aar', `${GOOGLE}/androidx/lifecycle/lifecycle-viewmodel/2.1.0/lifecycle-viewmodel-2.1.0.aar`, 'ba55fb7ac1b2828d5327cda8acf7085d990b2b4c43ef336caa67686249b8523d'],
  ['loader-1.0.0.aar', `${GOOGLE}/androidx/loader/loader/1.0.0/loader-1.0.0.aar`, '11f735cb3b55c458d470bed9e25254375b518b4b1bad6926783a7026db0f5025'],
  ['savedstate-1.0.0.aar', `${GOOGLE}/androidx/savedstate/savedstate/1.0.0/savedstate-1.0.0.aar`, '2510a5619c37579c9ce1a04574faaf323cd0ffe2fc4e20fa8f8f01e5bb402e83'],
  ['versionedparcelable-1.1.1.aar', `${GOOGLE}/androidx/versionedparcelable/versionedparcelable/1.1.1/versionedparcelable-1.1.1.aar`, '57e8d93260d18d5b9007c9eed3c64ad159de90c8609ebfc74a347cbd514535a4'],
  ['viewpager-1.0.0.aar', `${GOOGLE}/androidx/viewpager/viewpager/1.0.0/viewpager-1.0.0.aar`, '147af4e14a1984010d8f155e5e19d781f03c1d70dfed02a8e0d18428b8fc8682'],
  ['play-services-basement-18.9.0.aar', `${GOOGLE}/com/google/android/gms/play-services-basement/18.9.0/play-services-basement-18.9.0.aar`, 'c6ed7236b1b3ce0296b508a5c0a09108fd52d83559d35cad2639505cd04ab255'],
  ['play-services-tasks-18.4.0.aar', `${GOOGLE}/com/google/android/gms/play-services-tasks/18.4.0/play-services-tasks-18.4.0.aar`, 'e3f7666ca0532142ab7c0c3f4e2dbf34113d590c3542845ce03ce79ea6b83d29'],
  ['review-2.0.2.aar', `${GOOGLE}/com/google/android/play/review/2.0.2/review-2.0.2.aar`, '1602026678231dba0f7482d1244e45ff83d9ff22fc8b6d6be8961228ac7a32dd'],
  ['core-common-2.0.4.aar', `${GOOGLE}/com/google/android/play/core-common/2.0.4/core-common-2.0.4.aar`, '36400824014fc61d9379b13dd1ab13f6514847fb04347c0fdfe618bace78f3ed'],
];
const DIR = path.join(pkgDir, 'modules/app-store/android/play');
export const PLAY_REVIEW_KOTLIN = [path.join(DIR, 'NNPlayReview.kt')];

/** Whether a shell links Play In-App Review: a release whose bundle calls requestReview (none read: yes, as every module). */
export const linksPlayReview = (config: 'debug' | 'release', use: { review: boolean } | undefined) => config === 'release' && (!use || use.review);

/** The library as a package of the app (its artifacts and R8 rule; the glue is extra Kotlin: PLAY_REVIEW_KOTLIN). */
export const playReviewPackage = (): NativePackage => ({
  name: 'next-native (Play In-App Review)', version: '2.0.2', dir: DIR,
  ios: { sources: null, infoPlist: {}, entitlements: {}, frameworks: [], resources: [] },
  android: { sources: null, manifest: null, resources: null, proguard: path.join(DIR, 'proguard-rules.pro'),
    maven: PLAY_REVIEW_ARTIFACTS.map(([name, url, sha256]) => ({ name, url, sha256 })) },
});
