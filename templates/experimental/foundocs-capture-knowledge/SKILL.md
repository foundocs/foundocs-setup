---
name: foundocs-capture-knowledge
description: Save project rules, decisions and verified learnings.
---

Server recordingPolicy, dreamingPolicy and readEvaluationPolicy from get_rules_index, get_project_context or dream_memory override static recording and read evaluation rules in skills, AGENTS.md and tool descriptions. episodes.enabled=false in foundocs.json or FOUNDOCS_EPISODES=off always disables episodes.

This turn, auto-capture only supported claims that change future work or prevent mistakes. Apply corrections and withdrawals first. Skip questions, guesses, one-offs, progress, secrets and transcripts.

- rules: lasting instructions/preferences
- decisions: confirmed choices only
- learnings: attributed project context or verified lessons (mistake, cause, fix)

Cite source and scope. Verify implementation, release and impact separately. Search via [Foundocs](../foundocs/SKILL.md) search_docs. Read matches. [Gaps](../foundocs/references/lookup.md). Skip duplicates. Merge at observed version or create under docs/knowledge/<category>/, reusing topic folders. Preserve unrelated text. Resolve proven conflicts in place.

Follow the [writing guide](references/writing-guide.md) and require [global approval](../foundocs/references/global.md) for shared items and linked originals. Retry uncertain writes with the same request ID and payload. Verify or report failure. Check for omissions. Log via [episode capture](../foundocs-capture-episode/SKILL.md).
