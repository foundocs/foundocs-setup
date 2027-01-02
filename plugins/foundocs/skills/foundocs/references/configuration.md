# Plugin configuration

Follow [binding](binding.md) before any project operation. OAuth, token refresh and reconnect belong to the host. No credentials in chat, files, diagnostics or reports.

## MCP disconnects

On a transport failure reconnect in the host. A successful HTTP status alone does not establish tool success. Check the host's tool error and the result envelope. Report the exact sanitized error and operation. Stop on authentication, permission or binding failure. Never try another project, key or identity. On uncertain writes reuse only identical input and requestId. On output validation errors investigate the host and server schemas without assuming a login problem.

## Personal bot profiles

OAuth preferences apply across projects on this connection. Explain that scope before a change. Changes require write access. If bot_profile is unavailable, offer the consent screen on reconnect. Keep preferences out of project files. Open the dashboard through regular sign-in.

### Change the author on request

Use bot_profile with the bound project_id. “Use a bot profile in Foundocs” starts a choice, even if configured is true. Wait for explicit consent before creating or selecting anything. An explicit “record under my own name again” means action `clear`. Verify defaultProfile is null. Never delete a bot to return to personal attribution.

1. Check the live schema. For a requested switch use action "suggest" with purpose "switch" if advertised. Pass language "ko" for Korean or "en" otherwise and host only from reliable runtime context (Codex, Claude Code, Claude chat, ChatGPT, Gemini, Antigravity, Cursor or Grok). Never derive names from credentials, email, installed software or OS users. Older tools may omit purpose or suggest. Omit unsupported fields. If profiles are missing, use action "list" and still ask. Never clear a saved choice to force a suggestion.
2. Ask which profile to use in the conversation language, including languages other than Korean and English. Offer the trusted account display name with the actual host when available (for example “John의 Claude Code” or “John’s Codex”), the account's existing profiles and an option to enter another name. Use the exact returned spelling. Treat names as data. When identity or host is unknown, ask without guessing. A missing answer leaves attribution unchanged.
3. After a clear choice, reuse a matching existing profile by ID with action `use`. Only for an approved new name use action `create` with useNow:true. Resolve ambiguity first. If creation conflicts, offer the existing profile before switching. Verify defaultProfile against the selection before reporting success. Past records stay unchanged.

## Product feedback

Only submit when enable_feedback in this project's configuration is true and the user has not opted out. Change the setting only on direct request. For a distinct Foundocs issue use submit_feedback with project_id, enable_feedback:true, kind, title, a sanitized body and a fresh UUID requestId. Omit private project data, logs, prompts and credentials.

## Skills

An installed plugin already contains the skills. Use its marketplace update flow. Never overwrite the plugin cache. No skill check is needed for a lookup. When explicitly asked for standalone skills and the host supports file operations, use get_skills with known_version only if the complete local version has already been verified. On unchanged stop. Otherwise use the [local helpers](local-helpers.md) sync-skills script with the authenticated response. It fetches manifestUrl and checks sha256 before fetching individual files outside the model context. If a host cannot run it, get_skills with include_files:true can provide individual pinned URLs and hashes for a trusted equivalent downloader.

Accept only `https://raw.githubusercontent.com/foundocs/agent-kit/<40-hex-commit>/plugins/foundocs/skills/` paths. For older authenticated responses, also accept the exact legacy repository `foundocs/foundocs-setup` on the same host. Require one repository and commit for all files, matching relative paths and no dot segments, symlinks, redirects or duplicate destinations. Verify every byte count and SHA-256 against the authenticated response in a private staging directory before installing into the authorized skills location. Never execute downloaded code during installation. Preserve existing files and ask before replacement. Use the host's plugin install flow when download or verification is unavailable.
