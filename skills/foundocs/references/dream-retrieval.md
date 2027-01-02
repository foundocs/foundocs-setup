# Dreaming · retrieval

## Read scope and limits for every run

- When `dreamingPolicy.guidance` directs it, use `taskId: "dream:<runId>"` with the actual run.id throughout this review, including resume. Pass it on body, search, focus and evidence reads and their evaluation reports wherever the schema accepts taskId. Keep ordinary work separate. Follow readEvaluationPolicy as usual, including off. Older servers without that guidance retain the ordinary taskId procedure.
- Inspect all frozen targets at their selected versions. Reuse exact bodies, excerpts, searches and receipts already verified for this project, scope and version, including conversation recovery. Fetch missing ranges once, preserving continuations. Never use a previous run's coverage as proof of current inspection. Check related claims for conflicts, including aliases and contrary evidence. Avoid loading the entire project, unrelated run inventories or all prior proposals to do so. Use previews to locate sources. Check relevant earlier outcomes before proposing, paging as needed.
- Where supplied, the remaining allowance for opening additional, non-target originals is `max(0, selection.relatedTotalLimit - selection.reasonCounts.related)` across the whole run, including resume. Track distinct additional content IDs already opened across checkpoints. Count each document once, including partial body reads. Reusing verified versions or excerpts costs no extra slot. Use the returned limit even if the run spans a time boundary. Keep these sources evidence-only. At the limit report gaps and defer unsupported decisions. On older servers follow the available policy and keep evidence reads bounded.
- This allowance never limits frozen target pages, required archive candidate and evaluation evidence pages, or retrieval context pages. Read every required page even with zero additional originals. Evaluation records alone do not require opening every referenced body.

Before a concrete proposal, if get_dream advertises historyContentId, request only {project_id, historyContentId} for the affected document. Follow nextCursor as cursor for that ID. Reuse matching receipts, then fetch relevant runId/changeId details. Older servers use relevant history pages. Avoid a history call for every inspected target. Missing or restricted history is not proof that a proposal is new.

## Batch verification

Check `dream_memory` submit `verification.items` by candidateId. `verified:false` means no accessible saved candidate. Require `verified:true` and `match:true` before reusing saved hashes as a baseline. Inspect `contentMatch` and `evidenceMatch` separately on mismatch. Follow returned `normalization` for lowercase SHA-256 of UTF-8 JSON.stringify arrays in input order. Convert CRLF/CR to LF, preserve Markdown whitespace in mutation bodies (null if absent), and JS-trim evidence strings, including retrieval and conversation evidence.

When `get_dreams` is advertised, run page collection and verification in one script. This JavaScript example uses an MCP helper `call(name,args)` returning checked envelope data (throw on outer error), the submit receipt and a local `needsFullText` predicate. Review status, revision, target versionToken, before/after previews and up to two evidence excerpts. Only return exceptions to the model.

```js
const base = {project_id, runId}, expected = new Map(), exceptions = [], requests = []
for (const v of receipt.verification.items) {
  if (!v.verified || !v.match) exceptions.push(v)
  else expected.set(v.changeId, {contentHash:v.contentHash, evidenceHash:v.evidenceHash})
}
let changeOffset = 0
do {
  const page = await call("get_dream", {...base, changeOffset})
  for (const {id:changeId} of page.changes)
    requests.push({changeId, expected:expected.get(changeId)})
  changeOffset = page.changeNextOffset
} while (changeOffset != null)
for (let i = 0; i < requests.length; i += 50) {
  const items = requests.slice(i, i + 50)
  const batch = await call("get_dreams", {...base, items})
  for (const {index, ok, data, error} of batch.items) {
    if (!ok) exceptions.push({changeId:items[index].changeId, error})
    else if (data.match === false || needsFullText(data)) exceptions.push(data)
  }
}
return exceptions
```

Without `expected`, previews include hashes but no match flags. Use [paged get_dream detail](dreaming.md#large-reports-and-continuation) only for exceptions requiring accessible full text or for relevant changes on older servers.

## Retrieval context for future reads

Only when the run enables retrievalContext, follow these steps.

This work runs inside the explicitly requested Dreaming session. Use the actual run ID, its current `leaseGeneration` and the same executor key. Retrieval context has its own frozen inputs. An unchanged document can be in this analysis even when it is absent from the run's body inspection targets. Keep ordinary inspection and checkpoint progress accurate independently.

1. Read `get_dream_retrieval_context({project_id, runId, leaseGeneration, limit?, cursor?})`. The limit is 1–100 evaluations, and the response budget can further shorten a page. Pass the entire returned `nextCursor` as `cursor` with the same run and lease until it is null. Keep the lease current with ordinary checkpoints during long reads. Each page has `items: [{contentId, version, evidence: [{retrievalId, evaluationId, purpose, reason, verdict}]}]`. A single document can span pages. Combine all pages by `contentId` and `version` before judging that version, and use unique evaluation IDs grounded in distinct logical reads.
2. Group evaluations by the decision at hand, the information needed, and what the reader already knew. Keep distinguishable situations separate even for the same document. Use `beneficial` or `not_beneficial` when the linked evidence agrees for that situation. Use `mixed` with both directions when outcomes differ in an otherwise indistinguishable situation. State the observed help or gap in a short reason, and describe a single case as one observed experience. Already knowing the answer explains why a read brought little value for that task. Omit private identifiers, secrets, prompt or conversation text. When no situation or reason is grounded in the evidence, stage an empty `lines: []` for that document version. A run with no accessible evidence pages has nothing to stage.
3. Send `dream_memory({project_id, action: "stage_retrieval_context", runId, leaseGeneration, requestId, summaries: [{contentId, version, lines: [{direction, situation, reason, evaluationIds}]}]})`. Each situation and reason is a single line of at most 240 UTF-16 code units. Use only evaluation IDs from this run's evidence for that document and version, with no repeated IDs in a line. A request allows up to 50 document versions, up to 100 lines per summary, and up to 10,000 IDs per line fragment, within the server's request byte limit.
4. By default, staging replaces the submitted lines for that version. When the server sends only changed situations, it retains unrelated lines. Do not reconstruct omitted evidence or fetch it separately. For a large submission send the first batch for a document version with the default replacement behavior, then use `append: true` for subsequent fragments of that version with fresh request IDs. The server merges IDs for identical direction, situation and reason. Preserve that wording across fragments and include both verdicts in a mixed line's first fragment. After an uncertain response, replay the identical payload and requestId. If a source changes or the lease is lost, check saved state and use the current permitted run and evidence before any new submission.
5. Request `finish` with `completed` only after reading all evidence pages, staging all accessible document versions (including empty summaries), and finishing the ordinary body inspection and checkpoints. The server publishes the staged context only on confirmed completion. If it rejects completion for unstaged evidence, continue with the still-valid lease or record the incomplete run. Use `partial` for unfinished scope, `failed` for an unrecoverable run error, and `cancelled` on user stop when the lease permits it. Verify the saved status with `get_dream`. Staged lines stay unpublished if the run is partial, failed or cancelled. On an authorized resume, use the new lease generation and finish the pending work against that run's frozen evidence.
