import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uploadLocalImage } from '../src/upload-image.mjs';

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
