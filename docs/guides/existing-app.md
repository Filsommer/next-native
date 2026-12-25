# Installation diagnostics

For setup use [Quick start](../pages/quick-start.md). These are the checks linked by CLI messages.

## Prerequisites

### Node

Use Node `^20.19.0 || >=22.12.0` for core and push. The source workspace needs Node 22.13 or later. If the editor and terminal disagree, compare the Node executable each uses.

### Package manager

Use the project’s existing lockfile. In a workspace, run installation inside the Next app. Check root overrides if the resolved React version differs from the app’s declaration.

### Android on Linux

The CLI finds Android Studio, its Java and the SDK in their default folders. Install `zip` and `unzip`, and turn on KVM for the emulator. Without Android Studio, install JDK 17, set `ANDROID_HOME` and put `kotlinc` on the `PATH`.

### Android on Windows

The CLI finds Android Studio, its Java and the SDK in their default folders. Keep the project in a short path (under about 140 characters), like `C:\dev\my-app`, because Google’s Android tools can’t open longer ones. Without Android Studio, install JDK 17, set `ANDROID_HOME` and put `kotlinc` on the `PATH`.

## Upgrade to Next 16

Test the web upgrade separately. The Next codemod arguments for the current minor are `upgrade 16.5 --skip-adoption`. In a workspace, review overrides before reinstalling. Check for duplicate React and React types.

### A pnpm workspace (Turborepo)

For pnpm 9 and 10, check `pnpm.overrides` in the root package.json.

#### pnpm 11 and later

Move the pins to the root workspace file. Use the same version for React and React DOM.

```yaml
# pnpm-workspace.yaml at the workspace root
overrides:
  react: 19.3.1
  react-dom: 19.3.1
```

Only if the codemod created a new nested workspace, move its settings first and then remove that generated file with `rm apps/web/pnpm-workspace.yaml`. Preserve an existing file.
For `ERR_PNPM_IGNORED_BUILDS`, review the dependency before allowing its scripts with `pnpm approve-builds sharp`. If the upgrade skipped the proxy migration, review your changes before running `pnpm dlx @next/codemod@latest middleware-to-proxy . --force`.

Check both output formats with `pnpm why -r @types/react | grep -oE "@types/react[ @][0-9.]+" | sort -u`.

## Which next-native for which Next

Pin a minor with `next@~16.5.0`. Check the installed version after changing the lockfile.

| Core | Next range | Verified |
|---|---|---|
| 1.0 | `>=16.4.5 <16.6` | 16.4.6 and 16.5.0 |
| 0.1 | `>=16.4.5 <16.6` | 16.4.6 and 16.5.0 |

## Install

If the CLI can’t find a Next app, switch to the folder containing its Next config. [Start with an existing page](../pages/quick-start.md).

### Prebuilt runtimes

Compare a clean source build with [the first download](../pages/troubleshooting.md#the-first-download). Record the package version and platform when reporting a cache problem.

#### The prebuilt runtimes first release build

An unavailable download can add several minutes to the first compile. Allow time for the source build before comparing subsequent runs.

### npm or in your project

* **Nothing of ours runs at install.** Only lightningcss declares `"prepare": "patch-package"` for its own development checkout.
* Check the package file list and lifecycle scripts after dependency changes.

## Unstyled

Confirm the root layout imports the CSS. For Tailwind check the [variant imports](../pages/styling.md). Compare the production web build too.

## A release build

Check [hosting](../pages/hosting.md) for a dynamic launch page and [store signing](../pages/stores.md) before uploading.

### Server Actions across deploys

Reproduce on an older installed build after deployment. Check that the action hasn’t moved and the build environment kept [the same key](../pages/updates.md#forms-from-older-versions).

## Check the first screen

After switching Node versions, reinstall dependencies if a platform binary is missing. Run `npx next-native doctor` from the app directory. Compare `npx next-native check --json` with `npx next-native inspect --visible` during development. A single full-screen `nn-web` can mean a provider pulled the page into a web island. Move the boundary down to the component that needs browser APIs. Restart any separately managed Next dev server after changing environment variables.
