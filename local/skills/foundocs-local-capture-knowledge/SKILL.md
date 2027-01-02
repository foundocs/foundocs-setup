---
name: foundocs-local-capture-knowledge
description: Save verified rules and decisions.
---

# Capture local knowledge

For {{CLIENT}} use only `foundocs_local` with `project_id` `{{PROJECT_ID}}`. Follow [the local binding](../foundocs-local/SKILL.md). Require canWrite. Honor the user's privacy choices, project rules and any recordingPolicy. Never transfer these records to Cloud or another project.

For automatic capture, keep only supported claims that change future work or prevent mistakes. Apply corrections and withdrawals first. Separate proposed details from confirmed choices and verify implementation, release and impact separately. Skip speculation, progress reports and one-off requests. Keep the user's language. Omit sensitive data, transcripts and installation details.

- **Rules** — A durable instruction, where it applies and known exceptions go under `docs/knowledge/rules/`.
- **Decisions** — A confirmed choice, why it was made and consequences go under `docs/knowledge/decisions/`. Distinguish adoption from implementation or release.
- **Learnings** — A verified answer or reproducible problem, cause, fix and evidence go under `docs/knowledge/learnings/`.
- **Overview** — Use the existing overview or `docs/overview.md` for a project description the user supplies. Preserve the distinction between their account and independently verified findings.

1. Search the topic with `search_docs` using view "preview" and memoryStatus "all". Inspect plausible matches with `get_doc`. Check the path to identify knowledge, even if the returned kind is "document".
2. Skip equivalent records. Update the closest existing topic without changing unrelated text. Resolve contradictions before writing. Never silently reactivate archived content.
3. Follow [document writes](../foundocs-local/references/documents.md). Reuse the project's folders, give a clear answer in the title or tldr and cite sources. Verify the stored version and share the returned documentUrl. Follow [task-end feedback](../foundocs-local/references/lookup.md) once for the task.
