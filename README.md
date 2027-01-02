# Foundocs

Connect a project to Foundocs and give your coding agent access to its documents and memory.

## Codex and Claude Code plugins

Choose the [Foundocs plugin](plugins/foundocs) to sign in through your host. It includes the remote MCP connection and four skills. Core workflows need no npm package. Local file helpers require Node.js 22.19 or later.

`foundocs/agent-kit` is the GitHub repository. The install command uses `plugin@marketplace`. In the [Codex catalog](.agents/plugins/marketplace.json) and [Claude Code catalog](.claude-plugin/marketplace.json), the plugin name (`plugins[].name`) and marketplace name (top-level `name`) are both `foundocs`. That gives `foundocs@foundocs`.

**Codex**

```sh
codex plugin marketplace add foundocs/agent-kit
codex plugin add foundocs@foundocs
```

**Claude Code**

To install for yourself in this project only, run these two commands from the project folder.

```sh
claude plugin marketplace add --scope local foundocs/agent-kit
claude plugin install --scope local foundocs@foundocs
```

`--scope local` saves both settings in `.claude/settings.local.json`. Run `claude plugin list` to check that `foundocs@foundocs` is enabled with local scope.

To [choose another scope](https://code.claude.com/docs/en/plugins/install#choose-an-install-scope), change the flag on both commands. Use `--scope project` to share settings with your team by committing `.claude/settings.json`. Use `--scope user` (the default) for all your projects on this machine.

Run `claude` in the project folder to start Claude Code. In an open session, run `/reload-plugins` to load the plugin. Use `/mcp` to check the Foundocs connection and sign in if prompted.

**Connect a folder**

Start a new chat in the intended project folder. Ask “Connect this folder to Foundocs.” Complete the sign-in and choose the workspaces this client can access. Pick a project or explicitly confirm creation of a private one. The plugin verifies access and saves the project ID in that folder's `foundocs.json`. No token goes in the repository. To use a different project for another folder, select it there. Without file access your selection lasts for the chat.

After checking the connection, the agent asks before adding or updating the active project instructions. You can decline and keep using the connection. To revisit this step, ask “Check the Foundocs connection in this folder.” A login or project listing alone leaves project files unchanged.

For project knowledge, decisions and history, Claude Code checks Foundocs first. It uses auto memory only for missing details after a successful lookup. A missing project binding or an access error needs to be resolved first. This instruction also ships with the npm installer. It does not disable Claude’s built-in auto memory.

These are repository marketplaces. Approval and publication in third-party public directories are separate. See [plugin setup, verification and release](plugins/README.md). If your project already has a managed CLI installation, keep using it or follow its rollback instructions before switching integrations. Avoid two competing Foundocs connections for the same folder.

## npm installer

The following installation instructions require Node.js 22.19 or later.

## Connect your agent

Copy the installation prompt from the Foundocs agent integration into the intended project. Choose the client from the running agent or app context.

| Agent | CLIENT_ID | Project skills |
| --- | --- | --- |
| Codex app or CLI | `codex` | `.agents/skills/` |
| Claude Code | `claude` | `.claude/skills/` |
| Gemini CLI or Antigravity | `gemini` | `.agents/skills/` |
| Grok Bot | `grok-bot` | `.foundocs/skills/` |
| Others (기타) with shell access | `generic` | `.foundocs/skills/` |

## Manual setup (직접 세팅)

### 1. Get a one-time code or API key

Open **에이전트 설정** in the intended Foundocs project.

- **New installation:** Copy the complete project JSON from the installation prompt. Keep `version` (1), `projectId`, `workspaceId`, `attemptId`, `code`, `exchangeUrl` and `mcpUrl` together. The installer exchanges the one-time code for a credential stored outside the project.
- **Existing installation:** To override the saved credential, create an API key and store it in a secret manager. Inject `FOUNDOCS_API_KEY` into the host or CLI environment together with the matching `FOUNDOCS_PROJECT_ID` and `FOUNDOCS_WORKSPACE_ID`. Version 0.7.13 still requires a local installation record and saved credential. An API key cannot replace `code` in the installation JSON.

Keep keys, codes and installation JSON out of command arguments, shell history, project files and commits.

### 2. Run the installer

From the project root in Bash, set `CLIENT_ID` to `codex`, `claude`, `gemini`, `grok-bot` or `generic`. If the JSON includes `client`, it must match. Run the block, then paste the JSON **on one line** at the hidden prompt and press Enter. The subshell deletes the mode 0600 file on exit, including on installation failure.

```bash
CLIENT_ID=grok-bot
(
  set -e
  set +x
  umask 077
  file=$(mktemp /tmp/foundocs.XXXXXXXX)
  trap 'rm -f -- "$file"' EXIT
  chmod 600 "$file"
  IFS= read -rs -p 'Installation JSON: ' input
  printf '\n'
  printf '%s\n' "$input" > "$file"
  unset input
  npx foundocs@latest install --root "$PWD" --client "$CLIENT_ID" < "$file"
)
```

### 3. Configure the host

For a fresh 0.7.13 installation, check the generated settings below. Keep the installer’s pinned version if it differs. Both MCP hosts run `npx --yes foundocs@0.7.13 mcp --project-id PROJECT_ID` with the UUID from `foundocs.json` (`project_id`).

- **Codex:** Check `[mcp_servers.foundocs]` in `.codex/config.toml`. Keep the generated `env_vars` names and `startup_timeout_sec = 60`. Trust the project and reconnect MCP.
- **Claude Code:** Check `mcpServers.foundocs` in `.mcp.json` with `type` set to `stdio`. Approve the project server and reconnect MCP.
- **Gemini CLI / Antigravity:** Use the CLI only. Load `.agents/skills/foundocs/SKILL.md` and use `--client gemini`.
- **Grok Bot / Others (기타):** Use the CLI only with `--client grok-bot` or `--client generic`. Read `skills.paths` directly under `.foundocs/skills/`. The installer leaves host configuration, hooks and host instruction files alone. Grok Bot does not automatically read `AGENTS.md`. Save `skills.next` in the agent’s persistent project memory or skill. Consult project documents when needed. Follow the recording policy for durable decisions, lessons, discussion closures and deliveries.

For CLI clients, run the returned `cliPath` with `cliArgs` once to verify the connection. Use the literal absolute executable and project paths as separate arguments. The examples below use a sample home and project. Substitute the paths and version from your installation. Use the matching client and bound project UUID.

```sh
"/home/alex/.local/share/foundocs/setup/bin/foundocs" 0.7.13 call --root "/work/project" --client gemini --name get_project_context --json '{"project_id":"PROJECT_ID"}'
"/home/alex/.local/share/foundocs/setup/bin/foundocs" 0.7.13 context --root "/work/project" --client gemini "How does this project handle releases?"
"/home/alex/.local/share/foundocs/setup/bin/foundocs" 0.7.13 tools --root "/work/project" --client gemini --name get_project_context
```

The same launcher accepts `episode record --root "/work/project" --client gemini`. Follow the [capture contract](skills/foundocs-capture-episode/references/capture.md). Use `--json` only for short public input. Arguments can appear in history and process lists. Send private input on stdin.

On first project installation with `--client gemini`, `antigravityPermissions` lists optional [Antigravity Permission Grants](https://antigravity.google/docs/permissions/) for the actual launcher, private setup directory and MCP host. Review each rule separately. Command grants also cover runs outside the sandbox. The directory contains credentials and executables, and write access includes read access. Host access includes subdomains. Foundocs leaves these settings unchanged. Existing policies can still prompt.

### 4. Verify the connection

Project installation already runs the doctor checks. On a new binding, `initialImport` also reports whether to offer an initial document review. Ask only after successful host verification when `offer` is true. No documents are uploaded without approval of the reviewed selection.

Look for `ok: true` and the expected `diagnostic.projectId`. In Codex or Claude Code, call `get_project_context` through the host’s Foundocs MCP server with the bound `project_id`. Only a successful host call confirms the host connection. For CLI clients, use the `call` above. Confirm the returned project ID matches `foundocs.json`.

If verification fails, check the root, endpoint access and project permissions, then retry `doctor` and the tool call. If the installer saved the credential before failing, rerun step 2 with the same JSON to reuse it. If a code is unusable or a key was lost or exposed, inspect the attempt in **에이전트 설정**, revoke only the affected key if issued, and get a fresh installation prompt. For an API key override, issue a replacement and update the secret manager.

## Switching clients and workspace setup

Use `install-global --client CLIENT_ID` with version 2 workspace input. Both install commands accept a JSON `client` instead of the flag. If both are present they must match.

To switch between `grok-bot` and `generic`, reinstall with the same root, private storage and installation input, changing only the client. The same attempt reuses the key and updates the recorded client. A new attempt exchanges a new code. Both clients share the skills and root `foundocs.json`. The installer creates `FOUNDOCS.md` if missing and replaces only an unchanged installer template. It preserves custom guides. Run `rollback` and resolve any conflicts before switching between host-managed and neutral clients.

Workspace registrations are separate per client. Read the private workspace skill at the returned `skillPath` for either neutral client. Register the target client before relinking a folder.

## Dreaming

Ask your connected agent to run Dreaming. The chat coordinates the run and announces which models it plans to use. You can name a model in the request, for example “Dream with Astra”. This selects the document reviewer for this run and leaves the chat settings alone.

| Review | Codex | Claude Code |
| --- | --- | --- |
| Extract missing discussions, when enabled | Luna low | Haiku |
| Review documents | Sol medium | Sonnet |
| Recheck difficult conflicts only | Astra high | Opus |

For automatic selection on these hosts, the [skill](skills/foundocs/references/dream-models.md) checks the installed version's publication time using public npm metadata. This request sends no project data. After 30 days, on other hosts, or when the date or preferred model is unavailable, the agent chooses an available model with similar capabilities. If selection is unavailable, the current chat reviews documents.

Conversation review requires native lightweight delegation. It covers only matching Codex and Claude histories and respects your review settings. Other hosts require explicit consent before scanning these histories. You can always skip local history and review stored documents alone. Short sessions from the same project and transcript provider can share a bounded review batch. Each finding retains its own session evidence. Document review reuses verified passages and checks missing or changed material within the server’s selected scope.

## Use an existing connection

A linked folder does not require a startup query. The installed instructions ask the agent to decide from the request and existing context first.

- For a greeting, a status recap from this chat, a routine Git pull or a question answered by the local code, skip Foundocs skills, configuration reads, calls, update checks and routine logging.
- For information alone, read a known source with `get_doc`, recall past work with `search_episodes` or run the pinned CLI with `context --root ROOT --client HOST --compact --brief -- "QUESTION"`. Reuse current evidence and stop when it answers the question. Skip rule discovery, the project overview and update checks unless explicitly requested. A question about one rule needs only that rule.
- Omit `--session-id` for these lookups so the answer never waits for an npm update check. Pass it on first other use. A fresh CLI connection still negotiates tool support. Standard search can fall back to lexical evidence on a semantic miss.
- If team rules can affect a change or review, check applicable rules before acting. Request a project overview only for broader context. Reassess if a local task grows into project work.
- Explicit requests and meaningful recording still apply. Follow server policies and local opt-outs for durable knowledge, discussions, feature documentation, pre-commit review and delivery.

The managed MCP bridge can initialize locally. A host that lists tools at startup still fetches remote schemas for a bound project. Tool discovery does not read project content or check npm. Existing installations need updated skills and runtime, then a new chat and MCP reconnect where applicable.

```sh
"/home/alex/.local/share/foundocs/setup/bin/foundocs" 0.7.13 doctor --root "/work/project"
"/home/alex/.local/share/foundocs/setup/bin/foundocs" 0.7.13 context --root "/work/project" --client codex "How does this project handle releases?"
```

Ranked search is the default in the new CLI, including projects without an `experimental` setting. Existing pinned CLIs retain their own search behavior. Updating does not change the project setting or enable vector indexing.

Use `context --brief` for short cited excerpts. On compatible servers this includes nearby conditions, table headings and linked evidence. The server may supplement weak matches with vectors when the workspace allows it and the index is ready. Older servers receive only commands they support. Read adjacent lines or a versioned range if details are missing.

For several independent questions, use `foundocs context --root "$PWD" --client codex --brief --batch -- "Question one" "Question two"`. This requires a server with ranked evidence. Pass up to ten nonempty questions of up to 512 characters each. Results are numbered in order and have separate task IDs. In expanded results, `[same passage as result 1]` refers to the identical cited text shown under question 1 of this batch. On servers supporting concise evidence, `:summary` is document metadata. Indented line numbers refer to the preceding path and version. Use a versioned partial read for missing context.

The optional top-level boolean `"experimental": true` reserves this project for future search experiments. Both settings currently use the same ranked search. Only enable it by explicit request. Ask your agent “experimental mode 켜줘” or “experimental mode 꺼줘”. For a read-only check, ask “experimental mode 상태 알려줘”. The CLI also accepts these commands from the project root.

```sh
foundocs experimental on --root "$PWD"
foundocs experimental status --root "$PWD"
foundocs experimental off --root "$PWD"
```

The command uses only the existing `foundocs.json` in that exact directory. It prints `experimental` and `changed` without sending a request to the server. Switching off stores `false`. The command leaves installed skills and workspace settings alone.

The CLI checks the setting on each invocation. After a toggle run `update --root` to refresh the installed guidance. Switching projects clears the previous preference.

When supported by the server, `context` returns short cited JSON. Add `--brief` for text. Use `context --standard` for the unmodified search and JSON on a single call, including for scripts or to check an insufficient weak keyword match. It takes precedence over brief and compact flags and never changes project settings. On older servers it keeps the original JSON. Without semantic results it uses keyword evidence. It tries lexical evidence first and uses semantic search when available for ambiguous or weak matches. Check `result.data.weak` and individual `truncated` flags before relying on an excerpt. Each item carries a scoped path, a line range or offsets, and the retrieval ID when provided. Reuse the returned task ID for feedback. Unrecognized responses and continuation pages retain the original tool format.

To check arguments for an unfamiliar tool, run `foundocs tools --root "$PWD" --client codex --name get_doc --compact`. This returns the tool name and its complete input schema. Omit `--compact` for the full definition, including its description and output schema.

`call --compact` trims metadata in search previews and the index-v2 and index-v3 views and removes redundant project fields on document reads. On complete `explore_docs` reads, local sources keep their exact `path` (including the leading slash) and `versionToken`. Identical path aliases and copies of `data.projectId` can be omitted. The output text, retrieval IDs, warnings and continuation pages remain intact. Use the default JSON for full records and scripts. Writes and the JavaScript API keep their contracts.

### Project overview and direct references

For broader context, ask for the bound project’s overview. Run this separately from search and rule discovery.

```sh
npx foundocs call --root "$PWD" --client codex --overview
```

The CLI supplies the bound `project_id` and applies compact output. It selects the first advertised `get_project_context` view in this order — `index-v3`, `index-v2`, `index`. If none is advertised, it omits `view` to request the legacy summary. With direct MCP or JavaScript calls, choose the view explicitly. Omitting it still requests a summary.

In `index-v3`, the main `data.documents` and counts keep their v2 scope. By default and with `scope: "all"`, the `data.references` section provides two lists.

- `projects` lists directly referenced projects with their IDs, names and slugs. Check `totalProjects` and `projectsTruncated`. Use `list_project_references` for the complete list if truncated.
- `documents` samples **up to five records in total** across all direct references. This sample has its own totals and truncation flags. A project can be listed without any sample documents. Search active content if the sample doesn’t answer your question.

Explicit `scope: "project"` or `scope: "shared"` returns an empty references section. Read rules separately with `call --rules`. For a reference document, keep the bound `project_id` and pass `scope: "references"` with its full `scopedPath` to `get_doc` or `get_docs`. Compact output puts the scoped path in `path`, for example `projects/style/docs/guide.md`, and retains the source `projectId` and ranking `signals`.

### Applicable rules

When rules are needed, `call --rules` reads the root rules index independently of `context`. On servers advertising `scope: "references"` for `get_rules_index`, the CLI, MCP bridge and JavaScript API request the current project and its direct references by default. To request only local rules on these servers, pass `scope: "project"` to `get_rules_index`. Older servers keep their existing behavior.

Supply your chat UUID and keep the returned `data.stamp` together with its rows in the conversation. The next call still checks the server.

```sh
npx foundocs call --root "$PWD" --client codex --rules --session-id "$CHAT_ID"
npx foundocs call --root "$PWD" --client codex --rules --session-id "$CHAT_ID" --known-rules "$STAMP"
```

Only send the stamp while the previous rows and server policies are available. `data.unchanged` means both match, including the displayed sources. It says nothing about rule bodies. If context was lost, omit the stamp to recover the rows. Pagination, missing descriptions, legacy responses, errors and unknown fields retain their original shape. No rule data is cached on disk by this command.

Compact local directories are pairs of name and description. Local rules list file, title, summary and optionally tags. Reference rows remain objects with `projectSlug`. For a folder, use `call --compact --name get_rules_index` with the same relative directory across projects and a separate stamp. Keep the bound `project_id` and pass each referenced rule’s exact `scopedPath` to `get_docs` with `scope: "references"`, even if a local rule has the same filename. For example, `projects/style/docs/knowledge/rules/review.md` identifies the rule in the referenced project. Only fill missing descriptions for local folders.

Use `--client gemini` for Gemini CLI and Antigravity. The installed skill includes the pinned launcher command for `context`, `tools`, `call`, `experimental`, `doctor`, `initial-import` and `episode record`. Use the installed `foundocs-initial-import` skill to review an import. On Windows, invoke the returned `foundocs.ps1` with PowerShell’s call operator. The launcher uses the Node executable selected at install time. If that Node is removed, run the pinned package’s `update --root` using an installed Node (for a global install, run `workspace update` with its original client and storage). Short, non-sensitive tool inputs can use `--json`; use stdin for large or sensitive JSON. `call --session-id UUID` checks for an update on first use, with any notice on stderr. Run `npx foundocs --help` for all commands.

## Archive, restore and delete episodes

Run these commands from the installed project root with your client. Each `episode` command reads the project ID from `foundocs.json`.

```sh
foundocs episode archive --root "$PWD" --client codex --id ID_A --id ID_B
foundocs episode restore --root "$PWD" --client codex --json '{"episodeIds":["ID_A"]}'
foundocs episode delete --root "$PWD" --client codex --id ID_B --yes
```

**Deletion is permanent.** Only archived episodes can be deleted. Linked documents remain intact. Without `--yes`, delete reports the target count and exits without prompting or contacting the server.

All three commands accept repeated `--id` flags and an optional JSON object via `--json` or piped stdin. The CLI combines the flags with `episodeIds`, removes duplicates and requires 1 to 100 unique IDs. It generates a UUID unless you supply `requestId`. To retry the same batch, supply the same UUID and IDs each time.

```sh
printf '%s\n' '{"episodeIds":["ID_B"],"requestId":"94cd8c53-6300-4a22-a2ab-c0df7f883ac9"}' | foundocs episode archive --root "$PWD" --client codex --id ID_A
```

The CLI prints the server's `succeeded` and `failed` arrays as JSON on stdout. It exits with 0 for full success and 1 if any item fails, including partial success.

Search excludes archived episodes by default (`exclude`). Use `only` for archived episodes or `include` for both. Set `PROJECT_ID` to the UUID from `foundocs.json`.

```sh
foundocs call --root "$PWD" --client codex --name search_episodes --json '{"project_id":"PROJECT_ID","archived":"only"}'
```

## Use from JavaScript

Install with `npm install foundocs`. In a connected project:

```js
import { doctor, openProject } from 'foundocs';

const root = process.cwd();
const status = await doctor(root);
const project = await openProject(root, { client: 'codex' });
try {
  const { tools } = await project.listTools();
  const schema = tools.find(tool => tool.name === 'get_project_context')?.inputSchema;
  const views = schema?.properties?.view;
  const view = ['index-v3', 'index-v2', 'index'].find(name =>
    views?.const === name || views?.enum?.includes(name)
  );
  const result = await project.callTool('get_project_context', view ? { view } : {});
  console.log(result.structuredContent);
} finally {
  await project.close();
}
```

`openProject` uses the folder's bound project and local credentials. Its `listTools()` and `callTool(name, args)` methods return MCP results. The package also exports `install(root, input)`, `updateInstallation(root)`, `rollback(root)` and `SetupError`.

## Personal bot profiles

After connection your agent can ask “Would you like to use 'Alex's Codex'?” in your language. Only approval creates a bot. You can enter a different name, select an existing profile or keep your own name. A missing account name leaves the suggestion blank. Saved choices are preserved. For a terminal menu run `foundocs onboard --root ROOT --client CLIENT`.

At any time ask “Use a bot profile in Foundocs” to choose from existing profiles, a suggested name or another name. No change is made until you choose. On a compatible server, say “Use Dot in this environment” or “Write this episode as Muse just once.” Ask to clear the default to use your own name again. Without a selection, your work keeps its usual attribution.

The npm bridge stores a default ID under `~/.config/foundocs/bots/` for this account, server, project, folder and client. A single `asBot` override leaves it unchanged. The project and API key remain unchanged.

## Update an existing connection

Accept the update offered by your installed Foundocs skill. For a project installation you can also run `npx foundocs update --root "$PWD"`. This refreshes the installed skills and managed runtime pin using the existing credential. Reconnect the host when prompted.

Episode capture runs through the installed skill. Ordinary turns require no episode calls. At a discussion close or delivery, the agent checks for duplicates and submits the record with one `episode record` command.

Project updates remove the previous Foundocs `UserPromptSubmit` and `Stop` handlers from Codex and Claude, preserving unrelated commands and settings. Already removed handlers need no action. Customized commands that no longer match the installer are left alone. Restart the host to clear cached hooks. On Windows, use your usual PowerShell session under the account that owns the installation.

`npx foundocs update --root ABSOLUTE_PROJECT_ROOT` also updates a globally bound folder: it detects the `workspace_id` in foundocs.json, updates the global installation and refreshes that folder's skills without creating a project installation. For a global installation run `npx foundocs workspace update --client CLIENT`, then use the refreshed workspace skill to relink each existing folder. Keep the original storage location if you configured one.

The final `@foundocs/foundocs-setup@0.7.0` release runs the same transition when invoked under the old name.

For a separate read-only search session, start `foundocs search-mcp --root ABSOLUTE_PATH --client codex`. It exposes only `search({queries})`, rechecks the project binding for each batch and processes questions serially. Add `--focused` to this command or to `context --brief --batch` to require focused search instead of falling back on older servers. Use the normal project connection for rules, read evaluations and edits.

With `search-mcp --focused`, you can send follow-ups in the same search session. Use `find docs/guide.md retention` to locate a literal in a file, `read docs/guide.md@3:10-20` for up to 80 lines of a previously observed source, and `more ID` for a long line marked with that continuation ID. Each read rechecks server access and the source version. If the source changes or the session restarts, search again for the current citation. Outside this companion mode, those strings remain ordinary search questions.
