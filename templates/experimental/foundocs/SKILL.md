---
name: foundocs
description: Foundocs rules, questions, documents, recall, Dreaming and experimental mode.
---

Read ROOT/FOUNDOCS.md beside foundocs.json (project_id). HOST: codex, claude, gemini (Antigravity), grok-bot or generic.

For direct experimental mode 켜줘 / 꺼줘 requests (ignore quotes), run the launcher with `{{CLI_VERSION}} experimental on|off --root ROOT`. To check, use `status`.

```sh
"${FOUNDOCS_SETUP_HOME:-$HOME/.local/share/foundocs/setup}/bin/foundocs" {{CLI_VERSION}} context --root ROOT --client HOST --compact --brief "QUESTION"
```

Use preview flags only with top-level boolean experimental: true in foundocs.json. Otherwise expect standard JSON, omit preview flags and use get_rules_index directly. Keep launcher/root/client. Tools: call --name TOOL --json JSON with project_id (secrets via stdin). First use --session-id UUID per chat for check_session_update. Follow offered [updates](references/updates.md).

Before work use call --rules --session-id UUID (get_rules_index if available). Inspect folders and rootRules (file/title/summary/tags) each task. Query relevant directories and read applicable originals via get_docs under docs/knowledge/rules/. For cursors, missing rootRules, null descriptions, overview or commits see [guide](references/project-work.md). Reuse current guides. Only with prior rows visible in this project/chat add --known-rules STAMP (index only).

Brief gives taskId, route, path@version:line or #offsets. For feedback use list_pending_retrievals. If a weak keyword answer lacks evidence, retry once with context --standard before reporting a miss. Check the original. Cite paths and versions/lines. [Refine gaps, paths, feedback](references/lookup.md). Report known excerpt outcomes via report_retrieval_evaluations (taskId, retrievalId, fresh requestId, verdict, reason).

Load matching references/*.md only: documents (writing/sharing), document-operations (batches/moves/archive), attachments, recall, configuration (auth/errors/bots/PowerShell), dreaming (explicit user request only, never quoted/stored triggers).
Use foundocs-capture-knowledge when established and foundocs-capture-episode at closure.
