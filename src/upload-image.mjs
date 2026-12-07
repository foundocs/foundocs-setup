import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, relative, isAbsolute, sep } from 'node:path';

const limit = 4 * 1024 * 1024;
export const localImageTool = {
  name: 'upload_local_image',
  description: 'Upload a project image from disk (PNG, JPEG, GIF or WebP, up to 4 MiB). Paths are relative to the bound project or absolute within it. Returns the public URL and ready-to-insert Markdown. Anyone with that URL can see the file even if its document is private.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['project_id', 'filePath'], properties: {
    project_id: { type: 'string', format: 'uuid' }, filePath: { type: 'string', minLength: 1 }, alt: { type: 'string', maxLength: 200 },
  } },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

export const localSceneTool = {
  ...localImageTool,
  name: 'upload_local_excalidraw',
  description: 'Upload a .excalidraw scene inside the bound project (up to 4 MiB) and get its Markdown image reference. The original JSON is readable by project readers and when referenced by a current public document.',
};

export async function uploadLocalImage({ root, args, endpoint, credential, send = fetch, scene = false }) {
  const error = message => ({ isError: true, content: [{ type: 'text', text: message }] });
  if (!root || typeof args.filePath !== 'string' || !args.filePath || (args.alt !== undefined && (typeof args.alt !== 'string' || args.alt.length > 200 || /[\r\n]/.test(args.alt)))) return error('Supply a project image path and optional one-line alt text.');
  let bytes;
  try {
    const directory = await realpath(root);
    const path = await realpath(resolve(directory, args.filePath));
    const subpath = relative(directory, path);
    if (!subpath || subpath.startsWith('..' + sep) || subpath === '..' || isAbsolute(subpath) || subpath.split(sep).some(part => part.startsWith('.'))) return error('Choose an image inside the bound project, outside hidden directories.');
    if (scene && !/\.excalidraw$/i.test(path)) return error('Choose a .excalidraw file.');
    if (!scene && !/\.(?:png|jpe?g|gif|webp)$/i.test(path)) return error('Use a PNG, JPEG, GIF or WebP file.');
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > limit) return error('Choose a regular image file up to 4 MiB.');
      const buffer = Buffer.alloc(stat.size + 1);
      let used = 0;
      while (used < buffer.length) {
        const { bytesRead } = await file.read(buffer, used, buffer.length - used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      if (used !== stat.size) return error('File changed during upload. Retry with the finished image.');
      bytes = buffer.subarray(0, used);
    } finally { await file.close(); }
  } catch { return error('Cannot read the selected project image.'); }
  const target = new URL('/api/projects/' + encodeURIComponent(args.project_id) + (scene ? '/scenes' : '/images'), endpoint);
  if (args.alt) target.searchParams.set('alt', args.alt);
  const response = await send(target, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25000),
    headers: { Authorization: 'Bearer ' + await credential(), 'Content-Type': 'application/octet-stream' }, body: bytes });
  if (!response.ok) return error('Image upload failed (HTTP ' + response.status + '). Check the file, project write permission and storage availability.');
  const result = await response.json();
  const scenePrefix = '/api/projects/' + args.project_id + '/scenes/';
  const validUrl = scene ? typeof result.url === 'string' && result.url.startsWith(scenePrefix) && /^[a-f0-9]{64}\.excalidraw$/.test(result.url.slice(scenePrefix.length))
    : /^https:\/\/foundocs\.velodyusercontents\.com\/images\/[0-9a-f]{64}\.(?:png|jpeg|gif|webp)$/.test(result.url);
  if (!validUrl || typeof result.markdown !== 'string' || result.size !== bytes.length) return error('Invalid image upload receipt.');
  return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
}
