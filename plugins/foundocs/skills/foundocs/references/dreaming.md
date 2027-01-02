# Dreaming protocol

Prompt version: dreaming-v2. Read this only for an explicit Dreaming run. Verify dream_memory and get_dream are available before starting. If unavailable, report that limitation.

Server recordingPolicy, dreamingPolicy and readEvaluationPolicy from get_rules_index, get_project_context or dream_memory override static recording and read evaluation rules in skills, AGENTS.md and tool descriptions. `episodes.enabled=false` in `foundocs.json` or `FOUNDOCS_EPISODES=off` always disables episodes, even if the server allows them.

Verify binding, policy and access. For a new run or explicit resume, follow [model selection](dream-models.md) before announcing the plan or requesting consent. On resume keep the saved scope and skip the local scan.

Before a **new** run, follow [conversation recovery](dream-conversations.md) before begin, including consent, history boundary, scan, delegated batches, missing discussions, registration and retries. Skip local history on opt-out or policy exclusion. Never infer no omissions from a skipped, failed or partial scan.

## Start, inspect, and persist

1. Resolve project_id and inspect live schemas. Use dream_memory for analysis writes and get_dream for state. Missing capability? Omit unsupported fields, never bypass with manual writes, moves, sharing or status tools. Only the specific project archive chat approval below is an exception.
2. Begin with {project_id,action:"begin",requestId,agentName,promptVersion:"dreaming-v2"}. Use the reserved conversation begin ID, retaining it if another run wins. Inspect duplicate runs without claiming or resuming them. Keep run.id, policyVersion, promptVersion, targets with versionToken, leaseGeneration and leaseExpiresAt. Every distinct command needs a fresh UUID requestId. Retry identical inputs only.
   - If begin advertises conversationReview include the saved outcome, unchanged on retries. Use no_missing only for verified full coverage without omissions, findings for full coverage with omissions (even drafts), partial for incomplete review, unavailable for an unreadable boundary/history or no verified messages/groups, skipped for opt-out. Zero writes never establishes no omissions.
   - For each shareable draft awaiting approval, if supported, submit a review_candidate with bounded conversationEvidence, open question and one ordinary project docs/ create (no targets) or update (current ID/version, preserve unrelated text). Use actual document excerpts or empty evidence for conversation-only support. Verify pending state and link review. Otherwise ask in chat and leave pending. Never double-register.
   - When begin supports retrievalContext:true and stage_retrieval_context and get_dream_retrieval_context exist, request retrievalContext:true. Follow retrieval staging below only if returned run.retrievalContext === true. Respect the server's operation selection.
3. Follow [read scope and limits](dream-retrieval.md) even without retrievalContext. Page all frozen targets. Batch missing bodies via get_docs/get_doc with IDs, bounded continuations, versionToken and readId. Report selected coverage only. Cite only project or workspace global material. Exclude secrets, environment variables and unrelated transcripts.
4. Delegate bounded batches per [model selection](dream-models.md). Keep checkpoints and writes here. Reuse get_dream history and get_content_moves receipts. Before proposing, check relevant prior failures, pending and rejected changes for duplicates across stages and runs. Fetch missing details only. No cosmetic churn, move reversals without new retrieval evidence or resubmission of rejected findings without materially new evidence. Record insufficient evidence as an observation.
5. After each stage or batch checkpoint {project_id,action:"checkpoint",requestId,runId,leaseGeneration,stages,inspectedIds}. Both arrays are cumulative. Each stage has {stage:3|4|5|6|7|8,status:"completed"|"not_applicable"|"deferred"|"failed",reason}. Record zero findings and gaps honestly. Count only bodies inspected at frozen versions. On drift finish partial and await explicit resume to refresh inventory. Repeated checkpoints do not refresh inspection times. Renew the ten-minute lease via accepted commands.
6. Submit {project_id,action:"submit",requestId,runId,leaseGeneration,candidates}. Check saved outcomes. Applied relations and moves can advance versions; reread affected endpoints before later proposals. Use observed current versions. Only exact same-scope, metadata-compatible duplicates (duplicate_of, keep both originals active), supported related_to links and permitted path-only moves qualify for automatic treatment. Never self-link or cross projects. Other changes, including mixed proposals, require review.
   After confirmed applied project rule moves inspect destination folders in the rules index and batch-fill null descriptions from direct rule titles and summaries per [project work](project-work.md). Never do this for proposals alone.
7. Finish {project_id,action:"finish",requestId,runId,leaseGeneration,status,summary}. Follow the saved report instructions below for title, tldr and archiveDecisions. Use completed only after full selected inspection and enabled retrieval staging, even for empty runs. For budget limits, missing evidence or unprocessed scope use partial and explain the remainder. Checkpoint deferred/failed stages first. Other terminal statuses are failed and cancelled. Do not wait for decisions.
8. Verify with get_dream {project_id,runId}. For history omit runId and follow cursor only as needed. On lost responses inspect saved state before identical retry. For stale approvals reread and propose anew for review. Never infer task success from retrieval feedback.

Resume only on explicit request via {project_id,action:"resume",requestId,runId}. Use the new leaseGeneration and current versions. Stop on cancelled or stale leases; never loop. On user stop finish cancelled if still authorized, otherwise report saved state. Owners can review later.

## Retrieval context for future reads

If enabled, complete retrieval staging in the same guide before finish, including empty pages and version checks.

## Large reports and continuation

detailsTruncated means omitted fields are unknown. Use run.targetTotal and run.inspectedCount. Follow run.targetNextOffset via get_dream {project_id,runId,targetOffset} and changeNextOffset via {project_id,runId,changeOffset} until null. Compact writes return counts and at most five submitted receipts, no inventory. Reuse the inventory from begin. For missing receipts start changeOffset at zero. Never assume omitted results failed.

When advertised, use [get_dreams batch verification](dream-retrieval.md#batch-verification) after submit and for proposal checks before deduplication or dependencies. For mismatches, exceptions needing detail or full-text judgment, or on older servers, read relevant proposals via get_dream {project_id,runId,changeId,offset:0,length:8000}. For full run data replace changeId with detail:"run". No page/history selectors. Concatenate text in nextOffset order (Unicode code points) with unchanged versionToken until nextOffset is null. Parse JSON. Restart at zero on version conflict.

## Find both sides before deciding

Use the live schema, even with a new skill. When advertised, use compact:true on checkpoint, submit, stage_retrieval_context, finish and the final get_dream verification (runId only). Read receipts, page missing targets/changes and fetch the exact proposal on demand. Reuse verified passages and searches across stages at the same scope, content ID and version. Invalidate on drift. Never mark a locator, a skipped tail or a failed page inspected.

Start with changed or new project targets. Identify the entity and property in changed passages. For uncovered conflict checks, where get_dream advertises focus, call it with {project_id,runId,focus:{contentId,leaseGeneration,terms}}. Supply two to four literal terms (2–64 characters), e.g. ["retention","production"]. Inspect both incoming and outgoing links and the separate unlinked matches. Reuse a checked pair from either direction. Search only for gaps. Track graphTruncated, linkedOmitted, moreMatches, truncated windows and unmatched terms. Use bounded explore_docs line reads or search_docs previews to fill gaps and on older servers. Check aliases and alternative wording. Treat evidenceOnly as read-only. Never expand write scope. No match does not mean no conflict.

Compare claims, not entire file similarity. Check scope, effective time versus recording time, source authority and exceptions on BOTH sides. Separate historical examples and unique constraints. Read all affected sections and complete write targets. Prefer a single current rule and a reference from each secondary location, preserving local exceptions. Recheck all proposed bodies, paths, links and summaries for stale values. If any part is uncertain, record the competing excerpts, missing decision and remaining scope as an observation. Defer incomplete stages. After application verify both saved sides and report outstanding references. Never describe an unapproved or partly verified repair as resolved.

When the candidate schema advertises resolution and Document conflict review is enabled, put inseparable same-path ordinary project document updates in ONE review_candidate with stages [4] and resolution:{canonicalId,scope,effective,authority,exceptions}. Cite the active canonical source plus a distinct exact excerpt for each frozen target, each with its version. Use one to five updates, each with the complete proposed document. Keep unchanged sources in evidence only. For a single update follow the same checks. Without this capability use the single-target procedure below, or leave an inseparable group as an observation. Do not split an atomic decision.

## Document review stages 2–7

For every frozen target, even without a conflict, check each claim for both lasting value and factual support. What future decision or recovery depends on it? What does the source establish for this scope and time? Apply the same checks to new memories and pass them to reviewers. Stay within the selected scope and read limits.

Use these 1-based numbers when explaining stages or reporting progress. The server retains stable API IDs for existing runs: the recent conversation review is display stage 1, recorded at begin; display stages 2, 3, 4, 5, 6, 7 map to API IDs 3, 4, 5, 6, 7, 8 respectively. Use the API IDs in checkpoint `stage` and candidate `stages`; preserve IDs from saved runs.

- **2 — Memory Consolidation:** Distinguish byte-identical, same-scope duplicates from similar assertions. Assess topical placement using the folder review below, including knowledge still stored directly under a category root. Submit justified moves through the permitted Dreaming path; related links do not replace folder organization. Differences in environment, exceptions, provenance, metadata, or applicability disqualify automatic duplicate linking. A semantic merge is a reviewed rewrite; preserve every unique condition and source.
- **3 — Conflict Resolution:** Check within each frozen target and across related sources using [revisions](revisions.md). Compare dated sections in either order, summaries, examples, exceptions and release status. A newer date never outranks an explicit rule by itself. Leave clearly scoped history intact.
  - Cite both conflicting passages as distinct verbatim body excerpts with location and version. Two passages can share one content ID and version. List each write target once. Explain which rule applies, why, and how the proposed replacement aligns all affected sections. For ambiguity or metadata-only evidence, record an observation with the available evidence and open question.
  - Semantic corrections require owner review. Without resolution, for a stored ordinary document, only when the active dreamingPolicy guidance or dream_memory description advertises "Document conflict review", submit one review_candidate with stages [4], one frozen project target and one same-path update. Include a target excerpt and the other passage. Use its complete revised ContentInput. Keep other documents as evidence only. Omit conversationEvidence for stored conflicts. For older servers, HTML artifacts, shared or linked ordinary documents, report an observation instead. Never bypass review with direct writes. Follow existing knowledge and global review rules for knowledge.
- **4 — Knowledge Abstraction:** Identify recurring causes across independent experiences. Cite supporting cases, shared conditions, counterexamples, and limits. Prefer at least two independent cases; copied retellings count as one. Observations may describe patterns; activating generalized knowledge requires a reviewed create mutation.
- **5 — Forgetting & Decay:** Review the current body and project context for obsolescence, lost applicability, repeated unnecessary retrieval, or low future reuse value. A factually correct knowledge item can still be unnecessary; concrete content-based reasons can justify an archive proposal even without retrieval history. Age and low retrieval frequency alone do not justify archival or lower importance, especially for rules and decisions. Explain retrieval impact and reversibility. Propose recoverable archive or importance changes for review; never permanent deletion.
- **6 — Memory Linking:** Link supported shared subject matter without claiming causality or authority. Deduplicate existing relations. Only related_to and eligible duplicate_of are auto candidates. supersedes, contradicts, supports, and derived_from need review and source evidence.
- **7 — Reflection:** State documented outcome, supported explanation, useful next action, and applicability. Positive retrieval feedback measures retrieval usefulness, not task success. One incident can support a bounded lesson, never an unsupported universal rule.

## Archive review and retrieval evidence

Check get_archive_candidates pages when available and assess every inspected target for replacement, absorption or verified low utility. Follow [archive evidence, decisions and specific human chat approval](dream-archive.md) before deciding, submitting or relaying any approval. Submit each justified archive separately for review. Never treat age, non-use, confidence, a new model or a similar title as sufficient. Keep archives reversible and pending until explicitly approved. Do not approve a global or linked change via chat.

## Global knowledge review

Read [global review](dream-global.md) for global targets, linked originals or sharing. All require human UI review.

## Folder organization review

For inspected targets, compare plausible same-category topic groups with their current placement and nearby existing folders. Keep the run's selected scope: listing nearby paths does not make their bodies inspected or authorize mutations outside the frozen targets.

- Group by shared subject and applicability, using the inspected content as evidence. Reuse a suitable existing folder, or choose a coherent topic folder when it makes related knowledge easier to find together. A folder does not need to exist already to be useful.
- For each plausible group, record the affected paths, proposed destination and retrieval benefit in its candidate or consolidation checkpoint reason. If retaining the paths, explain the specific scope mismatch, mixed topic or other reason that makes the group unhelpful. Clear filenames and valid root-level storage alone are insufficient reasons to skip this comparison.
- When a move is justified, submit it using the server-permitted disposition below. Do not stop at mentioning a possible folder or substitute only a related_to link. Preserve independent scopes and avoid one-file folders, cosmetic renames and repeated moves without a retrieval benefit.
- Zero moves remain valid when the comparison supports retaining the current placement. Report that conclusion and its concrete basis; do not create folders or proposals just to fill a quota. If the assessment remains unprocessed, defer the stage and report the remaining scope rather than marking it completed.

## Directory display titles

After folder review, even at `minimal` cleanup intensity, check whether `dream_memory begin` reports `directoryTitlesSupported: true` or the server advertises `list_directory_titles`. Use only advertised tools and actions. On older servers skip unsupported calls and continue Dreaming.

1. Call `list_directory_titles` with `untitledOnly: true`. Follow the [naming rules](document-operations.md#directory-display-titles). Skip `docs/knowledge`, `docs/knowledge/decisions`, `docs/knowledge/learnings` and `docs/knowledge/rules`. Fill only empty titles and never overwrite user-set titles.
2. If any titles remain, submit them through `dream_memory` with `action: "set_directory_titles"` only when that action is advertised. Titles apply immediately and the owner can revert them.

## Folder moves and undo

Before proposing or undoing any move follow [path-only checks and undo](dream-moves.md). Never bypass review or recreate a moved item.

## Candidate payload

Supply candidateId (new UUID), stages (API IDs), title, reason, impact, targets, evidence, mutations, dependsOn (saved prerequisite IDs), alternatives and uncertainty (short string arrays), requestedDisposition (auto_candidate, review_candidate or observation). Never guess IDs. Use runId only in the envelope. Keep candidate IDs stable on retries. Each target needs {contentId,versionToken} only for ordinary unlinked project items. For shared or linked items copy every frozen scope, projectId, workspaceId, sharedLink and previousShared field exactly, never reasons, lastInspectedAt or relatedTo. Evidence adds location and a contiguous verbatim body excerpt at that version. Interpretations belong in reason or impact. Keep private reasoning out. External sources are evidence only.

Use live mutation schemas. Every create/update/share mutation requires a complete `after` (ContentInput) with `path` and `after.reason`, even for path-only moves. A candidate-level `reason` alone triggers `INVALID_INPUT`. Relations require fromId, toId, relation. Archive and importance require contentId. Observations have no mutations. Bundle inseparable changes only. Make each proposal executable without this session.

## Saved report

Write in the user's language from confirmed receipts and inspected evidence. Always send `summary`. Add each of `title`, `tldr` and `archiveDecisions` only when the live `dream_memory` **finish** input schema advertises that field. Omit unsupported fields on older servers. Reuse existing reads and receipts.

- `title` (one line, at most 80 UTF-16 code units) names the main subject clearly, e.g. “Release recovery guidance”. Avoid dates or generic run labels as titles.
- `tldr` (one line, at most 180 UTF-16 code units) gives the takeaway in one or two sentences for the history list, e.g. “Legacy workers still need the recovery steps. Retiring the preview guide awaits review.” Avoid repeating the title, quoting excerpts or listing individual changes.
- `summary` opens with the conclusion, including when no change was justified. Use short Markdown headings and bullets only where useful. Separate confirmed changes from decisions awaiting review. Include reasons for keeping material, scope limits, conversation coverage and remaining work only when relevant. Distinguish registrations from drafts and links from content repairs. Avoid count lists, process logs, excerpts, IDs, raw conversations and speculation. Keep detailed before/after values, locations and exceptions in the proposals.
- `archiveDecisions` records item-level reasons as specified in the archive guide. A decision record never submits or approves a proposal.

## Final response

Use the user's language. State the project, saved run status, automatically applied count, review pending count, observations, and inspected/target coverage. Link the saved report and, when applicable, owner review. Mention the most consequential supported finding briefly. For partial runs state the interruption and remaining scope. For zero justified changes say so plainly. Use observed counts only. Never claim token savings from character counts, inflate proposals to fill a stage or call analysis pending just because owner decisions remain.
