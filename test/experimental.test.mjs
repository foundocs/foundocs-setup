import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { projectTools } from '../src/project-tools.mjs';
import { skillAssets, clientSkillRoots } from '../src/skill-assets.mjs';

const id = 'a121a121-4b92-45ca-9d85-b71875effbd2';
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'foundocs mode '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'foundocs.json');
  const raw = () => readFile(file, 'utf8');
  const mode = (...args) => projectTools('experimental', [...args, '--root', root]);
  return { root, file, raw, mode };
}

test('the standalone CLI toggles only the bound flag, without installation or authentication', async t => {
  const { root, file, raw } = await fixture(t);
  const invoke = async (...args) => JSON.parse((await promisify(execFile)(process.execPath,
    [cli, 'experimental', 'mode', ...args, '--root', root])).stdout);
  const text = '{\r\n\t"project_id": "' + id + '",\r\n\t"nested": {"experimental": false, "id": 9007199254740993}\r\n}\r\n';
  await writeFile(file, text, { mode: 0o600 });
  assert.deepEqual(await invoke('상태'), { ok: true, experimental: false, changed: false });
  assert.equal(await raw(), text);
  assert.deepEqual(await invoke('켜줘'), { ok: true, experimental: true, changed: true });
  const enabled = text.replace('\r\n}\r\n', ',\r\n\t"experimental": true\r\n}\r\n');
  assert.equal(await raw(), enabled);
  const before = await stat(file);
  if (process.platform !== 'win32') assert.equal(before.mode & 0o777, 0o600);
  assert.equal((await invoke('on')).changed, false);
  assert.equal((await stat(file)).ino, before.ino);
  assert.deepEqual(await invoke('꺼줘'), { ok: true, experimental: false, changed: true });
  assert.equal(await raw(), enabled.replace('true', 'false'));
});

test('only the top-level member changes, including escaped keys and non-boolean defaults', async t => {
  const { file, mode, raw } = await fixture(t);
  for (const value of ['"true"', '1', 'null', '{"experimental":true,"x":["},\\""]}', '[{}, 2]']) {
    const text = '{"experimentalKey":"experimental","\\u0065xperimental" : '+value+'  , "project_id":"'+id+'"}';
    await writeFile(file, text);
    assert.equal((await mode('status')).experimental, false);
    assert.equal((await mode('off')).changed, true);
    assert.equal(await raw(), text.replace(' : '+value, ' : false'));
  }
});

test('refuse ambiguous requests, invalid bindings, locks, symlinks and parent fallback', async t => {
  const { root, file, mode, raw } = await fixture(t);
  const valid = JSON.stringify({ project_id: id });
  for (const text of ['{', '[]', '{}', '{"project_id":"bad"}',
    '{"experimental":true,"experimental":false,"project_id":"'+id+'"}']) {
    await writeFile(file, text);
    await assert.rejects(mode('on'));
    assert.equal(await raw(), text);
  }
  await writeFile(file, valid);
  for (const args of [[], ['mode'], ['true'], ['on','off'], ['켜줘?'], ['on','--root',root]]) {
    await assert.rejects(mode(...args));
  }
  const sub = join(root, 'sub');
  await mkdir(sub);
  const enable = () => projectTools('experimental', ['on', '--root', sub]);
  await assert.rejects(enable(), /Missing foundocs/);
  if (process.platform !== 'win32') {
    await symlink(file, join(sub, 'foundocs.json'));
    await assert.rejects(enable(), /regular file/);
  }
  await writeFile(file+'.lock', 'occupied');
  await assert.rejects(mode('on'), /lock/);
  assert.equal((await mode('status')).experimental, false);
  assert.equal(await readFile(file+'.lock', 'utf8'), 'occupied');
  assert.equal(await raw(), valid);
});

test('standard and preview skills both map explicit mode requests to the pinned command', () => {
  for (const client of Object.keys(clientSkillRoots)) {
    for (const preview of [false, true]) {
      const entry = skillAssets(client, preview).find(asset => asset.name.endsWith('/foundocs/SKILL.md')).content;
      assert.match(entry, /experimental mode 켜줘.*꺼줘.*ignore quotes.*\d+\.\d+\.\d+ experimental on\|off --root ROOT.*status/);
    }
  }
});

test('batch rejects invalid input and requires explicit experimental brief before connecting', async t => {
  const { root, file } = await fixture(t);
  const batch = (...args) => projectTools('context', ['--root',root,'--batch',...args],undefined,true);
  for (const experimental of [false,'true',true]) {
    await writeFile(file, JSON.stringify({project_id:id,experimental}));
    if (experimental !== true) await assert.rejects(batch('--brief','one','two'),/Experimental --batch/);
    for (const args of [['one'],['--brief'],['--brief','--standard','one'],['--brief','one','  '],['--brief',...Array(11).fill('q')],['--brief','😀'.repeat(513)]])
      await assert.rejects(batch(...args),/Experimental --batch/);
  }
});

test('CLI reports invalid arguments without echoing private values', async () => {
  for (const [args, expected] of [
    [['context', '--typo=private-value'], /Unknown option --typo/],
    [['call', '--json'], /value for --json/],
    [['call', 'private-value'], /positional/],
    [['workspace', 'list', '--typo=private-value'], /Unknown option --typo/],
  ]) {
    await assert.rejects(promisify(execFile)(process.execPath, [cli, ...args]), error => {
      assert.equal(error.code, 1);
      assert.equal(error.stdout, '');
      assert.doesNotMatch(error.stderr, /private-value/);
      const result = JSON.parse(error.stderr);
      assert.equal(result.stage, 'input');
      assert.match(result.message, expected);
      return true;
    });
  }
});
