import { createInterface } from 'node:readline/promises';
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
      if (value === undefined) return {};
      await mkdir(part, { mode: 0o700, recursive: true });
    }
    if (inside(canonical, await realpath(part))) throw Error('Private settings would be inside the project.');
  }
  const file = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (file && !file.isFile()) throw Error('Private settings require a regular file.');
  if (value === undefined) {
    if (!file) return {};
    const { id, mode, promptedAt } = JSON.parse(await readFile(path, 'utf8'));
    return {
      id: typeof id === 'string' && uuid.test(id) ? id : undefined,
      mode: ['bot', 'human', 'keep'].includes(mode) ? mode : undefined,
      promptedAt: typeof promptedAt === 'string' ? promptedAt : undefined,
    };
  }
  const tmp = path + '.' + randomUUID();
  await writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  try { await rename(tmp, path); } finally { await unlink(tmp).catch(() => {}); }
  return value.id;
}

export function supportsBots(scope, client) {
  return isClient(client) && /^[a-f0-9]{64}$/.test(scope);
}
const find = (list, id, name) => list.find(p => id ? p.id === id : typeof name === 'string' && p.name.toLowerCase() === name.trim().normalize('NFC').toLowerCase());

export function interactive() {
  return !!process.stdin.isTTY && !!process.stdout.isTTY && !['true', '1'].includes(process.env.CI);
}

async function question(message) {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const controller = new AbortController();
  rl.once('close', () => controller.abort());
  rl.once('SIGINT', () => controller.abort());
  try { return (await rl.question(message, { signal: controller.signal })).trim(); }
  finally { rl.close(); }
}

const defaults = { codex: 'Codex', claude: 'Claude', gemini: 'Gemini', 'grok-bot': 'Grok Bot', generic: 'Foundocs' };

async function profilesFor({ root, client, scope, projectId, url, credential }) {
  const folder = await realpath(root).catch(() => root);
  const key = createHash('sha256').update(JSON.stringify([url.origin, scope, projectId, folder, client])).digest('hex');
  const manage = async (command) => {
    const result = await fetch(new URL('/api/projects/' + projectId + '/bot-profiles', url), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
      headers: { Authorization: 'Bearer ' + await credential(), 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
    });
    if (!result.ok) throw Error('Profile request failed.');
    const { profiles } = await result.json();
    if (!Array.isArray(profiles) || profiles.some(p => typeof p?.id !== 'string' || !uuid.test(p.id) || typeof p.name !== 'string')) {
      throw Error('Invalid personal bot list.');
    }
    return profiles;
  };
  const read = () => preference(root, key);
  const save = (mode, id) => {
    if (mode === 'bot' && !uuid.test(id)) throw Error('Invalid bot ID.');
    return preference(root, key, { mode, id, promptedAt: new Date().toISOString() });
  };
  return { read, save, manage };
}

const displayName = profile => profile.name.replace(/\p{C}/gu, '');
function selectedId(profiles, choice, first) {
  const selected = profiles[choice - first];
  if (!/^[1-9]\d*$/.test(choice) || !selected) throw Error('No bot selected.');
  return selected.id;
}

// Serialize terminal access and recheck the scope after any earlier prompt.
let pending = Promise.resolve();
function promptOnce(store, client, setup) {
  const operation = pending.then(async () => {
    const state = await store.read();
    if (state.id || state.mode || state.promptedAt) return state.id;
    const name = defaults[client];
    const list = () => store.manage({ action: 'list' });
    const create = async () => {
      const profiles = await store.manage({ action: 'create', name, image: photos.includes(name) ? name : randomUUID() });
      const bot = find(profiles, null, name);
      if (!bot) throw Error('Could not confirm the new profile.');
      return bot;
    };
    if (setup) {
      let profiles = await list();
      if (!profiles.length) profiles = [await create()];
      const menu = profiles.map((p, i) => `${i + 2}. 봇 프로필 (${displayName(p)})`).join('\n');
      const choice = await question(`[${client}] 기본 작성자를 선택하세요.\n1. 본인 이름\n${menu}\n> `);
      if (choice === '1') return store.save('human');
      return store.save('bot', selectedId(profiles, choice, 2));
    }
    const choice = await question(`[${client}] 현재 작성자: 본인 이름 (기존 기록은 API 키 이름 유지)
봇 프로필이 설정돼 있지 않은데 설정할까요?
1. ${name} 생성 또는 사용
2. 기존 개인 봇 선택
3. 현재 설정 유지 (다시 묻지 않음)
> `);
    if (choice === '3') return store.save('keep');
    if (!['1', '2'].includes(choice)) throw Error('No author selected.');
    const profiles = await list();
    if (choice === '1') {
      const bot = find(profiles, null, name) ?? await create();
      return store.save('bot', bot.id);
    }
    if (!profiles.length) throw Error('No personal bots.');
    const menu = profiles.map((p, i) => `${i + 1}. ${displayName(p)}`).join('\n');
    const index = await question(`개인 봇 프로필 선택\n${menu}\n> `);
    return store.save('bot', selectedId(profiles, index, 1));
  });
  pending = operation.catch(() => {});
  return operation;
}

export async function onboardBots(options) {
  if (!interactive() || !options.root || !supportsBots(options.scope, options.client)) return false;
  await promptOnce(await profilesFor(options), options.client, true);
  return true;
}

export async function withBots(params, options) {
  const { root, client, scope, projectId, send } = options;
  const args = params.arguments;
  const reply = body => ({ structuredContent: body, content: [{ type: 'text', text: JSON.stringify(body) }], isError: !body.ok });
  const fail = message => reply({ ok: false, error: { code: 'BOT_PROFILE_ERROR', message } });
  if (!args || args.project_id !== projectId || !root || !supportsBots(scope, client)) {
    if (args?.asBot !== undefined) return fail('Cannot verify the requested personal bot. The operation was not sent.');
    return send(params);
  }
  const store = await profilesFor(options);
  const { manage } = store;
  let id;
  if (params.name === botTool.name) {
    try {
      id = (await store.read()).id;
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
        id = await store.save('bot', selected.id);
      } else if (action === 'clear' || (action === 'delete' && args.id === id)) {
        id = await store.save('human');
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
  } else if (tools.has(params.name) && interactive()) {
    try { id = await promptOnce(store, client, false); }
    catch { return fail('Could not confirm the author. Check bot_profile and local settings. The operation was not sent.'); }
  } else {
    // Missing or unsafe preferences must never block unattended operations.
    id = (await store.read().catch(() => ({}))).id;
  }
  if (!id) return send(params);
  return send({ ...params, arguments: rest, _meta: { ...params._meta, 'io.foundocs/bot': { id, fallback: asBot === undefined } } });
}
