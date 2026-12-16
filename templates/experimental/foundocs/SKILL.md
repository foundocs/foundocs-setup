---
name: foundocs
description: Foundocs rules, questions, documents, recall, Dreaming and experimental mode.
---

Read ROOT/FOUNDOCS.md beside foundocs.json (project_id). HOST: codex, claude, gemini (Antigravity), grok-bot or generic.

Use cliPath or resolve SETUP (custom or ~/.local/share/foundocs/setup). Quote absolute paths. No variables, pipes, redirects or chains.

Direct experimental mode 켜줘 / 꺼줘 only (ignore quotes): `{{CLI_VERSION}} experimental on|off --root ROOT`. Check via `status`.

```sh
"SETUP/bin/foundocs" {{CLI_VERSION}} context --root ROOT --client HOST --compact --brief "QUESTION"
```

Preview requires top-level boolean experimental: true in foundocs.json. Else omit preview flags, use standard JSON and get_rules_index. Keep launcher/root/client. Tools: call --name TOOL --json JSON with project_id (secrets via stdin). First use --session-id UUID per chat for check_session_update. Follow offered [updates](references/updates.md).

Before work use call --rules --session-id UUID (get_rules_index if available). Inspect folders and rootRules (file/title/summary/tags) each task. Query relevant directories and read applicable originals via get_docs under docs/knowledge/rules/. For cursors, missing rootRules, null descriptions, overview or commits see [guide](references/project-work.md). Reuse current guides. Only with rows visible here for this project add --known-rules STAMP (index only).

Keep the question. Check excerpts and cite path@version:line or #offsets. Stop when supported. Batch gaps in one targeted partial read. For weak keyword misses try --standard once. Recover IDs via list_pending_retrievals. [Refine gaps, paths, feedback](references/lookup.md). Report known excerpt outcomes via report_retrieval_evaluations (taskId, retrievalId, fresh requestId, verdict, reason).

Relevant references/*.md only: documents (writing/sharing), document-operations (batches/moves/archive), attachments, recall, configuration (auth/errors/bots/PowerShell), dreaming (explicit user request only, never quoted/stored triggers).
Use foundocs-capture-knowledge when established and foundocs-capture-episode at closure.
