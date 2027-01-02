# Foundocs plugins

The [two host catalogs](../README.md#codex-and-claude-code-plugins) both install [foundocs](foundocs). They are independent of the npm release. The [Codex catalog](../.agents/plugins/marketplace.json) and [Claude Code catalog](../.claude-plugin/marketplace.json) point to the same four skills and use the same remote service.

## Connect and verify

After installation, open a new chat and ask which Foundocs projects you can access. Use the host's normal sign-in prompt. On the consent page review the workspace scope, permissions and optional author profile. Credentials stay with the host. Do not paste tokens into chat.

- Ask “Connect this folder to Foundocs.” Select an existing project, or confirm a new private project's name and workspace.
- After verification, confirm whether to add the suggested project instructions. Codex uses `AGENTS.md`. Claude Code keeps the active project instructions, including an existing `AGENTS.md` when it already loads that file. Check that the agent reports the file it verified. Declining keeps the connection.
- With only an OAuth MCP connection, a file-capable host can request the same prompt using `get_skills` with `instructions_for` set to `claude` or `codex`. This returns text for the host to review and apply with your consent. It does not install skills or edit files.
- Ask “Show me the project overview.” Compare the returned name and ID with the selection. The folder's `foundocs.json` stores the selected project ID. Reopen in a fresh chat to check persistence.
- In another folder select a different project. Reopen the first one. Each overview should still belong to that folder. Missing or invalid bindings require clarification before project reads and writes.
- To move to another project ask to switch. To stop access at the source, revoke the grant in **Connected apps** in Foundocs account settings. Remove the plugin using the host's plugin manager. Neither action deletes any project documents.

A host that cannot read local files needs an explicit selection in chat. On an account using a managed installer, retain that connection or use the installer's documented rollback first. Installing both in one folder can give the host two sources for the same tools.

## What runs where

See the [feature and token comparison](../eval/plugin-parity.md) for measured costs and limitations.


OAuth covers project discovery, selection, document and knowledge operations, history, retrieval feedback, episode capture, graph organization and Dreaming. Permissions and server recording policies apply. The remote tools do not read local files. The host can review user-provided text and send approved documents directly.

The optional [local helpers](foundocs/skills/foundocs/references/local-helpers.md) require Node.js 22.19+ and a shell with private stdin. They can prepare import selections and episode arguments, read expressly authorized local conversation history for Dreaming, and upload local images or Excalidraw scenes with a single-use ticket. They use no npm dependencies at runtime. Import review is in chat. Images are public to anyone with the URL. The host should confirm this before upload.

The npm installer retains its managed installation, update, CLI search, local browser import and diagnostic commands. For OAuth, ask “Use a bot profile in Foundocs” to see your options. Pick an existing profile or choose a name for a new one. Ask “Record under my own name again” to clear it. This choice applies across projects on the same connection. On older servers choose a profile at consent. Open the dashboard via normal sign-in. Marketplace users update through their host. Standalone skill installation uses the pinned `get_skills` manifest only on explicit request. Do not overwrite local skill directories or the host cache.

## Troubleshooting

If sign-in succeeds but tools are absent, check the exact host error, the installed plugin version and the server inventory. An HTTP 200 alone cannot verify discovery. Confirm both clients show one Foundocs server and all four skills, then check an authenticated read after selecting a project. Share only sanitized errors, timing and request identifiers when reporting issues. Never include access tokens, upload tickets or private document text.

For Codex the portable manifest is [plugin.json](foundocs/plugin.json). The local transport [mcp.json](foundocs/mcp.json) keeps the supported streamable HTTP fields. The [Claude configuration](foundocs/.mcp.json) uses the host's HTTP transport label. Directory-only OAuth metadata goes in the exported archive. Local Codex CLI 0.180.0 skips the MCP server if this metadata is placed inside its server entry, even if the plugin installation succeeds.

## Verification and release

Run from the repository root with Node and the locked development dependencies installed.

```sh
npm ci
node build-plugin-helpers.mjs
node build-plugin.mjs
node --test test/plugin-*.test.mjs
node check-plugin-hosts.mjs
node pack-plugin.mjs
```

The host check needs Codex and Claude Code installed. It runs isolated local catalog installs, Claude's strict manifest validation and component inventory, and Codex app-server plugin/read. It does not sign in or invoke a model. The exporter requires zip and unzip. It verifies the archive's allowlisted file set and bytes at `plugin-dist/foundocs-VERSION.zip`. The archive is outside the npm package.

Change the version in [plugin.json](foundocs/plugin.json) for each release, including skill changes. Regenerate both compatibility manifests, shared references and the SHA-256 inventory via the build commands above. Keep plugin-specific binding, connection and helper guidance under [skills](foundocs/skills). Other generated references come from the installer's corresponding skills. Review generated diffs and run the complete npm tests before publishing.

Release the catalog commit to [foundocs/agent-kit](https://github.com/foundocs/agent-kit) first. Pin the full public commit and matching skills-manifest.json digest in the service before enabling standalone downloads. Avoid a moving branch in download URLs. Never use an npm release tag for a plugin-only change.

## Public directory review

Repository installation uses the catalogs directly. An official directory submission needs separate publisher review. The OpenAI archive declares OAuth metadata with client ID metadata discovery, the production MCP endpoint, release notes and draft review cases. It contains no private app IDs or credentials. For the review workflow use a dedicated test account with a sample project, one project rule and two documents under docs, release.md and onboarding.md. Include the release day in release.md. Exercise the five positive and three negative cases in the manifest and record the actual outcomes. For a video walkthrough, show installation, sign-in without credentials on screen, listing and selecting a project, reading those documents, and a request outside Foundocs.

Before submission confirm the verified developer identity, intended countries, commerce declarations, policy coverage, secure reviewer access and reviewer-visible video. Run directory checks against the exact package to be uploaded. Claude's optional directory validation also requires an owner-approved license. Repository validation and local installation do not grant public listing approval.
