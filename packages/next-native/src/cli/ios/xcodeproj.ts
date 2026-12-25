import fs from 'node:fs';
import path from 'node:path';

/**
 * A minimal Xcode 16+ project (objectVersion 77) for signed device builds — TypeScript port of
 *. The runtime and Yoga are
 * PBXFileSystemSynchronizedRootGroups (no per-file references), so adding runtime files never
 * requires regenerating it. All paths are absolute; the project can live anywhere.
 */
export interface XcodeProjectSpec {
  /** Target, product and executable name (e.g. "NextNative"). */
  name: string;
  bundleId: string;
  teamId: string | null;
  minIOS: string;
  runtimeDir: string;
  /** Yoga root: contains `yoga/` with the sources and module.modulemap. */
  yogaRoot: string;
  /**
   * The runtime, module NNRuntime (src/cli/ios/runtime.ts): a prebuilt static `.xcframework` linked as is, or (the source
   * fallback) a static framework target of its own over runtimeDir (but App/main.swift), Yoga and `linkFile`
   * (ios/Link/NNAppLink.swift), built with the same settings. The app's target compiles only its own Swift. `none`: no
   * runtime (doctor's signing probe: its extraSwift is a whole app).
   */
  runtime?: { xcframework: string } | { linkFile: string } | 'none';
  extraSwift: string[];
  /** A directory named `nn`, copied into the app as a folder reference. */
  bundleDir: string | null;
  infoPlist: string;
  /**
   * A file linked into the executable as section `__TEXT,__nn_app` (the bundle id, xcodebuild.ts): it makes the
   * executable's LC_UUID unique per app, which local network privacy keys its decisions on (TN3179).
   */
  appIdentity?: string;
  /** Runtime files that are neither compiled nor shipped (README.md…), relative to runtimeDir. */
  runtimeExclude?: string[];
  /** More resources of the app: the splash's asset catalog (compiled by Xcode) and files (splash.ts). */
  resources?: string[];
  /** The packages' entitlements file (CODE_SIGN_ENTITLEMENTS), when they have any (native-packages.ts). */
  entitlements?: string | null;
  /** Packages' .xcframeworks: linked; `embed` (dynamic ones) also copied into Frameworks/ and signed. */
  frameworks?: { path: string; embed: boolean }[];
  /** Extra linker flags and Swift import paths (a splash's Lottie, ios/scripts/build-lottie.sh). */
  ldflags?: string[];
  swiftIncludes?: string[];
  /** Release: keep the bench / trace probes (native-inputs.ts keepsDiagnostics); otherwise NN_STRIP_DIAGNOSTICS. */
  diagnostics?: boolean;
  /** Release: an app that cannot open the camera (permissions.ts usesCamera): no camera API references (NN_NO_CAMERA). */
  noCamera?: boolean;
  /** App extensions (native/ios/targets, extension-targets.ts): a target each, embedded in the app's PlugIns/. */
  extensions?: XcodeExtensionTarget[];
}

export interface XcodeExtensionTarget {
  /** target, product, executable and module name ("WidgetExtension") */
  name: string;
  bundleId: string;
  /** the target's folder: its Swift files (a synchronized group; its other files are not members) */
  dir: string;
  /** more Swift files (ios/Targets helpers) */
  extraSwift: string[];
  infoPlist: string;
  entitlements: string | null;
  minIOS: string;
}

export function writeXcodeProject(dir: string, spec: XcodeProjectSpec): string {
  const proj = path.join(dir, `${spec.name}.xcodeproj`);
  const runtimeExclude = fs.readdirSync(spec.runtimeDir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.endsWith('.swift'))
    .map((e) => path.relative(spec.runtimeDir, path.join(e.parentPath, e.name)));
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'project.pbxproj'), pbxproj({ ...spec, runtimeExclude }));
  return proj;
}

/**
 * How the app's link loads the runtime: every object of it (its views, modules and Objective-C classes are found by name,
 * not referenced), and only of it: packages' static .xcframeworks and the Lottie splash's libLottie.a load what is
 * referenced (`-all_load` loaded their unused members too, and an Objective-C class there calling a framework the app does
 * not link failed the link: halo-store-build-4 fix, ldflags-check.mjs). The path is where the runtime's product is:
 * Xcode tracks a `-force_load` path as a build input in every spelling (`-Wl,`, `-Xlinker` too), and an archive
 * (DEPLOYMENT_LOCATION YES) builds the SKIP_INSTALL runtime target into UninstalledProducts with only a symlink in
 * BUILT_PRODUCTS_DIR ("Build input file cannot be found"); a prebuilt runtime's .xcframework is processed into
 * BUILT_PRODUCTS_DIR in both.
 */
const runtimeProductDir = { NN_RUNTIME_DIR_NO: '$(BUILT_PRODUCTS_DIR)', NN_RUNTIME_DIR_YES: '$(UNINSTALLED_PRODUCTS_DIR)/$(PLATFORM_NAME)' };
const runtimeLoad = (source: boolean) => ['-force_load', `${source ? '$(NN_RUNTIME_DIR_$(DEPLOYMENT_LOCATION))' : '$(BUILT_PRODUCTS_DIR)'}/NNRuntime.framework/NNRuntime`];

export function pbxproj(s: XcodeProjectSpec): string {
  let n = 0;
  const id = () => `NN${(++n).toString(16).toUpperCase().padStart(22, '0')}`;
  // a pbxproj (old-style property list) string: \\ \" \n \t, other control characters as \UXXXX (not JSON's \u, which
  // Xcode reads as the letter u), the rest as UTF-8
  const q = (v: string) => `"${v.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\t/g, '\\t')
    .replace(/[\u0000-\u001f\u007f]/g, (c) => `\\U${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}"`;
  // a value Xcode writes unquoted (ids, versions) stays so (the same bytes); anything else quoted
  const bare = (v: string) => (/^[\w$/:.-]+$/.test(v) ? v : q(v));
  const ids = Object.fromEntries(
    ['runtime', 'runtimeExceptions', 'yoga', 'yogaExceptions', 'product', 'mainGroup', 'productsGroup', 'sources', 'frameworks', 'resources',
      'target', 'project', 'projDebug', 'projRelease', 'tgtDebug', 'tgtRelease', 'tgtList', 'projList', 'bundleRef', 'bundleFile',
      'rtTarget', 'rtProduct', 'rtProductBuild', 'rtSources', 'rtFrameworks', 'rtDebug', 'rtRelease', 'rtList', 'rtProxy', 'rtDependency',
      'linkRef', 'linkBuild']
      .map((k) => [k, id()]),
  );
  const extra = s.extraSwift.map((file) => ({ file, ref: id(), build: id() }));
  const bundle = s.bundleDir !== null;
  const resources = (s.resources ?? []).map((file) => ({ file, ref: id(), build: id() }));
  // (default: from source, ios/Link beside the runtime's folder)
  const runtime = s.runtime ?? { linkFile: path.join(path.dirname(s.runtimeDir), 'Link/NNAppLink.swift') };
  const prebuilt = runtime !== 'none' && 'xcframework' in runtime ? runtime.xcframework : null;
  const linkFile = runtime !== 'none' && 'linkFile' in runtime ? runtime.linkFile : null;
  // a prebuilt runtime is one more static framework of the app's (not embedded)
  const frameworks = [...(prebuilt ? [{ path: prebuilt, embed: false }] : []), ...(s.frameworks ?? [])].map((f) => ({ ...f, ref: id(), build: id(), embedBuild: id() }));
  const fileType = (f: string) => (f.endsWith('.xcassets') ? 'folder.assetcatalog' : f.endsWith('.bundle') ? 'wrapper.plug-in'
    : fs.existsSync(f) && fs.statSync(f).isDirectory() ? 'folder' : 'file');

  const embeds = frameworks.filter((f) => f.embed);
  const embedPhase = embeds.length ? id() : ''; // after the others: a project without frameworks keeps its ids
  // extension targets (after the others too): each its own native target, product, synchronized folder and phases
  const exts = (s.extensions ?? []).map((e) => ({
    ...e, product: id(), embedBuild: id(), group: id(), exceptions: id(), sources: id(), frameworks: id(), resources: id(), target: id(),
    proxy: id(), dependency: id(), debug: id(), release: id(), list: id(), helpers: e.extraSwift.map((file) => ({ file, ref: id(), build: id() })),
    nonSwift: (fs.readdirSync(e.dir, { recursive: true, withFileTypes: true }) as fs.Dirent[]).filter((f) => f.isFile() && !f.name.endsWith('.swift'))
      .map((f) => path.relative(e.dir, path.join(f.parentPath, f.name))).sort(),
  }));
  const extPhase = exts.length ? id() : '';
  const fileRefs = [
    `${ids.product} = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = ${q(`${s.name}.app`)}; sourceTree = BUILT_PRODUCTS_DIR; };`,
    ...(linkFile ? [
      `${ids.rtProduct} = {isa = PBXFileReference; explicitFileType = wrapper.framework; includeInIndex = 0; path = NNRuntime.framework; sourceTree = BUILT_PRODUCTS_DIR; };`,
      `${ids.linkRef} = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; name = ${q(path.basename(linkFile))}; path = ${q(linkFile)}; sourceTree = "<absolute>"; };`,
    ] : []),
    ...extra.map((e) => `${e.ref} = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; name = ${q(path.basename(e.file))}; path = ${q(e.file)}; sourceTree = "<absolute>"; };`),
    ...(bundle ? [`${ids.bundleRef} = {isa = PBXFileReference; lastKnownFileType = folder; name = nn; path = ${q(s.bundleDir!)}; sourceTree = "<absolute>"; };`] : []),
    ...resources.map((r) => `${r.ref} = {isa = PBXFileReference; lastKnownFileType = ${fileType(r.file)}; name = ${q(path.basename(r.file))}; path = ${q(r.file)}; sourceTree = "<absolute>"; };`),
    ...frameworks.map((f) => `${f.ref} = {isa = PBXFileReference; lastKnownFileType = wrapper.xcframework; name = ${q(path.basename(f.path))}; path = ${q(f.path)}; sourceTree = "<absolute>"; };`),
    ...exts.flatMap((e) => [
      `${e.product} = {isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; includeInIndex = 0; path = ${q(`${e.name}.appex`)}; sourceTree = BUILT_PRODUCTS_DIR; };`,
      ...e.helpers.map((h) => `${h.ref} = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; name = ${q(path.basename(h.file))}; path = ${q(h.file)}; sourceTree = "<absolute>"; };`),
    ]),
  ];
  const buildFiles = [
    ...extra.map((e) => `${e.build} = {isa = PBXBuildFile; fileRef = ${e.ref}; };`),
    ...(linkFile ? [`${ids.rtProductBuild} = {isa = PBXBuildFile; fileRef = ${ids.rtProduct}; };`, `${ids.linkBuild} = {isa = PBXBuildFile; fileRef = ${ids.linkRef}; };`] : []),
    ...(bundle ? [`${ids.bundleFile} = {isa = PBXBuildFile; fileRef = ${ids.bundleRef}; };`] : []),
    ...resources.map((r) => `${r.build} = {isa = PBXBuildFile; fileRef = ${r.ref}; };`),
    ...frameworks.map((f) => `${f.build} = {isa = PBXBuildFile; fileRef = ${f.ref}; };`),
    ...frameworks.filter((f) => f.embed).map((f) => `${f.embedBuild} = {isa = PBXBuildFile; fileRef = ${f.ref}; settings = {ATTRIBUTES = (CodeSignOnCopy, RemoveHeadersOnCopy, ); }; };`),
    ...exts.flatMap((e) => [
      `${e.embedBuild} = {isa = PBXBuildFile; fileRef = ${e.product}; settings = {ATTRIBUTES = (RemoveHeadersOnCopy, ); }; };`,
      ...e.helpers.map((h) => `${h.build} = {isa = PBXBuildFile; fileRef = ${h.ref}; };`),
    ]),
  ];
  // the runtime's and Yoga's sources: members of the runtime's own target (none with a prebuilt runtime)
  const syncGroups = linkFile ? [ids.runtime, ids.yoga] : [];

  // the app's icon (app-icon.ts writeIosAppIcon, in the splash's catalog): Xcode's actool makes it the app's
  const appIcon = (s.resources ?? []).some((r) => r.endsWith('.xcassets') && fs.existsSync(path.join(r, 'AppIcon.appiconset')));
  const targetSettings = `${appIcon ? '\n				ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;' : ''}
				CODE_SIGN_STYLE = Automatic;${s.entitlements ? `\n				CODE_SIGN_ENTITLEMENTS = ${q(s.entitlements)};` : ''}
				${s.teamId ? `DEVELOPMENT_TEAM = ${bare(s.teamId)};` : ''}
				CURRENT_PROJECT_VERSION = 1;
				MARKETING_VERSION = 0.1;
				GENERATE_INFOPLIST_FILE = NO;
				INFOPLIST_FILE = ${q(s.infoPlist)};
				IPHONEOS_DEPLOYMENT_TARGET = ${bare(s.minIOS)};
				PRODUCT_BUNDLE_IDENTIFIER = ${bare(s.bundleId)};
				PRODUCT_NAME = "$(TARGET_NAME)";
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
				ENABLE_DEBUG_DYLIB = NO;
				HEADER_SEARCH_PATHS = ${q(s.yogaRoot)};
				SWIFT_INCLUDE_PATHS = (${[s.yogaRoot, ...(s.swiftIncludes ?? [])].map(q).join(', ')});
${runtime === 'none' ? '' : `
				OTHER_SWIFT_FLAGS = ("-parse-as-library", "-Xfrontend", "-import-module", "-Xfrontend", NNRuntime, "$(inherited)");`}${linkFile ? Object.entries(runtimeProductDir).map(([k, v]) => `
				${k} = ${q(v)};`).join('') : ''}
				OTHER_LDFLAGS = (${['-lc++', ...(runtime === 'none' ? [] : runtimeLoad(!!linkFile)), ...(s.ldflags ?? []), ...(s.appIdentity ? ['-Xlinker', '-sectcreate', '-Xlinker', '__TEXT', '-Xlinker', '__nn_app', '-Xlinker', s.appIdentity] : [])].map(q).join(', ')});
				CLANG_CXX_LANGUAGE_STANDARD = "c++20";
				GCC_ENABLE_CPP_RTTI = NO;
				GCC_ENABLE_CPP_EXCEPTIONS = YES;
				GCC_PREPROCESSOR_DEFINITIONS = "NDEBUG=1";`;
  // the runtime's own target (source fallback): what the app's target compiled the runtime with, as a static framework
  // (the app's link loads every object of it: runtimeLoad); Release maps the package's path out of the objects (as
  // build-runtime.sh); not stripped, not prelinked (the app's dSYM keeps the runtime's debug info); no clang-module
  // breadcrumbs (DWARF references to this build's .pcm files: an app linking the prebuilt runtime has none, and dsymutil
  // warned for each; LLDB takes those types from the SDK's modules)
  const runtimeSettings = (release: boolean) => `
				MACH_O_TYPE = staticlib;
				DEFINES_MODULE = NO;
				SKIP_INSTALL = YES;
				STRIP_INSTALLED_PRODUCT = NO;
				SWIFT_INSTALL_OBJC_HEADER = NO;
				SWIFT_SERIALIZE_DEBUGGING_OPTIONS = NO;
				CODE_SIGNING_ALLOWED = NO;
				GENERATE_INFOPLIST_FILE = YES;
				CURRENT_PROJECT_VERSION = 1;
				MARKETING_VERSION = 0.1;
				IPHONEOS_DEPLOYMENT_TARGET = ${bare(s.minIOS)};
				PRODUCT_BUNDLE_IDENTIFIER = dev.nextnative.NNRuntime;
				PRODUCT_NAME = NNRuntime;
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
				ENABLE_DEBUG_DYLIB = NO;
				HEADER_SEARCH_PATHS = ${q(s.yogaRoot)};
				SWIFT_INCLUDE_PATHS = (${q(s.yogaRoot)});${release ? `
				OTHER_SWIFT_FLAGS = ("-file-prefix-map", ${q(`${path.dirname(s.runtimeDir)}=/next-native/ios`)}, "-Xfrontend", "-no-clang-module-breadcrumbs", "$(inherited)");
				OTHER_CFLAGS = (${q(`-ffile-prefix-map=${path.dirname(s.runtimeDir)}=/next-native/ios`)}, "$(inherited)");` : ''}
				CLANG_CXX_LANGUAGE_STANDARD = "c++20";
				GCC_ENABLE_CPP_RTTI = NO;
				GCC_ENABLE_CPP_EXCEPTIONS = YES;
				GCC_PREPROCESSOR_DEFINITIONS = "NDEBUG=1";`;
  const projectSettings = `
				ALWAYS_SEARCH_USER_PATHS = NO;
				CLANG_ENABLE_MODULES = YES;
				CLANG_ENABLE_OBJC_ARC = YES;
				SDKROOT = iphoneos;
				IPHONEOS_DEPLOYMENT_TARGET = ${bare(s.minIOS)};
				ENABLE_USER_SCRIPT_SANDBOXING = YES;`;
  const debug = `${projectSettings}
				ONLY_ACTIVE_ARCH = YES;
				SWIFT_OPTIMIZATION_LEVEL = "-Onone";
				SWIFT_ACTIVE_COMPILATION_CONDITIONS = "DEBUG $(inherited)";
				DEBUG_INFORMATION_FORMAT = dwarf;
				GCC_OPTIMIZATION_LEVEL = 0;`;
  // Release: no exports trie (LD_EXPORT_SYMBOLS = NO, ld's -no_exported_symbols): nothing loads the app's symbols by name,
  // −72 KB of the Shop's executable
  const release = `${projectSettings}
				SWIFT_COMPILATION_MODE = wholemodule;
				DEBUG_INFORMATION_FORMAT = "dwarf-with-dsym";
				DEAD_CODE_STRIPPING = YES;
				DEPLOYMENT_POSTPROCESSING = YES;
				STRIP_INSTALLED_PRODUCT = YES;
				STRIP_STYLE = "non-global";
				LD_EXPORT_SYMBOLS = NO;
				VALIDATE_PRODUCT = YES;${s.diagnostics && !s.noCamera && process.env.NN_TEST_HOOKS !== '1' ? '' : `
				SWIFT_ACTIVE_COMPILATION_CONDITIONS = "${s.diagnostics ? '' : 'NN_STRIP_DIAGNOSTICS '}${process.env.NN_TEST_HOOKS === '1' ? 'NN_TEST_HOOKS ' : ''}${s.noCamera ? 'NN_NO_CAMERA ' : ''}$(inherited)";`}`;
  const config = (key: string, name: string, settings: string) =>
    `${ids[key]} = {isa = XCBuildConfiguration; buildSettings = {${settings}
			}; name = ${name}; };`;
  const extSettings = (e: (typeof exts)[number]) => `
				CODE_SIGN_STYLE = Automatic;${e.entitlements ? `\n				CODE_SIGN_ENTITLEMENTS = ${q(e.entitlements)};` : ''}
				${s.teamId ? `DEVELOPMENT_TEAM = ${bare(s.teamId)};` : ''}
				CURRENT_PROJECT_VERSION = 1;
				MARKETING_VERSION = 0.1;
				GENERATE_INFOPLIST_FILE = NO;
				INFOPLIST_FILE = ${q(e.infoPlist)};
				IPHONEOS_DEPLOYMENT_TARGET = ${bare(e.minIOS)};
				PRODUCT_BUNDLE_IDENTIFIER = ${bare(e.bundleId)};
				PRODUCT_NAME = "$(TARGET_NAME)";
				SWIFT_VERSION = 5.0;
				TARGETED_DEVICE_FAMILY = "1,2";
				SKIP_INSTALL = YES;
				ENABLE_DEBUG_DYLIB = NO;
				LD_RUNPATH_SEARCH_PATHS = ("@executable_path/Frameworks", "@executable_path/../../Frameworks", );`;
  const extObjects = exts.map((e) => `
		${e.exceptions} = {
			isa = PBXFileSystemSynchronizedBuildFileExceptionSet;
			membershipExceptions = (${e.nonSwift.map((f) => `${q(f)}, `).join('')});
			target = ${e.target};
		};
		${e.group} = {isa = PBXFileSystemSynchronizedRootGroup; exceptions = (${e.exceptions}, ); name = ${q(path.basename(e.dir))}; path = ${q(e.dir)}; sourceTree = "<absolute>"; };
		${e.sources} = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (${e.helpers.map((h) => `${h.build}, `).join('')}); runOnlyForDeploymentPostprocessing = 0; };
		${e.frameworks} = {isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = ( ); runOnlyForDeploymentPostprocessing = 0; };
		${e.resources} = {isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = ( ); runOnlyForDeploymentPostprocessing = 0; };
		${e.target} = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${e.list};
			buildPhases = (${e.sources}, ${e.frameworks}, ${e.resources}, );
			buildRules = ( );
			dependencies = ( );
			fileSystemSynchronizedGroups = (${e.group}, );
			name = ${q(e.name)};
			productName = ${q(e.name)};
			productReference = ${e.product};
			productType = "com.apple.product-type.app-extension";
		};
		${e.proxy} = {isa = PBXContainerItemProxy; containerPortal = ${ids.project}; proxyType = 1; remoteGlobalIDString = ${e.target}; remoteInfo = ${q(e.name)}; };
		${e.dependency} = {isa = PBXTargetDependency; target = ${e.target}; targetProxy = ${e.proxy}; };
		${e.debug} = {isa = XCBuildConfiguration; buildSettings = {${extSettings(e)}
			}; name = Debug; };
		${e.release} = {isa = XCBuildConfiguration; buildSettings = {${extSettings(e)}
			}; name = Release; };
		${e.list} = {isa = XCConfigurationList; buildConfigurations = (${e.debug}, ${e.release}, ); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };`).join('');

  return `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 77;
	objects = {
		${buildFiles.join('\n\t\t')}
		${fileRefs.join('\n\t\t')}
		${linkFile ? `${ids.yogaExceptions} = {
			isa = PBXFileSystemSynchronizedBuildFileExceptionSet;
			membershipExceptions = (module.modulemap, CMakeLists.txt, );
			additionalCompilerFlagsByRelativePath = {
				nngrid/nn_grid.cpp = "-Os";
				nngrid/nn_grid_cache.cpp = "-Os";
				nngrid/nn_grid_once.cpp = "-Os";
			};
			target = ${ids.rtTarget};
		};
		${ids.runtimeExceptions} = {
			isa = PBXFileSystemSynchronizedBuildFileExceptionSet;
			membershipExceptions = (${['App/main.swift', ...(s.runtimeExclude ?? [])].map((f) => `${q(f)}, `).join('')});
			target = ${ids.rtTarget};
		};
		${ids.runtime} /* Runtime */ = {isa = PBXFileSystemSynchronizedRootGroup; exceptions = (${ids.runtimeExceptions}, ); name = Runtime; path = ${q(s.runtimeDir)}; sourceTree = "<absolute>"; };
		${ids.yoga} /* yoga */ = {isa = PBXFileSystemSynchronizedRootGroup; exceptions = (${ids.yogaExceptions}, ); name = yoga; path = ${q(path.join(s.yogaRoot, 'yoga'))}; sourceTree = "<absolute>"; };
		${ids.rtSources} = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (${ids.linkBuild}, ); runOnlyForDeploymentPostprocessing = 0; };
		${ids.rtFrameworks} = {isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = ( ); runOnlyForDeploymentPostprocessing = 0; };
		${ids.rtTarget} = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${ids.rtList};
			buildPhases = (${ids.rtSources}, ${ids.rtFrameworks}, );
			buildRules = ( );
			dependencies = ( );
			fileSystemSynchronizedGroups = (${ids.runtime}, ${ids.yoga}, );
			name = NNRuntime;
			productName = NNRuntime;
			productReference = ${ids.rtProduct};
			productType = "com.apple.product-type.framework";
		};
		${ids.rtProxy} = {isa = PBXContainerItemProxy; containerPortal = ${ids.project}; proxyType = 1; remoteGlobalIDString = ${ids.rtTarget}; remoteInfo = NNRuntime; };
		${ids.rtDependency} = {isa = PBXTargetDependency; target = ${ids.rtTarget}; targetProxy = ${ids.rtProxy}; };
		${ids.rtDebug} = {isa = XCBuildConfiguration; buildSettings = {${runtimeSettings(false)}
			}; name = Debug; };
		${ids.rtRelease} = {isa = XCBuildConfiguration; buildSettings = {${runtimeSettings(true)}
			}; name = Release; };
		${ids.rtList} = {isa = XCConfigurationList; buildConfigurations = (${ids.rtDebug}, ${ids.rtRelease}, ); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };` : ''}
		${ids.frameworks} = {isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = (${linkFile ? `${ids.rtProductBuild}, ` : ''}${frameworks.map((f) => `${f.build}, `).join('')}); runOnlyForDeploymentPostprocessing = 0; };${embeds.length ? `
		${embedPhase} = {isa = PBXCopyFilesBuildPhase; buildActionMask = 2147483647; dstPath = ""; dstSubfolderSpec = 10; files = (${embeds.map((f) => `${f.embedBuild}, `).join('')}); name = "Embed Frameworks"; runOnlyForDeploymentPostprocessing = 0; };` : ''}
${exts.length ? `		${extPhase} = {isa = PBXCopyFilesBuildPhase; buildActionMask = 2147483647; dstPath = ""; dstSubfolderSpec = 13; files = (${exts.map((e) => `${e.embedBuild}, `).join('')}); name = "Embed Foundation Extensions"; runOnlyForDeploymentPostprocessing = 0; };${extObjects}
` : ''}		${ids.sources} = {isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = (${extra.map((e) => `${e.build}, `).join('')}); runOnlyForDeploymentPostprocessing = 0; };
		${ids.resources} = {isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = (${bundle ? `${ids.bundleFile}, ` : ''}${resources.map((r) => `${r.build}, `).join('')}); runOnlyForDeploymentPostprocessing = 0; };
		${ids.mainGroup} = {isa = PBXGroup; children = (${[...syncGroups, ...(linkFile ? [ids.linkRef] : []), ...extra.map((e) => e.ref), ...(bundle ? [ids.bundleRef] : []), ...resources.map((r) => r.ref), ...frameworks.map((f) => f.ref), ...exts.flatMap((e) => [e.group, ...e.helpers.map((h) => h.ref)]), ids.productsGroup].join(', ')}, ); sourceTree = "<group>"; };
		${ids.productsGroup} /* Products */ = {isa = PBXGroup; children = (${[ids.product, ...(linkFile ? [ids.rtProduct] : []), ...exts.map((e) => e.product)].join(', ')}, ); name = Products; sourceTree = "<group>"; };
		${ids.target} = {
			isa = PBXNativeTarget;
			buildConfigurationList = ${ids.tgtList};
			buildPhases = (${ids.sources}, ${ids.frameworks}, ${ids.resources}, ${embeds.length ? `${embedPhase}, ` : ''}${exts.length ? `${extPhase}, ` : ''});
			buildRules = ( );
			dependencies = (${linkFile || exts.length ? [...(linkFile ? [ids.rtDependency] : []), ...exts.map((e) => e.dependency)].map((d) => `${d}, `).join('') : ' '});
			name = ${q(s.name)};
			productName = ${q(s.name)};
			productReference = ${ids.product};
			productType = "com.apple.product-type.application";
		};
		${ids.project} = {
			isa = PBXProject;
			attributes = { BuildIndependentTargetsInParallel = 1; LastSwiftUpdateCheck = 2640; LastUpgradeCheck = 2640; };
			buildConfigurationList = ${ids.projList};
			developmentRegion = en;
			hasScannedForEncodings = 0;
			knownRegions = (en, Base, );
			mainGroup = ${ids.mainGroup};
			minimizedProjectReferenceProxies = 1;
			preferredProjectObjectVersion = 77;
			productRefGroup = ${ids.productsGroup};
			projectDirPath = "";
			projectRoot = "";
			targets = (${[ids.target, ...(linkFile ? [ids.rtTarget] : []), ...exts.map((e) => e.target)].join(', ')}, );
		};
		${config('projDebug', 'Debug', debug)}
		${config('projRelease', 'Release', release)}
		${config('tgtDebug', 'Debug', targetSettings)}
		${config('tgtRelease', 'Release', targetSettings)}
		${ids.tgtList} = {isa = XCConfigurationList; buildConfigurations = (${ids.tgtDebug}, ${ids.tgtRelease}, ); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
		${ids.projList} = {isa = XCConfigurationList; buildConfigurations = (${ids.projDebug}, ${ids.projRelease}, ); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; };
	};
	rootObject = ${ids.project};
}
`;
}
