import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { canonicalRoot, SetupError, textFile, parseJson } from './setup.mjs';

export async function connectProjectClient(root, binding, clientName, storage) {
  const argv = binding.workspace_id
    ? ['mcp-global', '--client', clientName, '--workspace', binding.workspace_id, ...(storage ? ['--storage', storage] : [])]
    : ['mcp', '--project-id', binding.project_id];
  const client = new Client({ name: 'foundocs-project-cli', version: '1' });
  try {
    const env = { ...process.env, ...(storage ? { FOUNDOCS_SETUP_HOME: storage } : {}) };
    await client.connect(new StdioClientTransport({ command: process.execPath, cwd: root, env, stderr: 'ignore',
      args: [fileURLToPath(new URL('./cli.mjs', import.meta.url)), ...argv] }));
    return client;
  } catch (error) { await client.close().catch(() => {}); throw error; }
}

export async function projectTools(operation, argv) {
  const { values } = parseArgs({ args: argv, options: { root: { type: 'string' }, name: { type: 'string' }, storage: { type: 'string' } } });
  const root = await canonicalRoot(values.root ?? '');
  const binding = parseJson(await textFile(join(root, 'foundocs.json')), 'foundocs.json');
  if (!binding?.project_id) throw new SetupError('input', 'A bound project root is required.');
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
  const client = await connectProjectClient(root, binding, 'gemini', values.storage);
  try {
    const { tools } = await client.listTools();
    if (!values.name) return tools.map(tool => tool.name);
    const tool = tools.find(tool => tool.name === values.name);
    if (!tool) throw new SetupError('input', 'Tool unavailable in this project.');
    if (operation === 'tools') return tool;
    const result = await client.callTool({ name: tool.name, arguments: args });
    if (result.isError || result.structuredContent?.ok === false) process.exitCode = 1;
    return result.structuredContent ?? result.content;
  } finally { await client.close(); }
}
