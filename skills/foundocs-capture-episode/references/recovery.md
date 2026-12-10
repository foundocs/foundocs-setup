# Retry and continuity

## Direct remote capture without a checkpoint

Use this path only when automatic episode capture is enabled and no trusted checkpoint/local helper path is available. Hook support is not required by the remote API. Do not use it to evade an opt-out, permission error, failed prepare or an existing pending outbox request.

1. Use the same configured project and observed goal/phase identity. Search the relevant task/topic for an existing episode; read its current version before updating. A completed phase continues under a new boundary and `previousEpisodeId`. This applies across sessions and capture paths.
2. For a new event, create a fresh UUID `requestId` once and keep the full payload in current task context. Use a stable `sourceEventId` from the observed artifact/event (for example a repository + PR number + merge commit); if none exists, generate an event UUID once and retain it for retries. Do not derive taskKey or boundaryKey from the session or timestamp. Omit sessionId unless the current host actually supplied it.
3. Use the verified event timestamp for a past result, or the current observed time for a newly observed event; do not invent a historical time. Submit brief typed evidence, its exact sourceRefs in judgment.evidenceRefs, and the episode with the observed version (0 only for a new boundary). Call `capture_episode` directly with that payload.
4. Inspect the returned disposition and episode. `deferred` has not produced a visible episode; read the candidate before reassessing a known judgment/scope error with its observed candidate version. Do not blindly recreate the event or claim success.
5. After an uncertain response, retry at most once in the current attempt with the identical requestId and payload. If still uncertain, report that state. Without a persistent outbox, a later session must recover current server episode/candidate state by the known goal/event before writing; never invent the lost request or reissue it with a new ID. Definite version conflicts require the normal reread/reconciliation rules.

Do not create local project journals or enable private storage merely for this fallback. This path records a confirmed outcome using the current host; it does not run a background model.

## Private prepare → remote call → acknowledgment

For manual recovery, use the pinned CLI to call episode_checkpoint with the bound project_id and the indicated operation, or use the installed Foundocs checkpoint helper within existing permissions. Both access the same private state. Send `prepare` this shape (illustrative values must be replaced with actual facts):

```json
{
  "checkpoint":"CHECKPOINT_FROM_HOOK",
  "slot":"verified-result",
  "capture":{
    "event":{
      "taskKey":"TASK-STABLE-ID",
      "boundaryKey":"implementation",
      "kind":"milestone",
      "observation":"The PR containing the related fixes was submitted for review; this task ends at that handoff.",
      "evidence":[{"kind":"artifact","sourceRef":"pr:OBSERVED-PR-URL","label":"Submitted PR","detail":"The observed PR contains the related fixes and is awaiting review."}],
      "links":[]
    },
    "judgment":{"significance":"important","novelty":"new","grounding":"confirmed","outcome":"partial","reason":"The work package reached its authorized PR handoff boundary; review remains.","evidenceRefs":["pr:OBSERVED-PR-URL"]},
    "episode":{"title":"Related fixes submitted for review","summary":["The related fixes are collected in one PR for review.","This task ends at PR submission; review and integration checks remain."],"kind":"milestone","status":"in_progress","tags":[],"remainingWork":"Review and integration checks"},
    "expectedEpisodeVersion":0
  }
}
```

`slot` is a stable short lowercase operation label within the checkpoint. Different meaningful events may use different slots. Never supply requestId/project_id/sourceEventId/sessionId yourself; the helper fills them once. `already_acknowledged` means this slot is already settled: do not call capture again. `prepared` returns `payload`: call the live `capture_episode` tool with **that exact object**. The helper does not call the server or make a meaning judgment. It marks the checkpoint acknowledged immediately so a lost response cannot cause a Stop loop.

After a successful server response, run `ack` with `{checkpoint,requestId,result:DATA_FROM_SUCCESSFUL_CAPTURE}`. Only a server-confirmed disposition (created/updated/corrected/deferred/skipped/unchanged) is success; inspect isError and ok. A deferred candidate is not a visible episode.

After timeout/unknown response, leave the outbox entry intact. On the next relevant ordinary task, `pending` with the current checkpoint returns at most 3 oldest outstanding payloads with their original checkpoint IDs. Replay the identical payload/requestId; ack against its original checkpoint. Do not reconstruct, change timestamps, make a new requestId or claim success. There is no background model or repeated retry loop. After definitive rejection, reconcile current server state; `discard` with original checkpoint/requestId removes only the rejected entry before a revised assessment uses a new slot. Never discard an uncertain write just to bypass a conflict. `payload_conflict` requires reusing pending original payload or explicit reconciliation.

Private state is outside the project under the setup storage directory, owner-only, bounded to 128 checkpoints/32 requests. Each prepared request expires 14 days after preparation; retries never extend it. Unreferenced checkpoints expire 14 days after creation. A live request retains only its required checkpoint metadata until acknowledgment or request expiry (at most 28 days after checkpoint creation). An expired checkpoint can retry/ack existing requests but cannot prepare new slots. It retains only minimal checkpoint metadata and brief submitted capture payloads, never prompts/transcripts/credentials. A crashed helper can leave checkpoint.lock; after confirming no helper process is running, remove only that private lock and retry. Never delete an outbox to repair a lock. Cleanup runs on helper use; an idle installation does not run a deletion daemon. Expiry removes local retry data, not server candidates. POSIX private storage is currently supported; Windows reports unavailable and capture skips. If local storage is unavailable/full, skip capture and continue primary work; do not change filesystem permissions or approvals.

## Deferred and server-observed events

When new evidence settles a deferred event, read `get_episode_candidate` with version-pinned evidence/link pagination. Prepare a capture with candidateId and expectedCandidateVersion (no event), judgment, episode and expectedEpisodeVersion. This reassesses the stored original event, not a reconstructed/clipped inbox excerpt. Preserve the original goal/boundary.

For a current related document/knowledge change, `get_episode_candidates(source:"changes")` is a bounded recent inbox (24h default, at most14days, limit<=20). Do not scan old history on install. If meaning/goal is unclear, leave it unassessed. Assess a known source with sourceChangeId, event goal/boundary/kind and evidenceRefs `["change:SOURCE_ID"]`; the server substitutes canonical observation/evidence/time and deduplicates across actors. Unimportant *server inbox* changes may be submitted as routine to acknowledge them; ordinary trivial *host turns* must only skip locally. Already assessed source changes leave this inbox. `source:"pending"` finds deferred candidates.

Do not create episodes for reads, retrieval evaluation, checkpoint preparation, retry/ack or episode writes themselves. For recall, search recent task episodes first, widen query/time only as needed, read focused details and linked documents/knowledge. The compact list is not a complete evidence record.
