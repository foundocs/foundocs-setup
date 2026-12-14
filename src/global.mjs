import packageInfo from '../package.json' with { type: 'json' };
import { installLauncher } from './launcher.mjs';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual, parseArgs, promisify } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { readCredential } from './auth.mjs';
import { isClient, isCliOnly, isNeutralClient, skillAssets, experimentalSearch } from './skill-assets.mjs';
import { SetupError, atomicWrite, canonicalRoot, checkGitRoot, exchange, neutralGuidance, parseJson, planBoundSkills, privateDirectory, safeParent, textFile, validateUrl, withLock } from './setup.mjs';

const version = packageInfo.version;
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
  if (!isClient(client)) fail('Choose --client codex, claude, gemini, grok-bot or generic.');
  return join(dir, client + '.json');
}

function workspaceAccess(client, id) {
  return isCliOnly(client) ? { transport: 'cli' } : { server: serverName(id) };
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

// Unmodified 0.4.0 global descriptors predate installation receipts.
const legacyDescriptorHashes = new Map([
  ['foundocs/SKILL.md', 'f94766dbc91c8e87a749f40f2af64994e516053c225cf454b2288ae6274129e6'],
  ['foundocs-capture-episode/SKILL.md', 'be15feb8a06682cc4025ebc16355be7a597984b13209abc104917f681666c791'],
  ['foundocs-capture-knowledge/SKILL.md', '13dd143183a608d6a5fb37002f16de71473a21a63bca0903a9a8217812968f25'],
]);

async function workspaceSkills(client, preview = false) {
  const configuration = await readFile(new URL('../templates/workspace-configuration.md', import.meta.url), 'utf8');
  return skillAssets(client, preview).map(asset => asset.name.endsWith('/foundocs/references/configuration.md')
    ? { ...asset, content: configuration } : asset);
}

async function prepareHost(input, dir) {
  const { client, workspaceId } = input;
  const home = homedir();
  const configHome = isNeutralClient(client) ? join(dir, client) : {
    gemini: join(process.env.GEMINI_CLI_HOME ?? home, '.gemini'),
    codex: process.env.CODEX_HOME ?? join(home, '.codex'),
    claude: process.env.CLAUDE_CONFIG_DIR ?? join(home, '.claude'),
  }[client];
  if (!isAbsolute(configHome)) fail('Client configuration must have an absolute location.');
  const name = serverName(workspaceId);
  const args = ['--yes', 'foundocs@' + version, 'mcp-global', '--client', client, '--workspace', workspaceId, '--storage', dirname(dir)];
  const configPath = {
    gemini: join(configHome, 'settings.json'),
    codex: join(configHome, 'config.toml'),
    claude: join(process.env.CLAUDE_CONFIG_DIR ?? home, '.claude.json'),
  }[client];
  const current = isCliOnly(client) ? null : await textFile(configPath);
  const parseHost = text => client === 'codex' ? parseToml(text ?? '') : JSON.parse(text ?? '{}');
  const entry = config => (client === 'codex' ? config.mcp_servers : config.mcpServers)?.[name];
  const expected = parseHost(current);
  const configured = entry(expected);
  let updatedConfig;
  if (configured) {
    const oldPackage = configured.args?.[1];
    const oldArgs = [...args];
    oldArgs[1] = oldPackage;
    if (configured.command !== 'npx' || !/^(?:foundocs|@foundocs\/foundocs-setup)@\d+\.\d+\.\d+$/.test(oldPackage) ||
        !isDeepStrictEqual(configured.args, oldArgs) || Object.keys(configured).some(key => !['command', 'args', 'type'].includes(key)) ||
        (configured.type && configured.type !== 'stdio')) fail('Conflicting user MCP entry: ' + name);
    if (oldPackage !== args[1]) {
      // Keep comments, unrelated entries and formatting intact in either host format.
      configured.args = args;
      for (let i = current.indexOf(oldPackage); i >= 0; i = current.indexOf(oldPackage, i + oldPackage.length)) {
        const candidate = current.slice(0, i) + args[1] + current.slice(i + oldPackage.length);
        if (isDeepStrictEqual(parseHost(candidate), expected)) { updatedConfig = candidate; break; }
      }
      if (!updatedConfig) fail('Cannot safely update the MCP entry: ' + name);
    }
  }
  if (!isCliOnly(client)) await execute(client, ['--version'], { cwd: dir, timeout: 15000 });
  const skillRoot = join(configHome, 'skills', 'foundocs-workspace');
  const guideRoot = join(dir, 'guides', version, client);
  const skillPath = join(skillRoot, 'SKILL.md');
  const receipt = join(dir, client + '-workspace-skill.sha256');
  const source = await readFile(new URL('../templates/workspace-skill.md', import.meta.url), 'utf8');
  const storageArg = JSON.stringify(dirname(dir));
  const bootstrap = source.replaceAll('{{CLIENT}}', client).replaceAll('{{VERSION}}', version)
    .replaceAll('{{STORAGE}}', storageArg).replaceAll('{{GUIDES}}', JSON.stringify(guideRoot));
  await safeParent(dirname(configHome), skillPath);
  const before = await textFile(skillPath);
  // 0.4.0 predates receipts. Recognize only its exact template for this client and storage.
  const legacyHash = client === 'codex' ? 'caeed0744464166dd0772882e965fd9b9464c06d160ffa9f002e5385276f5f91' : 'cccf248e38dbea2d0328dc29c403ef2baba3816250a58894f64754c92f621083';
  if (before !== null && before !== bootstrap && digest(before) !== (await textFile(receipt))?.trim() &&
      digest(before.replace(storageArg, '{{STORAGE}}')) !== legacyHash) fail('Global workspace skill has local edits: ' + skillPath);
  // Gemini CLI and Antigravity use different user-level discovery directories.
  const antigravitySkill = join(configHome, 'config/skills/foundocs-workspace/SKILL.md');
  let antigravityBefore;
  if (client === 'gemini') {
    await safeParent(dirname(configHome), antigravitySkill);
    antigravityBefore = await textFile(antigravitySkill);
    if (antigravityBefore !== null && antigravityBefore !== bootstrap && digest(antigravityBefore) !== (await textFile(receipt))?.trim()) fail('Global workspace skill has local edits: ' + antigravitySkill);
  }
  const guides = [];
  const legacySkills = [];
  for (const asset of await workspaceSkills(client)) {
    const name = asset.name.split('/skills/')[1];
    const path = join(guideRoot, name);
    await safeParent(dir, path);
    const content = asset.content;
    const existing = await textFile(path);
    if (existing === null) guides.push({ path, content });
    else if (existing !== content) fail('Global guide has local edits: ' + path);
    if (name.endsWith('/SKILL.md')) {
      const legacy = join(skillRoot, name);
      await safeParent(dirname(configHome), legacy);
      const descriptor = await textFile(legacy);
      if (descriptor !== null && descriptor !== content && digest(descriptor) !== legacyDescriptorHashes.get(name)) fail('Global skill has local edits: ' + legacy);
      if (descriptor !== null) legacySkills.push({ path: legacy, content: descriptor });
    }
  }
  return async () => {
    await installLauncher(dirname(dir));
    for (const { path, content } of guides) {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await atomicWrite(path, content);
    }
    if (before !== bootstrap) {
      if (await textFile(skillPath) !== before) fail('Workspace skill changed during installation.');
      await mkdir(skillRoot, { recursive: true, mode: 0o700 });
      await atomicWrite(skillPath, bootstrap);
    }
    if (client === 'gemini' && antigravityBefore !== bootstrap) {
      if (await textFile(antigravitySkill) !== antigravityBefore) fail('Antigravity skill changed during installation.');
      await mkdir(dirname(antigravitySkill), { recursive: true, mode: 0o700 });
      await atomicWrite(antigravitySkill, bootstrap);
    }
    await atomicWrite(receipt, digest(bootstrap) + '\n');
    for (const { path, content } of legacySkills) {
      if (await textFile(path) !== content) fail('Global skill changed during migration: ' + path);
      await unlink(path);
    }
    if (updatedConfig) {
      if (await textFile(configPath) !== current) fail('Client configuration changed. Retry the update.');
      await atomicWrite(configPath, updatedConfig, (await lstat(configPath)).mode & 0o777);
    }
    if (!isCliOnly(client) && !configured) {
      if (await textFile(configPath) !== current) fail('Client configuration changed. Rerun the same installation.');
      const command = {
        codex: ['mcp', 'add', name, '--', 'npx', ...args],
        claude: ['mcp', 'add-json', '--scope', 'user', name, JSON.stringify({ type: 'stdio', command: 'npx', args })],
      }[client];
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
    for (const other of registry.workspaces.filter(item => item.id !== ws.id)) {
      const update = await (options.prepareHost ?? prepareHost)({ client: input.client, workspaceId: other.id }, dir);
      await update();
    }
    registry.workspaces = [...registry.workspaces.filter(item => item.id !== ws.id), ws];
    await atomicWrite(path, json(registry));
    return { status: 'workspace_registered', workspace: catalog.workspace, ...workspaceAccess(input.client, ws.id), ...(isNeutralClient(input.client) ? {
      skillPath: join(dir, input.client, 'skills/foundocs-workspace/SKILL.md'),
      next: 'Read the workspace skill directly to create or link a project. Once linked, follow these instructions. ' + neutralGuidance(input.client),
    } : { next: 'Reload the client, open your project folder and ask Foundocs to create or link its project.' }) };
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
    const prepareSkills = async (preview = false) => {
      const apply = await planBoundSkills(root, args.client,
        join(dir, 'skills-' + (isNeutralClient(args.client) ? 'neutral' : args.client) + '-' + digest(root)), await workspaceSkills(args.client, preview));
      await installLauncher(dirname(dir));
      return apply;
    };
    if (binding) {
      const current = catalog.projects.find(item => item.id === binding.project_id);
      if (current && (!binding.workspace_id || binding.workspace_id === ws.id) && (current.id === project?.id || (action === 'create' && current.name === name))) {
        if (binding.workspace_id) {
          const installSkills = await prepareSkills(experimentalSearch(binding));
          await installSkills();
        }
        return { status: 'already_linked', workspace: catalog.workspace, project: current, ...workspaceAccess(args.client, ws.id) };
      }
      if (!binding.workspace_id) throw new SetupError('project_installation', 'This folder has a project-scoped installation. Confirm the switch before rolling back that installation and linking the new target.', {
        previous: { projectId: binding.project_id }, target: { workspace: catalog.workspace, project: project ?? { name } },
      });
      if (args.replace !== binding.project_id) throw new SetupError('confirmation', 'Confirm switching the folder, then retry with --replace OLD_PROJECT_ID.', { previous: { workspaceId: binding.workspace_id, projectId: binding.project_id }, target: { workspace: catalog.workspace, project: project ?? { name } } });
    } else if (args.replace) fail('The previous folder binding changed; recheck the target.');
    const installSkills = await prepareSkills();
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
    // Do not carry the previous project's opt-in into a new binding.
    const { experimental: previousExperiment, ...retained } = binding ?? {};
    await atomicWrite(configPath, json({ ...retained, workspace_id: ws.id, project_id: project.id, session_history_since: new Date().toISOString() }), mode);
    await installSkills();
    if (pending) await unlink(journal);
    return { status: 'linked', workspace: catalog.workspace, project: { id: project.id, name: project.name }, ...workspaceAccess(args.client, ws.id) };
  });
}

// Respect the host's selected folder. A default workspace is never a document binding.
async function folderProject(server, workspaceId) {
  try {
    let folder = process.cwd();
    if (server.getClientCapabilities()?.roots) {
      const { roots } = await server.listRoots({}, { timeout: 3000 });
      if (roots.length !== 1) return null;
      folder = fileURLToPath(roots[0].uri);
    }
    let root = folder;
    try { root = (await execute('git', ['-C', folder, 'rev-parse', '--show-toplevel'], { timeout: 3000 })).stdout.trim(); }
    catch { /* Plain folders are bound at the selected directory. */ }
    const binding = await readJson(join(root, 'foundocs.json'));
    return binding?.workspace_id === workspaceId && uuid.test(binding.project_id) ? { projectId: binding.project_id, root } : null;
  } catch { return null; }
}

export async function globalToolOptions(root, binding, client, storage) {
  const dir = globalDirectory(storage);
  await privateDirectory(dir);
  const registry = await readJson(registryPath(dir, client));
  if (!uuid.test(binding.workspace_id) || !uuid.test(binding.project_id)) fail('Invalid project binding.');
  const ws = selectWorkspace(registry, binding.workspace_id);
  if (ws.id !== binding.workspace_id) fail('Workspace identity mismatch.');
  async function currentBinding() {
    const current = await readJson(join(root, 'foundocs.json'));
    return current?.workspace_id === ws.id && current.project_id === binding.project_id
      ? { projectId: current.project_id, root } : null;
  }
  return { botClient: client, updateStorage: dirname(dir), credentialPath: keyPath(dir, client, ws), projectId: null,
    workspaceId: ws.id, mcpUrl: ws.mcpUrl, folderProject: currentBinding };
}

export async function globalCommand(command, argv) {
  const action = command === 'mcp-global' ? null : argv.shift();
  const options = Object.fromEntries(['client', 'workspace', 'root', 'name', 'id', 'replace', 'storage'].map(key => [key, { type: 'string' }]));
  const { values } = parseArgs({ args: argv, options });
  if (command === 'project') return bindProject(action, values);
  const dir = globalDirectory(values.storage);
  const path = registryPath(dir, values.client);
  await privateDirectory(dir);
  const registry = await readJson(path);
  if (command === 'workspace' && action === 'list') return { defaultId: registry?.defaultId, workspaces: (registry?.workspaces ?? []).map(({ id, name }) => ({ id, name, ...workspaceAccess(values.client, id) })) };
  if (command === 'workspace' && action === 'update') {
    return withLock(dir, async () => {
      const registered = (await readJson(path))?.workspaces ?? [];
      for (const ws of registered) {
        const update = await prepareHost({ client: values.client, workspaceId: ws.id }, dir);
        await update();
      }
      return { status: 'updated', workspaces: registered.length, version };
    });
  }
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
  if (command !== 'mcp-global' || isNeutralClient(values.client) || !uuid.test(values.workspace)) fail('Unknown workspace operation.');
  const ws = selectWorkspace(registry, values.workspace);
  const { runBridge } = await import('./bridge.mjs');
  await runBridge({ botClient: values.client, updateStorage: dirname(dir), credentialPath: keyPath(dir, values.client, ws), projectId: null, workspaceId: ws.id, mcpUrl: ws.mcpUrl, folderProject: server => folderProject(server, ws.id) });
}
