# Retry and continuity

## Retrying a record

Honor opt-out on every attempt. Keep the same project, goal and phase. For a lost response, retry `episode record` at most once with the identical input, including requestId, event identity and timestamp. If still uncertain, report it. If the original input is unavailable, check server episodes and candidates for that goal before writing again. Never invent a lost request or resend it with a different ID. On a version conflict reread and reconcile before changing the input.

## Deferred and server-observed events

When new evidence settles a deferred event, read `get_episode_candidate` with version-pinned evidence/link pagination. Prepare a capture with candidateId and expectedCandidateVersion (no event), judgment, episode and expectedEpisodeVersion. This reassesses the stored original event, not a reconstructed/clipped inbox excerpt. Preserve the original goal/boundary.

For a current related document/knowledge change, `get_episode_candidates(source:"changes")` is a bounded recent inbox (24h default, at most14days, limit<=20). Do not scan old history on install. If meaning/goal is unclear, leave it unassessed. Assess a known source with sourceChangeId, event goal/boundary/kind and evidenceRefs `["change:SOURCE_ID"]`; the server substitutes canonical observation/evidence/time and deduplicates across actors. Only unimportant server inbox changes may be submitted as routine. Ordinary turns need no episode calls. Already assessed source changes leave this inbox. `source:"pending"` finds deferred candidates.

Do not create episodes for reads, retrieval evaluation, retries or episode writes themselves. For recall, search recent task episodes first, widen query/time only as needed, read focused details and linked documents/knowledge. The compact list is not a complete evidence record.
