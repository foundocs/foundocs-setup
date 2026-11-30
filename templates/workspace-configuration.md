# Global installation project selection

For an explicit create or connect request follow the workspace skill before making project MCP calls. For ordinary work use the current governing project root supplied by the host, or its Git checkout root when working in a subdirectory. In a plain folder use its explicitly selected root. Read that root’s exact `foundocs.json`, including when there is no AGENTS.md. Stop on malformed configuration, missing binding, or an inaccessible project.

A global binding has UUID fields `workspace_id` and `project_id`. Use the MCP server for that exact registered workspace, found through the workspace skill’s `workspace list` command. Pass the file’s project ID explicitly to each tool. Check the binding again after a folder or project switch. Use the project-local instructions for project-scoped installations. Never scan other checkouts, borrow a default project, or expose a credential.
