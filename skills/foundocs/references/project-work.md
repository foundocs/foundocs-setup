# Rule discovery and exceptions

Before carrying out a requested project task, consult `get_rules_index` if available. A greeting, question or status update alone does not trigger a lookup. Reuse current results for the same project, reselecting relevant rules each task.

- Follow rootNextCursor with directory "." and nextCursor without a directory independently. If rootRules is absent, read ".". Page through each selected folder's direct rules. Read applicable originals using get_doc(s) and docs/knowledge/rules/<directory>/<file> (omit "." for root). Use normal discovery outside this project or without an index.
- Whenever you consult the rules index, check every directory page for subfolders whose description is null. With write access, read their direct titles and summaries across pages. Write one sentence per folder in the project language explaining when to consult it. Submit `fill_rule_directory_descriptions` with `items: [{directory,description}]` in batches of up to 100 without prompting. Use `fill_rule_directory_description` on older servers. Reuse results. With read-only access select from available metadata.

## Broader context

Call `get_project_context` when the task needs a broader overview. Reuse one current overview per project. Prefer index-v2 with the rules index, otherwise index. Only v2 excludes current project rules already covered. Check total, returned, truncated and tldrTruncated per list. This sample mixes frequent and recently beneficial retrievals with updates. Index views need no evaluation. Never conclude that a document does not exist from this sample. Try search_docs preview and explore_docs across active content before creating duplicates. Follow cursors before claiming no matches.

Keep scope and tree across pages. Prefer scopedPath or ID for Shared. The bridge supplies tree: "unified" where supported. Supply it on direct calls if advertised. Default scope includes global content on modern servers. Specify project or shared when needed and supported. Restart on invalidated cursors. Only servers with separate roots require returned knowledge/<category>/ paths and legacy kind fields. Inspect unfamiliar schemas via tools --root ROOT --client HOST --name TOOL. On an unsupported-view validation error refresh schemas and retry once with a supported view or omit view. Continue normal discovery if unavailable. For scope changes, legacy paths, tags or writes see [documents](documents.md). For auth, access or binding errors stop and follow [configuration](configuration.md).

Before committing code in a bound project, review and update relevant docs if needed. If the need is unclear, tell the user what you would document and why, then ask.
