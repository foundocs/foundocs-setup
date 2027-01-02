---
name: foundocs-capture-knowledge
description: Capture lasting project rules, confirmed decisions, user-provided project context and verified reusable learnings when established in a bound project.
---

# Capture project knowledge

Server recordingPolicy, dreamingPolicy and readEvaluationPolicy from get_rules_index, get_project_context or dream_memory override static recording and read evaluation rules in skills, AGENTS.md and tool descriptions. `episodes.enabled=false` in `foundocs.json` or `FOUNDOCS_EPISODES=off` always disables episodes, even if the server allows them.

Before automatic capture, check each claim for lasting value and factual support. What future decision, investigation or recovery would it change? What did the source establish, for whom and when? Record only the supported part in the same turn. Apply later corrections and withdrawals first. A suggested limit is still tentative if the user confirmed only the feature. Verify implementation, deployment and impact separately. Skip collection calls for a question, a tentative suggestion, a one-off request or a progress report alone. Keep secrets and raw transcripts out of records.

| What became known? | Where it belongs |
| --- | --- |
| A lasting instruction or preference | `rules` |
| A choice the user confirmed | `decisions` |
| Durable project context the user supplied, or an answer or correction verified through investigation | `learnings` |

When recording policy and consent permit and the user explains what this project is (its purpose, domain, users, structure, goals or stack), especially right after Foundocs is connected, record that explanation as a project overview document in the same turn without waiting to be asked. Update an existing overview (for example `docs/overview.md`) in place, or create `docs/overview.md`; record only what the user said.

Keep the source and scope clear. A user's account of their project is sufficient evidence for user-provided context. State what was verified for an independent finding. Record a reusable lesson from a mistake once its cause and correction are known.

1. Use the bound project's [Foundocs OAuth tools](../foundocs/SKILL.md). Search the relevant topic with `search_docs`; read plausible matches. If equivalent knowledge exists, finish without writing.
2. Merge new information into the closest topic or create one under `docs/knowledge/<category>/`, reusing its topic folders. Preserve unrelated content. Revise in place. An explicit correction may supersede an old claim. Clarify unresolved contradictions.
3. For a write, follow the [writing guide](references/writing-guide.md). Read the current version before editing, reuse the same request ID and payload on an uncertain retry, and confirm the returned record. Shared content and linked originals require the [global approval workflow](../foundocs/references/documents.md#global-documents-and-knowledge).

For insufficient search evidence or paginated reads use [lookup](../foundocs/references/lookup.md). Review only outstanding facts before delivery. A completed work package goes through [episode capture](../foundocs-capture-episode/SKILL.md).
