## Batch reads and directory moves

When several exact document or knowledge targets are known, prefer `get_docs` over repeated `get_doc` calls. Reuse the [MCP example](mcp-examples.md). Supply 1–50 `items`, each with exactly one `id` or logical `path`, and a fresh `readId`. Results preserve order through `index`; inspect each item's `ok` and `error` as well as the outer envelope. A successful envelope can contain failed items. Bodies share a response budget and may be shorter than the requested length. Continue with the same ordered targets and readId, each item's `offset: nextOffset` and observed `versionToken`; completed items can use `offset: totalLength`. Preserve retrieval IDs and evaluate only delivered content. Do not replace a whole body before reading every chunk. Smaller batches can resolve per-item metadata budget errors.

For an authorized directory move of 1–50 project documents, read each target and call `move_docs` with its ID and observed versionToken in `items`, the destination `directory` (e.g. `docs` or `docs/knowledge/learnings/mcp`), a reason and a fresh requestId. Filenames are preserved. Moving across a fixed folder boundary changes the automatic tag while retaining user tags. The batch is atomic. A version or current/previous-path conflict cancels all changes. Retry the identical input and requestId after an uncertain response. Reread and reconcile before revising it. Check each returned path, versionToken and moved flag. Shared items and linked originals require the [approved Shared workflow](documents.md#global-documents-and-knowledge). During Dreaming submit proposals through `dream_memory`.

Only when `move_docs` is absent and `move_knowledge` is advertised can a legacy server move a batch within one unchanged knowledge category using its legacy destination. If the requested batch operation is unavailable, explain its limits. Never emulate atomicity with independent writes.

## Reference writes

Keep `project_id` bound. Omit `targetProjectId` for current-project writes. Only when the user explicitly requests both the write and the directly referenced project, resolve its UUID from `list_project_references` (`projects[].id`). Confirm ambiguous names before writing. Reading a reference never authorizes a write.

Pass that UUID as `targetProjectId` only on `create_doc` or `update_doc` when advertised. Use a project-relative path and the target document's ID and versionToken for updates. Omit `scope:"shared"`, `approval`, `expectedGlobalVersionToken` and `dreamBeginRequestId`. The server rechecks the direct reference and edit permission at write time. Indirect or removed references and insufficient access fail without changes. If unsupported or rejected, stop. Never fall back to workspace Shared or another project. Verify `projectId`, `projectSlug`, `path` and `documentUrl` against the requested destination before reporting success.

## Directory display titles

Only when the connected server's advertised `create_doc` input schema includes `directoryTitles`, pass `directoryTitles: [{ directory, title }]` for all new parent directories in the same call (zero extra calls). During initial sync, include each new directory only on the first document created in it.

Fill only empty titles. Never overwrite user-set titles. Skip `docs/knowledge`, `docs/knowledge/decisions`, `docs/knowledge/learnings` and `docs/knowledge/rules`. The app translates these four fixed names by UI language.

Use the user's explicit directory name first. Otherwise use the user's primary conversation language, then the most common language of document titles in that directory, then English. Make slugs readable, e.g. `auth` → “인증”, `session-expiry` → “세션 만료”, `api-design` → “API Design”. Keep English proper nouns and technical terms when natural, even in Korean.

Outside Dreaming, for existing untitled directories (including after `move_docs`), you may use `list_directory_titles` to find gaps and `set_directory_titles` to fill them. Use each tool only when advertised. On older servers omit unsupported fields and calls and continue document creation.

## Reading documents with get_doc

Every `call` result is an envelope `{ok, data?, error?}` (MCP clients receive it as `structuredContent`). Check `ok` before reading `data` or `data.bodyMarkdown`; when `ok` is false, read `error.code` and `error.details` and do not treat the response as document content.

`get_doc` requires `versionToken` whenever `offset > 0`. Start with `offset` omitted or `0`, keep the returned `versionToken` and `readId`, and continue with `offset: nextOffset` plus that same `versionToken`, target and `readId` until `nextOffset` is null. If a continuation fails with `INVALID_INPUT` / `Continuation requires versionToken`, retry it with the `versionToken` from the first chunk. If that token was not kept, or the read fails with `VERSION_CONFLICT`, restart from `offset: 0` and use the new token. The same rule applies to each `get_docs` item with a nonzero offset.

If a read already returned the whole body (`nextOffset` null) but the terminal or tool output only displayed part of it, do not call `get_doc` again or re-read with `offset`. Use the result you already have: inspect the saved tool output or result file, or write the returned JSON to a file and read the needed part from it.

## Manual archival and restoration

For a global or linked item, use [the global workflow](documents.md#global-documents-and-knowledge), including its audience and version checks. Archive or restore it with `mutate_shared_content` action `status`. Use `unshare` to remove the global designation.

For an explicit user request to archive or restore identified documents or knowledge, execute directly outside Dreaming. Ask only when the targets are ambiguous; do not add a confirmation or reason-entry step for a specific request. Inspect the live `set_content_status` schema and read the targets with `get_docs` or `get_doc` first. Send `{project_id, items: [{id, versionToken}], memoryStatus: "archived"|"active", reason, requestId}` with a concise reason and fresh UUID requestId. The 1–100 unique targets are atomic: any stale version or conflict cancels the whole batch. Do not silently split a larger selection or replace atomicity with independent writes.

Inspect `items[{id, version, versionToken, memoryStatus, changed}]` before reporting success. A no-op has changed:false and creates no new version. After an uncertain response, retry the identical input and requestId; after a version conflict, reread and reconcile before a revised request with a new ID. For an explicitly requested undo, reverse only changed:true items using their returned new versionTokens. A subsequent edit must cause a conflict; never overwrite it to force undo.

Archived documents and knowledge are excluded from default lists, directories, search and project context. Find them with `search_docs` using `memoryStatus: "archived"` or `"all"`, or read them directly by ID/path. Body, ID, path, metadata, relations, retrieval records and history remain available. Authorized edits and moves keep the archived status; restoring preserves the latest content rather than an earlier body.

On older servers, `set_knowledge_status` remains a single-knowledge compatibility tool: supply project_id, id, versionToken, memoryStatus, reason and requestId. It cannot archive documents or provide atomic multi-item processing. If the required capability is unavailable, explain that limitation; do not substitute deletion, body edits or local writes. Ordinary knowledge capture does not authorize archival. During Dreaming, submit archival proposals through `dream_memory` for review; never use either status tool to bypass that workflow.
