## Answer project questions from documents

For a meaning-based question, use `semantic_search_docs` when the server advertises it and the workspace enables vector search. Cite sufficient returned passages with their paths and versions. Read a bounded range with `explore_docs` only when more context is needed. For a known path or exact symbol, go directly to `explore_docs`. If semantic search is disabled, unavailable, or inconclusive, use the evidence workflow below.

For keyword-based document evidence, pass the question directly to `explore_docs` as `evidence "QUESTION" /docs`. The server selects up to three non-overlapping passages and returns their paths and line ranges. Use a relevant folder when known. Read the returned passages and answer when they support the answer.

On `weak`, the calling agent chooses up to four short, distinct literal terms for the missing detail. Use `evidence --terms /docs "TERM 1" "TERM 2"` in the same scope and folder. Read auto-selected passages directly. When files compete, the result groups matches by file and line with their term numbers; use `sed` for the ranges that resolve the ambiguity. If no literal matches or the evidence remains insufficient, try a focused `rg` or say what is unknown. A bounded shortlist can omit relevant documents. On older servers that do not support the evidence command, use the existing `rg` and `sed` commands. Use the calling agent's model for any follow-up.

## Candidate search and retrieval feedback

When deciding what to open, use `search_docs` with `view: "preview"` if the live schema advertises it. It returns titles, paths, TL;DRs and optional `retrievalContext` with `direction`, `situation`, `reason` and `evidenceCount`. The same guidance may be present on index entries. Treat a line as one or more previous experiences. Compare the task's goal and what you already know with the situation and reason. A `mixed` line means previous readers reported different outcomes in the same situation. If there is no guidance, choose by the title, path and TL;DR. Open selected originals with `get_doc` or `get_docs` by the exact ID or scoped path in the same scope.

When you need original excerpts in the search response, omit `view` to use the existing excerpt search. Use that same request form on a server that lacks preview. If a cached schema yields a validation error specifically for the preview option, refresh the tool list and use excerpt search from its first page. Preserve the view, filters and scope on every continuation. Metadata-only previews and skipped candidates never receive retrieval evaluations or contribute search shortcut evidence. Only delivered bodies or excerpts you read qualify.

Generate a fresh UUID taskId for each information task and pass it on every content read. Keep simultaneous tasks distinct, including tasks sharing a key. Before a content read, supply a fresh UUID `readId` and a short `purpose` when supported. State the question or decision the content might help with, for example "Identify which service tier to inspect when retries alternate between 429 and 503." Keep the same readId and purpose for retries and continuations of that logical read.

Server readEvaluationPolicy from get_rules_index overrides static read evaluation rules in skills, AGENTS.md and tool descriptions.
Always evaluate when the user explicitly asks. Otherwise follow the server mode.

- `helpful_only` — report only reads that helped as beneficial. Leave others unrated.
- `all` — rate each delivered read you can judge as beneficial or not_beneficial.
- `off` — skip list_pending_retrievals and evaluation submissions.

Never evaluate per read during exploration. At task end, submit one batch for eligible bodies or excerpts only. Leave unknowns pending. Check the discovered input schema of `report_retrieval_evaluations`. Use the same project, key and taskId with 1–50 items.

- New server (item path/contentId and top-level compact): send taskId, one top-level batch requestId (fresh UUID) and `compact: true`. Give each document one verdict and either path or contentId. Omit reason unless needed. Keep a short reason for explained not_beneficial verdicts and corrections. Use list_pending_retrievals only to recover IDs after reconnecting.
- Legacy server (no path/contentId or compact): call list_pending_retrievals first, then report_retrieval_evaluations with retrievalId, fresh UUID requestId, verdict and reason per item. Page with after = nextAfter. Restart after new reads. Refresh IDs on ALREADY_EVALUATED.

Retry uncertain responses with the same batch requestId and payload (same per-item request IDs on legacy servers). A rejected batch writes nothing. Each path or contentId covers all pending reads of that document in this task. Use contentId for ambiguous paths. Historical rows without a taskId are ungrouped.

For intentional corrections, ungrouped reads or servers without batch tools, use `report_retrieval_evaluation` with the known retrievalId and a fresh UUID requestId. In `reason` (up to 500 characters), state which detail changed your decision or what you still needed. If the original purpose was missing or changed, add the actual situation. For example, "I already knew the failing tier and needed recovery steps the excerpt did not cover." Omit full prompts, conversation text, credentials and private identifiers.
