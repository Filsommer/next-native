# A new app

Start in the parent directory of the app you want to make. Choose a new or empty folder with a lowercase npm package
name. For a project that already has a `package.json`, follow [the existing app guide](existing-app.md).

```sh
npx @next-native/core create my-app
cd my-app
npx next-native doctor
```

`create` runs the official `create-next-app` at the newest supported Next.js minor. On the default TypeScript and
Tailwind starter, it replaces the first page and adds `/hello` and a photo picker component. Tap **Next page** to see
a native screen change, or **Pick a photo** to open the phone's photo picker. The same plain Next.js code runs on the
website, where **Pick a photo** opens the file dialog. See the [quick start](../pages/quick-start.md) for the tools
each platform needs.

## Choose a package manager

Run **one** of these commands in place of the first command above. You still need Node and `npx` to run
`create-next-app`. The launcher selects the package manager for the install in your project.

| Package manager | Command |
|---|---|
| pnpm | `pnpm dlx @next-native/core create my-app` |
| Yarn with dlx | `yarn dlx -p @next-native/core next-native create my-app` |
| Bun | `bunx --package @next-native/core next-native create my-app` |

You can also select the installer explicitly. For example, `npx @next-native/core create my-app --use-yarn` works
with Yarn Classic. The native tools read files from `node_modules`, so Yarn projects get a local `.yarnrc.yml` that
selects the `node-modules` linker. Keep it with your lockfile.

## Choose a starting page

Put scaffolding options after the folder name. The App Router is selected automatically. Omit `--app`, which
next-native reserves for selecting a workspace. To put the page under `src/app`, start with minimal markup and
choose Biome, run this in the parent directory.

```sh
npx @next-native/core create my-app --src-dir --empty --biome
```

By default the command accepts create-next-app's saved preferences or defaults. To inspect the generated files
before installing dependencies, add `--no-install`. This still needs access to create-next-app. When you are ready,
change into the new folder, install with your chosen package manager and run `npx next-native init`.

## What changed in my project?

Before installing, `create` adds `@next-native/core` to the dependencies and writes `next-native.config.json`.
Check the display name and replace both example identifiers before your first device build. See
[configuration](../pages/config.md) for `ios.bundleId` and `android.applicationId`.

On the default TypeScript and Tailwind starter, `create` also writes three plain Next.js files that work on the
website too (under `src/app` with `--src-dir`):

* `app/page.tsx`: keeps Next's look, with **Next page** (`next/link` to `/hello`), **Pick a photo** and a link
  to the docs.
* `app/hello/page.tsx`: a normal Next.js page with **Go back** (`next/link` to `/`).
* `app/pick-photo.tsx`: a normal file input. It opens the phone's photo picker in the app and the file dialog on
  the website.

With `--empty`, `--js`, `--no-tailwind`, `--api` or `--example`, or when Next changes its page, `create` keeps what
`create-next-app` made. `init` never touches your pages.

After installation the project's own `init` wraps the Next config with `withNextNative`, ignores the local
`.next-native/` build directory and links the agent skill. With Tailwind it also adds the native utilities to
the global stylesheet. If installation failed after the page was written, finish the install and run `init`
in that folder. Running `create` again on a nonempty directory will stop.

Before sharing the project, check `git status` in the app directory. If create-next-app made an initial commit,
the starter files, native configuration, lockfile and setup edits can still be unstaged. Include them when you
commit your app.

## See an edit on both screens

Run `npm run dev` for the website, or use your package manager's equivalent. For native development, start
`npx next-native dev ios` or `npx next-native dev android`. The native session can start the Next.js server itself.
Open the local URL it prints. Tap **Next page** to open `/hello` and **Go back** to return, or try **Pick a photo**
in both the app and the browser. Leave the session running and change the heading in `app/page.tsx` (or
`src/app/page.tsx` with `--src-dir`). Save and check the same text on the website and the simulator or emulator.
If the page stays blank, check the [troubleshooting guide](../pages/troubleshooting.md).

## Next steps

For contributors, check each integration against its notes.

* [anchor positioning](anchor-positioning.md)
* [client only](client-only.md)
* [existing app](existing-app.md)
* [hosting](hosting.md)
* [native api migration](native-api-migration.md)
* [native look](native-look.md)
* [ota signing](ota-signing.md)
* [passkeys](passkeys.md)
* [push](push.md)
* [reorder](reorder.md)
* [secure store](secure-store.md)
* [sign in with apple](sign-in-with-apple.md)
* [sign in with google](sign-in-with-google.md)
* [store release](store-release.md)
* [universal links](universal-links.md)
* [updates](updates.md)
* [web and app](web-and-app.md)
