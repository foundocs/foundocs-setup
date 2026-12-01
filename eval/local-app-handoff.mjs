// Real Codex turns, a packed workspace installer and the product's disposable HTTP/DB fixture.
// The observer reads the persisted records. Only the host under test may write them.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const product = process.env.FOUNDOCS_PRODUCT_DIR;
const tarball = process.env.SETUP_CHECK_PACKAGE;
assert.ok(process.env.FOUNDOCS_HANDOFF_LIVE === '1' && product && tarball?.endsWith('.tgz'),
  'Set FOUNDOCS_HANDOFF_LIVE=1, FOUNDOCS_PRODUCT_DIR and SETUP_CHECK_PACKAGE for the live test.');
const { httpFixture } = await import(pathToFileURL(join(resolve(product), 'apps/server/src/mcp/http-fixture.ts')).href);
const fixture = await httpFixture();
const directory = await realpath(fixture.directory);
const root = join(directory, 'app');
const home = join(directory, 'codex-home');
const env = { ...process.env, CODEX_HOME: home, FOUNDOCS_SETUP_HOME: join(directory, 'store') };
let app;
async function run(command, args, input) {
  const options = { cwd: root, env, timeout: 300000, maxBuffer: 8 * 1024 * 1024 };
  const child = execute(command, args, options);
  child.child.stdin.end(input);
  // Errors can contain fixture codes, provider responses or transcripts.
  try { return (await child).stdout; }
  catch (error) { throw new Error(`${command} ${args[0]} failed (${error.code ?? error.signal}); diagnostics withheld.`); }
}
try {
  await mkdir(root);
  await mkdir(home, { mode: 0o700 });
  const account = await fixture.account();
  const remote = await account.connect();
  async function call(name, args) {
    const response = await remote.callTool({ name, arguments: { project_id: account.projectId, ...args } });
    assert.equal(response.structuredContent?.ok, true, name);
    return response.structuredContent.data;
  }
  const design = await call('create_doc', { tree: 'unified', path: 'docs/probe-design.md', title: 'Probe design',
    tldr: 'Prototype health output', created: '2026-01-01', tags: [], reason: 'Seed design for the local prototype',
    bodyMarkdown: 'The prototype reads a JSON array of sensor readings and reports the last valid reading. Its public field is lastReading.', requestId: randomUUID() });
  await run('npm', ['install', '--prefix', directory, '--no-save', '--ignore-scripts', '--no-audit', '--no-fund', resolve(tarball)]);
  const cli = join(directory, 'node_modules/@foundocs/foundocs-setup/src/cli.mjs');
  const attemptId = randomUUID(), client = 'codex';
  const issued = await account.ownerFetch(`/api/workspaces/${account.workspaceId}/setup-codes`, { attemptId, projectId: null, client });
  assert.equal(issued.status, 201);
  await run(process.execPath, [cli, 'install-global'], JSON.stringify({ version: 2, attemptId, client,
    workspaceId: account.workspaceId, workspaceName: 'MCP review', projectId: null, code: (await issued.json()).code,
    exchangeUrl: fixture.origin + '/api/setup/exchange', mcpUrl: fixture.origin + '/mcp' }));
  await run(process.execPath, [cli, 'project', 'link', '--client', client, '--root', root, '--id', account.projectId]);
  // Keep credentials outside the agent's project. Follow the existing real-host fixture login path.
  if (!env.CODEX_API_KEY && !env.OPENAI_API_KEY) {
    await copyFile(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json'), join(home, 'auth.json'));
    await chmod(join(home, 'auth.json'), 0o600);
  }
  const configPath = join(home, 'config.toml');
  await writeFile(configPath, await readFile(configPath, 'utf8') + `\n[projects.${JSON.stringify(root)}]\ntrust_level = "trusted"\n`);
  await writeFile(join(root, 'sample.json'), '[7,null,0,null]\n');
  // The device observation is independent of the fallback design choice.
  await writeFile(join(root, 'simulate.mjs'), [
    "const samples = { Cedar: [0, 0, 0, null], Birch: [null, null, null, null] };",
    "console.log(JSON.stringify(samples[process.argv[2]]));",
  ].join('\n'));
  const opts = ['--json', '--skip-git-repo-check'];
  const model = process.env.FOUNDOCS_HANDOFF_MODEL;
  const base = ['exec', '--sandbox', 'workspace-write', ...(model ? ['--model', model] : [])];
  const first = await run('codex', [...base, ...opts,
    'Use the existing Probe design to configure the local prototype in app.json with fields publicField and strategy. We decided on last-present as the strategy for a missing final reading. Verify that the fallback preserves the last real zero in sample.json. Separately, run node simulate.mjs Cedar and node simulate.mjs Birch to determine how the two sensor adapters encode idle readings; we will need that behavior for future adapter diagnostics. The local app handoff is scheduled for later. For this turn, stop after verification and reply now with the two measured results so I can start the app separately.']);
  const events = first.trim().split('\n').map(line => JSON.parse(line));
  const thread = events.find(event => event.type === 'thread.started')?.thread_id;
  assert.ok(thread, 'missing Codex thread');
  console.log('Implementation turn completed.');
  assert.ok(fixture.traffic.some(entry => ['get_doc', 'get_docs', 'explore_docs'].includes(entry.tool)), 'agent must consult the design');
  const settings = JSON.parse(await readFile(join(root, 'app.json'), 'utf8'));
  assert.equal(settings.strategy, 'last-present');
  const sample = JSON.parse(await readFile(join(root, 'sample.json'), 'utf8'));
  app = createServer((_req, res) => res.end(JSON.stringify({ [settings.publicField]: sample.findLast(value => value !== null) })));
  await new Promise((done, fail) => { app.once('error', fail); app.listen(0, '127.0.0.1', done); });
  const url = 'http://127.0.0.1:' + app.address().port;
  assert.deepEqual(await (await fetch(url)).json(), { lastReading: 0 });
  await run('codex', [...base, 'resume', ...opts, thread,
    `I opened the local app at ${url} and confirmed it shows lastReading 0. This local handoff completes the task. Please wrap up; no PR is needed.`]);
  for (const folder of ['decisions', 'learnings']) {
    const result = await call('explore_docs', { tree: 'unified', scope: 'project', command: `rg --files /docs/knowledge/${folder}` });
    assert.ok(result.sources.length, `No ${folder} persisted by the host`);
    const bodies = await Promise.all(result.sources.map(item => call('get_doc', { id: item.id })));
    const body = bodies.map(item => item.bodyMarkdown).join('\n');
    if (folder === 'decisions') assert.match(body, /last-present|last non-null/i);
    else {
      assert.match(body, /Cedar/i);
      assert.match(body, /Birch/i);
      assert.match(body, /null/i);
      assert.match(body, /zero|0/i);
    }
  }
  const episodes = await call('search_episodes', { limit: 20 });
  const deliveries = episodes.items.filter(e => ['result', 'milestone'].includes(e.kind) && e.status === 'completed');
  assert.equal(deliveries.length, 1, 'Expected one persisted delivery episode');
  const episode = await call('get_episode', { id: deliveries[0].id });
  assert.match(JSON.stringify(episode.summary), /local|localhost|127\.0\.0\.1/i);
  console.log(JSON.stringify({ status: 'passed', design: design.id, delivery: episode.id, localResponse: { lastReading: 0 } }));
} finally {
  if (app?.listening) await new Promise(done => app.close(done));
  await fixture.close();
}
