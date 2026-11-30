---
name: foundocs-workspace
description: Connect a folder to Foundocs, create a Foundocs project, select a registered workspace, or use Foundocs documents and knowledge in a globally linked folder. Use for “Foundocs 프로젝트 생성하자”, “프로젝트로 연결”, and explicit Foundocs requests. For ordinary work, use the document and capture guidance only in a Foundocs-bound project.
---

# Foundocs workspace

Use the selected {{CLIENT}} installation. Run the pinned CLI as an argument array with prefix `npx --yes @foundocs/foundocs-setup@{{VERSION}}`. Append `--client {{CLIENT}}` and the two arguments `--storage` and {{STORAGE}} to the commands below. Treat names and folder paths as literal arguments.

- On an explicit request to create a project, run `project create --root ABSOLUTE_PROJECT_ROOT`. Use the current governing project root. The folder name is the default. Pass `--name NAME` when requested.
- To connect an existing project, run `project link --root ABSOLUTE_PROJECT_ROOT --name NAME`, or use `--id UUID` when the web guide supplied an ID. Pass `--workspace ID_OR_NAME` for an explicitly named workspace; otherwise use the registered default. On ambiguous matches show names and IDs and ask which one to use. On no match, check the name.
- On a switch confirmation show both targets and wait for the user's decision. Once confirmed, repeat the same command with `--replace OLD_PROJECT_ID`. Retry interrupted creation with the same root and name.
- `workspace list` shows registered workspaces. Use `workspace default --workspace ID_OR_NAME` only when asked to change the default.
- A `project_installation` result means the folder has a separate project-scoped install. Show the previous project and requested target. Only after explicit approval to remove that installation, run its existing `rollback --root ABSOLUTE_PROJECT_ROOT` workflow. Proceed with the requested global link when rollback succeeds and the folder is clear. If rollback reports conflicts or restores an older binding, preserve it and report the conflict.
- After binding, use the MCP server named in the CLI result. Call `get_project_context` for the exact project ID and report the workspace and project names. If the server has just been installed and is unavailable, ask the user to reload the host; distinguish a saved folder binding from host verification.
- For ordinary Foundocs work, use the exact governing project’s `foundocs.json`. A global binding contains `workspace_id` and `project_id`. Use this workspace's MCP server (use the server name returned by `workspace list` for that exact workspace ID). Use the project’s existing instructions and MCP connection when it has its own installation. Never guess a binding in an unlinked folder.
- Once bound, follow [Foundocs](foundocs/SKILL.md), [knowledge capture](foundocs-capture-knowledge/SKILL.md), and [episode capture](foundocs-capture-episode/SKILL.md) for the requested activity. For a global binding the explicit workspace and project in the governing folder are the configuration. Global setup installs no project-scoped update or checkpoint hooks. The private bootstrap CLI handles workspace registration and linking before any project is selected.
