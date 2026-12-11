import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { canonicalRoot, loadInstallation, SetupError, textFile, parseJson } from './setup.mjs';
import { resolveRuntime } from './runtime.mjs';
import { openToolSession } from './bridge.mjs';
import { globalToolOptions } from './global.mjs';

export async function connectProjectClient(root, binding, clientName, storage) {
  if (binding.workspace_id) return openToolSession(await globalToolOptions(root, binding, clientName, storage));
  const options = { cwd: root, storageDir: storage };
  const manifest = await resolveRuntime(binding.project_id, options);
  const { directory } = await loadInstallation(root, options);
  return openToolSession({ ...manifest, updateStorage: dirname(dirname(directory)) });
}

async function projectBinding(rootPath) {
  const root = await canonicalRoot(rootPath);
  const binding = parseJson(await textFile(join(root, 'foundocs.json')), 'foundocs.json');
  if (!binding?.project_id) throw new SetupError('input', 'A bound project root is required.');
  return { root, binding };
}

export async function openProject(rootPath, { client = 'codex', storageDir } = {}) {
  const { root, binding } = await projectBinding(rootPath);
  const session = await connectProjectClient(root, binding, client, storageDir);
  return {
    listTools: () => session.listTools(),
    callTool(name, args = {}) {
      if (args.project_id !== undefined && args.project_id !== binding.project_id) {
        throw new SetupError('input', 'Tool input must match the project_id in foundocs.json.');
      }
      return session.callTool({ name, arguments: { ...args, project_id: binding.project_id } });
    },
    close: () => session.close(),
  };
}

function resultBody(result) {
  if (result.isError || result.structuredContent?.ok === false) process.exitCode = 1;
  return result.structuredContent ?? result.content;
}

async function context(client, available, projectId, question) {
  const taskId = randomUUID();
  const read = (name, args) => client.callTool({ name, arguments: { project_id: projectId,
    taskId, readId: randomUUID(), purpose: 'Answer a project question', ...args } });
  if (available.some(tool => tool.name === 'semantic_search_docs')) {
    const result = await read('semantic_search_docs', { query: question });
    const data = result.structuredContent?.data;
    if (result.isError || result.structuredContent?.ok === false || (data?.status === 'ready' && data.items?.length)) {
      return { taskId, result: resultBody(result) };
    }
  }
  if (!available.some(tool => tool.name === 'explore_docs')) throw new SetupError('input', 'Document evidence search unavailable.');
  const result = await read('explore_docs', { command: 'evidence ' + JSON.stringify(question) + ' /docs' });
  return { taskId, result: resultBody(result) };
}

export async function projectTools(operation, argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: operation === 'context', options: { root: { type: 'string' }, name: { type: 'string' }, storage: { type: 'string' }, client: { type: 'string' }, 'session-id': { type: 'string' } } });
  const { root, binding } = await projectBinding(values.root ?? '');
  if (operation === 'context' && (positionals.length !== 1 || !positionals[0].trim())) {
    throw new SetupError('input', 'Provide a project question.');
  }
  let args;
  if (operation === 'call') {
    if (!values.name) throw new SetupError('input', 'Provide --name TOOL.');
    const chunks = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > 16 * 1024 * 1024) throw new SetupError('input', 'Tool input exceeds the size limit.');
      chunks.push(chunk);
    }
    args = parseJson(Buffer.concat(chunks).toString('utf8'), 'tool input');
    if (args?.project_id !== binding.project_id) throw new SetupError('input', 'Tool input must match the project_id in foundocs.json.');
  }
  const client = await connectProjectClient(root, binding, values.client ?? 'gemini', values.storage);
  try {
    const { tools } = await client.listTools();
    if (operation === 'context') {
      const sessionId = values['session-id'];
      const notice = sessionId && tools.some(tool => tool.name === 'check_session_update')
        ? client.callTool({ name: 'check_session_update', arguments: { project_id: binding.project_id, sessionId } })
            .then(result => result.structuredContent).catch(() => undefined)
        : undefined;
      const [answer, update] = await Promise.all([context(client, tools, binding.project_id, positionals[0]), notice]);
      if (update?.status === 'update_available') answer.update = update;
      return answer;
    }
    if (!values.name) return tools.map(tool => tool.name);
    const tool = tools.find(tool => tool.name === values.name);
    if (!tool) throw new SetupError('input', 'Tool unavailable in this project.');
    if (operation === 'tools') return tool;
    const result = await client.callTool({ name: tool.name, arguments: args });
    return resultBody(result);
  } finally { await client.close(); }
}
