import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual, parseArgs, promisify } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { readCredential } from './auth.mjs';
import { skillAssets } from './skill-assets.mjs';
import { SetupError, atomicWrite, canonicalRoot, checkGitRoot, exchange, parseJson, privateDirectory, safeParent, textFile, validateUrl, withLock } from './setup.mjs';

const version = JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const digest = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const fail = message => { throw new SetupError('global', message); };
const serverName = id => 'foundocs_' + digest(id).slice(0, 12);
const execute = promisify(execFile);

function contains(parent, child) {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

function globalDirectory(storage) {
  const base = storage ?? process.env.FOUNDOCS_SETUP_HOME ?? join(homedir(), '.local', 'share', 'foundocs', 'setup');
  if (!isAbsolute(base)) fail('Use an absolute private storage location.');
  return join(base, 'global');
}

async function readJson(path) {
  const text = await textFile(path);
  return text === null ? null : parseJson(text, path);
}

function registryPath(dir, client) {
  if (!['codex', 'claude'].includes(client)) fail('Choose --client codex or claude.');
  return join(dir, client + '.json');
}

function selectWorkspace(registry, target) {
  const id = target ?? registry?.defaultId;
  const workspaces = registry?.workspaces ?? [];
  const exactId = workspaces.find(item => item.id === id);
  if (exactId) return exactId;
  const matches = workspaces.filter(item => item.name === id);
  if (matches.length === 1) return matches[0];
  throw new SetupError('workspace', matches.length ? 'Choose a workspace by ID.' : 'Register the requested workspace using its web installation prompt.', { workspaces: (registry?.workspaces ?? []).map(({ id, name }) => ({ id, name })) });
}

function keyPath(dir, client, workspace) {
  if (!uuid.test(workspace.id) || !uuid.test(workspace.attemptId)) fail('Invalid private installation record.');
  return join(dir, client + '-' + workspace.id + '-' + workspace.attemptId + '.json');
}

async function requestProjects(dir, client, ws, input, fetcher = fetch) {
  const url = new URL('/api/setup/workspaces/' + ws.id + '/projects', validateUrl(ws.exchangeUrl));
  const key = await readCredential(keyPath(dir, client, ws), null, ws.id);
  const response = await fetcher(url, { method: input ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: input && JSON.stringify(input) });
  const body = await response.json();
  if (!response.ok) throw new SetupError('workspace', 'Workspace request failed (HTTP ' + response.status + '). Check access, plan limits and workspace registration.', { code: body.error?.code });
  return body;
}

async function prepareHost(input, dir) {
  const { client, workspaceId } = input;
  const home = homedir();
  const configHome = client === 'codex' ? process.env.CODEX_HOME ?? join(home, '.codex') : process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude');
  if (!isAbsolute(configHome)) fail('Client configuration must have an absolute location.');
  const name = serverName(workspaceId);
  const args = ['--yes', '@foundocs/foundocs-setup@' + version, 'mcp-global', '--client', client, '--workspace', workspaceId, '--storage', dirname(dir)];
  const configPath = client === 'codex' ? join(configHome, 'config.toml') : process.env.CLAUDE_CONFIG_DIR ? join(configHome, '.claude.json') : join(home, '.claude.json');
  const current = await textFile(configPath);
  const configured = client === 'codex' ? parseToml(current ?? '').mcp_servers?.[name] : JSON.parse(current ?? '{}').mcpServers?.[name];
  if (configured && (configured.command !== 'npx' || !isDeepStrictEqual(configured.args, args) ||
      Object.keys(configured).some(key => !['command', 'args', 'type'].includes(key)) || (configured.type && configured.type !== 'stdio'))) fail('Conflicting user MCP entry: ' + name);
  await execute(client, ['--version'], { cwd: dir, timeout: 15000 });
  const skillRoot = join(configHome, 'skills', 'foundocs-workspace');
  const source = await readFile(new URL('../templates/workspace-skill.md', import.meta.url), 'utf8');
  const files = [{ name: 'SKILL.md', content: source.replaceAll('{{CLIENT}}', client).replaceAll('{{VERSION}}', version).replaceAll('{{STORAGE}}', JSON.stringify(dirname(dir))) }];
  for (const asset of skillAssets(client)) {
    const name = asset.name.split('/skills/')[1];
    const content = name === 'foundocs/references/configuration.md'
      ? await readFile(new URL('../templates/workspace-configuration.md', import.meta.url), 'utf8')
      : asset.content;
    files.push({ name, content });
  }
  const changes = [];
  for (const file of files) {
    const path = join(skillRoot, file.name);
    await safeParent(dirname(configHome), path);
    const before = await textFile(path);
    if (before === file.content) continue;
    if (before !== null) fail('A different global skill file already exists at ' + path);
    changes.push({ path, content: file.content });
  }
  return async () => {
    for (const { path, content } of changes) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      if (await textFile(path) !== null) fail('Global skill changed during installation.');
      await atomicWrite(path, content);
    }
    if (!configured) {
      if (await textFile(configPath) !== current) fail('Client configuration changed. Rerun the same installation.');
      const command = client === 'codex' ? ['mcp', 'add', name, '--', 'npx', ...args] :
        ['mcp', 'add-json', '--scope', 'user', name, JSON.stringify({ type: 'stdio', command: 'npx', args })];
      await execute(client, command, { cwd: dir, timeout: 20000 });
    }
  };
}

export async function installGlobal(input, options = {}) {
  if (input?.version !== 2 || input.projectId !== null || !uuid.test(input.workspaceId) || !uuid.test(input.attemptId) ||
      typeof input.workspaceName !== 'string' || !input.workspaceName.trim() || typeof input.code !== 'string' || !/^sd_setup_[A-Za-z0-9_-]{43}$/.test(input.code)) fail('Expected a workspace installation prompt.');
  validateUrl(input.exchangeUrl); validateUrl(input.mcpUrl);
  const dir = globalDirectory(options.storage);
  const path = registryPath(dir, input.client);
  await privateDirectory(dir);
  return withLock(dir, async () => {
    const ws = { id: input.workspaceId, name: input.workspaceName, attemptId: input.attemptId, exchangeUrl: input.exchangeUrl, mcpUrl: input.mcpUrl };
    const registry = await readJson(path) ?? { defaultId: ws.id, workspaces: [] };
    const finishHost = await (options.prepareHost ?? prepareHost)(input, dir);
    const credential = keyPath(dir, input.client, ws);
    const saved = await readJson(credential);
    if (!saved) await atomicWrite(credential, json({ ...await exchange(input, options.fetch ?? fetch), exchangeUrl: ws.exchangeUrl }));
    else if (saved.attemptId !== ws.attemptId || saved.workspaceId !== ws.id || saved.mcpUrl !== ws.mcpUrl || saved.exchangeUrl !== ws.exchangeUrl) fail('Installation identity changed.');
    const catalog = await requestProjects(dir, input.client, ws, undefined, options.fetch);
    if (catalog.workspace?.id !== ws.id) fail('Workspace identity mismatch.');
    ws.name = catalog.workspace.name;
    await finishHost();
    registry.workspaces = [...registry.workspaces.filter(item => item.id !== ws.id), ws];
    await atomicWrite(path, json(registry));
    return { status: 'workspace_registered', workspace: catalog.workspace, server: serverName(ws.id), next: 'Reload the client, open your project folder and ask Foundocs to create or link its project.' };
  });
}

function verifyCatalog(catalog, ws) {
  if (catalog.workspace?.id !== ws.id || !Array.isArray(catalog.projects) || catalog.projects.some(p => !uuid.test(p.id) || typeof p.name !== 'string')) fail('Unexpected workspace project listing.');
}

export async function bindProject(action, args, options = {}) {
  if (!['create', 'link'].includes(action)) fail('Use project create or project link.');
  if (args.id && (!uuid.test(args.id) || args.name || action !== 'link')) fail('Select an existing project by ID or by name.');
  const root = await canonicalRoot(args.root ?? '');
  await checkGitRoot(root);
  const dir = globalDirectory(args.storage);
  if (contains(root, dir) || contains(dir, root)) fail('Choose a project folder separate from private storage.');
  const path = registryPath(dir, args.client);
  await privateDirectory(dir);
  return withLock(dir, async () => {
    const ws = selectWorkspace(await readJson(path), args.workspace);
    const configPath = join(root, 'foundocs.json');
    if (await textFile(join(root, 'steerdocs.json')) !== null) fail('Migrate the existing historical project installation before binding this folder.');
    const previous = await textFile(configPath);
    const binding = previous === null ? null : parseJson(previous, configPath);
    if (binding && !uuid.test(binding.project_id)) fail('Invalid existing foundocs.json.');
    const catalog = await requestProjects(dir, args.client, ws, undefined, options.fetch);
    verifyCatalog(catalog, ws);
    const name = (args.name ?? basename(root)).trim();
    if (!name || [...name].length > 80) fail('Provide a project name of 1–80 characters.');
    let project;
    if (action === 'link') {
      const matches = catalog.projects.filter(item => args.id ? item.id === args.id : item.name === name);
      if (matches.length !== 1) throw new SetupError('selection', matches.length ? 'Choose one project by ID.' : 'No project matches that name or ID.', { candidates: matches });
      project = matches[0];
    }
    const journal = join(dir, 'bind-' + digest(root) + '.json');
    let pending = await readJson(journal);
    if (pending?.createdId && pending.createdId === binding?.project_id && pending.workspaceId === binding.workspace_id) {
      await unlink(journal);
      pending = null;
    }
    if (pending && (action !== 'create' || pending.workspaceId !== ws.id || pending.client !== args.client || pending.name !== name || pending.previous !== previous)) {
      throw new SetupError('recovery', 'Resume the interrupted project creation with its original target.', { workspaceId: pending.workspaceId, name: pending.name, client: pending.client });
    }
    if (binding) {
      const current = catalog.projects.find(item => item.id === binding.project_id);
      if (current && (!binding.workspace_id || binding.workspace_id === ws.id) && (current.id === project?.id || (action === 'create' && current.name === name))) {
        return { status: 'already_linked', workspace: catalog.workspace, project: current, server: serverName(ws.id) };
      }
      if (!binding.workspace_id) throw new SetupError('project_installation', 'This folder has a project-scoped installation. Confirm the switch before rolling back that installation and linking the new target.', {
        previous: { projectId: binding.project_id }, target: { workspace: catalog.workspace, project: project ?? { name } },
      });
      if (args.replace !== binding.project_id) throw new SetupError('confirmation', 'Confirm switching the folder, then retry with --replace OLD_PROJECT_ID.', { previous: { workspaceId: binding.workspace_id, projectId: binding.project_id }, target: { workspace: catalog.workspace, project: project ?? { name } } });
    } else if (args.replace) fail('The previous folder binding changed; recheck the target.');
    if (action === 'create') {
      if (!pending) {
        pending = { workspaceId: ws.id, client: args.client, name, previous, requestId: randomUUID() };
        await atomicWrite(journal, json(pending));
      }
      const result = await requestProjects(dir, args.client, ws, { name, requestId: pending.requestId }, options.fetch);
      project = result.workspace?.project;
      if (result.workspace?.id !== ws.id || !uuid.test(project?.id) || project.name !== name) fail('Unexpected created project identity. Retry with the same target.');
      pending.createdId = project.id;
      await atomicWrite(journal, json(pending));
    }
    if (await textFile(configPath) !== previous) fail('The folder binding changed during this request. Review it before retrying.');
    const mode = previous === null ? 0o644 : (await lstat(configPath)).mode & 0o777;
    await atomicWrite(configPath, json({ ...binding, workspace_id: ws.id, project_id: project.id, session_history_since: new Date().toISOString() }), mode);
    if (pending) await unlink(journal);
    return { status: 'linked', workspace: catalog.workspace, project: { id: project.id, name: project.name }, server: serverName(ws.id) };
  });
}

export async function globalCommand(command, argv) {
  if (command === 'install-global') {
    if (argv.length || process.stdin.isTTY) fail('Provide the installation JSON on private stdin.');
    let input = '';
    for await (const chunk of process.stdin) { input += chunk; if (Buffer.byteLength(input) > 16384) fail('Installation input is too large.'); }
    return installGlobal(JSON.parse(input));
  }
  const action = command === 'mcp-global' ? null : argv.shift();
  const options = Object.fromEntries(['client', 'workspace', 'root', 'name', 'id', 'replace', 'storage'].map(key => [key, { type: 'string' }]));
  const { values } = parseArgs({ args: argv, options });
  if (command === 'project') return bindProject(action, values);
  const dir = globalDirectory(values.storage);
  const path = registryPath(dir, values.client);
  await privateDirectory(dir);
  const registry = await readJson(path);
  if (command === 'workspace' && action === 'list') return { defaultId: registry?.defaultId, workspaces: (registry?.workspaces ?? []).map(({ id, name }) => ({ id, name, server: serverName(id) })) };
  if (command === 'workspace' && action === 'default') {
    if (!values.workspace) fail('Choose --workspace NAME_OR_ID.');
    return withLock(dir, async () => {
      const current = await readJson(path);
      const selected = selectWorkspace(current, values.workspace);
      current.defaultId = selected.id;
      await atomicWrite(path, json(current));
      return { defaultId: current.defaultId };
    });
  }
  if (command !== 'mcp-global' || !uuid.test(values.workspace)) fail('Unknown workspace operation.');
  const ws = selectWorkspace(registry, values.workspace);
  const { runBridge } = await import('./bridge.mjs');
  await runBridge({ credentialPath: keyPath(dir, values.client, ws), projectId: null, workspaceId: ws.id, mcpUrl: ws.mcpUrl });
}
