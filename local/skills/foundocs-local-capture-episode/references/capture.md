# Capture contract

Replace example IDs, timestamp, evidence and text with actual task values. Use a fresh requestId UUID and a unique sourceEventId. Reuse the identical request on uncertain retries.

```json
{
  "project_id":"{{PROJECT_ID}}",
  "requestId":"80c59cb6-246f-40c7-ab25-7f8a3e1307e1",
  "event":{
    "sourceEventId":"01e4e93b-20ed-4c37-bef1-3cd73b46b05d",
    "taskKey":"import-limits","boundaryKey":"verification","kind":"result",
    "occurredAt":"2026-01-01T12:00:00Z",
    "observation":"The importer rejected an oversized file.",
    "evidence":[{"kind":"verification","sourceRef":"check/limit","label":"Import test","detail":"Verified the per-file limit with two inputs."}],
    "links":[]
  },
  "judgment":{
    "significance":"important","novelty":"new","grounding":"confirmed",
    "outcome":"succeeded","reason":"The observed limit is now covered by a test.",
    "evidenceRefs":["check/limit"]
  },
  "episode":{
    "kind":"result","title":"Verified import limits","status":"completed",
    "summary":["A batch failed during import.","An isolated test confirmed which file exceeded the limit."],
    "tags":["import"],"remainingWork":null
  },
  "expectedEpisodeVersion":0
}
```

Keep event and episode kind equal. Cite evidence by sourceRef. Decisions require user_statement evidence. Results and discoveries need verification or artifact evidence. Use 2–4 short summary blocks, or 1–4 for a discussion. Completed work requires succeeded with remainingWork null. For linked project documents include contentId, relation ("used", "produced", "supports" or "related") and observedVersion when known.

- A new boundary uses expectedEpisodeVersion 0. For updates use the observed version and fresh supporting evidence. For corrections keep both keys, supply the observed version and set correction true. On VERSION_CONFLICT or DUPLICATE_EVENT read the existing record before taking further action.
- Only changed true with disposition created, updated or corrected means a saved episode. Skipped and deferred results do not count. Inspect deferred records with `get_episode_candidates` source "pending" and `get_episode_candidate` by id. For a supported reassessment pass candidateId and expectedCandidateVersion instead of event, with a fresh requestId, judgment, episode and expectedEpisodeVersion. Never inflate certainty to force acceptance.
