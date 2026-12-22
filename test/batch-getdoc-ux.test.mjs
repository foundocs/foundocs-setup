import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { skillAssets, clientSkillRoots } from '../src/skill-assets.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

test('CLI points --batch on call or another command to context --batch', async () => {
  for (const args of [
    ['call', '--batch', '--root', '/tmp', '--client', 'codex'],
    ['call', '--root', '/tmp', '--client', 'codex', '--name', 'get_doc', '--batch'],
    ['tools', '--batch'],
  ]) {
    await assert.rejects(promisify(execFile)(process.execPath, [cli, ...args]), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      const result = JSON.parse(error.stderr);
      assert.equal(result.stage, 'input');
      assert.match(result.message, new RegExp('^--batch is not valid for ' + args[0] + '\\.'));
      assert.match(result.message, /foundocs context --root ROOT --client HOST --brief --batch -- "Q1" "Q2"/);
      return true;
    });
  }
  // context --batch keeps its own validation instead of the misdirected-option message.
  await assert.rejects(promisify(execFile)(process.execPath, [cli, 'context', '--batch']), error => {
    assert.doesNotMatch(error.stderr, /--batch is not valid for/);
    return true;
  });
});

test('installed skills name context --batch and document get_doc continuation rules', () => {
  for (const client of Object.keys(clientSkillRoots)) {
    const base = clientSkillRoots[client] + '/skills/foundocs/';
    const experimental = new Map(skillAssets(client, true).map(({ name, content }) => [name, content]));
    const entry = experimental.get(base + 'SKILL.md');
    assert.match(entry, /For 2–10 use context --batch -- "Q1" "Q2"/);
    assert.doesNotMatch(entry, /For 2–10 use --batch/);
    for (const preview of [false, true]) {
      const assets = new Map(skillAssets(client, preview).map(({ name, content }) => [name, content]));
      const operations = assets.get(base + 'references/document-operations.md');
      assert.ok(assets.get(base + 'SKILL.md').includes('document-operations'), client);
      assert.match(operations, /## Reading documents with get_doc/);
      assert.match(operations, /Check `ok` before reading `data` or `data\.bodyMarkdown`/);
      assert.match(operations, /`get_doc` requires `versionToken` whenever `offset > 0`/);
      assert.match(operations, /continue with `offset: nextOffset` plus that same `versionToken`/);
      assert.match(operations, /INVALID_INPUT` \/ `Continuation requires versionToken`, retry it with the `versionToken` from the first chunk/);
      assert.match(operations, /VERSION_CONFLICT`, restart from `offset: 0`/);
      assert.match(operations, /already returned the whole body \(`nextOffset` null\).*do not call `get_doc` again/s);
    }
  }
});
