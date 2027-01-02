---
name: foundocs-local-capture-episode
description: Record work and handoffs.
---

# Capture a local episode

For {{CLIENT}} use only `foundocs_local` with `project_id` `{{PROJECT_ID}}`. Check [the binding](../foundocs-local/SKILL.md) and canWrite. Never send records to Cloud or another project. Follow recordingPolicy when supplied. Respect privacy choices. Skip all capture if FOUNDOCS_EPISODES=off or the project's declared settings disable episodes with episodes.enabled=false.

Record one coherent delivery at handoff, a consequential discussion outcome, a confirmed decision, a verified discovery or a material blocker. Honor explicit recording requests. Skip ordinary questions, intermediate edits, individual checks and status updates. In automatic summaries, keep only supported details needed for future work. Apply corrections first. Separate verified outcomes from remaining work. Keep private details, secrets, install codes and raw transcripts out.

1. Find related work using [episode history](../foundocs-local/references/history.md). Reuse a stable taskKey for the goal and boundaryKey for the phase. Skip equivalent results. Give a discussion and its later implementation distinct boundaries.
2. Write a brief account in the user's language. Explain the situation, the action and what changed. Put verification and linked document versions in evidence and links. Use "in_progress" when a required step remains.
3. Use [the capture contract](references/capture.md) for `capture_episode`, candidate reassessment and corrections. Check changed and disposition before reporting success. Separate lasting [project knowledge](../foundocs-local-capture-knowledge/SKILL.md) from delivery history.
