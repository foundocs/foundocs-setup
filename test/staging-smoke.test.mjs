import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stagingInput } from '../eval/staging-smoke.mjs';

const input = { version: 1, projectId: 'project', code: 'test_only_secret',
  exchangeUrl: 'https://api.staging.foundocs.com/api/setup/exchange', mcpUrl: 'https://api.staging.foundocs.com/mcp' };

test('only project codes with both exact staging URLs can reach the installation step', () => {
  assert.equal(stagingInput(input).client, 'generic');
  assert.equal(stagingInput({ ...input, client: 'codex' }).client, 'codex');
  for (const change of [{ version: 2 }, { projectId: null }, { code: '' },
    { exchangeUrl: input.exchangeUrl.replace('staging.', '') }, { mcpUrl: input.mcpUrl.replace('staging.', '') },
    { mcpUrl: input.mcpUrl + '?test' }, { exchangeUrl: input.exchangeUrl.replace('.com', '.com.example') }]) {
    assert.throws(() => stagingInput({ ...input, ...change }));
  }
});

test('a rejected input never echoes a connection code or starts npm', () => {
  const file = fileURLToPath(new URL('../eval/staging-smoke.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [file, 'probe.tgz'], { encoding: 'utf8', env: { PATH: '' },
    input: JSON.stringify({ ...input, mcpUrl: 'https://api.foundocs.com/mcp' }) });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Staging check failed/);
  assert.ok(!result.stderr.includes(input.code));
});
