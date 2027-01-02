# Write and verify

Require canWrite and the listed tool. Use one fresh requestId UUID per mutation where supported. On an uncertain response check current state and retry only the identical payload with the same ID. On a changed payload use a new ID. Stop on IDEMPOTENCY_CONFLICT and compare the saved result.

## Create

Check active and archived matches first. Choose a unique .md path under docs/ with no empty, "." or ".." segments. Avoid INDEX.md. Use a real YYYY-MM-DD creation date and a reason. Include at most 20 user tags, excluding automatic category tags. Use [knowledge paths](../../foundocs-local-capture-knowledge/SKILL.md) where appropriate. Example input to `create_doc`, with illustrative values to replace:

```json
{"project_id":"{{PROJECT_ID}}","path":"docs/limits.md","title":"Limits","tldr":"The import limit applies per file.","tags":["import"],"bodyMarkdown":"Check the limit for each file before importing.","created":"2026-01-01","reason":"Document the verified import behavior","requestId":"812d18ad-02e8-40f0-be45-a158916de3e1"}
```

## Edit

Read the current document. Call `update_doc` with id, exact versionToken including any embedded quotes, requestId, reason and changes. Send only changed fields. Prefer changes.edits, an ordered list of 1–100 oldText/newText pairs. Each oldText must match once after earlier edits. For wholesale replacement read all pages first and use changes.bodyMarkdown alone for the text. Preserve userTags when updating tags. Re-read and reconcile on VERSION_CONFLICT, EDIT_AMBIGUOUS or EDIT_NOT_FOUND. Verify saved fields and relevant text. Use documentUrl unchanged.

## Artifacts and attachments

- Pair self-contained artifactHtml with equivalent bodyMarkdown on creation or inside changes. To revise, fetch the full source with `get_doc` format "html" from the active document and preserve the matching versionToken. Read the Markdown too. Keep both representations current. Verify the result through the same formats. Treat returned artifactUrl as local.
- Use `upload_image` with standard base64 without a data URL prefix for a PNG, JPEG, GIF or WebP. Use `upload_excalidraw` with a serialized scene JSON string in scene. Use only approved data, up to 1 MiB per upload before encoding. Supply a short single-line alt. Insert the returned markdown exactly. Never send raw files to a third party, expose private paths, or print encoded payloads in chat. If a file exceeds tool limits, report the limit.
