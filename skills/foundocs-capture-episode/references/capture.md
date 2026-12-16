# Record a Foundocs episode

Use the installed launcher from the [Foundocs skill](../../foundocs/SKILL.md). Substitute literal absolute paths from this installation and the bound client. Gemini CLI and Antigravity use `gemini`. Both use the direct form without a checkpoint, as do `grok-bot` and `generic`.

For a small public capture, replace CAPTURE_OBJECT with the complete object. Keep the command on one line with safe shell quoting.

```sh
"SETUP/bin/foundocs" {{CLI_VERSION}} episode record --root "ABSOLUTE_ROOT" --client HOST --json '{"capture":CAPTURE_OBJECT}'
```

Arguments may appear in history and process lists. For checkpoints, private or long input, or unsafe quoting, omit `--json` and send the full JSON on private stdin. Never put secrets in a capture. The legacy `scripts/record.mjs` entry point is for compatibility only.

Search matching episodes first. Use the observed expectedEpisodeVersion, or 0 for a new boundary. For a correction, continuation or deferred candidate see [recovery](recovery.md). Use the live capture_episode schema for the event, judgment and episode. The object below describes the two input forms.

- With a trusted hook checkpoint send `{checkpoint, slot, capture}`. Use the delivered checkpoint and one stable slot. Capture contains the event, judgment, episode and expectedEpisodeVersion. The helper prepares an exact payload, sends it and acknowledges the confirmed response. On a lost response repeat the same input; the prepared request stays pending.
- Without a checkpoint send `{capture}`. Include a fresh requestId, a stable event.sourceEventId and an observed event.occurredAt in capture. Reuse the identical input on an uncertain retry. The helper supplies project_id from the binding; omit it or use the same value. Never switch from a failed checkpoint to this path.

Inspect status and disposition. Only created, updated, corrected or a matching unchanged record confirms a visible episode. Deferred and skipped have no new visible episode. For replay or a rejected submission, use [recovery](recovery.md).

## Closed discussions

Use `discussion` for the event and episode kind when the live capture schema supports it. A settled question, a decision to defer, a topic change or the transition to implementation establishes closure. Report the observed closure with `grounding:confirmed`, `outcome:succeeded`, `status:completed` and `remainingWork:null`. These fields describe the conversation. Keep any unresolved product question in the summary. Classify significance honestly, including `routine` for an ordinary discussion. Cite a brief `user_statement` or host `observation` supporting the close in `event.evidence` and `judgment.evidenceRefs`. When the discussion document is available, link its confirmed content ID and version. If the topic record and episode are written separately, verify each result and retry only the outstanding write.

Use one summary block with one or two short sentences. For example: “We compared email and in-app reminders. We deferred the channel choice until the support team shares its feedback.” Reuse a goal identity and a distinct boundary for this discussion, search for the same close before writing and preserve the original request on retry. Existing equivalent content needs no second episode.

On an older server without `discussion`, use a supported kind only when the event independently meets that kind's evidence and significance requirements. For example, an explicit significant user decision can be recorded as a decision, or the handoff of a saved feature document can qualify as a milestone. Use the server's required summary block count and retain the concise wording. Otherwise tell the user that this server could not save the discussion episode. Follow the capture and retry procedure below in both cases.

## Select and ground

The host supplies semantic judgments from current task context; the server validates structure, evidence references, state, novelty, versions and authority. It does not independently verify a conversation. No keyword or message-length heuristic decides importance.

- `judgment`: significance `important|routine|uncertain`, novelty `new|duplicate|uncertain`, grounding `confirmed|proposed|uncertain`, outcome `succeeded|failed|partial|unknown`, reason (<=1000), evidenceRefs (matching submitted evidence sourceRef). Duplicate host events stay local. Closed discussions can be routine; other routine events stay local. Use null or uncertain for a worthwhile event that cannot yet be judged; the server defers it.
- `event`: taskKey, boundaryKey, kind (`result|decision|discovery|blocker|milestone|discussion`), observation (<=3000), evidence and links. The checkpoint helper assigns sourceEventId, sessionId and occurredAt. For direct capture, use the stable identity and observed time described above. Never guess a completion time.
- `episode`: title <=120; summary array of 2–4 concise Markdown blocks for work-delivery episodes or one short block for a discussion (each <=600), starting with a short TL;DR paragraph; kind; status `in_progress|completed|blocked|cancelled`; tags; remainingWork (<=1000 or null); optional previousEpisodeId. Prefer substantially shorter content.
- `completed` requires `outcome:succeeded` and `remainingWork:null`. A completed decision means the choice is settled, not its implementation. State remaining implementation in the summary. `result` with outcome unknown must defer. Confirmed decision/discovery/blocker/milestone may record while overall outcome is unknown.
- Evidence: kind `user_statement|artifact|verification|observation`, stable sourceRef, label, detail <=1000, optional safe HTTP(S) URL. A decision needs an explicit user statement. A discussion needs a user statement or an observation of its close. A result, discovery or other completed episode needs an artifact or verification. Keep only brief supported facts, never source dumps. Input evidence/links <=20 each.
- Links: `{contentId,relation:"related|used|produced|supports",observedVersion?}` from observed same-project content. Do not invent IDs, permissions or old document bodies.

## Stable goals and phases

For work-delivery episodes use the work package and its intended delivery boundary, not each small fix, test, commit or turn, as the capture unit. Opening a PR and then continuing to merge and deploy in the same authorized task is one package: wait for the final intended boundary. If work is handed off at the PR, one in-progress episode can describe that package; a later confirmed rollout can continue it under the version/phase rules below.

Reuse taskKey across turns and sessions for the same explicit user goal: use a known card/task ID, or mint a persistent goal identity once and reuse the server record. Search a focused goal/topic before creating another identity when continuity is plausible. A session, date or checkpoint is **not** a goal or phase. One session can contain several goals.

Use an explicit boundaryKey for the goal's phase. Read the matching episode and current version before updating. Set expectedEpisodeVersion:0 only for a new boundary; positive observed version for an existing one. Add genuinely new evidence/links; wording-only changes are not progress. Completed/cancelled phases require a new boundaryKey and previousEpisodeId for later activity. Explicit factual corrections use correction:true, observed version and preserve prior status/timestamps/previousEpisodeId. On VERSION_CONFLICT or NOVELTY_REQUIRED, reread and reassess; do not blindly increment versions.
