# Resolve missing evidence

Start with the pinned compact context. When keyword-only results are weak and insufficient, replace --compact --brief with --standard to get the original evidence windows once. Reuse the same question, root and client. Do not retry permission errors. For known paths or symbols use focused `explore_docs` ranges. For meaning when enabled, try `semantic_search_docs` if not already covered. Cite supporting paths with versions or lines.

For keyword evidence use `explore_docs` with `evidence "QUESTION" /docs` or a narrower folder. On weak results choose up to four distinct literals yourself: `evidence --terms /docs "TERM 1" "TERM 2"`. Read passages directly or resolve competing file/line matches with bounded `sed`. On older servers use `rg` and `sed`. Shortlists can miss evidence. State remaining gaps.

Select candidates with `search_docs` and `view: "preview"`. Compare title, path and TL;DR with retrievalContext situation and reason (mixed means experiences differ). Open exact IDs or scoped paths via get_doc(s). Omit view for excerpts or older servers. For unsupported preview only, refresh schemas and restart without view. Preserve view, scope, filters and folder across pages.

# Retrieval feedback

Use the returned taskId or generate a fresh UUID per information task for manual reads. Supply a fresh UUID readId and brief purpose per logical read when supported. Reuse both on retries and continuations.

Before finishing, recover missing IDs via list_pending_retrievals under the same project, key and taskId. Page with after = nextAfter, restarting if more reads occurred. For delivered originals or excerpts only, send report_retrieval_evaluations with taskId and 1–50 items:

- retrievalId, fresh UUID requestId, verdict (beneficial or not_beneficial), optional category and reason (≤500 characters). State what changed or remained missing and any changed purpose. Omit prompts, private identifiers and secrets. Leave unknown outcomes pending. Never rate metadata or skipped candidates.
- Replay identical IDs and payload on uncertain responses. Rejection is atomic. Refresh pending IDs on ALREADY_EVALUATED. For older servers, ungrouped reads or corrections use report_retrieval_evaluation with the known retrievalId and a new requestId.
