import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { episodeHookCommand } from '../src/setup.mjs';

function run(command, cwd, event) {
  const [shell, ...args] = command.split(' ');
  assert.equal(shell, 'powershell.exe');
  assert.deepEqual(args.slice(0, -1), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
  const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
  // Windows PowerShell 5.1 consumes embedded double quotes in native arguments.
  assert.ok(!script.includes('"'), 'node -e must not depend on embedded double quotes');
  const options = { cwd, input: JSON.stringify({ hook_event_name: event }), encoding: 'utf8', timeout: 10000 };
  const result = process.platform === 'win32'
    ? spawnSync(shell, args, options)
    : spawnSync(process.execPath, [...script.matchAll(/'((?:[^']|'')*)'/g)].slice(1).map(m => m[1].replaceAll("''", "'")), options);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

for (const client of ['claude', 'codex']) test(client + ': Windows hooks pass arguments, stdin and the guarded project root', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "foundocs ' hook ")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, 'nested');
  const scripts = join(root, client === 'claude' ? '.claude' : '.agents', 'skills/foundocs/scripts');
  await mkdir(cwd);
  await mkdir(scripts, { recursive: true });
  const projectId = randomUUID();
  await writeFile(join(root, 'foundocs.json'), JSON.stringify({ project_id: projectId }));
  // The real journal intentionally skips Windows. Observe entry to the helper instead.
  await writeFile(join(scripts, 'episode-checkpoint.mjs'), [
    "import { readFileSync } from 'node:fs';",
    "const event = JSON.parse(readFileSync(0, 'utf8')).hook_event_name;",
    "console.log(JSON.stringify([event, ...process.argv.slice(2)]));",
  ].join('\n'));
  const command = episodeHookCommand(client, projectId, 'win32');
  for (const event of ['UserPromptSubmit', 'Stop']) {
    assert.deepEqual(JSON.parse(run(command, cwd, event)), [event, 'hook', '--root', root]);
  }
  assert.equal(run(episodeHookCommand(client, randomUUID(), 'win32'), cwd, 'Stop'), '');
  await mkdir(join(cwd, '.git'));
  assert.equal(run(command, cwd, 'Stop'), '');
});
