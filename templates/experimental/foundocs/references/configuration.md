# Resolve the project configuration

Keep the launcher in the selected storage. In PowerShell use `&` with `bin/foundocs.ps1` and the same version and arguments.

For `grok-bot` and `generic`, use the explicitly selected absolute project root and its `foundocs.json` directly. No host instruction file is required.

For other clients, before the first Foundocs MCP call in each task, identify the absolute pathname of the governing AGENTS.md from its instruction header, or read that AGENTS.md if the client does not provide its location. Use the configuration filename declared there; new installations use foundocs.json in that AGENTS.md directory. Honor explicitly declared legacy filenames. Resolve ONE absolute configuration pathname internally before reading it, including when working from nested directories. Omit routine configuration-file and pathname announcements unless the user asks or they explain a configuration problem.

Read that exact file and validate a JSON object with a UUID project_id. Pass that project_id explicitly to every Foundocs MCP call. Keep the same absolute configuration pathname throughout the task and re-read it after configuration changes. An API key authenticates a workspace; it does not select a default project.

If that exact file is missing, malformed, or lacks a valid project_id, stop all Foundocs calls and ask for corrected configuration. A failed read does not change the governing project root: never reinterpret the root, search for another configuration file, or try a relative-path or shell fallback. If the project is inaccessible, stop and ask; never guess another project. A client without local file access must ask the user for an explicit project_id.

Use the pinned CLI and its private authentication helper. FOUNDOCS_API_KEY is a supported scoped process-environment alternative. Never read, print, commit or copy credentials into reports, memories, prompts, AGENTS.md or the project configuration.

## Antigravity CLI

Use `--client gemini` and the installed release pin. If `agy -p` cannot obtain terminal approval, repeat the lookup interactively with `agy`. If the pinned launcher reports a missing Node or runtime, rerun the pinned update using an installed Node. A lookup needs access to the configured Foundocs endpoint. Verify the connection with `get_project_context` and compare the returned project ID with the governing binding.

## Tool response errors

`OUTPUT_VALIDATION_ERROR` means a tool response does not match its advertised output schema; `INVALID_REMOTE_RESPONSE` means the MCP result is malformed. Check the server tool contract and runtime version. These errors do not establish an authentication failure: do not rotate keys, switch projects or repeat unchanged requests as a remedy. Another read tool in the same configured project may still work. Authentication (`UNAUTHENTICATED`), authorization (`FORBIDDEN`) and project-configuration errors still follow the stop rules above. Never bypass a denial with another tool or key.

The bridge reports safe error categories and tool names without forwarding raw response bodies, credentials or provider error data. A failed write response can follow a successful mutation; any identical retry must preserve the original requestId and input.

## Personal bot profiles

Use the pinned CLI with the actual HOST. Check that `tools --name bot_profile` is available first. If absent, keep normal work unchanged and explain that the feature needs a compatible installer and server. Do not put preferences in a repository.

Send `project_id` with every `call --name bot_profile`. List first. Use action `create` with name and optional image (Claude, Codex, Gemini, Grok Bot, Duet, Dots, Muse, Pickle or Aveltar). Add useNow only on request. To use Dot in this environment send `{"action":"use","name":"Dot","project_id":"PROJECT_ID"}`. To resume personal attribution use action `clear`. Confirm defaultProfile in the result. The setting is private to the signed-in account, folder, project and client. Update or delete by exact ID only when requested.

For a one-off attribution, pass `asBot` with the name or ID on that write, including capture_episode. Never change the default for a single operation. An unknown name must be resolved before retrying.

Run `onboard --root ROOT --client HOST` in a terminal after setup. If you have no personal bots, setup creates one for the client. Choose your own name or a listed bot once. On a first interactive write without a saved choice, choose the client bot, select a personal bot or keep current attribution. Unattended runs skip prompts. Never infer consent from the client name.

Subagents can specify separate profiles via `asBot` per write or their own client-scoped defaults. Agents sharing a client and folder should use `asBot` to avoid changing each other's default.

For get_episode and search_episodes, `firstAuthorBot.name` identifies the version 1 bot, even after edits. `actor.name` names the latest authentication key. If `firstAuthorBot` is omitted, never assume the key name identifies a bot. Read `get_episode_revisions` for each revision's optional `bot`. Changing defaults leaves past records intact.
