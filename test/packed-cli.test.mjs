import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, readdir, symlink, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { parse, stringify } from 'smol-toml';
import { helperCommand } from '../src/setup.mjs';

const exec = promisify(execFile);
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const projectId = '8e68aeb1-3a40-454f-a74d-672307e12a37';
const workspaceId = '411212ef-b143-4cba-8411-5a7d48b616de';
const attemptId = '8c11c83b-645d-4a76-8aaf-a9ae2f43e561';
const key = 'packed_cli_fixture_key';
const code = 'packed_cli_fixture_one_time_code';
const originalAgents = '# User instructions\nPreserve this rule.\n';
const snapshot = async paths => Object.fromEntries(await Promise.all(paths.map(async path => [path, await readFile(path, 'utf8')])));

// CLI capability checks are external-host substitutes. No live host settings or
// credentials are used; actual MCP HTTP transport and every installer layer run.
const probeScript = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('isolated-capability-fixture'); process.exit(0); }
if (args.includes('get')) { console.log(JSON.stringify({transport:{type:'stdio',command:process.execPath,args:['--version']}})); process.exit(0); }
const configuration = JSON.parse(args.at(-1));
if (configuration.type !== 'stdio' || typeof configuration.command !== 'string' || !Array.isArray(configuration.args)) process.exit(1);
fs.writeFileSync('.mcp.json', JSON.stringify({mcpServers:{foundocs_setup_probe:configuration}}));
`;

function command(cli, root, env, operation, input, flags = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, operation, ...(operation === 'install-global' ? [] : ['--root', root]), ...flags], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timeout = setTimeout(() => { child.kill(); reject(new Error('Packed CLI timed out')); }, 30000);
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', error => { clearTimeout(timeout); reject(error); });
    child.on('close', status => {
      clearTimeout(timeout);
      try {
        assert.ok(!stdout.includes(key) && !stderr.includes(key), 'CLI must not expose credential');
        assert.ok(!stdout.includes(code) && !stderr.includes(code), 'CLI must not expose code');
        resolve({ status, result: JSON.parse(status === 0 ? stdout : stderr) });
      } catch (error) { reject(error); }
    });
    child.stdin.end(input ? JSON.stringify(input) : '');
  });
}

test('AC-26/28/29/30/31/33/38/42/43/44/45/46/48/49/50/51/52: packed CLI installs host and neutral clients, updates offline, diagnoses HTTP MCP and rolls back', { skip: process.platform === 'win32', timeout: 120000 }, async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-packed-cli-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const packed = JSON.parse((await exec('npm', ['pack', '--json', '--pack-destination', base], { cwd: packageRoot, env: { ...process.env, npm_config_cache: join(base, 'npm-cache') }, maxBuffer: 1024 * 1024 })).stdout)[0];
  for (const name of ['src/cli.mjs', 'src/runtime.mjs', 'src/skill-assets.mjs', 'skills/foundocs-capture-knowledge/SKILL.md', 'skills/foundocs-capture-knowledge/references/writing-guide.md', 'skills/foundocs/scripts/check-update.mjs', 'skills/foundocs/references/updates.md', 'skills/foundocs/references/configuration.md', 'skills/foundocs/references/documents.md', 'templates/knowledge-policy.md', 'skills/foundocs-capture-episode/SKILL.md', 'skills/foundocs-capture-episode/references/capture.md']) {
    assert.ok(packed.files.some(file => file.path === name), `tarball is missing ${name}`);
  }
  assert.ok(!packed.files.some(file => file.path.endsWith('/episode-checkpoint.mjs')));
  await exec('tar', ['-xzf', join(base, packed.filename), '-C', base]);
  const extracted = join(base, 'package');
  // Only dependency resolution uses the local dependency cache. CLI, bridge,
  // skill and template reads must originate inside the extracted tarball.
  await symlink(join(packageRoot, 'node_modules'), join(extracted, 'node_modules'), 'dir');
  const modules = join(base, 'node_modules');
  await mkdir(modules);
  await symlink(extracted, join(modules, 'foundocs'), 'dir');
  const packageVersion = packed.version;
  const cli = join(extracted, 'src/cli.mjs');
  const help = (await exec(process.execPath, [cli, '--help'])).stdout;
  for (const action of ['archive', 'restore', 'delete']) {
    const line = help.split('\n').find(line => line.startsWith('foundocs episode ' + action));
    assert.match(line, /--id.*--json/);
    if (action === 'delete') assert.match(line, /--yes/);
  }
  const probes = join(base, 'probes'); await mkdir(probes);
  for (const client of ['codex', 'claude']) await writeFile(join(probes, client), probeScript, { mode: 0o755 });
  const blockNetwork = join(base, 'offline.mjs');
  await writeFile(blockNetwork, "globalThis.fetch = () => { throw new Error('Network forbidden for offline update'); };\n");
  const registryFixture = join(base, 'registry.mjs');
  await writeFile(registryFixture, `
const upstream = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (new URL(url instanceof Request ? url.url : url).hostname === '127.0.0.1') return upstream(url, options);
  if (url !== 'https://registry.npmjs.org/foundocs/latest' ||
      JSON.stringify(options.headers) !== '{"Accept":"application/json"}' ||
      options.body !== undefined || options.redirect !== 'error') throw new Error('Unexpected registry request');
  return Response.json({ name: 'foundocs', version: '999.0.0', foundocsRelease: { summary: 'Public fixture release' } });
};
`);
  const requests = [];
  const issuedKeys = new Set(), authenticatedKeys = new Set();
  const serverErrors = [];
  const captures = [];
  let advertiseFocus = false, advertiseRanking = false, checkOffers = false, searches = 0;
  const server = createServer(async (request, response) => {
    try {
      if (request.url === '/api/setup/workspaces/' + workspaceId + '/projects') {
        assert.ok(issuedKeys.has(request.headers.authorization?.replace(/^Bearer /, '')));
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ workspace: { id: workspaceId, name: 'Fixture' }, projects: [] }));
        return;
      }
      if (request.method !== 'POST') { response.writeHead(405).end(); return; }
      let body = ''; for await (const chunk of request) body += chunk;
      const data = JSON.parse(body);
      if (request.url === '/global-exchange') {
        assert.equal(data.projectId, null);
        assert.equal(data.workspaceId, workspaceId);
        const value = key + '_global_' + issuedKeys.size;
        issuedKeys.add(value);
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ value, projectId: null, workspaceId }));
        return;
      }
      if (request.url === '/exchange') {
        assert.equal(data.code, code); assert.equal(data.projectId, projectId);
        requests.push('exchange');
        const issuedKey = `${key}_${issuedKeys.size + 1}`; issuedKeys.add(issuedKey);
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ value: issuedKey, projectId, workspaceId })); return;
      }
      const receivedKey = request.headers.authorization?.replace(/^Bearer /, '');
      assert.ok(issuedKeys.has(receivedKey)); authenticatedKeys.add(receivedKey);
      requests.push(data.method);
      if (data.method.startsWith('notifications/')) { response.writeHead(202).end(); return; }
      let result;
      if (data.method === 'initialize') result = { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'packed-cli-fixture', version: '1' } };
      else if (checkOffers && data.method === 'tools/call' && data.params.name === 'capture_episode') {
        captures.push(data.params.arguments);
        const structuredContent = { ok: true, data: { disposition: 'created', candidate: { id: attemptId }, episode: { id: workspaceId, version: 1 } } };
        result = { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }
      else if (checkOffers && data.method === 'tools/call' && data.params.name === 'archive_episodes') {
        assert.equal(data.params.arguments.project_id, projectId);
        const succeeded = data.params.arguments.episodeIds.map(id => ({ id, changed: true }));
        const structuredContent = { ok: true, data: { succeeded, failed: [] } };
        result = { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }
      else if (checkOffers && data.method === 'tools/list') result = { tools: [
        { name: 'archive_episodes', inputSchema: { type: 'object' } },
        { name: 'capture_episode', inputSchema: { type: 'object' } },
        { name: 'get_project_context', inputSchema: { type: 'object' } },
        { name: 'search_docs', inputSchema: { type: 'object', properties: { scope: {}, view: {}, memoryStatus: {} } } },
      ] };
      else if (checkOffers && data.method === 'tools/call' && data.params.name === 'search_docs') {
        searches++;
        assert.deepEqual(data.params.arguments, { project_id: projectId, scope: 'project', view: 'preview', memoryStatus: 'all', limit: 1 });
        const structuredContent = { ok: true, data: { items: [], nextCursor: null } };
        result = { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      }
      else if (data.method === 'tools/list') result = { tools: ['get_project_context', 'explore_docs'].map(name => ({ name, ...(advertiseRanking && name === 'explore_docs' && { description: advertiseFocus ? 'evidence --ranked --focus' : 'evidence --ranked' }), inputSchema: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'] } })) };
      else if (data.method === 'tools/call') {
        assert.equal(data.params.arguments.project_id, projectId);
        assert.ok(['get_project_context', 'explore_docs'].includes(data.params.name));
        const payload = data.params.name === 'explore_docs' ? { output: data.params.arguments.command } : { project: { id: projectId } };
        if (payload.output?.startsWith('evidence --ranked ')) {
          assert.equal(advertiseRanking, true);
          assert.equal(payload.output.startsWith('evidence --ranked --focus '), advertiseFocus);
          assert.equal(data.params.arguments.experimental, advertiseFocus ? true : undefined);
          Object.assign(payload, {
            output: 'Evidence: ranked matched\n' + JSON.stringify({
              path: 'docs/example.md', line: 1, score: 1, project: true, text: 'Opt-in example',
              ...(advertiseFocus && { endLine: 2, text: 'Opt-in example\nSecond line' }),
            }) + '\n',
            ...(advertiseFocus && { confidence: 'strong' }),
            complete: true,
            sources: [{ id: projectId, version: 1, path: '/docs/example.md', scopedPath: 'docs/example.md' }],
          });
        }
        const structuredContent = { ok: true, data: payload };
        result = { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent };
      } else throw new Error(`Unexpected MCP method: ${data.method}`);
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: data.id, result }));
    } catch (error) { serverErrors.push(error); response.writeHead(500).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  for (const client of ['codex', 'claude']) {
    const root = join(base, `${client} 프로젝트 '#%`), storage = join(base, `${client}-private`);
    await mkdir(root); await writeFile(join(root, 'AGENTS.md'), originalAgents);
    const env = { ...process.env, PATH: `${probes}:${process.env.PATH}`, FOUNDOCS_SETUP_HOME: storage };
    for (const name of ['FOUNDOCS_API_KEY', 'FOUNDOCS_PROJECT_ID', 'FOUNDOCS_WORKSPACE_ID', 'STEERDOCS_API_KEY', 'STEERDOCS_PROJECT_ID', 'STEERDOCS_WORKSPACE_ID', 'NODE_OPTIONS']) delete env[name];
    const input = { version: 1, client, projectId, workspaceId, attemptId, code, exchangeUrl: `${endpoint}/exchange`, mcpUrl: `${endpoint}/mcp` };
    const installed = await command(cli, root, env, 'install', input);
    assert.equal(installed.status, 0); assert.equal(installed.result.skills.status, 'installed');
    const skillRelative = `${client === 'codex' ? '.agents' : '.claude'}/skills/foundocs-capture-knowledge`;
    const skillRoot = join(root, skillRelative);
    const assetNames = ['SKILL.md', 'references/writing-guide.md'];
    for (const name of assetNames) assert.equal(await readFile(join(skillRoot, name), 'utf8'), await readFile(join(extracted, 'skills/foundocs-capture-knowledge', name), 'utf8'));
    const foundocsRoot = join(root, client === 'codex' ? '.agents' : '.claude', 'skills/foundocs');
    const foundocsAssets = ['SKILL.md', 'references/configuration.md', 'references/documents.md', 'references/dreaming.md', 'references/updates.md', 'scripts/check-update.mjs'];
    for (const name of foundocsAssets) {
      const template = await readFile(join(extracted, 'skills/foundocs', name), 'utf8');
      assert.equal(await readFile(join(foundocsRoot, name), 'utf8'), template
        .replaceAll('{{CLI_VERSION}}', packageVersion));
    }
    const episodeRoot = join(root, client === 'codex' ? '.agents' : '.claude', 'skills/foundocs-capture-episode');
    const episodeAssets = ['SKILL.md', 'references/capture.md', 'references/story.md', 'references/recovery.md', 'scripts/record.mjs'];
    for (const name of episodeAssets) assert.equal(await readFile(join(episodeRoot, name), 'utf8'), (await readFile(join(extracted, 'skills/foundocs-capture-episode', name), 'utf8')).replaceAll('{{CLI_VERSION}}', packageVersion));
    assert.equal(JSON.parse(await readFile(join(foundocsRoot, 'release.json'), 'utf8')).version, packageVersion);
    const [installationName] = await readdir(join(storage, 'projects'));
    const directory = join(storage, 'projects', installationName);
    const manifest = JSON.parse(await readFile(join(directory, 'installation.json'), 'utf8'));
    {
      const configName = client === 'codex' ? '.codex/config.toml' : '.mcp.json';
      const configurationPath = join(root, configName);
      const sharedText = await readFile(configurationPath, 'utf8');
      const config = client === 'codex' ? parse(sharedText).mcp_servers.foundocs : JSON.parse(sharedText).mcpServers.foundocs;
      const connect = async (cwd, runtimeEnv) => {
        const transport = new StdioClientTransport({ command: process.execPath, args: [cli, ...config.args.slice(2)], cwd, env: runtimeEnv, stderr: 'pipe' });
        let stderr = ''; transport.stderr?.on('data', data => { stderr += data; });
        const host = new Client({ name: 'packed-runtime-test', version: '1' });
        try {
          await host.connect(transport);
          assert.equal((await host.listTools()).tools[0].name, 'get_project_context');
          assert.equal((await host.callTool({ name: 'get_project_context', arguments: { project_id: projectId } })).structuredContent.data.project.id, projectId);
        } finally { await host.close(); }
        assert.ok(!stderr.includes(key) && !stderr.includes(code));
        return stderr;
      };
      await exec(process.execPath, ['--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        import { doctor, openProject } from 'foundocs';
        assert.equal((await doctor(process.cwd())).ok, true);
        const project = await openProject(process.cwd(), { client: ${JSON.stringify(client)} });
        try {
          assert.ok((await project.listTools()).tools.some(t => t.name === 'get_project_context'));
          await assert.rejects(project.callTool('explore_docs', { experimental: true }), /disabled/);
          assert.throws(() => project.callTool('get_project_context', { project_id: 'other' }));
          const response = await project.callTool('get_project_context', { view: 'index' });
          assert.equal(response.structuredContent.data.project.id, ${JSON.stringify(projectId)});
        } finally { await project.close(); }
      `], { cwd: root, env });
      const launcher = join(storage, 'bin/foundocs');
      const launchEnv = { PATH: '', npm_config_cache: join(base, 'empty-cache'), NODE_OPTIONS: '--import=' + registryFixture };
      const call = [packageVersion, 'call', '--root', root, '--client', client, '--name', 'get_project_context',
        '--session-id', attemptId, '--json', JSON.stringify({ project_id: projectId })];
      await assert.rejects(exec(launcher, [packageVersion, 'context', '--root', root, '--client', client,
        '--compact', '--brief', 'question', '--rules', '--session-id', attemptId], { cwd: root, env: launchEnv }), error => {
        const result = JSON.parse(error.stderr);
        assert.equal(error.code, 1);
        assert.equal(result.stage, 'input');
        assert.match(result.message, /--rules.*context.*call --rules/);
        return true;
      });
      const first = await exec(launcher, call, { cwd: root, env: launchEnv });
      assert.equal(JSON.parse(first.stdout).data.project.id, projectId);
      assert.match(first.stderr, /Foundocs update available: .* -> 999\.0\.0/);
      const second = await exec(launcher, call, { cwd: root, env: launchEnv });
      assert.equal(second.stdout, first.stdout);
      assert.equal(second.stderr, '');
      await assert.rejects(exec(launcher, [...call.slice(0, -1), JSON.stringify({ project_id: workspaceId })],
        { env: launchEnv }), error => error.code === 1 && JSON.parse(error.stderr).stage === 'input');
      const nodePin = join(storage, 'cli', packageVersion + '.node');
      const otherPin = join(storage, 'cli', '0.0.1');
      // A second installed pin remains selectable after the first Node is removed.
      await cp(join(storage, 'cli', packageVersion + '.mjs'), otherPin + '.mjs');
      await cp(nodePin, otherPin + '.node');
      await writeFile(nodePin, join(base, 'removed node') + '\n');
      await assert.rejects(exec(launcher, call, { env: launchEnv }), /runtime or Node missing/);
      assert.equal((await exec(launcher, ['0.0.1', ...call.slice(1)], { env: launchEnv })).stdout, first.stdout);
      const repair = await command(cli, root, env, 'update');
      assert.equal(repair.status, 0);
      assert.equal((await exec(launcher, call, { env: launchEnv })).stdout, first.stdout);
      const question = 'What is "Foundocs"?';
      const answer = await exec(process.execPath, [cli, 'context', '--root', root, '--client', client, question], { cwd: root, env });
      assert.equal(JSON.parse(answer.stdout).result.data.output, 'evidence ' + JSON.stringify(question) + ' /docs');
      // An older server cannot parse --ranked. An opt-in must remain usable
      // before the server is upgraded or after a rollback.
      const bindingPath = join(root, 'foundocs.json');
      const bindingText = await readFile(bindingPath, 'utf8');
      try {
        const mode = async (...args) => JSON.parse((await exec(launcher,
          [packageVersion, 'experimental', ...args, '--root', root], { env: launchEnv })).stdout);
        assert.equal((await mode('status')).experimental, false);
        assert.deepEqual(await mode('on'), { ok: true, experimental: true, changed: true });
        const fallback = await exec(launcher, [packageVersion, 'context', '--root', root, '--client', client,
          '--compact', '--brief', '--', question], { env: launchEnv });
        assert.deepEqual(JSON.parse(fallback.stdout).result, JSON.parse(answer.stdout).result);
        // Same installation and same server. Only the exact local flag may
        // change the response, and --standard must not edit the binding.
        advertiseRanking = true;
        const ask = async (...flags) => (await exec(launcher, [packageVersion, 'context', '--root', root,
          '--client', client, ...flags, '--', question], { env: launchEnv })).stdout;
        const standard = JSON.parse(answer.stdout).result;
        assert.equal(JSON.parse(await ask()).result.data.route, 'keyword');
        assert.deepEqual(JSON.parse(await ask('--standard', '--brief')).result, standard);
        assert.match(await ask('--brief'), /keyword\n.*example.md.*Opt-in example/);
        advertiseFocus = true;
        assert.match(await ask('--brief'), /keyword strong\n"docs\/example.md"@1:1-2 "Opt-in example\\nSecond line"/);
        assert.equal(JSON.parse(await ask('--compact')).result.data.confidence, 'strong');
        assert.match(await ask('--brief','--batch'), /^1 .*keyword/);
        assert.deepEqual(JSON.parse(await ask('--standard', '--brief')).result, standard);
        assert.deepEqual(await mode('off'), { ok: true, experimental: false, changed: true });
        assert.deepEqual(JSON.parse(await ask('--compact', '--brief')).result, standard);
        for (const experimental of [false, 'true', 1, undefined]) {
          await writeFile(bindingPath, JSON.stringify({ ...JSON.parse(bindingText), experimental }));
          assert.deepEqual(JSON.parse(await ask('--compact', '--brief')).result, standard);
        }
      } finally {
        advertiseFocus = false;
        advertiseRanking = false;
        await writeFile(bindingPath, bindingText);
      }
      const nested = join(root, 'src', '하위 directory'); await mkdir(nested, { recursive: true });
      await connect(nested, env);
      const oldEffects = join(directory, 'effects');
      await mkdir(oldEffects, { mode: 0o700 });
      await symlink(root, join(oldEffects, 'external'), 'dir');
      await writeFile(join(oldEffects, 'snapshot'), 'old private snapshot');
      await connect(nested, env);
      assert.equal(await readFile(join(oldEffects, 'snapshot')).catch(error => error.code), 'ENOENT');
      assert.ok(await readFile(join(root, 'foundocs.json')));
      // A teammate clones only shared files and authenticates through their own store.
      const clone = join(base, `${client} 팀원 clone`), cloneStorage = join(base, `${client}-clone-private`);
      await cp(root, clone, { recursive: true });
      const cloneEnv = { ...env, FOUNDOCS_SETUP_HOME: cloneStorage };
      await assert.rejects(exec(process.execPath, [cli, 'mcp', '--project-id', projectId], { cwd: clone, env: cloneEnv }), error => {
        assert.equal(error.stdout, ''); assert.match(error.stderr, /integration install/);
        assert.ok(!error.stderr.includes(key) && !error.stderr.includes(cloneStorage)); return true;
      });
      const linked = await command(cli, clone, cloneEnv, 'install', input);
      assert.equal(linked.status, 0); assert.deepEqual(linked.result.changedFiles, []);
      const cloneConfig = join(clone, configName);
      assert.equal(await readFile(cloneConfig, 'utf8'), sharedText);
      const [cloneInstallation] = await readdir(join(cloneStorage, 'projects'));
      const cloneDirectory = join(cloneStorage, 'projects', cloneInstallation);
      const cloneManifestPath = join(cloneDirectory, 'installation.json');
      const cloneManifest = JSON.parse(await readFile(cloneManifestPath, 'utf8'));
      const cloneKey = await readFile(cloneManifest.credentialPath, 'utf8');
      assert.notEqual(JSON.parse(cloneKey).value, JSON.parse(await readFile(manifest.credentialPath, 'utf8')).value);
      await connect(join(clone, 'src', '하위 directory'), cloneEnv);
      assert.equal(authenticatedKeys.size, issuedKeys.size);
      // Reproduce a recorded pre-portable installation, then drive migration
      // exclusively through the extracted CLI, forbidding network access.
      const legacyText = client === 'claude' ? JSON.stringify({ custom: { preserved: true }, mcpServers: { other: { command: 'other' }, foundocs: { type: 'http', url: input.mcpUrl, headersHelper: helperCommand([process.execPath, cloneManifest.helperPath, '--headers', cloneManifest.credentialPath, projectId, workspaceId]) } } }) : '# preserved team note\n' + stringify({ mcp_servers: { foundocs: { command: process.execPath, args: [join(cloneStorage, 'bridge-v1.mjs'), cloneManifest.credentialPath, projectId, workspaceId, input.mcpUrl], tool_timeout_sec: 77 } } }).trimEnd();
      await writeFile(cloneConfig, legacyText);
      delete cloneManifest.runtimeVersion;
      await writeFile(cloneManifestPath, JSON.stringify(cloneManifest));
      await writeFile(join(cloneDirectory, 'rollback.json'), JSON.stringify({ root: clone, entries: [{ path: cloneConfig, before: legacyText, after: legacyText }] }));
      const cloneOffline = { ...cloneEnv, NODE_OPTIONS: `--import=${blockNetwork}` };
      const requestsBeforeMigration = requests.length;
      assert.equal((await command(cli, clone, cloneOffline, 'migrate')).result.status, 'migrated');
      assert.equal((await command(cli, clone, cloneOffline, 'migrate')).result.status, 'already_portable');
      assert.equal((await command(cli, clone, cloneOffline, 'rollback')).status, 0);
      assert.equal(await readFile(cloneConfig, 'utf8'), legacyText);
      assert.equal((await command(cli, clone, cloneOffline, 'migrate')).result.status, 'migrated');
      assert.equal(await readFile(cloneManifest.credentialPath, 'utf8'), cloneKey);
      assert.equal(requests.length, requestsBeforeMigration);
      if (client === 'codex') assert.ok((await readFile(cloneConfig, 'utf8')).startsWith('# preserved team note'));
      else assert.equal(JSON.parse(await readFile(cloneConfig, 'utf8')).custom.preserved, true);
      await connect(join(clone, 'src', '하위 directory'), cloneEnv);
      // The actual tarball entry point must fail closed before HTTP when the
      // credential is malformed or belongs to a different endpoint.
      for (const broken of ['{', JSON.stringify({ ...JSON.parse(cloneKey), mcpUrl: 'https://wrong.invalid/mcp' })]) {
        await writeFile(cloneManifest.credentialPath, broken);
        const requestCount = requests.length;
        await assert.rejects(exec(process.execPath, [cli, 'mcp', '--project-id', projectId], { cwd: clone, env: cloneEnv }), error => {
          assert.equal(error.stdout, ''); assert.match(error.stderr, /configured safely/);
          assert.ok(!error.stderr.includes(key) && !error.stderr.includes(cloneManifest.credentialPath)); return true;
        });
        assert.equal(requests.length, requestCount);
      }
      await writeFile(cloneManifest.credentialPath, cloneKey);
      await connect(clone, cloneEnv);
      const nearer = join(clone, 'src', 'foundocs.json'); await writeFile(nearer, '{');
      const requestsBeforeFailure = requests.length;
      await assert.rejects(exec(process.execPath, [cli, 'mcp', '--project-id', projectId], { cwd: join(clone, 'src'), env: cloneEnv }), error => {
        assert.equal(error.stdout, ''); assert.ok(!error.stderr.includes(key)); return true;
      });
      assert.equal(requests.length, requestsBeforeFailure);
    }
    const protectedPaths = [join(root, 'foundocs.json'), join(root, client === 'codex' ? '.codex/config.toml' : '.mcp.json'), manifest.credentialPath, manifest.helperPath, join(dirname(manifest.helperPath), 'legacy-compat.mjs'), join(directory, 'installation.json')];
    if (client === 'codex') protectedPaths.push(join(dirname(manifest.helperPath), 'bridge-v1.mjs'));
    const before = await snapshot(protectedPaths);
    // Reproduce an already-recorded installation before knowledge assets existed.
    await rm(skillRoot, { recursive: true });
    await rm(join(root, client === 'codex' ? '.agents' : '.claude', 'skills/foundocs'), { recursive: true });
    await rm(join(directory, 'skills.json')); await rm(join(directory, 'rollback.json'));
    await writeFile(join(root, 'AGENTS.md'), `${originalAgents}\n<!-- foundocs:setup:start -->\nRead foundocs.json.\n<!-- foundocs:setup:end -->\n`);
    const previousInstructions = await readFile(join(root, 'AGENTS.md'), 'utf8');
    const missing = await command(cli, root, env, 'doctor');
    assert.equal(missing.status, 1); assert.equal(missing.result.stage, 'skills'); assert.equal(missing.result.skills.status, 'missing');
    const offlineEnv = { ...env, NODE_OPTIONS: `--import=${blockNetwork}` };
    const requestCount = requests.length;
    const updated = await command(cli, root, offlineEnv, 'update-skills');
    assert.equal(updated.status, 0); assert.equal(updated.result.status, 'updated'); assert.equal(updated.result.runtime.version, packageVersion);
    assert.ok((await readFile(join(root, 'AGENTS.md'), 'utf8')).includes(`](${skillRelative}/SKILL.md)`));
    for (const name of foundocsAssets) {
      const template = await readFile(join(extracted, 'skills/foundocs', name), 'utf8');
      assert.equal(await readFile(join(foundocsRoot, name), 'utf8'), template
        .replaceAll('{{CLI_VERSION}}', packageVersion));
    }
    assert.equal(JSON.parse(await readFile(join(foundocsRoot, 'release.json'), 'utf8')).version, packageVersion);
    for (const name of episodeAssets) assert.equal(await readFile(join(episodeRoot, name), 'utf8'), (await readFile(join(extracted, 'skills/foundocs-capture-episode', name), 'utf8')).replaceAll('{{CLI_VERSION}}', packageVersion));
    const checkerScript = join(foundocsRoot, 'scripts/check-update.mjs');
    const check = async (checkerEnv, extra = []) => JSON.parse((await exec(process.execPath,
      [checkerScript, '--root', root, ...extra], { cwd: root, env: { ...checkerEnv, PATH: '' } })).stdout);
    const offered = await check({ ...env, NODE_OPTIONS: `--import=${registryFixture}` });
    assert.equal(offered.installedVersion, packageVersion);
    assert.equal(offered.latestVersion, '999.0.0');
    assert.equal(offered.shouldPrompt, true);
    assert.equal(offered.summary, 'Public fixture release');
    const cached = await check(offlineEnv);
    assert.equal(cached.status, 'update_available');
    assert.equal(cached.cached, true);
    assert.equal(cached.shouldPrompt, false);
    assert.equal((await check(offlineEnv, ['--defer', offered.latestVersion])).status, 'deferred');
    assert.equal((await check(offlineEnv)).status, 'deferred');
    const repeated = await command(cli, root, offlineEnv, 'update');
    assert.equal(repeated.status, 0); assert.deepEqual(repeated.result.changedFiles, []);
    assert.equal(requests.length, requestCount); assert.deepEqual(await snapshot(protectedPaths), before);
    const diagnosed = await command(cli, root, env, 'doctor');
    assert.equal(diagnosed.status, 0); assert.equal(diagnosed.result.diagnostic.status, 'diagnostic_passed');
    assert.equal(diagnosed.result.skills.hostVerification, 'required');
    assert.ok(requests.slice(requestCount).includes('tools/list')); assert.ok(requests.slice(requestCount).includes('tools/call'));
    const rolledBack = await command(cli, root, offlineEnv, 'rollback');
    assert.equal(rolledBack.status, 0); assert.equal(rolledBack.result.status, 'rolled_back');
    assert.equal(await readFile(join(root, 'AGENTS.md'), 'utf8'), previousInstructions);
    for (const name of assetNames) assert.equal(await readFile(join(skillRoot, name)).catch(error => error.code), 'ENOENT');
    for (const name of [...foundocsAssets, 'release.json']) assert.equal(await readFile(join(foundocsRoot, name)).catch(error => error.code), 'ENOENT');
    assert.deepEqual(await snapshot(protectedPaths), before);
    assert.equal((await command(cli, root, offlineEnv, 'update-skills')).status, 0);
    const changedPath = join(skillRoot, 'SKILL.md');
    const changed = `${await readFile(changedPath, 'utf8')}\nUser modification.\n`;
    await writeFile(changedPath, changed);
    const conflicted = await command(cli, root, offlineEnv, 'update-skills');
    assert.equal(conflicted.status, 1); assert.equal(conflicted.result.stage, 'preflight');
    const conflictedDoctor = await command(cli, root, env, 'doctor');
    assert.equal(conflictedDoctor.status, 1); assert.equal(conflictedDoctor.result.skills.status, 'conflict');
    const safeRollback = await command(cli, root, offlineEnv, 'rollback');
    assert.equal(safeRollback.result.ok, false); assert.deepEqual(safeRollback.result.conflicts, [changedPath]);
    assert.equal(await readFile(changedPath, 'utf8'), changed);
    assert.deepEqual(await snapshot(protectedPaths), before);
  }
  for (const client of ['grok-bot', 'generic']) {
    const root = join(base, client + ' 프로젝트'), storage = join(base, client + '-private');
    await mkdir(root);
    const env = { ...process.env, FOUNDOCS_SETUP_HOME: storage };
    for (const name of ['FOUNDOCS_API_KEY', 'STEERDOCS_API_KEY', 'NODE_OPTIONS']) delete env[name];
    const input = { version: 1, projectId, workspaceId, attemptId, code, exchangeUrl: endpoint + '/exchange', mcpUrl: endpoint + '/mcp' };
    const flags = ['--client', client];
    const workspace = { ...input, version: 2, projectId: null, workspaceName: 'Fixture', code: 'sd_setup_' + 'x'.repeat(43), exchangeUrl: endpoint + '/global-exchange' };
    const registered = await command(cli, root, env, 'install-global', workspace, flags);
    assert.equal(registered.result.transport, 'cli');
    assert.ok((await readFile(registered.result.skillPath, 'utf8')).includes('--client ' + client));
    assert.equal((await command(cli, root, env, 'install-global', { ...workspace, client: 'codex' }, flags)).result.stage, 'input');
    for (const [body, args] of [[input, []], [input, ['--client', 'unknown']], [{ ...input, client: 'codex' }, flags], [input, [...flags, ...flags]]]) {
      assert.equal((await command(cli, root, env, 'install', body, args)).result.stage, 'input');
    }
    assert.deepEqual(await readdir(root), []);
    const { status, result } = await command(cli, root, env, 'install', input, flags);
    assert.equal(status, 0, result.message);
    assert.equal(result.cliPath, join(storage, 'bin/foundocs'));
    assert.equal(result.cliVersion, packageVersion);
    assert.deepEqual((await readdir(root)).sort(), ['.foundocs', 'FOUNDOCS.md', 'foundocs.json']);
    assert.equal((await command(cli, root, env, 'install', { ...input, client }, flags)).result.reusedCredential, true);
    const launcher = async args => JSON.parse((await exec(result.cliPath, args, { cwd: root, env })).stdout);
    assert.deepEqual(result.author.cliArgs, [packageVersion, 'onboard', '--root', root, '--client', client]);
    assert.deepEqual(await launcher(result.author.cliArgs), { status: 'skipped' });
    assert.equal((await launcher(result.cliArgs)).data.project.id, projectId);
    assert.ok((await launcher([packageVersion, 'tools', '--root', root, ...flags])).includes('get_project_context'));
    assert.match((await launcher([packageVersion, 'context', '--root', root, ...flags, 'question'])).result.data.output, /question/);
    const count = requests.length;
    const checked = await command(cli, root, env, 'doctor');
    assert.equal(checked.result.skills.status, 'installed');
    assert.match(checked.result.diagnostic.protocol, /CLI.*tools\/list.*get_project_context/);
    assert.ok(requests.slice(count).includes('tools/list') && requests.slice(count).includes('tools/call'));
    await rm(result.cliPath);
    assert.equal((await command(cli, root, env, 'doctor')).result.stage, 'diagnostic');
    const offline = { ...env, NODE_OPTIONS: '--import=' + blockNetwork };
    assert.equal((await command(cli, root, offline, 'update')).result.runtime.status, 'cli');
    assert.equal((await command(cli, root, offline, 'rollback')).result.status, 'rolled_back');
    assert.equal((await command(cli, root, env, 'install', { ...input, client })).result.reusedCredential, true);
  }
  {
    checkOffers = true;
    const root = join(base, "Gemini project's 폴더"), storage = join(base, 'private setup #1');
    await mkdir(root);
    await writeFile(join(root, 'README.md'), 'Existing project');
    const env = { ...process.env, FOUNDOCS_SETUP_HOME: storage };
    const input = { version: 1, projectId, workspaceId, attemptId, code, exchangeUrl: endpoint + '/exchange', mcpUrl: endpoint + '/mcp' };
    const install = () => command(cli, root, env, 'install', input, ['--client', 'gemini']);
    const { status, result } = await install();
    assert.equal(status, 0, result.message);
    assert.equal(result.initialImport.offer, true);
    assert.equal(result.diagnostic.hostVerification, 'required');
    assert.equal(result.skills.status, 'installed');
    assert.equal((await install()).result.initialImport, undefined);
    assert.equal(searches, 1);
    const isolated = { cwd: root, env: { PATH: '', npm_config_cache: join(base, 'empty-cache') } };
    const launch = async args => JSON.parse((await exec(result.cliPath, args, isolated)).stdout);
    assert.equal((await launch(result.cliArgs)).data.project.id, projectId);
    const check = await launch([packageVersion, 'doctor', '--root', root]);
    for (const field of ['skills', 'diagnostic', 'episodes']) assert.deepEqual(check[field], result[field]);
    assert.equal(searches, 1);
    assert.deepEqual(await launch([packageVersion, 'initial-import', 'offer', '--root', root, '--client', 'gemini']), result.initialImport);
    assert.equal(searches, 2);
    assert.ok(result.antigravityPermissions.rules.includes('command("' + result.cliPath + '")'));
    const args = ['--root', root, '--client', 'gemini'];
    const capture = { requestId: attemptId, expectedEpisodeVersion: 0 };
    const json = JSON.stringify({ capture });
    const record = [packageVersion, 'episode', 'record', ...args];
    const confirmed = await launch([...record, '--json', json]);
    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.episode.id, workspaceId);
    const legacy = join(root, '.agents/skills/foundocs-capture-episode/scripts/record.mjs');
    const previous = await exec(process.execPath, [legacy, ...args, '--json', json],
      { ...isolated, env: { ...isolated.env, FOUNDOCS_SETUP_HOME: storage } });
    assert.deepEqual(JSON.parse(previous.stdout), confirmed);
    const stdin = spawn(result.cliPath, record, isolated);
    let output = '';
    stdin.stdout.on('data', chunk => output += chunk);
    stdin.stdin.end(json);
    assert.equal(await new Promise((resolve, reject) => {
      stdin.once('error', reject);
      stdin.once('close', resolve);
    }), 0);
    assert.deepEqual(JSON.parse(output), confirmed);
    const npm = await exec(process.execPath, [cli, ...record.slice(1), '--storage', storage, '--json', json], isolated);
    assert.deepEqual(JSON.parse(npm.stdout), confirmed);
    for (const bad of ['malformed-secret', JSON.stringify({ capture, checkpoint: 'test', slot: 'delivery' }),
      JSON.stringify({ capture: { ...capture, project_id: workspaceId } })]) {
      await assert.rejects(launch([...record, '--json', bad]), error => error.code === 1 && !error.stderr.includes(bad));
    }
    await assert.rejects(launch([...record, '--json', json, '--json', json]));
    await assert.rejects(launch([packageVersion, 'episode', 'unknown']), /episode record/);
    assert.deepEqual(captures, Array(4).fill({ ...capture, project_id: projectId }));
    const archived = await launch([packageVersion, 'episode', 'archive', ...args, '--json', JSON.stringify({ episodeIds: [workspaceId] })]);
    assert.deepEqual(archived, { succeeded: [{ id: workspaceId, changed: true }], failed: [] });
    const oldPin = join(storage, 'cli', '0.7.8');
    await cp(join(storage, 'cli', packageVersion + '.node'), oldPin + '.node');
    await writeFile(oldPin + '.mjs', 'export function runToolCli(operation) { console.log(JSON.stringify(operation)); }');
    assert.equal(await launch(['0.7.8', 'call']), 'call');
    await assert.rejects(launch(['0.7.8', 'doctor']), /context\|tools\|call\|experimental/);
    await writeFile(oldPin + '.mjs', "export const launcherInfo = {commands:['call','doctor','initial-import']}; export function runToolCli(op) {console.log(JSON.stringify(op))}");
    assert.equal(await launch(['0.7.8', 'doctor']), 'doctor');
    await assert.rejects(launch(['0.7.8', 'episode', 'record']), /supports call\|doctor\|initial-import only/);
    await assert.rejects(launch([packageVersion, 'rollback']), /Use foundocs VERSION/);
    await writeFile(join(root, '.agents/skills/foundocs/SKILL.md'), 'edited');
    await assert.rejects(launch([packageVersion, 'doctor', '--root', root]), error => JSON.parse(error.stderr).skills.status === 'conflict');
  }
  assert.equal(requests.filter(method => method === 'exchange').length, 7);
  assert.deepEqual(serverErrors, []);
  t.diagnostic(`Packed ${packed.name}@${packed.version}; actual CLI and HTTP MCP passed for host and neutral clients. Dependencies resolved from local node_modules; host capability probes substituted.`);
});
