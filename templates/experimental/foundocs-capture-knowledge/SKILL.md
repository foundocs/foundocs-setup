---
name: foundocs-capture-knowledge
description: Save rules, decisions and verified reusable learnings in a bound project.
---

Server recordingPolicy and dreamingPolicy from get_rules_index, get_project_context or dream_memory override static skill and AGENTS.md recording rules. episodes.enabled=false in foundocs.json or FOUNDOCS_EPISODES=off always disables episodes.

Capture lasting facts this turn from current evidence. Skip questions, tentative ideas, one-offs, progress alone, secrets and transcripts.

- rules: lasting instructions or preferences
- decisions: confirmed choices
- learnings: user-provided project context (their statement suffices) or verified reusable findings, including mistakes with known cause and correction

State source, scope and verification. Use [Foundocs](../foundocs/SKILL.md) search_docs narrowly. Read likely matches. Use [lookup](../foundocs/references/lookup.md) for gaps. Skip duplicates. Merge at observed version or create under docs/knowledge/<category>/, reusing topic folders. Keep unrelated text. Apply corrections and clarify conflicts.

Follow the [writing guide](references/writing-guide.md) and require [global approval](../foundocs/references/global.md) for shared items and linked originals. Retry uncertain writes with the same request ID and payload. Verify success or report the blocker. Check only omissions before delivery. Log deliveries via [episode capture](../foundocs-capture-episode/SKILL.md).
