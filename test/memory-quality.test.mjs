import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clientSkillRoots, skillAssets } from '../src/skill-assets.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

function checkCapture(knowledge, episode) {
  assert.match(knowledge, /supported (part|claims)/);
  assert.match(knowledge, /future (work|decision)/);
  assert.match(knowledge, /corrections and withdrawals/i);
  assert.match(knowledge, /[Vv]erify implementation, (deployment|release) and impact separately/);
  assert.match(episode, /only supported details needed (for future work|to resume work)/);
}

function checkGuidance(get) {
  checkCapture(get('foundocs-capture-knowledge/SKILL.md'), get('foundocs-capture-episode/SKILL.md'));
  const guide = name => get('foundocs/references/' + name + '.md');
  assert.match(guide('documents'), /only supported details needed for future work/);
  assert.match(guide('documents'), /same turn/);
  assert.match(guide('dreaming'), /every frozen target, even without a conflict.*lasting value and factual support/);
  const archive = guide('dream-archive');
  assert.match(archive, /mixes useful and stale.*preserve the useful passages/);
  assert.match(archive, /Missing proof alone.*retain the original/i);
  assert.match(archive, /no unique value would be lost/);
  assert.match(archive, /human approves/);
  // The isolated extractor only receives its batch instructions. The parent
  // checks the combined evidence before a recovered document can be written.
  const conversation = guide('dream-conversations');
  const batch = conversation.split('Ask the child for JSON')[1].split("Wait for the child's result")[0];
  assert.match(batch, /evidence-backed.*future decision/);
  assert.match(batch, /corrections, withdrawals.*outside this batch/);
  assert.match(batch, /empty findings array/);
  assert.match(conversation, /Before any automatic write.*lasting value and factual support.*without asserting a limit or rollout/);
}

for (const preview of [false, true]) {
  test('memory quality reaches each installed client, experimental=' + preview, () => {
    for (const [client, root] of Object.entries(clientSkillRoots)) {
      const files = new Map(skillAssets(client, preview).map(({ name, content }) => [name, content]));
      checkGuidance(path => files.get(root + '/skills/' + path));
    }
  });
}

test('OAuth plugin and Local capture preserve the same evidence boundary', () => {
  checkGuidance(path => read('plugins/foundocs/skills/' + path));
  const local = kind => read('local/skills/foundocs-local-capture-' + kind + '/SKILL.md');
  checkCapture(local('knowledge'), local('episode'));
});
