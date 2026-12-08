---
name: foundocs-workspace
description: >-
  Use only when asked to create a Foundocs project, link or switch a folder's project, list registered workspaces, or change the default workspace.
  In an already connected project, go directly to its foundocs or capture skill. For a global binding, those guides are under {{GUIDES}}.
  Ordinary work in an unlinked folder needs no Foundocs lookup, capture, or setup prompt.
---

# Foundocs workspace

For ordinary chat or coding, stay silent when the governing folder has no valid `foundocs.json`. Do not search the filesystem for a binding during unrelated chat, call Foundocs tools, list workspaces, load the guides, ask for configuration, or suggest installing it. A registered global workspace alone never activates document lookup or capture. Explicit Foundocs creation and linking requests below work from an unlinked folder.

Use the selected {{CLIENT}} installation. Run the pinned CLI as an argument array with prefix `npx --yes @foundocs/foundocs-setup@{{VERSION}}`. Append `--client {{CLIENT}}` and the two arguments `--storage` and {{STORAGE}} to the commands below. Treat names and folder paths as literal arguments.

- On an explicit request to create a project, run `project create --root ABSOLUTE_PROJECT_ROOT`. Use the current governing project root. The folder name is the default. Pass `--name NAME` when requested.
- To connect an existing project, run `project link --root ABSOLUTE_PROJECT_ROOT --name NAME`, or use `--id UUID` when the web guide supplied an ID. Pass `--workspace ID_OR_NAME` for an explicitly named workspace; otherwise use the registered default. On ambiguous matches show names and IDs and ask which one to use. On no match, check the name.
- On a switch confirmation show both targets and wait for the user's decision. Once confirmed, repeat the same command with `--replace OLD_PROJECT_ID`. Retry interrupted creation with the same root and name.
- For an accepted update notice, use the offered exact package version with `workspace update` and the same client and storage arguments. Using that same version and client/storage arguments, refresh the current linked folder with `project link --root ABSOLUTE_PROJECT_ROOT --workspace WORKSPACE_ID --id PROJECT_ID` from its foundocs.json. Verify `already_linked` and both returned IDs. Reconnect MCP after success.
- `workspace list` shows registered workspaces. Use `workspace default --workspace ID_OR_NAME` only when asked to change the default.
- A `project_installation` result means the folder has a separate project-scoped install. Show the previous project and requested target. Only after explicit approval to remove that installation, run its existing `rollback --root ABSOLUTE_PROJECT_ROOT` workflow. Proceed with the requested global link when rollback succeeds and the folder is clear. If rollback reports conflicts or restores an older binding, preserve it and report the conflict.
- After binding, use the MCP server named in the CLI result. Call `get_project_context` for the exact project ID and report the workspace and project names. If the host cached an empty tool list before binding, reopen the chat in the linked folder; distinguish a saved folder binding from host verification.
- After a first successful link, offer **Foundocs 초기 동기화** using the installed `foundocs-initial-import` skill to preview existing documents and source-backed knowledge. If the user already asked for the import, start the preview directly.
- For ordinary Foundocs work, use the exact governing project’s `foundocs.json`. A global binding contains `workspace_id` and `project_id`. Use this workspace's MCP server (use the server name returned by `workspace list` for that exact workspace ID). Use the project’s existing instructions and MCP connection when it has its own installation. Never guess a binding in an unlinked folder.
- A successful global project create or link installs project-local Foundocs and capture skills for the selected client. Re-link the same workspace and project ID to add or refresh those skills in an older binding. Reopen the project chat to refresh the skill list.
- In a linked project, use the project-local skills. For older bindings without local skills, use the appropriate guide under {{GUIDES}}: `foundocs/SKILL.md`, `foundocs-capture-knowledge/SKILL.md`, or `foundocs-capture-episode/SKILL.md` for the requested activity. In a bound project, use these guides to record a closing discussion and its brief episode, update the feature document when implementation starts, and consult the Foundocs guide before committing code to check whether related documentation needs an update. For a global binding the explicit workspace and project in the governing folder are the configuration. Global setup installs no project-scoped update or checkpoint hooks. The private bootstrap CLI handles workspace registration and linking before any project is selected.
