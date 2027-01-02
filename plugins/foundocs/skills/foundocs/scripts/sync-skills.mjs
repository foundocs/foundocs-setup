// Optional standalone installation. Never overwrite project files, execute
// downloaded code, edit host settings, or use the user's OAuth credentials.
import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const releaseUrl = /^https:\/\/raw\.githubusercontent\.com\/foundocs\/(?:agent-kit|foundocs-setup)\/[a-f0-9]{40}\/plugins\/foundocs\/skills-manifest\.json$/;
const skillPath = /^skills\/(foundocs(?:-[a-z-]+)?)\/(?:SKILL\.md|references\/[a-z-]+\.md|scripts\/[a-z-]+\.mjs)$/;
const maxBytes = 256 * 1024;

async function download(url, max, sha, send) {
  if (!/^[a-f0-9]{64}$/.test(sha)) throw Error('Missing SHA-256');
  const res = await send(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!res.ok || !res.body) throw Error('Download failed');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > max) throw Error('Download exceeds limit');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (digest(bytes) !== sha) throw Error('SHA-256 mismatch');
  return bytes;
}

export async function syncSkills(root, client, release, send = fetch) {
  const { version, unchanged, manifestUrl, sha256 } = release;
  if (!isAbsolute(root) || !['codex', 'claude'].includes(client) || !/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid input');
  if (unchanged === true) return { version, unchanged: true };
  if (unchanged !== false || typeof manifestUrl !== 'string' || !releaseUrl.test(manifestUrl)) throw Error('Invalid release URL');
  const manifest = JSON.parse((await download(manifestUrl, maxBytes, sha256, send)).toString());
  const { files } = manifest;
  if (manifest.version !== version || !Array.isArray(files) || !files.length || files.length > 128) throw Error('Invalid manifest');
  const paths = new Set(), names = new Set();
  let total = 0;
  for (const file of files) {
    const match = typeof file.path === 'string' && skillPath.exec(file.path);
    if (!match || paths.has(file.path) || !Number.isInteger(file.bytes) || file.bytes < 1 ||
        file.bytes > maxBytes || (total += file.bytes) > 4 * 1024 * 1024) throw Error('Invalid file');
    names.add(match[1]);
    paths.add(file.path);
  }
  if (!names.has('foundocs') || [...names].some(name => !paths.has('skills/' + name + '/SKILL.md'))) throw Error('Incomplete skill');

  // Stage all verified bytes in bounded memory before creating any files.
  const host = join(await realpath(root), client === 'codex' ? '.agents' : '.claude');
  const skills = join(host, 'skills');
  const directories = [host, skills, ...[...names].map(name => join(skills, name))];
  for (const directory of directories) {
    const existing = await lstat(directory).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (existing && (!existing.isDirectory() || (directory !== host && directory !== skills))) throw Error('Unsafe or existing destination');
  }
  const staged = new Map();
  for (let offset = 0; offset < files.length; offset += 4) {
    await Promise.all(files.slice(offset, offset + 4).map(async file => {
      const bytes = await download(new URL(file.path, manifestUrl).href, file.bytes, file.sha256, send);
      if (bytes.length !== file.bytes) throw Error('Byte count mismatch');
      staged.set(file.path, bytes);
    }));
  }
  const created = [], written = [];
  try {
    for (const path of directories) {
      try { await mkdir(path, { mode: 0o700 }); created.push(path); }
      catch (error) {
        if (error.code !== 'EEXIST' || (path !== host && path !== skills) || !(await lstat(path)).isDirectory()) throw error;
      }
    }
    for (const name of names) {
      for (const sub of ['references', 'scripts']) {
        const dir = join(skills, name, sub);
        if (![...paths].some(path => path.startsWith('skills/' + name + '/' + sub + '/'))) continue;
        await mkdir(dir, { mode: 0o700 });
        created.push(dir);
      }
    }
    for (const [path, bytes] of staged) {
      const dest = join(host, path);
      await writeFile(dest, bytes, { flag: 'wx', mode: 0o600 });
      written.push(dest);
    }
  } catch (error) {
    for (const path of written) await unlink(path).catch(() => {});
    for (const path of created.reverse()) await rmdir(path).catch(() => {});
    throw error;
  }
  return { version, installed: [...names], files: staged.size };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const [rootFlag, root, clientFlag, client, extra] = process.argv.slice(2);
    if (rootFlag !== '--root' || clientFlag !== '--client' || extra !== undefined) throw Error('Invalid arguments');
    let input = '';
    for await (const data of process.stdin.setEncoding('utf8')) {
      input += data;
      if (input.length > maxBytes) throw Error('Invalid response');
    }
    console.log(JSON.stringify(await syncSkills(root, client, JSON.parse(input))));
  } catch {
    console.error('Skill installation stopped. Check the pinned release, network, destination and existing skills.');
    process.exitCode = 1;
  }
}
