import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, unlink, writeFile, lstat } from 'node:fs/promises';
import { isClient } from './skill-assets.mjs';
import { homedir } from 'node:os';
import { join, relative, isAbsolute, dirname, sep } from 'node:path';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const photos = ['Claude', 'Codex', 'Gemini', 'Grok Bot', 'Duet', 'Dots', 'Muse', 'Pickle', 'Aveltar'];
const tools = new Set(['create_doc', 'update_doc', 'delete_doc', 'move_docs', 'undo_content_move', 'set_content_status',
  'capture_episode', 'mutate_discussion', 'mutate_shared_content', 'dream_memory', 'report_retrieval_evaluations', 'report_retrieval_evaluation']);

export const botTool = {
  name: 'bot_profile',
  description: 'Manage your personal bots. List first. Use sets the default only for this folder and host. Clear returns to your own name. Create does not switch unless useNow is true. For one write pass asBot (name or ID) directly to the writing tool. Delete only on explicit request.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['project_id', 'action'], properties: {
    project_id: { type: 'string', format: 'uuid' }, action: { type: 'string', enum: ['list', 'create', 'update', 'delete', 'use', 'clear'] },
    id: { type: 'string', format: 'uuid' }, name: { type: 'string', minLength: 1, maxLength: 40 },
    image: { type: 'string', enum: photos }, useNow: { type: 'boolean' },
  } },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
};
export function botTools(available) {
  return [...available.map(t => !tools.has(t.name) ? t : { ...t, inputSchema: { ...t.inputSchema, properties: {
    ...t.inputSchema.properties, asBot: { type: 'string', description: 'Use your bot name or ID only for this operation.' },
  } } }), botTool];
}

const inside = (parent, path) => {
  const rel = relative(parent, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
};
async function preference(root, key, value) {
  const dir = join(homedir(), '.config', 'foundocs', 'bots');
  const path = join(dir, key + '.json');
  if (value === undefined) {
    try {
      const { id } = JSON.parse(await readFile(path, 'utf8'));
      if (uuid.test(id)) return id;
    } catch { /* A missing preference never blocks ordinary operations. */ }
    return null;
  }
  // Do not create any configuration in the checkout, including via symlinks.
  const canonical = await realpath(root);
  for (let parent = dir; ; parent = dirname(parent)) {
    const git = await lstat(join(parent, '.git')).catch(e => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (git) throw Error('Refusing to store a private selection in a Git checkout.');
    if (parent === dirname(parent)) break;
  }
  for (const part of [homedir(), join(homedir(), '.config'), dirname(dir), dir]) {
    if (inside(canonical, part)) throw Error('Private settings would be inside the project.');
    try {
      if ((await lstat(part)).isSymbolicLink()) throw Error('Private settings require a regular directory.');
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      await mkdir(part, { mode: 0o700, recursive: true });
    }
    if (inside(canonical, await realpath(part))) throw Error('Private settings would be inside the project.');
  }
  if (value === null) {
    await unlink(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
    return null;
  }
  const tmp = path + '.' + randomUUID();
  await writeFile(tmp, JSON.stringify({ id: value }), { flag: 'wx', mode: 0o600 });
  try { await rename(tmp, path); } finally { await unlink(tmp).catch(() => {}); }
  return value;
}

export function supportsBots(scope, client) {
  return isClient(client) && /^[a-f0-9]{64}$/.test(scope);
}
export async function withBots(params, { root, client, scope, url, credential, projectId, send }) {
  const args = params.arguments;
  if (!args || args.project_id !== projectId || !root || !supportsBots(scope, client)) return send(params);
  const folder = await realpath(root).catch(() => root);
  const key = createHash('sha256').update(JSON.stringify([url.origin, scope, projectId, folder, client])).digest('hex');
  const manage = async (command) => {
    const result = await fetch(new URL('/api/projects/' + projectId + '/bot-profiles', url), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Authorization: 'Bearer ' + await credential(), 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
    });
    if (!result.ok) throw Error('Profile request failed.');
    return (await result.json()).profiles;
  };
  const reply = body => ({ structuredContent: body, content: [{ type: 'text', text: JSON.stringify(body) }], isError: !body.ok });
  const fail = message => reply({ ok: false, error: { code: 'BOT_PROFILE_ERROR', message } });
  const find = (list, id, name) => list.find(p => id ? p.id === id : typeof name === 'string' && p.name.toLowerCase() === name.trim().normalize('NFC').toLowerCase());
  let id = await preference(root, key);
  if (params.name === botTool.name) {
    try {
      const { action, name, image } = args;
      if (!botTool.inputSchema.properties.action.enum.includes(action) || (image && !photos.includes(image))) return fail('Check action or image.');
      let profiles = await manage({ action: 'list' });
      let selected = find(profiles, args.id, name);
      if (action === 'create') {
        profiles = await manage({ action, name, image: image === 'Aveltar' ? randomUUID() : image || photos.find(p => p.toLowerCase() === name?.toLowerCase()) || randomUUID() });
        selected = find(profiles, null, name);
      }
      if (action === 'update' || action === 'delete') {
        if (!uuid.test(args.id) || !selected) return fail('List your bots and provide the exact ID.');
        profiles = await manage(action === 'delete' ? { action, id: selected.id } : {
          action, id: selected.id, name: name ?? selected.name, image: image === 'Aveltar' ? randomUUID() : image ?? selected.image,
        });
      }
      if (action === 'use' || (action === 'create' && args.useNow === true)) {
        if (!selected) return fail('No matching personal bot. Check the name or ID.');
        id = await preference(root, key, selected.id);
      } else if (action === 'clear' || (action === 'delete' && args.id === id)) {
        id = await preference(root, key, null);
      }
      return reply({ ok: true, data: { profiles, client, defaultProfile: profiles.find(p => p.id === id) ?? null } });
    } catch { return fail('Check your personal bots and local settings. List before retrying a change.'); }
  }
  const { asBot, ...rest } = args;
  if (asBot !== undefined) {
    if (!tools.has(params.name)) return fail('This operation does not accept asBot.');
    const profiles = await manage({ action: 'list' });
    const selected = profiles.find(p => p.id === asBot) ?? find(profiles, null, asBot);
    if (!selected) return fail('No matching personal bot. The operation was not sent.');
    id = selected.id;
  }
  if (!id) return send(params);
  return send({ ...params, arguments: rest, _meta: { ...params._meta, 'io.foundocs/bot': { id, fallback: asBot === undefined } } });
}
