import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uploadLocalImage } from '../src/upload-image.mjs';

test('scene upload preserves source bytes and validates the returned project-scoped reference', async t => {
  const root = await mkdtemp(join(tmpdir(), 'scene-project-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = '{"type":"excalidraw","version":2,"elements":[]}';
  await writeFile(join(root, 'scene.excalidraw'), source);
  const ref = '/api/projects/project/scenes/' + 'a'.repeat(64) + '.excalidraw';
  const upload = returned => uploadLocalImage({ root, scene: true, args: { project_id: 'project', filePath: 'scene.excalidraw', alt: '그림' },
    endpoint: 'https://mcp.example/mcp', credential: async () => 'test', send: async (url, init) => {
      assert.equal(url.pathname, '/api/projects/project/scenes');
      assert.equal(url.searchParams.get('alt'), '그림');
      assert.equal(init.body.toString(), source);
      return Response.json({ url: returned, size: init.body.length, markdown: '![그림](' + returned + ')' });
    } });
  assert.equal((await upload(ref)).structuredContent.url, ref);
  assert.equal((await upload('https://other.test' + ref)).isError, true);
});

test('local image uploads bytes only to the MCP origin and rejects a symlink outside the project', async t => {
  const root = await mkdtemp(join(tmpdir(), 'image-project-'));
  const outside = await mkdtemp(join(tmpdir(), 'image-outside-'));
  t.after(async () => { await rm(root, { recursive: true }); await rm(outside, { recursive: true }); });
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9frb8AAAAASUVORK5CYII=', 'base64');
  await writeFile(join(root, 'image.png'), bytes);
  await writeFile(join(outside, 'other.png'), bytes);
  await symlink(join(outside, 'other.png'), join(root, 'linked.png'));
  let calls = 0;
  const upload = filePath => uploadLocalImage({ root, args: { project_id: 'project', filePath }, endpoint: 'https://mcp.example/mcp',
    credential: async () => 'test-key', send: async (url, init) => {
      calls++;
      assert.equal(url.href, 'https://mcp.example/api/projects/project/images');
      assert.equal(init.redirect, 'error'); assert.deepEqual(init.body, bytes);
      return Response.json({ url: 'https://foundocs.velodyusercontents.com/images/' + 'a'.repeat(64) + '.png', markdown: '![](...)', size: bytes.length });
    } });
  assert.ok((await upload('image.png')).structuredContent);
  assert.equal((await upload('linked.png')).isError, true);
  assert.equal(calls, 1);
});
