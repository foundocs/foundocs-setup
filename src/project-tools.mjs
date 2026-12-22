import { interactive } from './bot-profile.mjs';
import { ruleView } from './rule-view.mjs';
import { experimentalSearch, isClient } from './skill-assets.mjs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import metadata from '../package.json' with { type: 'json' };
import { authorGuidance, canonicalRoot, doctor, experimentalMode, loadInstallation, SetupError, textFile, parseJson, UUID } from './setup.mjs';
import { resolveRuntime } from './runtime.mjs';
import { openToolSession } from './bridge.mjs';
import { globalToolOptions } from './global.mjs';

export async function connectProjectClient(root, binding, clientName, storage) {
  if (!isClient(clientName)) throw new SetupError('input', 'Unsupported --client.');
  if (binding.workspace_id) return openToolSession(await globalToolOptions(root, binding, clientName, storage));
  const options = { cwd: root, storageDir: storage };
  const manifest = await resolveRuntime(binding.project_id, options);
  const { directory } = await loadInstallation(root, options);
  return openToolSession({ ...manifest, botClient: clientName, updateStorage: dirname(dirname(directory)) });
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
      const send = () => session.callTool({ name, arguments: { ...args, project_id: binding.project_id } });
      if (name !== 'explore_docs' || args.experimental !== true) return send();
      return projectBinding(root).then(({ binding: current }) => {
        if (current.project_id !== binding.project_id || !experimentalSearch(current))
          throw new SetupError('input', 'Experimental search is disabled in this project.');
        return send();
      });
    },
    close: () => session.close(),
  };
}

function resultBody(result) {
  if (result.isError || result.structuredContent?.ok === false) process.exitCode = 1;
  return result.structuredContent ?? result.content;
}

async function context(client, available, projectId, question, compact, brief, decode = resultBody, focused = false) {
  const taskId = randomUUID();
  const read = (name, args) => client.callTool({ name, arguments: { project_id: projectId,
    taskId, readId: randomUUID(), purpose: 'Answer a project question', ...args } });
  if (focused) {
    const { rankedContext } = await import('./ranked-context.mjs');
    return rankedContext({ taskId, question, read, resultBody: decode, focused: true });
  }
  if (compact) {
    const { compactContext } = await import('./compact-context.mjs');
    const response = await compactContext({ taskId, question, available, read, resultBody: decode, brief });
    if (response) return response;
  }
  if (available.some(tool => tool.name === 'semantic_search_docs')) {
    const result = await read('semantic_search_docs', { query: question });
    const data = result.structuredContent?.data;
    if (result.isError || result.structuredContent?.ok === false || (data?.status === 'ready' && data.items?.length)) {
      return { taskId, result: decode(result) };
    }
  }
  if (!available.some(tool => tool.name === 'explore_docs')) throw new SetupError('input', 'Document evidence search unavailable.');
  const result = await read('explore_docs', { command: 'evidence ' + JSON.stringify(question) + ' /docs' });
  return { taskId, result: decode(result) };
}

// Share one authenticated connection and inventory, but never a task/read identity.
export async function contextBatch(questions, lookup) {
  const results = [];
  for (const question of questions) results.push(await lookup(question));
  return results;
}

async function updateNotice(client, tools, projectId, sessionId) {
  if (!sessionId || !tools.some(tool => tool.name === 'check_session_update')) return;
  try {
    const result = await client.callTool({ name: 'check_session_update', arguments: { project_id: projectId, sessionId } });
    if (result.structuredContent?.status === 'update_available') return result.structuredContent;
  } catch { /* Update checks are advisory. */ }
}

async function toolInput(input, optional = false) {
  if (input === undefined && optional && process.stdin.isTTY) return {};
  const limit = 16 * 1024 * 1024;
  if (input === undefined) {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > limit) throw new SetupError('input', 'Tool input exceeds the size limit.');
      chunks.push(chunk);
    }
    input = Buffer.concat(chunks).toString('utf8');
    if (optional && !input.trim()) return {};
  } else if (Buffer.byteLength(input) > limit) {
    throw new SetupError('input', 'Tool input exceeds the size limit.');
  }
  return parseJson(input, 'tool input');
}

export async function projectTools(operation, argv, defaultStorage, renderBrief = false) {
  if (operation === 'experimental') {
    const { values, positionals } = parseArgs({
      args: argv, allowPositionals: true, options: { root: { type: 'string', multiple: true } },
    });
    const words = positionals[0] === 'mode' ? positionals.slice(1) : positionals;
    const action = new Map([['켜줘', 'on'], ['꺼줘', 'off'], ['상태', 'status']]).get(words[0]) ?? words[0];
    if (values.root?.length !== 1 || words.length !== 1 || !['on', 'off', 'status'].includes(action)) {
      throw new SetupError('input', 'Use experimental on|off|status --root ABSOLUTE_PATH.');
    }
    return experimentalMode(values.root[0], action);
  }
  const flag = { type: 'boolean' };
  const text = { type: 'string' };
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: operation === 'context',
    options: {
      root: text, name: text, storage: text, client: text, 'session-id': text,
      ...(operation === 'context' && { brief: flag, standard: flag, batch: flag, focused: flag }),
      ...(operation !== 'tools' && { compact: flag }),
      ...(operation === 'call' && { json: text, rules: flag, 'known-rules': text }),
    },
  });
  const { root, binding } = await projectBinding(values.root ?? '');
  if (values.focused && !values.batch) throw new SetupError('input','--focused requires --batch.');
  if (values.batch) {
    if (!experimentalSearch(binding) || !values.brief || values.standard || !renderBrief ||
        !positionals.length || positionals.length > 10 || positionals.some(q => !q.trim() || Array.from(q).length > 512))
      throw new SetupError('input', 'Experimental --batch requires --brief and 1–10 questions of up to 512 characters.');
  } else if (operation === 'context' && (positionals.length !== 1 || !positionals[0].trim())) {
    throw new SetupError('input', 'Provide a project question.');
  }
  if (values.rules) {
    if (values.name !== undefined || values.json !== undefined) throw new SetupError('input', 'Use --rules without --name or --json.');
    values.name = 'get_rules_index';
    values.compact = true;
    values.json = JSON.stringify({ project_id: binding.project_id });
  }
  if (values['known-rules'] !== undefined &&
      (!values.compact || values.name !== 'get_rules_index' || !values['session-id']?.trim())) {
    throw new SetupError('input', '--known-rules needs a compact rules call and --session-id.');
  }
  // Resolve the opt-in from this binding on every invocation. Explicit
  // flags left behind by an old skill cannot activate another project.
  const preview = experimentalSearch(binding);
  let args;
  if (operation === 'call') {
    if (!values.name) throw new SetupError('input', 'Provide --name TOOL.');
    args = await toolInput(values.json);
    if (values.name === 'explore_docs' && args?.experimental === true && !preview)
      throw new SetupError('input', 'Experimental search is disabled in this project.');
    if (args?.project_id !== binding.project_id) throw new SetupError('input', 'Tool input must match the project_id in foundocs.json.');
  }
  if (operation === 'onboard') {
    if (!isClient(values.client)) throw new SetupError('input', 'Provide --client for author setup.');
    if (!interactive()) return { status: 'skipped' };
  }
  const client = await connectProjectClient(root, binding, values.client ?? 'gemini', values.storage ?? defaultStorage);
  try {
    const { tools } = await client.listTools();
    if (operation === 'onboard') {
      if (!tools.some(tool => tool.name === 'bot_profile') || !await client.onboard()) return { status: 'unavailable' };
      return { status: 'configured', next: authorGuidance };
    }
    if (operation === 'context') {
      const ranked = preview && !values.standard && tools.some(t => t.name === 'explore_docs' &&
        typeof t.description === 'string' && t.description.includes('evidence --ranked')) &&
        Array.from(positionals[0]).length <= 512;
      const focused = ranked && values.brief && renderBrief && tools.some(t =>
        t.name === 'explore_docs' && t.description?.includes('evidence --ranked --focus'));
      if (values.focused && !focused) throw new SetupError('input', 'Focused search requires server support.');
      if (values.batch) {
        if (!ranked) throw new SetupError('input', 'Batch context requires ranked evidence support.');
        const { briefContext } = await import('./ranked-context.mjs');
        const decode = result => {
          if (result.isError || result.structuredContent?.ok === false)
            throw new SetupError('input','Search failed. Retry the batch or use --standard for one question.');
          return result.structuredContent ?? result.content;
        };
        const results = await contextBatch(positionals,
          q => context(client, tools, binding.project_id, q, true, true, decode, focused));
        const update = await updateNotice(client, tools, binding.project_id, values['session-id']);
        if (update) process.stderr.write(`Foundocs update available: ${update.installedVersion} -> ${update.latestVersion}\n`);
        return { rendered: results.map((r, i) => (i + 1) + ' ' + briefContext(r)).join('\n') };
      }
      const [answer, update] = await Promise.all([
        context(client, tools, binding.project_id, positionals[0], ranked, values.brief && renderBrief, resultBody, focused),
        updateNotice(client, tools, binding.project_id, values['session-id']),
      ]);
      if (update) answer.update = update;
      if (ranked && values.brief && renderBrief) {
        const { briefContext } = await import('./ranked-context.mjs');
        return { rendered: briefContext(answer) };
      }
      return answer;
    }
    if (!values.name) return tools.map(tool => tool.name);
    const tool = tools.find(tool => tool.name === values.name);
    if (!tool) throw new SetupError('input', 'Tool unavailable in this project.');
    if (operation === 'tools') return tool;
    const [result, update] = await Promise.all([
      client.callTool({ name: tool.name, arguments: args }),
      tool.name !== 'check_session_update' && updateNotice(client, tools, binding.project_id, values['session-id']),
    ]);
    if (update) process.stderr.write(`Foundocs update available: ${update.installedVersion} -> ${update.latestVersion}\n`);
    const body = resultBody(result);
    if (!preview || !values.compact) return body;
    if (tool.name === 'get_rules_index' && !result.isError) {
      return ruleView(body, args, {session:values['session-id'], known:values['known-rules'],
        root, workspace:binding.workspace_id, client:values.client ?? 'gemini', storage:values.storage ?? defaultStorage});
    }
    const { compactRead } = await import('./compact-context.mjs');
    return compactRead(tool.name, args, body);
  } finally { await client.close(); }
}

async function episodeBatch(action, argv, storage) {
  const text = { type: 'string' };
  const { values } = parseArgs({ args: argv, options: {
    root: text, client: text, storage: text, json: { ...text, multiple: true }, id: { ...text, multiple: true },
    ...(action === 'delete' && { yes: { type: 'boolean' } }),
  } });
  if (!values.root || !isClient(values.client) || values.json?.length > 1) {
    throw new SetupError('input', 'Supply --root ABSOLUTE_PATH, --client CLIENT and at most one --json object.');
  }
  const input = await toolInput(values.json?.[0], true);
  const { episodeIds: ids = [], requestId = randomUUID() } = input;
  if (!Array.isArray(ids)) throw new SetupError('input', 'episodeIds must be an array.');
  const episodeIds = [...new Set([...(values.id ?? []), ...ids])];
  if (episodeIds.length < 1 || episodeIds.length > 100 || episodeIds.some(id => typeof id !== 'string' || !id.trim())) {
    throw new SetupError('input', 'Supply 1 to 100 unique non-empty episode IDs using --id or episodeIds.');
  }
  if (action === 'delete' && !values.yes) {
    const count = episodeIds.length;
    throw new SetupError('input', `Would permanently delete ${count} episode${count === 1 ? '' : 's'}. --yes is required.`);
  }
  if (typeof requestId !== 'string' || !UUID.test(requestId)) throw new SetupError('input', 'requestId must be a UUID.');
  const project = await openProject(values.root, { client: values.client, storageDir: values.storage ?? storage });
  try {
    const result = await project.callTool(action + '_episodes', { project_id: input.project_id, episodeIds, requestId });
    const body = resultBody(result);
    if (result.isError || body?.ok === false) return body;
    const batch = body?.ok === true ? body.data : body;
    if (!Array.isArray(batch?.succeeded) || !Array.isArray(batch.failed)) {
      throw new SetupError('episode', 'The server did not confirm the episode batch.');
    }
    if (batch.failed.length) process.exitCode = 1;
    return batch;
  } finally { await project.close(); }
}

async function submitEpisode({ root, client, storage }, payload) {
  const project = await openProject(root, { client, storageDir: storage });
  try {
    const result = await project.callTool('capture_episode', payload);
    if (!result.isError && result.structuredContent?.ok === true) return result.structuredContent.data;
    throw new SetupError('capture', 'Capture was not confirmed. Keep the original input for recovery.');
  } finally { await project.close(); }
}

export const launcherInfo = { version: metadata.version, commands: ['context', 'tools', 'call', 'experimental', 'doctor', 'initial-import', 'episode', 'onboard'] };

export async function runToolCli(operation, args, storage) {
  try {
    if (operation === 'doctor') {
      if (args.length !== 2 || args[0] !== '--root') throw new SetupError('input', 'Use doctor --root ABSOLUTE_PATH.');
      const result = await doctor(args[1], { storageDir: storage });
      process.stdout.write(JSON.stringify(result) + '\n');
      return;
    }
    if (operation === 'episode') {
      if (['archive', 'restore', 'delete'].includes(args[0])) {
        const batch = await episodeBatch(args[0], args.slice(1), storage);
        process.stdout.write(JSON.stringify(batch) + '\n');
        return;
      }
      if (args[0] !== 'record') throw new SetupError('input', 'Use episode record|archive|restore|delete --root ABSOLUTE_PATH --client CLIENT.');
      const { runRecord } = await import('../skills/foundocs-capture-episode/scripts/record.mjs');
      try { await runRecord(args.slice(1), { storage, submit: submitEpisode }); }
      catch (error) {
        if (error instanceof SetupError) throw error;
        // Parser and transport errors can include private capture text.
        throw new SetupError('capture', 'Could not confirm this capture. Keep the original input and check the binding before retrying.');
      }
      return;
    }
    if (operation === 'initial-import') {
      const { initialImport } = await import('./initial-import.mjs');
      await initialImport(args, storage);
      return;
    }
    const value = await projectTools(operation, args, storage, true);
    const text = operation === 'context' && value.rendered !== undefined ? value.rendered : JSON.stringify(value);
    process.stdout.write(text + '\n');
  } catch (error) {
    const safe = error instanceof SetupError ? { stage: error.stage, message: error.message, ...error.details }
      : { stage: 'local', message: 'Local operation failed. Check permissions and rerun; existing files and saved credentials are preserved.' };
    process.stderr.write(JSON.stringify({ ok: false, ...safe }) + '\n');
    process.exitCode = 1;
  }
}
