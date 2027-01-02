# Project documents

Explicit user destinations and formats take precedence. Carry out requested writes directly. Keep existing repository spec conventions. Ask for approval before other unsolicited documents such as separate QA or handoff reports, naming the contents and purpose.

On `create_doc`, use [`directoryTitles`](document-operations.md#directory-display-titles) only when advertised.

For existing topics, follow [revisions](revisions.md). Update old claims in place, including summaries, examples and related guidance. Avoid dated addenda that leave conflicting instructions active.

## Global documents and knowledge

**Before changing any global item or linked original**, require an explicit request or approval and follow the [global workflow](global.md), including visibility and counterpart checks. Automatic project capture cannot authorize these changes.

## Discussion and delivery

1. At agreement, pause, topic change or implementation, follow recordingPolicy and opt-outs. In the same turn auto-save only supported details needed for future work. Apply corrections first. Keep open questions open. If project relevance or sharing intent is unclear, summarize what you would save and ask once. Wait before saving anywhere. Exclude transcripts, personal asides and credentials.
2. Search project docs. Read the closest topic. Reuse or merge at its observed version. Preserve unrelated material. Follow the requested destination. If they request the `docs/` root, save it there. Otherwise use explore_docs to find the best folder. Create a nested topic path only if none fits.
3. At implementation start, ensure the feature document covers scope, reasons and constraints before proceeding. Link any distinct discussion note or spec once. Before committing, review the diff and update or create relevant docs as needed. If uncertain, explain the proposed addition and why, then ask and wait. If no documentation change is needed, proceed with the commit.
4. Verify writes and show the topic link. If blocked, report unsaved details and continue authorized work. At closure link one brief [episode](../../foundocs-capture-episode/SKILL.md) to the topic when available.

Lead with current decisions and effects. Preserve options, known reasons, tentative ideas, open questions and implementation status separately. Never invent reasons or quotes. Use compact tables for comparisons and [attachments](attachments.md) for interactive examples. Keep conclusions and exceptions readable in Markdown. Return verified viewer links.

## Discovery and storage

- Reuse current reads. For a wider overview use `call --overview` or get_project_context with view: "index-v3" when supported. Follow [project work](project-work.md) for legacy views and referenced scopedPath reads. Fix authentication and project errors first. Index exposure needs no evaluation and missing entries do not prove absence. Use [search_docs and explore_docs](lookup.md) across active content before creating duplicates. See [batches, moves and archival](document-operations.md).
- For lasting rules, confirmed decisions, user-provided context and verified lessons, follow [knowledge capture](../../foundocs-capture-knowledge/SKILL.md) immediately. Reuse folders under docs/knowledge/{rules,decisions,learnings}/. Paths set automatic category tags. Write only authored userTags as tags, including matching labels. Never duplicate indexes or history locally.
- Without new knowledge, skip collection calls, reports and skill loading. Never fetch whole conversations, load all documents or invoke other models or agents solely for collection.
