# Foundocs Local

Foundocs Desktop includes the installer, a standalone MCP bridge and four skills for Codex and Claude Code. The agent host needs Node.js 22.19 or newer on macOS or Linux. Connecting a Local project requires no npm download, Foundocs Cloud account or external plugin. The app and its Rust server can run on their own without Node.js.

## Connect a Desktop Local project

1. In the Local project, choose **Connect an agent to this project**. Select read-only or editor access and copy the connection prompt.
2. Open the intended checkout in Codex or Claude Code on the same computer. Paste the prompt once within 10 minutes. Approve or edit the proposed agent name. The agent runs the bundled installer with `install --desktop` and verifies the exact project, server and write permission with `doctor`. The one-time pairing file is read through stdin. Keep its contents and credentials out of chat, command arguments and Git.
3. Approve `foundocs_local`, reconnect MCP and start a new conversation. Pair each checkout and client separately. Leave Desktop open while using the embedded server.

The agent suggests a name from the exposed host profile, the operating system user's full name or the Git author name, in that order. If none is available the agent asks for a name. The approved name must be 1–40 characters after trimming spaces, with no control characters.

## Ask about local documents

Desktop connector 0.2.7 updates the managed section in `CLAUDE.md` when you connect or the updated app syncs an existing connection. Claude Code checks the paired Foundocs Local project first, even when auto memory is already in context. It consults auto memory only for gaps after a successful lookup. Local evidence takes priority. A connection or permission error must be resolved before continuing. The connector never switches to Cloud.

Ask a question in the paired checkout. The instructions let the agent call `ask_docs` with the full question immediately. The bridge supplies the verified project ID. Results include source paths, versions and line numbers. If evidence is missing, the agent can reuse the same tool directly. Pass references in `expand` to read nearby lines, or try different terms with `seen` to avoid repeats. See the [lookup guide](skills/foundocs-local/references/lookup.md) for follow-up reads and the older server workflow.

The other tools still require the project ID from the installed skill. After an upgrade, reconnect MCP to load the updated tools. If the team committed an older instruction block, the installer keeps that block intact. The new skill also describes the direct question tool.

## What gets installed

| Client | MCP configuration | Skills | Desktop instructions |
| --- | --- | --- | --- |
| Codex | `.codex/config.toml` | `.agents/skills/` | `AGENTS.md` |
| Claude Code | `.mcp.json` | `.claude/skills/` | `CLAUDE.md` |

Desktop adds a short, delimited Foundocs Local section to the selected host's project instructions. It points to the local skill and MCP server, with no project ID, credentials or machine paths. You can edit the text outside this section. Uninstall removes only the unmodified local section and preserves existing instructions, including Cloud instructions.

For Desktop Codex connections with installer-managed instructions, the installer sets `policy.allow_implicit_invocation` to `false` in each skill’s `agents/openai.yaml`. This keeps skill listings out of routine document lookups. All four skills remain available by name with `$foundocs-local`, `$foundocs-local-capture-knowledge`, `$foundocs-local-capture-episode` and `$foundocs-local-initial-import`. The project instructions direct other tasks, including rules, editing and graph work, to the main `SKILL.md` by its project-relative path. The server still checks permissions on each call.

Claude Code, standalone installations and team-owned instruction blocks retain their existing skill discovery behavior. If a Codex skill already has a user-managed `agents/openai.yaml`, the installer leaves all four policies alone. Desktop updates check the managed policies together with the bridge and Markdown. A missing or edited managed policy stops the update for that checkout. Uninstall removes only the unchanged policies it owns and leaves user edits in place.

Keep the machine-specific MCP configuration and rendered skills local. The installer preserves existing Cloud and other MCP entries. The four project-specific skills are `foundocs-local`, `foundocs-local-capture-knowledge`, `foundocs-local-capture-episode` and `foundocs-local-initial-import`. The main skill links to focused guides on retrieval, document edits, discussions, attachments and maintenance. [Efficient reads](skills/foundocs-local/references/efficient.md) describes compact output, conditional rule index reads and bounded read-only Code Mode. A program can compose up to eight document reads within the paired project. The bridge keeps partial results and retrieval receipts visible.

Each checkout and client has a private directory under `~/.foundocs-local/` containing the bridge and an owner-only (0600) credential file. The connector verifies the exact server identity, origin and project. Server access stops on identity mismatch, expired pairing codes, permission loss or revoked keys. A server restart preserves the pairing. Data stays on the selected Foundocs server. The agent's model provider can receive tool outputs. Use an offline model if outputs must stay on the device.

## Updates and recovery

A packaged Desktop launch runs the bundled `node cli.mjs sync` in the background when a compatible Node.js runtime is available. It compares local file hashes, updates managed skills, references, the local instruction section and the bridge, and leaves the credential, permissions and host configuration in place. Sync uses no network, package registry or project commands. A lower connector version cannot automatically replace a newer installation. Rebuilds with the same version pick up changed files.

Desktop bindings from 0.2.0 receive project instructions on the next app launch without another pairing. When Desktop starts its embedded server, it passes `FOUNDOCS_LOCAL_SERVER_ID` for a matching sync. This also migrates previous single-skill bindings for that exact loopback server. Self-hosted connections are excluded. Open the original Local workspace once to migrate an older binding.

If the managed instruction section, skill, bridge or MCP entry was edited, the checkout moved, or a destination conflicts with an unmanaged file, sync skips the entire affected binding. Other checkouts can still update. Retired reference files remain on disk and stop being managed. To resume updates, preserve your changes elsewhere and restore the managed originals. Restart Desktop, then reconnect MCP and open a new conversation to reload the bridge and skills.

From the checkout, use `node /path/to/foundocs-local/cli.mjs doctor --client codex` to check installation integrity and project access. Substitute `claude` for Claude Code. To disconnect, run `uninstall --client codex` with the same bundled CLI and revoke the key in Desktop. Pair again after moving the checkout or replacing the server. An intentional key rotation requires a fresh pairing and the explicit `--replace` flag on the install command. Revoke the old key after verifying the replacement.

## Self-hosted connections

For an independently running server, select Self-hosted and follow the terminal instructions in Desktop. Choose the agent name and permissions there. Paste the one-time pairing JSON at the hidden prompt. Omit `--desktop` and `--name` for this flow. Remote servers require a trusted HTTPS certificate. HTTP is limited to loopback and redirects are rejected.

## Build and verify locally

From the agent-kit repository root run `npm ci` to install the **build** dependencies. Then run the following commands.

```sh
cd local
npm test
npm pack --offline
FOUNDOCS_LOCAL_BIN=/absolute/path/to/foundocs-local node --test test/hosts.e2e.mjs
```

The build bundles the parser and bridge into `dist/bridge.mjs`. The offline payload contains `cli.mjs`, `package.json`, `dist/bridge.mjs` and `skills/`. Increase the numeric three-part version in `local/package.json` when releasing a new connector. No npm publication is needed.

For isolated host tests put Codex and Claude Code on PATH or set `CODEX_BIN` and `CLAUDE_BIN`. Set `FOUNDOCS_LOCAL_BUNDLE` to the absolute packaged runtime directory to exercise that exact build. The tests use disposable homes and a local Rust server. Claude Code talks to a loopback model fixture and Codex uses direct app-server calls.
