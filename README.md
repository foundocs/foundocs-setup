# Foundocs

Connect a project to Foundocs and give your coding agent access to its documents and memory. Supports Codex, Claude Code, Gemini CLI and Antigravity. Requires Node.js 22.19 or later.

## Connect your agent

Open the agent integration in Foundocs, choose your host and copy its installation prompt into the intended project. The prompt installs the skills and exchanges a one-time code for a private local credential. For an existing connection:

```sh
npx foundocs doctor --root "$PWD"
npx foundocs context --client codex --root "$PWD" "How does this project handle releases?"
```

Use `--client gemini` for Gemini CLI and Antigravity. The installed skill includes the pinned launcher command for `context`, `tools` and `call`. The launcher uses the Node executable selected at install time. If that Node is removed, run the pinned package’s `update --root` using an installed Node (for a global install, run `workspace update` with its original client and storage). Short, non-sensitive tool inputs can use `--json`; use stdin for large or sensitive JSON. `call --session-id UUID` checks for an update on first use, with any notice on stderr. Run `npx foundocs --help` for all commands.

## Use from JavaScript

Install with `npm install foundocs`. In a connected project:

```js
import { doctor, openProject } from 'foundocs';

const root = process.cwd();
const status = await doctor(root);
const project = await openProject(root, { client: 'codex' });
try {
  const result = await project.callTool('get_project_context', { view: 'index' });
  console.log(result.structuredContent);
} finally {
  await project.close();
}
```

`openProject` uses the folder's bound project and local credentials. Its `listTools()` and `callTool(name, args)` methods return MCP results. The package also exports `install(root, input)`, `updateInstallation(root)`, `rollback(root)` and `SetupError`.

## Update an existing connection

Accept the update offered by your installed Foundocs skill. For a project installation you can also run `npx foundocs update --root "$PWD"`. This refreshes the installed skills and managed runtime pin using the existing credential. Reconnect the host when prompted.

For a global installation run `npx foundocs workspace update --client CLIENT`, then use the refreshed workspace skill to relink each existing folder. Keep the original storage location if you configured one.

The final `@foundocs/foundocs-setup@0.7.0` release runs the same transition when invoked under the old name.
