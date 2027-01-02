# Recall local work

Use `search_episodes` with q, taskKey, kind, status, contentId, memberId or a from/to time range. The default excludes archived episodes. To include them set archived to "include", or to "only" for archived results alone. Keep filters on each nextCursor.

Use `get_episode` with the chosen id. Continue with the same version, evidenceOffset = nextEvidenceOffset and linkOffset = nextLinkOffset for remaining pages. Check link availability and compare observedVersion to currentVersion before treating an old result as current. Page `get_episode_revisions` with beforeVersion = nextBeforeVersion to inspect revision metadata. A version on get_episode guards the current read.

Use [episode capture](../../foundocs-local-capture-episode/SKILL.md) to add a supported event or correct a record. Candidates are separate from published episodes.

On an explicit request and with the required permissions, supply episodeIds and a fresh requestId UUID to `archive_episodes` or `restore_episodes`. Use `delete_episodes` only when permanent deletion of those specific archived episodes was explicitly requested and canDelete is true. It also deletes revisions. Check both succeeded and failed. Never replay successful items as new work.
