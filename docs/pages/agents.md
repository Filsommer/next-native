# AI agents

Coding agents like Claude Code, Codex and Cursor can set up next-native for you and inspect the running app while they work.

## Set up with an agent

Open your agent in your project’s folder and paste this:

```text
Set up next-native in this project, or create a new app if there isn’t one yet.
Follow the steps in https://next-native.vercel.app/docs/agents.md
```

The linked guide walks the agent through checking your tools, installing `@next-native/core`, starting the app and checking the first screen. On Windows and Linux it sets up Android (iPhone builds need a Mac). The agent asks before upgrading a package, installing software on your computer or using your phone.

## What your project gets

`create` and `init` prepare two things for agents:

- **AGENTS.md** is a short file most agents read first. next-native adds a few lines noting that the project is also a native app and where to read more.
- **A skill** teaches the agent how next-native works when needed. Because it ships inside the package, it always matches your installed version.

Commit both so everyone on your team gets the same setup.

## Give an agent the docs

Every page is also available as plain text:

- [llms.txt](https://next-native.vercel.app/llms.txt) lists every page with a short description.
- [llms-full.txt](https://next-native.vercel.app/llms-full.txt) combines all pages in one file.

For a single page, use the Markdown link at the bottom of it.

## Let the agent see your app

With MCP (a standard way for agents to call local tools), the agent can inspect the screen, tap, type and read logs. Add an MCP server in your agent’s settings that runs this in your app’s folder:

```sh
npx next-native mcp
```

Then start [`dev`](quick-start.md) and ask the agent to check its work in the app. If it can’t find the app, check that both run in the same folder.

The agent can do anything in the app that you can, so use test data. Agents without MCP can use the [same tools in the terminal](commands.md#inspect-a-running-app).
