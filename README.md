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
- **Grok Bot / Others (기타):** Use the CLI only with `--client grok-bot` or `--client generic`. Read `skills.paths` directly under `.foundocs/skills/`. The installer leaves host configuration, hooks and host instruction files alone. Grok Bot does not automatically read `AGENTS.md`. Save `skills.next` in the agent’s persistent project memory or skill. Check Foundocs documents first, record decisions and reusable learnings, and record one episode when a discussion concludes or work is delivered.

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

## Use an existing connection

```sh
"/home/alex/.local/share/foundocs/setup/bin/foundocs" 0.7.13 doctor --root "/work/project"
"/home/alex/.local/share/foundocs/setup/bin/foundocs" 0.7.13 context --root "/work/project" --client codex "How does this project handle releases?"
```

Search experiments are off by default. Keep the existing keys in the governing project's `foundocs.json` and add the top-level boolean `"experimental": true`. Strings, numbers and missing values leave the project on the standard path. Committing this file enables the setting for other checkouts with a compatible CLI. It does not enable vector indexing.

With top-level `"experimental": true`, `context --brief` automatically selects short verbatim excerpts on servers supporting focused search. This lexical mode runs only when requested and makes no vector queries. Use `--standard` to bypass it. Check the cited excerpts first. If a detail is missing, read just the adjacent lines or a versioned range. Older servers keep the previous response format.

For several independent questions, use `foundocs context --root "$PWD" --client codex --brief --batch -- "Question one" "Question two"`. This requires experimental mode and a server with ranked evidence. Pass up to ten nonempty questions of up to 512 characters each. Results are numbered in order and have separate task IDs. On servers supporting concise evidence, `:summary` is document metadata. Indented line numbers refer to the preceding path and version. Use a versioned partial read for missing context.

Ask your agent “experimental mode 켜줘” or “experimental mode 꺼줘”. For a read-only check, ask “experimental mode 상태 알려줘”. The CLI also accepts these commands from the project root.

```sh
foundocs experimental on --root "$PWD"
foundocs experimental status --root "$PWD"
foundocs experimental off --root "$PWD"
```

The command uses only the existing `foundocs.json` in that exact directory. It prints `experimental` and `changed` without sending a request to the server. Switching off stores `false`. The command leaves installed skills and workspace settings alone.

The pinned CLI reads the setting on every call. Remove the property or set it to false to restore standard JSON and search even with preview flags. Run `update --root` with the same package after a change to refresh project skill text. Global workspace defaults stay standard. A project switch starts without the previous project's opt-in.

When enabled and supported by the server, `context` returns short cited JSON. Add `--brief` for text. Use `context --standard` for the unmodified search and JSON on a single call, including for scripts or to check an insufficient weak keyword match. It takes precedence over preview flags and never changes project settings. On older servers it keeps the original JSON. Without semantic results it uses keyword evidence. It tries lexical evidence first and uses semantic search when available for ambiguous or weak matches. Check `result.data.weak` and individual `truncated` flags before relying on an excerpt. Each item carries a scoped path, a line range or offsets, and the retrieval ID when provided. Reuse the returned task ID for feedback. Unrecognized responses and continuation pages retain the original tool format.

For opted-in projects, `call --compact` trims preview and index-v2 metadata and removes redundant project fields on document reads. Use the default JSON for complete records and scripts. Existing commands, writes and the JavaScript API keep their contracts.

For an opted-in project, `call --rules` reads the root rules index with the same project binding. Run it separately from `context`. Supply your chat UUID and keep the returned `data.stamp` together with its rows in the conversation. The next call still checks the server.

```sh
npx foundocs call --root "$PWD" --client codex --rules --session-id "$CHAT_ID"
npx foundocs call --root "$PWD" --client codex --rules --session-id "$CHAT_ID" --known-rules "$STAMP"
```

Only send the stamp while the previous rows are available. `data.unchanged` means the index matches. It says nothing about rule bodies. If context was lost, omit the stamp to recover the rows. Each directory is a pair of name and description. Each rule lists file, title, summary and optionally tags. For a folder, use `call --compact --name get_rules_index` with its usual JSON and a separate stamp. Pagination, missing descriptions, legacy responses, errors and unknown fields retain their original shape. No rule data is cached on disk by this command.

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
  const result = await project.callTool('get_project_context', { view: 'index' });
  console.log(result.structuredContent);
} finally {
  await project.close();
}
```

`openProject` uses the folder's bound project and local credentials. Its `listTools()` and `callTool(name, args)` methods return MCP results. The package also exports `install(root, input)`, `updateInstallation(root)`, `rollback(root)` and `SetupError`.

## Personal bot profiles

On a compatible server, ask your agent to list your bot profiles, then say “Use Dot in this environment” or “Write this episode as Muse just once.” Ask to clear the default to use your own name again. Without a selection, your work keeps its usual attribution.

The `bot_profile` tool stores a default ID under `~/.config/foundocs/bots/` for this account, server, project, folder and client. A single `asBot` override leaves it unchanged. The project and API key remain unchanged.

## Update an existing connection

Accept the update offered by your installed Foundocs skill. For a project installation you can also run `npx foundocs update --root "$PWD"`. This refreshes the installed skills and managed runtime pin using the existing credential. Reconnect the host when prompted.

Episode capture runs through the installed skill. Ordinary turns require no episode calls. At a discussion close or delivery, the agent checks for duplicates and submits the record with one `episode record` command.

Project updates remove the previous Foundocs `UserPromptSubmit` and `Stop` handlers from Codex and Claude, preserving unrelated commands and settings. Already removed handlers need no action. Customized commands that no longer match the installer are left alone. Restart the host to clear cached hooks. On Windows, use your usual PowerShell session under the account that owns the installation.

For a global installation run `npx foundocs workspace update --client CLIENT`, then use the refreshed workspace skill to relink each existing folder. Keep the original storage location if you configured one.

The final `@foundocs/foundocs-setup@0.7.0` release runs the same transition when invoked under the old name.

For a separate read-only search session, start `foundocs search-mcp --root ABSOLUTE_PATH --client codex`. It exposes only `search({queries})`, rechecks experimental mode for each batch and processes questions serially. Add `--focused` to this command or to `context --brief --batch` to require focused search instead of falling back on older servers. Use the normal project connection for rules, read evaluations and edits.
