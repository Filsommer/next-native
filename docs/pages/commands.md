# CLI commands

Run these with `npx next-native` from the folder holding your Next.js config, like `npx next-native dev ios`. In a monorepo, add `--app` with your app’s path.

To see every option:

```sh
npx next-native --help
```

## Develop

| Command | What it does |
| --- | --- |
| `create` | Creates a new Next.js app with next-native. Options for `create-next-app` go after the folder name. |
| `init` | Adds next-native to your app. Use `--no-agents` to skip AI agent instructions. |
| `doctor` | Checks your tools and setup, and explains how to fix problems. |
| `check` | Finds code that won’t run natively. `--all` lists everything. |
| `dev` | Runs the app while you work (`dev ios`, `dev android` or both). `--device` targets a phone, `--route` sets the start page. |
| `run` | Builds and opens the app once. `--release` matches a store build. |
| `preview` | Runs a production build against a local server. |

## Release

| Command | What it does |
| --- | --- |
| `build` | Builds the release file for the [App Store or Google Play](stores.md). |
| `ota` | Creates keys, and signs or checks [over-the-air updates](updates.md). |
| `publish` | Writes update files for a Next.js build into a folder. |
| `push` | Sets up and checks [push notifications](push.md). |

## Inspect a running app

These talk to a running `dev` session, which helps in scripts and with [AI agents](agents.md).

| Command | What it does |
| --- | --- |
| `logs` | Prints the log. `--follow` streams it live. |
| `inspect` | Lists what’s on the page. `--visible` shows only the current screen. |
| `screenshot` | Saves a screenshot of the screen. |
| `tap` | Taps an element by ID, or by text with `--text`. |
| `type` | Types into a field. |
| `scroll` | Scrolls by a distance (negative scrolls up). |
| `navigate` | Opens a route. |
| `dialog` | Accepts or closes an alert. |
| `reload` | Reloads the page. |
| `mcp` | Exposes these tools to an AI agent over MCP. |

## Less common

| Command | What it does |
| --- | --- |
| `go` | Starts a session for Next Native Go, the app we’re still working on. |
| `vendor` | Keeps a copy of next-native in your project. |
| `link` | Links your app to a local checkout of next-native. |
| `bench` | Runs benchmarks from that repository. |
