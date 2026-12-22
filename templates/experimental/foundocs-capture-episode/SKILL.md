---
name: foundocs-capture-episode
description: Log discussion closures, deliveries, decisions, discoveries and blockers. Honor requests and opt-outs.
---

Server recordingPolicy, dreamingPolicy and readEvaluationPolicy from get_rules_index, get_project_context or dream_memory override static recording and read evaluation rules in skills, AGENTS.md and tool descriptions. episodes.enabled=false in foundocs.json or FOUNDOCS_EPISODES=off always disables episodes.

Use current context and user language. Respect privacy, sharing limits and opt-outs even on retry.

- Discussion settled, paused, changed topic or entered implementation: summarize in 1–2 sentences including open questions.
- Delivery, including handing a running local app to the user without a PR: group implementation, tests, PR and any requested release at final handoff.
- Standalone decision, verified discovery or material blocker: record supported outcome and remaining work.
- Ordinary questions, edits, tests, status and turn endings alone need no capture. A trusted Stop reminder triggers one assessment only. Acknowledge skips locally.

Search the same task/topic with stable goal and phase. Skip duplicates. Discussion close and later delivery are distinct. For work use 2–4 short blocks covering situation, choice and effect. Put artifacts and checks in evidence. Pending PR review means in progress. Completion requires verified success and no remaining work.

Follow the [record contract](references/capture.md). Consult [examples](references/story.md) for writing help, [recovery](references/recovery.md) for lost responses, checkpoints, conflicts or deferred candidates and [knowledge capture](../foundocs-capture-knowledge/SKILL.md) for reusable facts.
