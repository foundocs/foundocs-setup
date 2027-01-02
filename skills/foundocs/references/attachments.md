## Interactive HTML artifacts

When the server advertises `artifactHtml` on `create_doc` and `update_doc`, submit a self-contained HTML document and its nonempty `bodyMarkdown` together. Include the chart values, conclusions and available interactions in the Markdown so readers can retrieve the meaning without executing scripts. Inline styles, scripts and embedded images work inside the sandbox. Bundle dependencies locally in the HTML. Use the returned artifact URL for the viewer.

Keep `artifactHtml` and `bodyMarkdown` each at most 1 MiB in UTF-8. The complete tool arguments serialized as JSON must fit in 2 MiB of UTF-8.

Check the live schema for the operation before including HTML. When unsupported, save new material as Markdown alone and mention any requested HTML that could not be saved. Never send unsupported fields or replace an existing artifact with a Markdown-only edit. Check that interactions work, match the Markdown examples, and remain legible on narrow screens. Keep illustrative controls local to the viewer.

Read Markdown normally. To edit existing HTML, explicitly request `format: "html"` on `get_doc` and follow the usual version-pinned pagination to assemble `artifactHtml`. Submit the full Markdown and HTML together in `changes`, with the observed version token. Metadata-only edits preserve both bodies.

## Excalidraw drawings

When the bridge advertises `upload_local_excalidraw`, pass the project ID, a project-local .excalidraw file and optional alt text. Insert the returned Markdown image reference in the document. Project readers can retrieve the original JSON. A reference included in a current public document makes the scene available to its readers. A fenced `excalidraw` block containing scene JSON also renders directly and follows the document's visibility.

## Document images

For a requested project image upload, prefer `upload_local_image` with the explicit project_id and filePath. Use the returned Markdown in the requested document. An image URL is public even when the document is private. Remote-only clients can use `upload_image` as described by its discovered schema.
