import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode } from 'gpt-tokenizer';
import { instructions } from '../src/setup.mjs';
import { dirname, join } from 'node:path';
import { clientSkillRoots, skillAssets, experimentalSearch } from '../src/skill-assets.mjs';

test('installed entry covers normal rules without the exception guide', () => {
  for (const client of Object.keys(clientSkillRoots)) {
    const assets = new Map(skillAssets(client, true).map(({name, content}) => [name, content]));
    const base = clientSkillRoots[client] + '/skills/foundocs/';
    const entry = assets.get(base + 'SKILL.md');
    assert.match(entry, /\d+\.\d+\.\d+ context --root ROOT --client HOST --compact/);
    assert.doesNotMatch(entry, /\$HOME|\$\{FOUNDOCS_SETUP_HOME/);
    assert.match(entry, /cliPath/);
    assert.match(entry, /firstAuthorBot.*v1.*actor.name.*get_episode_revisions/);
    const configuration = assets.get(base + 'references/configuration.md');
    assert.match(configuration, /onboard --root ROOT --client HOST/);
    assert.match(configuration, /Subagents.*asBot.*client-scoped/);
    assert.match(configuration, /firstAuthorBot.*omitted.*get_episode_revisions/);
    assert.match(entry, /Run `call --rules --session-id UUID` separately/);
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
    assert.match(skill,/--known-rules STAMP.*index only/);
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
    assert.doesNotMatch(entry, /--compact|--brief|--known-rules/);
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
  test(`LBR-12: ${layout} skill batches reads according to server policy and input schema`, () => {
    const assets = new Map(skillAssets('codex', preview).map(({ name, content }) => [name, content]));
    const base = '.agents/skills/foundocs/';
    const entry = assets.get(base + 'SKILL.md');
    const lookup = assets.get(base + 'references/lookup.md');
    assert.ok(encode(entry).length <= (preview ? 520 : 700), 'entry token budget');
    assert.ok(encode(lookup).length <= (preview ? 650 : 1150), 'lookup token budget');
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

test('AGENTS.md and installed skills prioritize server policy and local episode opt-outs', () => {
  for (const client of Object.keys(clientSkillRoots)) {
    const block = instructions(client);
    assert.ok(block.length < 1200, client);
    checkPolicy(block, client + ' AGENTS.md');
  }
  for (const preview of [false, true]) {
    const assets = new Map(skillAssets('codex', preview).map(({ name, content }) => [name, content]));
    const paths = ['foundocs-capture-knowledge/SKILL.md', 'foundocs-capture-episode/SKILL.md', 'foundocs/references/dreaming.md'];
    if (preview) paths.push('foundocs/SKILL.md');
    for (const path of paths) {
      checkPolicy(assets.get('.agents/skills/' + path), (preview ? 'experimental ' : 'standard ') + path);
    }
  }
});
