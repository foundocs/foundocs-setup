# Resolve missing evidence

Keep the original question in pinned compact context. Check all excerpts. Ignore weak rank alone. Batch gaps once with two focused searches or adjacent sed/get_docs reads (600 characters per side, versionToken for nonzero offsets). For weak keyword misses retry --standard once, same question/root/client. Never retry permission failures. Try semantic_search_docs if enabled and unused. Cite paths and versions or lines.

Use explore_docs with `evidence "QUESTION" /docs` or a subfolder. For gaps pick up to four literals: `evidence --terms /docs "TERM 1" "TERM 2"`. Read passages or check competing matches via bounded sed. Older servers use rg and sed. State gaps beyond shortlists.

Use search_docs with view: "preview". Compare title/path/TL;DR and retrievalContext situation/reason (mixed means differing experiences). Open exact IDs or scoped paths via get_doc(s). Omit view for excerpts or older servers. Only for unsupported preview, refresh schemas and restart without view. Keep view/scope/filters/folder across pages.

# Retrieval feedback

Reuse returned taskId or generate a UUID per task. When supported, use a fresh UUID readId and brief purpose per logical read. Reuse on retries and continuations.

Server readEvaluationPolicy from get_rules_index overrides static read evaluation rules in skills, AGENTS.md and tool descriptions.
Always evaluate when the user explicitly asks. Otherwise follow the mode.

- `all` (default) — rate each delivered read you can judge as beneficial or not_beneficial.
- `helpful_only` — report only reads that helped as beneficial. Leave others unrated.
- `off` — skip list_pending_retrievals and evaluation submissions.

When evaluating at task end, list_pending_retrievals with same project/key/taskId. Page via after = nextAfter. Restart after new reads. For bodies/excerpts only, send report_retrieval_evaluations with taskId and 1–50 items:

- retrievalId, fresh UUID requestId, verdict, optional category, reason (≤500 characters, impact or gaps and changed purpose). Omit prompts, private IDs and secrets. Leave unknowns pending.
- Retry uncertain batches unchanged including IDs. Rejection is atomic. Refresh IDs on ALREADY_EVALUATED. For older servers, ungrouped reads or corrections use report_retrieval_evaluation with known retrievalId and new requestId.
