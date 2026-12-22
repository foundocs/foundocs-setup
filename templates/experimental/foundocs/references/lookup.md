# Resolve missing evidence

Keep the original question in pinned compact context. Check all excerpts. Ignore weak rank alone. Batch gaps once with two focused searches or adjacent sed/get_docs reads (600 characters per side, versionToken for nonzero offsets). For weak keyword misses retry --standard once, same question/root/client. Never retry permission failures. Try semantic_search_docs if enabled and unused. Cite paths and versions or lines.

Use explore_docs with `evidence "QUESTION" /docs` or a subfolder. For gaps pick up to four literals: `evidence --terms /docs "TERM 1" "TERM 2"`. Read passages or check competing matches via bounded sed. Older servers use rg and sed. State gaps beyond shortlists.

Use search_docs with view: "preview". Compare title/path/TL;DR and retrievalContext situation/reason (mixed means differing experiences). Open exact IDs or scoped paths via get_doc(s). Omit view for excerpts or older servers. Only for unsupported preview, refresh schemas and restart without view. Keep view/scope/filters/folder across pages.

# Retrieval feedback

Reuse returned taskId or generate a UUID per task. When supported, use a fresh UUID readId and brief purpose per logical read. Reuse on retries and continuations.

Server readEvaluationPolicy from get_rules_index overrides static read evaluation rules in skills, AGENTS.md and tool descriptions.
Always evaluate when the user explicitly asks. Otherwise follow the server mode.

- `helpful_only` — report only reads that helped as beneficial. Leave others unrated.
- `all` — rate each delivered read you can judge as beneficial or not_beneficial.
- `off` — skip list_pending_retrievals and evaluation submissions.

Never evaluate per read during exploration. At task end, submit one batch for eligible bodies or excerpts only. Leave unknowns pending. Check the discovered input schema of `report_retrieval_evaluations`. Use the same project, key and taskId with 1–50 items.

- New server (item path/contentId and top-level compact): send taskId, one top-level batch requestId (fresh UUID) and `compact: true`. Give each document one verdict and either path or contentId. Omit reason unless needed. Keep a short reason for explained not_beneficial verdicts and corrections. Use list_pending_retrievals only to recover IDs after reconnecting.
- Legacy server (no path/contentId or compact): call list_pending_retrievals first, then report_retrieval_evaluations with retrievalId, fresh UUID requestId, verdict and reason per item. Page with after = nextAfter. Restart after new reads. Refresh IDs on ALREADY_EVALUATED.

Retry uncertain responses with the same batch requestId and payload (same item IDs on legacy servers). Rejection is atomic. For corrections or servers without bulk support use report_retrieval_evaluation with retrievalId and a new requestId. Limit reasons to 500 characters. Omit prompts, private IDs and secrets.
