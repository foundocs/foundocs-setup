# Foundocs

Connect a project to Foundocs and give your coding agent access to its documents and memory. Requires Node.js 22.19 or later.

## Connect your agent

Copy the installation prompt from the Foundocs agent integration into the intended project. Choose the client from the running agent or app context.

| Agent | CLIENT_ID | Project skills |
| --- | --- | --- |
| Codex app or CLI | `codex` | `.agents/skills/` |
| Claude Code | `claude` | `.claude/skills/` |
| Gemini CLI or Antigravity | `gemini` | `.agents/skills/` |
| Grok Bot | `grok-bot` | `.foundocs/skills/` |
| Others (기타) with shell access | `generic` | `.foundocs/skills/` |

The installer reads the prompt's JSON from private stdin and exchanges the one-time code for a credential outside the project. For example, with a temporary file restricted to its owner (mode 0600), run the following and delete the file immediately afterward.

```sh
npx foundocs install --root "$PWD" --client grok-bot < private-input.json
```

Use `install-global --client CLIENT_ID` with version 2 workspace input. Both commands still accept a JSON `client` instead of the flag. If both are present they must match. Never put the code or credential on the command line.

Grok Bot and generic installs leave host configuration, hooks and host instruction files alone. Read the skill files in `skills.paths` directly. Run `cliPath` with the returned `cliArgs` to verify the bound project. Project `doctor` checks the skills and runs the pinned CLI to list tools and verify the project ID from `get_project_context`.

Grok Bot does not automatically read `AGENTS.md`. Save the guidance in `skills.next` in your own project memory or skill. For generic agents, save it wherever the environment persists instructions. For all future project work, check Foundocs documents first, record decisions and reusable learnings, and record one episode when a discussion concludes or work is delivered.

To switch between `grok-bot` and `generic`, reinstall with the same root, private storage and installation input, changing only the client. The same attempt reuses the key and updates the recorded client. A new attempt exchanges a new code. Both clients share the skills and root `foundocs.json`. The installer creates `FOUNDOCS.md` if missing and replaces only an unchanged installer template. It preserves custom guides. Run `rollback` and resolve any conflicts before switching between host-managed and neutral clients.

Workspace registrations are separate per client. Read the private workspace skill at the returned `skillPath` for either neutral client. Register the target client before relinking a folder.

For an existing connection:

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
