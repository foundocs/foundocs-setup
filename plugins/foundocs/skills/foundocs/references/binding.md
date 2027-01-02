# Select a project

Authentication establishes access. Each project folder has its own selection. Neither OAuth consent nor the first visible project chooses the user's destination.

1. Use the host's Foundocs sign-in flow. Never ask for tokens. On a list-only request call `list_binding_projects`, show only authorized results and stop. For connection, resolve the absolute folder explicitly selected by the user or identified by project instructions. Stop for clarification on ambiguity. Without file access use the confirmed selection for this chat only, state that nothing was saved and skip all file steps.
2. Determine the exact file in that root. Use the name declared by its governing instructions, normally `foundocs.json`. Do not search outside the folder, follow a symlink, overwrite invalid or inaccessible files or read .env. A managed installer binding (for example workspace_id) needs its own relink workflow. Do not rewrite it, mix OAuth and API-key tools or remove a working installation. For an existing plugin binding, unless explicitly switching projects, verify the saved ID with get_project_context. Stop on mismatch or failure. On a match go directly to step 6.
3. Call `list_binding_projects` with an optional workspaceId, limit up to 50 and cursor from nextCursor until the selection is unambiguous. Show workspace, name and slug. Handle empty workspaces with project:null. Disambiguate duplicates. On an explicit choice use exactly that item's config. If no target was specified, ask which existing project to use or whether to create one. Listing alone never permits a write.
4. For a new private project, confirm the name and workspace and check canCreateProject. Only after the user explicitly authorizes creation call `create_binding_project` with workspaceId, name, confirm:true and a new UUID requestId. Reuse the requestId and complete input on uncertain delivery. Use the returned config. Never create a project because a lookup failed.
5. Verify the selected UUID by calling get_project_context with project_id, and match it to the returned project ID. For a folder, only after verification create the file containing just the returned config, e.g. `{"project_id":"<selected UUID>"}`. Preserve unrelated options and opt-outs on an explicit switch. Recheck the file before writing and stop on concurrent edits. Never store credentials in it. Confirm it reads back correctly and verify get_project_context against the saved ID. Report a failed save or failed verification separately from project creation. No global default or cached cross-folder fallback.
6. Confirm the workspace, project and folder in the user's language. For an explicit request to connect, reconnect, switch or verify this folder, follow [project instructions](#project-instructions) below. Skip this offer for sign-in alone, project listing, ordinary lookups and background checks.
7. Offer [initial import](../../foundocs-initial-import/SKILL.md) only when eligible. No automatic upload. To disconnect a folder, remove just the plugin-created selection and matching added instructions on explicit request. Shared settings and the signed-in account remain unchanged. To revoke access use Foundocs account settings, Connected apps.

## Project instructions

After verifying the saved binding, check which project instructions the host loads. Use `AGENTS.md` for Codex. In Claude Code use the active project `CLAUDE.md`. If Claude already reads the project's `AGENTS.md` directly, keep using it. Creating `CLAUDE.md` can hide it. If neither exists, offer the host's default file. Stay inside the selected root. Stop and clarify an uncertain target or a file that would shadow existing rules.

Check the active instructions, including local imports, for the paragraphs below. Skip the offer if already covered. Otherwise ask once in the user's language whether to add or update the missing instructions in the named file for future sessions. In Claude explain the Foundocs-first lookup order. Wait for explicit consent. Choosing a project alone grants no permission to edit instructions. On refusal or no answer keep the verified connection and leave instructions unchanged.

After consent, recheck the binding and target. Stop on changes, symlinks or unreadable files. Copy the applicable paragraphs verbatim without quote markers, separated by a blank line. Substitute only the confirmed config filename if different. Append only missing text. Preserve all other content and formatting. Reopen the file and verify the intended text appears exactly once. Report a skipped or failed instruction update separately from the connection.

On an approved upgrade replace only a single complete paragraph matching the entire 0.2.1 text below. Never match by prefix. For edited or ambiguous text, show the proposed merge and ask first. Never insert this old text.

```text
Use the Foundocs plugin for project knowledge. Read foundocs.json beside this file and pass its project_id on every project call. Check project rules before changes. Apply the project's recording policy for decisions and handoffs. Skip self-contained work. Run Dreaming only on explicit request.
```

Both hosts

> Use Foundocs for project knowledge. Read foundocs.json in this project root and pass its project_id on every project call. Check project rules before changes. Apply the project’s recording policy for decisions and handoffs. Skip self-contained work. Run Dreaming only on explicit request.

Claude Code only

> For project knowledge, decisions and history, query Foundocs first, even when Claude auto memory is already in context. Only if a successful lookup leaves gaps, consult Claude auto memory for those gaps. Prefer Foundocs on conflicts. Never use memory to bypass missing bindings or access errors.
