## Write one coherent story

An episode should read like one story, diary entry or short retrospective. Its value is the context and change a future reader can understand, not proof that the agent ran commands. Let the reader follow what was awkward or needed attention, what was chosen and changed, and what that means now. Use only facts and reasons supported by the task; do not fabricate emotions, dialogue, user reactions, metrics or a dramatic lesson. A small work package may deserve a short story once its delivery boundary is reached; individual steps within it do not each deserve a story.

- Give the episode a title about the change or insight, rather than a ticket, commit or test result.
- Put a short plain-language TL;DR in `summary[0]`, so the list preview conveys the story. For a work-delivery episode the entire summary remains 2–4 Markdown blocks, each within the live tool's character limit.
- Use `##` or `###` headings for meaningful parts of the story and blank lines between paragraphs. Use bullet lists for parallel changes or observations. A block can contain a heading, prose and a list; blocks are not restricted to single sentences. Do not force every episode into the same headings or a chronological activity log.
- Explain concrete changes through the experience they affect. Keep relevant uncertainty or unfinished scope in plain language, and use the structured status/remainingWork fields accurately.
- Omit test-pass counts, commit hashes, command names, build logs and checklist receipts from narrative prose by default. Keep required artifact and verification references in `event.evidence` (and relevant content links in `event.links`). Include a technical detail in prose only when it is the subject of the story or essential to understanding the change.

For a sidebar UX change, a narrative could look like this when supported by the task:

```markdown
The sidebar now separates choosing a workspace from finding a project. What began as a request for a clearer project list also helped simplify the menu hierarchy.

## Giving each choice its own place

The old switcher mixed workspaces and projects, so the design gave them separate places:

- A workspace-only switcher at the top.
- A project list directly underneath, with pages for longer lists.
- A persistent workspace settings button at the bottom.

## Removing a label that no longer helped

Once the projects were visible, another “Project” heading above Overview and Episodes felt redundant. Removing it let those two entries read as the project's starting points while the other groups kept their meaning. The development and merge are complete; this account does not claim a production rollout.
```

This illustrates narrative flow and Markdown, not mandatory wording or sections. Do not copy its facts to another task. The PR, checks and exact revision belong in the evidence fields rather than being appended as an audit block.
