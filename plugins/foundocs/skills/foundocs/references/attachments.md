## Interactive HTML artifacts

When the server advertises `artifactHtml` on `create_doc` and `update_doc`, submit a self-contained HTML document and its nonempty `bodyMarkdown` together. Include the chart values, conclusions and available interactions in the Markdown so readers can retrieve the meaning without executing scripts. Inline styles, scripts and embedded images work inside the sandbox. Bundle dependencies locally in the HTML. Use the returned artifact URL for the viewer.

Keep `artifactHtml` and `bodyMarkdown` each at most 1 MiB in UTF-8. The complete tool arguments serialized as JSON must fit in 2 MiB of UTF-8.

Check the live schema for the operation before including HTML. When unsupported, save new material as Markdown alone and mention any requested HTML that could not be saved. Never send unsupported fields or replace an existing artifact with a Markdown-only edit. Check that interactions work, match the Markdown examples, and remain legible on narrow screens. Keep illustrative controls local to the viewer.

Read Markdown normally. To edit existing HTML, explicitly request `format: "html"` on `get_doc` and follow the usual version-pinned pagination to assemble `artifactHtml`. Submit the full Markdown and HTML together in `changes`, with the observed version token. Metadata-only edits preserve both bodies.

## Images and Excalidraw

Use upload_image or upload_excalidraw with the selected project_id and only authorized content. For local paths, follow [local helpers](local-helpers.md). Insert the returned Markdown. An image URL is public even when the document is private. Explain that exposure before uploading. Excalidraw readers can retrieve scene JSON. Check for hidden private data and disclose the audience before sharing.
