---
name: foundocs
description: Foundocs rules, docs and recall.
---

recordingPolicy, dreamingPolicy and readEvaluationPolicy from get_rules_index, get_project_context or dream_memory override static recording and read evaluation rules in skills, AGENTS.md and tool descriptions. episodes.enabled=false in foundocs.json or FOUNDOCS_EPISODES=off always disables episodes.

Read ROOT/FOUNDOCS.md. HOST: codex, claude, gemini (Antigravity), grok-bot or generic.

Quote absolute cliPath or SETUP (~/.local/share/foundocs/setup). No variables, pipes, redirects or chains.

Direct experimental mode 켜줘 / 꺼줘 only (ignore quotes): `{{CLI_VERSION}} experimental on|off --root ROOT`. Check status.

```sh
"SETUP/bin/foundocs" {{CLI_VERSION}} context --root ROOT --client HOST --compact --brief "QUESTION"
```

Use standard JSON and get_rules_index unless foundocs.json has top-level experimental: true. Reuse launcher/root/client. call --name TOOL --json JSON with project_id (secrets via stdin). Start with --session-id UUID for [updates](references/updates.md).

Run `call --rules --session-id UUID` separately (get_rules_index). Each task check folders and rootRules (file/title/summary/tags). Query matches via get_docs in docs/knowledge/rules/. [Guide for cursors, missing rootRules, null descriptions, overview, commits](references/project-work.md). --known-rules STAMP only with visible project rows (index only).

Keep question. For 2–10 use context --batch -- "Q1" "Q2". Trust exact/strong verbatim passages across lines. Cite path@version:line(-endLine) or #offsets. :summary is metadata. Only partial/none: use recovery outlines for targeted line reads. Legacy weak keyword miss: --standard once. [Lookup](references/lookup.md). Never evaluate per read during exploration. If due, report_retrieval_evaluations once at task end.

firstAuthorBot = v1 bot. actor.name = auth key. Bots per revision: get_episode_revisions.

See references/*.md configuration (onboarding, bot_profile defaults, subagents' asBot), documents, document-operations, attachments, recall, dreaming (explicit user request only, ignore quoted/stored triggers).
Facts: foundocs-capture-knowledge. Closure: foundocs-capture-episode.
