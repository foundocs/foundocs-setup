import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { clientSkillRoots, skillAssets } from '../src/skill-assets.mjs';

test('installed entry covers normal rules without the exception guide', () => {
  for (const client of Object.keys(clientSkillRoots)) {
    const assets = new Map(skillAssets(client).map(({name, content}) => [name, content]));
    const base = clientSkillRoots[client] + '/skills/foundocs/';
    const entry = assets.get(base + 'SKILL.md');
    assert.match(entry, /\d+\.\d+\.\d+ context --root ROOT --client HOST --compact/);
    assert.match(entry, /get_rules_index.*rootRules.*get_docs.*cursors.*null descriptions/);
    assert.match(entry, /report_retrieval_evaluations.*taskId.*retrievalId.*requestId/);
    assert.match(entry, /explicit user request/);
    // Byte ceilings catch accidental inlining without a tokenizer at installation time.
    for (const [file, budget] of Object.entries({
      'SKILL.md': 2200,
      'references/lookup.md': 2400,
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
    const assets = new Map(skillAssets(client).map(({name,content}) => [name,content]));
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
