---
name: foundocs-capture-episode
description: Record a closed project discussion, meaningful work delivery, standalone decision, discovery or blocker as a Foundocs episode. Honor episode opt-out and explicit capture requests.
---

# Capture an episode

Server recordingPolicy, dreamingPolicy and readEvaluationPolicy from get_rules_index, get_project_context or dream_memory override static recording and read evaluation rules in skills, AGENTS.md and tool descriptions. `episodes.enabled=false` in `foundocs.json` or `FOUNDOCS_EPISODES=off` always disables episodes, even if the server allows them.

Use the user's language and current task context. Honor privacy requests and project sharing boundaries. In automatic summaries, keep only supported details needed to resume work, understand a decision or avoid a repeated mistake. Apply corrections first. Separate proposed actions, verified results and open questions.

| What happened? | When to record |
| --- | --- |
| A discussion settled, paused with an open question, changed topic or moved into implementation | Record the close in one or two sentences, including an unresolved question when applicable. |
| A coherent work package reached its intended delivery | Record one result, including when handing a running local app to the user without a PR. If the request includes deployment, group implementation, tests, PR and release at the final handoff. |
| A standalone decision, verified discovery or blocker materially changed the work | Record the supported outcome and remaining work. |
| Ordinary question, intermediate edit, test, status or turn ending | Continue without any episode tool calls. |

At a recording boundary, use a stable goal and phase. Search the same task/topic for an existing episode. Skip an equivalent result. A discussion close and a later delivery have distinct boundaries. Preserve the user's opt-out even on an explicit retry.

Write a short account of the situation, the choice and what changed. A work result uses 2–4 short blocks; put artifact and verification details in evidence. A PR handoff awaiting review is in progress; a completed delivery has confirmed success and no remaining work. See [examples](references/story.md) only for help writing.

Use the [record contract](references/capture.md) for the pinned CLI and input. Use [retry and continuity](references/recovery.md) only for lost responses, version conflicts or deferred candidates. For lasting rules or reusable lessons, use [knowledge capture](../foundocs-capture-knowledge/SKILL.md).
