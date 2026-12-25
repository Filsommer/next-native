# Contributing to next-native

Thanks for helping. Bug reports with a small reproduction are the most valuable contribution; pull requests are welcome.

## Before you start

* Questions and ideas go to GitHub Discussions; bugs and concrete feature requests to
  Issues (the templates ask for what we need).
* For a change bigger than a fix, open an issue first so we can agree on the shape before you write it.
* Check [docs/LIMITS.md](docs/LIMITS.md): some gaps are known and have a documented workaround.

## Setting up

```sh
git clone <this repository> && cd next-native
npm install                 # Node ≥ 22.13 (engine-strict)
npm test                    # compiler, CLI and push tests (Node's test runner)
npm run typecheck           # tsc over the framework
```

Running the native runtimes needs a Mac with Xcode 26 or 27 (iOS) and/or the Android SDK, a JDK 17 and kotlinc
(Android): `npx next-native doctor` checks them. Try a change in a real app with the examples:

```sh
cd examples/shop && npx next-native dev ios      # or: dev android
```

## Layout and rules of thumb

* `packages/next-native/src/compiler/` turns Next's build output (Flight payloads, CSS, client modules) into what the
  apps load; `src/cli/` is the `next-native` command; `src/runtime/` is the JavaScript that runs inside the apps.
* `packages/next-native/ios/Runtime/` (Swift, UIKit) and `packages/next-native/android/runtime/` (Kotlin, framework
  Views, no AndroidX) are **twins**: a behaviour change lands in both, with a test on each side
  (`ios/Tests/run.sh`, `android/tests/run.sh`).
* Native output follows Chrome's: when in doubt, compare with what Chrome draws for the same page.
* Every change comes with a test. Keep changes small and focused; no large code for a small gain.
* Docs that ship with the package (`docs/LIMITS.md`, `docs/COMPAT.md`, the guides, the skill) are updated in the same
  pull request as the behaviour they describe. `docs/COMPAT.md` is generated from `src/compiler/compat.ts` (maintainers regenerate it): edit both.

**Juno**, **Vela** and **Racketshop** are aliases for private apps used to test Next Native.
Code comments that cite `SPEC §12` or names such as `wpt-paint-8` point to our internal notes. If a comment makes no sense without them, open an issue.

## Pull requests

* Fill in the pull request template; link the issue.
* `npm test` and `npm run typecheck` pass; native changes also pass the iOS and Android suites you could run (say which).
* By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
