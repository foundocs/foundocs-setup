import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode } from 'gpt-tokenizer';
import { readFileSync } from 'node:fs';
import { instructions } from '../src/setup.mjs';
import { dirname, join } from 'node:path';
import { clientSkillRoots, skillAssets, experimentalSearch } from '../src/skill-assets.mjs';

test('installed entry covers normal rules without the exception guide', () => {
  for (const client of Object.keys(clientSkillRoots)) {
    const assets = new Map(skillAssets(client, true).map(({name, content}) => [name, content]));
    const base = clientSkillRoots[client] + '/skills/foundocs/';
    const entry = assets.get(base + 'SKILL.md');
    assert.match(entry, /\d+\.\d+\.\d+ context --root ROOT --client HOST --compact --brief/);
    assert.doesNotMatch(entry, /\$HOME|\$\{FOUNDOCS_SETUP_HOME/);
    assert.match(entry, /cliPath/);
    assert.match(entry, /firstAuthorBot.*v1.*actor.name.*get_episode_revisions/);
    const configuration = assets.get(base + 'references/configuration.md');
    assert.match(configuration, /action "suggest".*host.*Cursor/)
    assert.match(configuration, /configured is true.*Wait for explicit consent/)
    assert.match(configuration, /onboard --root ROOT --client HOST/);
    assert.match(configuration, /Subagents.*asBot.*client-scoped/);
    assert.match(configuration, /firstAuthorBot.*omitted.*get_episode_revisions/);
    assert.match(entry, /Before changes or review.*reuse or run `call --rules --session-id UUID`/);
    assert.match(entry, /get_rules_index.*rootRules.*get_docs.*cursors.*null descriptions/);
    assert.match(entry, /explicit user request/);
    assert.match(entry, /weak keyword.*--standard/);
    // Byte ceilings catch accidental inlining without a tokenizer at installation time.
    for (const [file, budget] of Object.entries({
      'SKILL.md': 2200,
      'references/lookup.md': 3000,
      'references/documents.md': 3700,
      '../foundocs-capture-episode/SKILL.md': 1750,
      '../foundocs-capture-knowledge/SKILL.md': 1500,
    })) {
      const path = join(base, file);
      const body = assets.get(path);
      assert.ok(Buffer.byteLength(body) < budget, path);
      for (const [, relative] of body.matchAll(/\]\(([^)#]+)/g)) {
        assert.ok(assets.has(join(dirname(path), relative)), relative);
      }
    }
    assert.match(assets.get(base + 'references/documents.md'), /linked original.*approval.*global.md/);
    assert.match(assets.get(base + 'references/global.md'), /expectedGlobalVersionToken.*counterpartVersionToken/);
  }
});

test('deferred guides and capture skills remain resolvable in every installed layout', () => {
  for (const client of Object.keys(clientSkillRoots)) {
    const assets = new Map(skillAssets(client, true).map(({name,content}) => [name,content]));
    const base = clientSkillRoots[client]+'/skills/foundocs/';
    const skill = assets.get(base+'SKILL.md');
    for (const name of ['documents','document-operations','attachments','recall','configuration','dreaming']) {
      assert.ok(skill.includes(name) && assets.has(base+'references/'+name+'.md'));
    }
    for (const name of ['foundocs-capture-knowledge','foundocs-capture-episode']) {
      assert.ok(skill.includes(name) && assets.has(join(base,'..',name,'SKILL.md')));
    }
    assert.match(skill,/--known-rules STAMP.*visible rows and policies.*index only/);
    assert.match(assets.get(base+'references/configuration.md'),/foundocs\.ps1/);
  }
});

test('only the exact top-level boolean activates experiments', () => {
  assert.equal(experimentalSearch({ experimental: true }), true);
  for (const value of [null, undefined, false, 0, 1, 'true', 'false', '1', [true], { search: true }]) {
    assert.equal(experimentalSearch({ experimental: value }), false);
  }
  for (const binding of [null, {}, { search: { experimental: true } }, Object.create({ experimental: true })]) {
    assert.equal(experimentalSearch(binding), false);
  }
  for (const client of Object.keys(clientSkillRoots)) {
    const stable = skillAssets(client);
    assert.ok(!stable.some(asset => asset.name.endsWith('/references/global.md')));
    const entry = stable.find(asset => asset.name.endsWith('/foundocs/SKILL.md')).content;
    assert.match(entry, /context --root ROOT --client HOST --compact --brief -- "QUESTION"/);
    assert.doesNotMatch(entry, /top-level experimental=true/);
    assert.match(entry, /get_project_context/);
    assert.doesNotMatch(entry, /\$HOME|\$\{FOUNDOCS_SETUP_HOME/);
    assert.match(entry, /cliPath/);
  }
});

function checkReadPolicy(text, name) {
  assert.match(text, /readEvaluationPolicy from get_rules_index.*overrides? static .*read evaluation rules in skills, AGENTS\.md and tool descriptions/, name);
}

for (const preview of [false, true]) {
  const layout = preview ? 'experimental' : 'standard';
  test(`FOU-500 / @DDT-18: ${layout} directory titles respect server capabilities and user names`, () => {
    const assets = new Map(skillAssets('codex', preview).map(({ name, content }) => [name, content]));
    const read = path => assets.get('.agents/skills/' + path).replaceAll('`', '');
    const refs = 'foundocs/references/';
    for (const path of [refs + 'documents.md', 'foundocs-capture-knowledge/references/writing-guide.md',
      'foundocs-initial-import/SKILL.md']) {
      assert.match(read(path), /document-operations\.md#directory-display-titles/, path);
    }
    const operations = read(refs + 'document-operations.md').split('## Directory display titles')[1].split('## ')[0];
    assert.match(operations, /Only when .*advertised create_doc input schema includes directoryTitles/);
    assert.match(operations, /directoryTitles: \[\{ directory, title \}\].*new parent directories.*same call.*zero extra calls/);
    assert.match(operations, /initial sync.*only on the first document/);
    assert.match(operations, /explicit directory name.*primary conversation language.*most common language of document titles in that directory.*English/);
    assert.match(operations, /auth → “인증”.*session-expiry → “세션 만료”.*api-design → “API Design”.*English proper nouns and technical terms/);
    assert.match(operations, /Outside Dreaming.*move_docs.*list_directory_titles.*set_directory_titles.*only when advertised/);
    assert.match(operations, /older servers omit unsupported fields and calls and continue document creation/);

    const dream = read(refs + 'dreaming.md');
    assert.match(dream, /## Folder organization review[^#]+## Directory display titles/);
    const step = dream.split('## Directory display titles')[1].split('## ')[0];
    assert.match(step, /minimal.*dream_memory begin.*directoryTitlesSupported: true or .*advertises list_directory_titles/);
    assert.match(step, /only advertised tools and actions.*older servers skip unsupported calls and continue Dreaming/);
    assert.match(step, /list_directory_titles with untitledOnly: true.*dream_memory with action: "set_directory_titles" only when that action is advertised/s);
    assert.match(step, /apply immediately.*owner can revert/);
    for (const section of [operations, step]) {
      assert.match(section, /Skip docs\/knowledge, docs\/knowledge\/decisions, docs\/knowledge\/learnings and docs\/knowledge\/rules/);
      assert.match(section, /Fill only empty titles.*never overwrite user-set titles/i);
    }
  });

  test(`FOU-432: ${layout} entry shows how to read missing lines after context`, () => {
    const entry = skillAssets('codex', preview).find(asset => asset.name.endsWith('/foundocs/SKILL.md')).content;
    const example = entry.match(/^("SETUP\/bin\/foundocs" \d+\.\d+\.\d+) context --root ROOT --client HOST .*"QUESTION"\n(# .*?)\n(.+)$/m);
    assert.ok(example, 'expected search, substitution instructions and follow-up call');
    const [, cli, instructions, call] = example;
    assert.match(instructions, /Adjust lines.*context taskId and PATH.*foundocs\.json project_id/);
    const prefix = cli + " call --root ROOT --client HOST --compact --name explore_docs --json '";
    assert.ok(call.startsWith(prefix) && call.endsWith("'"));
    const args = JSON.parse(call.slice(prefix.length, -1));
    assert.equal(args.project_id, 'PROJECT');
    assert.equal(args.taskId, 'TASK');
    assert.match(args.command, /^sed -n [1-9]\d*,[1-9]\d*p "PATH"$/);
    assert.doesNotMatch(entry, /readId/i, 'a different range is a new read');
    assert.match(entry, /lookup.*for gaps.*ratings/);
    assert.match(entry, /documents.*(?:for edits|at discussion close)/);
  });

  test(`LBR-12: ${layout} skill batches reads according to server policy and input schema`, () => {
    const assets = new Map(skillAssets('codex', preview).map(({ name, content }) => [name, content]));
    const base = '.agents/skills/foundocs/';
    const entry = assets.get(base + 'SKILL.md');
    const lookup = assets.get(base + 'references/lookup.md');
    assert.ok(encode(entry).length <= (preview ? 520 : 580), 'entry token budget');
    assert.ok(encode(lookup).length <= (preview ? 650 : 800), 'lookup token budget');
    assert.ok(encode(assets.get(base + 'references/project-work.md')).length <= (preview ? 600 : 700), 'project work token budget');
    checkReadPolicy(entry, layout);
    checkReadPolicy(lookup, layout);
    for (const text of [entry, lookup]) {
      assert.match(text, /Never evaluate per read during exploration/);
      assert.doesNotMatch(text, /\ball`?\s*\(default\)/i);
    }
    assert.match(entry, /report_retrieval_evaluations once at task end/);
    assert.match(lookup, /Always evaluate when the user explicitly asks/);
    assert.match(lookup, /`all`.*each delivered read you can judge.*beneficial or not_beneficial/);
    assert.match(lookup, /`helpful_only`.*only reads that helped as beneficial.*others unrated/);
    assert.match(lookup, /`off`.*skip list_pending_retrievals and evaluation submissions/);
    assert.ok(lookup.indexOf('readEvaluationPolicy') < lookup.indexOf('list_pending_retrievals'));
    assert.match(lookup, /At task end, submit one batch.*input schema.*report_retrieval_evaluations.*taskId/);
    const modern = lookup.split('\n').find(line => line.startsWith('- New server'));
    const legacy = lookup.split('\n').find(line => line.startsWith('- Legacy server'));
    assert.match(modern, /path\/contentId and top-level compact.*taskId.*one top-level batch requestId.*compact: true/);
    assert.match(modern, /verdict.*either path or contentId/);
    assert.match(modern, /Omit reason.*short reason.*not_beneficial.*corrections/);
    assert.match(modern, /list_pending_retrievals only to recover IDs after reconnecting/);
    assert.match(legacy, /no path\/contentId or compact.*list_pending_retrievals.*then report_retrieval_evaluations/);
    assert.match(legacy, /retrievalId, fresh UUID requestId, verdict and reason per item/);
    assert.match(lookup, /Retry uncertain responses with the same batch requestId and payload/);
  });
}

function checkPolicy(text, name) {
  const rule = text.replaceAll('`', '').replace(/\s+/g, ' ');
  checkReadPolicy(rule, name);
  assert.match(rule, /recordingPolicy.*dreamingPolicy.*get_rules_index, get_project_context or dream_memory override static recording/, name);
  assert.match(rule, /episodes\.enabled=false in foundocs\.json or FOUNDOCS_EPISODES=off always disables episodes/, name);
}

test('the managed prompt gates all Foundocs work before loading policy details', () => {
  for (const client of Object.keys(clientSkillRoots)) {
    const block = instructions(client);
    // Claude keeps recall in CLAUDE.md. Other hosts add one 28-token fallback rule.
    assert.ok(encode(block).length <= (client === 'claude' ? 185 : 213), client);
    assert.match(block, /^## Foundocs\s+- Skip Foundocs for self-contained work.*No setup, calls or logging/);
    assert.match(block, /Information only.*get_doc or search directly.*Skip rules, overview and updates unless requested.*Stop when answered/);
    assert.match(block, /server policies and local opt-outs/);
    assert.match(block, /feature start and before commits.*durable knowledge.*local handoff/);
    assert.doesNotMatch(block, /Before requested project work|Before the completion reply|get_rules_index|get_project_context/);
    for (const preview of [false, true]) {
      const assets = new Map(skillAssets(client, preview).map(({ name, content }) => [name, content]));
      const base = clientSkillRoots[client] + '/skills/foundocs/';
      const entry = assets.get(base + 'SKILL.md');
      checkPolicy(entry, base);
      assert.match(entry, /Skip self-contained work.*recording is due/);
      assert.match(entry, /Information only.*Skip rules, overview and updates unless requested.*get_doc/);
      assert.match(entry, /Omit --session-id for lookups/);
      assert.match(entry, /Before changes or review.*FOUNDOCS\.md.*get_rules_index/);
      const command = entry.split('\n').find(line => line.includes(' context --root'));
      assert.match(command, /--client HOST --compact --brief -- "QUESTION"/);
      assert.doesNotMatch(command, /--session-id|--rules/);
      assert.match(assets.get(base + 'references/updates.md'), /information-only lookups omit/);
      assert.match(assets.get(base + 'references/project-work.md'), /targeted document question alone needs no index/);
      for (const [,path] of block.matchAll(/\]\(([^)]+)\)/g)) assert.ok(assets.has(path), path);
    }
  }
  for (const preview of [false, true]) {
    const assets = new Map(skillAssets('codex', preview).map(({ name, content }) => [name, content]));
    const paths = ['foundocs-capture-knowledge/SKILL.md', 'foundocs-capture-episode/SKILL.md', 'foundocs/references/dreaming.md'];
    for (const path of paths) {
      checkPolicy(assets.get('.agents/skills/' + path), (preview ? 'experimental ' : 'standard ') + path);
    }
  }
});

for (const preview of [false, true]) test(`direct MCP lookup guidance ships for every ${preview ? 'experimental' : 'standard'} client`, () => {
  for (const [client, prefix] of Object.entries(clientSkillRoots)) {
    const assets = new Map(skillAssets(client, preview).map(({ name, content }) => [name, content]));
    const base = prefix + '/skills/foundocs/';
    const entry = assets.get(base + 'SKILL.md');
    const lookup = assets.get(base + 'references/lookup.md');
    assert.match(entry, /[Uu]nclear source.*Prefer .*context --compact --brief.*over search_docs\/search_episodes/);
    for (const text of [entry, lookup]) assert.match(text, /One original: get_doc\. Several confirmed: prefer get_docs\./);
    assert.match(lookup, /view: "preview".*\nOne original:.*\(document-operations.md\)/);
    assert.match(lookup, /Reuse .*\(mcp-examples.md\).*unfamiliar options.*version changes.*only inputSchema/);
    const examples = assets.get(base + 'references/mcp-examples.md');
    assert.match(examples, /tools --root ROOT --client HOST --name TOOL --compact/);
    const discovery = assets.get(base + 'references/project-work.md');
    assert.match(discovery, /tools --root ROOT --client HOST --name TOOL --compact/);
    assert.match(entry, /call --overview/);
    assert.match(discovery, /call --overview/);
    assert.match(discovery, /index-v3.*index-v2.*index.*omit.*view/i);
    assert.match(discovery, /references\.projects/);
    assert.match(discovery, /references\.documents.*5.*across/i);
    assert.match(discovery, /scopedPath.*scope: "references"/);
    assert.match(assets.get(base + 'references/documents.md'), /call --overview/);
    for (const [, relative] of examples.matchAll(/\]\(([^)#]+)/g)) assert.ok(assets.has(base + 'references/' + relative));
    const calls = Object.fromEntries([...examples.matchAll(/^## (\w+)\n[^#]*?```json\n(.*?)\n```/gm)]
      .map(([, tool, json]) => [tool, JSON.parse(json)]));
    assert.match(entry, /execute_read.*references\/mcp-examples.md/);
    assert.deepEqual(Object.keys(calls.execute_read).sort(), ['code', 'project_id']);
    assert.equal(calls.execute_read.project_id, 'PROJECT');
    const program = calls.execute_read.code;
    assert.doesNotMatch(program, /project_id|scope:/);
    assert.match(program, /await fd\.get_doc\(.*taskId:'TASK',readId:'READ1'.*await fd\.search_docs\(.*query:d.title.*taskId:'TASK',readId:'READ2'/);
    assert.match(examples, /older servers.*direct calls.*Current project only/);
    assert.match(examples, /data\.reads.*error\.details\.reads.*retrievals/);
    assert.ok(encode(examples.split('## execute_read')[1]).length <= 300, 'deferred Code Mode example budget');
    assert.deepEqual(calls.get_project_context, { project_id: 'PROJECT', view: 'index-v3' });
    assert.deepEqual(calls.get_doc, {
      project_id: 'PROJECT', scope: 'references', path: 'projects/style/docs/guide.md',
      taskId: 'TASK', readId: 'READ', purpose: 'Verify the style guide',
    });
    assert.deepEqual(calls.search_docs, { project_id: 'PROJECT', query: 'retention', view: 'preview' });
    assert.deepEqual(calls.get_docs, { project_id: 'PROJECT', taskId: 'TASK', readId: 'READ',
      purpose: 'Verify retention limits', items: [{ id: 'A' }, { id: 'B' }] });
    assert.deepEqual(calls.report_retrieval_evaluations, { project_id: 'PROJECT', taskId: 'TASK', requestId: 'BATCH',
      compact: true, items: [{ contentId: 'A', verdict: 'beneficial' }, { contentId: 'B', verdict: 'not_beneficial' }] });
    assert.match(examples, /Previews record no retrievals/);
    assert.match(examples, /nextOffset.*offset.*versionToken.*Reuse data.readId/);
    assert.match(examples, /data.retrievals.*contentId \+ version.*item.data.id \+ version.*retrievalId/);
    assert.match(examples, /data.summary.*evaluated,beneficial,notBeneficial/);
  }
});

test('graph requests use the connected project and defer analysis instructions in both layouts', () => {
  for (const client of Object.keys(clientSkillRoots)) {
    assert.match(instructions(client), /Foundocs.*organizes graphs/);
    for (const preview of [false, true]) {
      const files = new Map(skillAssets(client, preview).map(({ name, content }) => [name, content]));
      const base = clientSkillRoots[client] + '/skills/foundocs/';
      const entry = files.get(base + 'SKILL.md');
      assert.match(entry, /Organize graph.*references\/graph.md/);
      assert.doesNotMatch(entry, /get_topic_map_context/);
      const guide = files.get(base + 'references/graph.md');
      assert.match(guide, /관계도 정리해줘.*Organize the graph.*connected project.*project_id/);
      assert.match(guide, /Do not start Dreaming.*edit documents/);
      assert.match(guide, /get_topic_map_context.*skipIfFresh:true.*current.*stop without reading summaries or writing.*nextOffset/);
      assert.match(guide, /organize_topic_map.*requestId.*analysis.*snapshot.*groups.*relations.*reason/);
      assert.match(guide, /VERSION_CONFLICT.*reassess/);
    }
  }
});

test('FOU-671: both npm layouts and the OAuth plugin distinguish an explicit author switch from onboarding', () => {
  const installed = [false, true].map(preview => {
    const files = new Map(skillAssets('codex', preview).map(({ name, content }) => [name, content]));
    return path => files.get('.agents/skills/foundocs/' + path);
  });
  const plugin = path => readFileSync(new URL('../plugins/foundocs/skills/foundocs/' + path, import.meta.url), 'utf8');
  for (const read of [...installed, plugin]) {
    assert.match(read('SKILL.md'), /description: .*bot profile/);
    const guide = read('references/configuration.md').split('### Change the author on request')[1].split('\n##')[0];
    assert.match(guide, /even if configured is true.*Wait for explicit consent/);
    assert.match(guide, /own name again.*`clear`.*defaultProfile is null/);
    assert.match(guide, /action "suggest" with purpose "switch" if advertised.*action "list" and still ask/);
    assert.match(guide, /conversation language.*John의 Claude Code.*John’s Codex.*existing profiles.*another name/);
    assert.match(guide, /matching existing profile by ID.*approved new name.*useNow:true/);
  }
});
