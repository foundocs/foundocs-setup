// Optional full measurement with a compatible server checkout passed as argv[2].
// Exercises the actual SDK, product MCP routes, plugin and installer bridge.
// Authentication is a fixture. No remote service, real credential or model.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { encode } from 'gpt-tokenizer/encoding/o200k_base';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openToolSession } from '../src/bridge.mjs';
import { skillAssets } from '../src/skill-assets.mjs';
import { ruleView } from '../src/rule-view.mjs';

const server = process.argv[2] && pathToFileURL(resolve(process.argv[2], 'apps/server/src/mcp') + '/');
const { mcpRoutes, readMcpConfig } = server ? await import(new URL('routes.ts', server)) : {};
const { getSkills } = server ? await import(new URL('get-skills.ts', server)) : {};
const tokens = x => encode(typeof x === 'string' ? x : JSON.stringify(x)).length;
const projectId = 'd640cfc0-ad32-4845-923d-e6d8744c4343';
const workspaceId = '0afdd163-2926-4f3a-b647-357f52dbd7cc';
const principal = { type: 'key', keyId: 'test' };
const app = server && mcpRoutes({
  authenticateKey: async () => principal,
  authenticateMcpToken: async token => ({ principal, clientId: token === 'fdo_at_chatgpt' ? 'https://chatgpt.com/oauth/client.json' : 'plugin', scopes: ['mcp:read','mcp:write'] }),
  consumeMcpRateLimit: async () => ({ allowed: true, retryAfterSeconds: 60 }),
}, readMcpConfig({}));
const mcpUrl = 'http://127.0.0.1:6400/';
const localFetch = (input, init) => app.request(new Request(input, init));
async function measure(client, instructions) {
  const { tools } = await client.listTools();
  const input = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
  return {
    tools: tools.length,
    instructions: tokens(instructions ?? ''),
    fullDiscovery: tokens({ tools }),
    inputCatalog: tokens(input),
    getDocInput: tokens(input.find(t => t.name === 'get_doc')),
  };
}
async function remote(token) {
  const client = new Client({ name: 'plugin-measurement', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: 'Bearer ' + token } }, fetch: localFetch,
  });
  try {
    await client.connect(transport);
    return await measure(client, client.getInstructions());
  } finally { await client.close(); }
}

async function npm() {
  const original = globalThis.fetch;
  const root = await mkdtemp(join(tmpdir(), 'foundocs-measurement-'));
  const credentialPath = join(root, 'fixture.json');
  let client;
  try {
    await writeFile(credentialPath, JSON.stringify({ projectId, workspaceId, value: 'sd_fixture' }), { mode: 0o600 });
    globalThis.fetch = localFetch;
    client = await openToolSession({ projectId, workspaceId, mcpUrl, credentialPath, root, client: 'codex', managedStdio: true, updateStorage: root });
    return await measure(client, client.instructions);
  } finally {
    globalThis.fetch = original;
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
}

const plugin = new URL('../plugins/foundocs/', import.meta.url);
const manifestBytes = await readFile(new URL('skills-manifest.json', plugin));
const { version, files } = JSON.parse(manifestBytes);
const inline = await Promise.all(files.map(async ({ path }) => ({ path, content: await readFile(new URL(path, plugin), 'utf8') })));
const installed = skillAssets('codex', false).map(({ name, content }) => ({ path: name.replace(/^\.agents\//,''), content }));
const entries = assets => {
  const skills = assets.filter(f => f.path.endsWith('/SKILL.md'));
  return { frontmatter: tokens(skills.map(s => s.content.split('---')[1])), main: tokens(skills.find(s => s.path === 'skills/foundocs/SKILL.md').content),
    allEntryBodies: skills.reduce((n, s) => n + tokens(s.content), 0) };
};

// The product may still point to a prior version during development. Derive
// a commit-shaped fixture from the local manifest for the pre-release estimate.
const release = getSkills?.({ include_files: true });
const sha256 = createHash('sha256').update(manifestBytes).digest('hex');
const pinned = release?.sha256 === sha256 && release.files.length === files.length;
const revision = sha256.slice(0,40);
const base = 'https://raw.githubusercontent.com/foundocs/agent-kit/' + revision + '/plugins/foundocs/';
const compact = pinned ? getSkills({}) : { version, unchanged: false, manifestUrl: base + 'skills-manifest.json', sha256 };
const fileList = pinned ? release : { ...compact, files: files.map(file => ({ ...file, url: base + file.path })) };
const rules = { ok:true, data: { directories: [{ directory: 'ui', description: 'Interface guidelines' }],
  rootRules: Array.from({ length: 12 }, (_, i) => ({ file: 'workflow-' + i + '.md', title: 'Guideline ' + i, tldr: 'Check the project workflow before making changes.', tags: ['team'] })),
  nextCursor:null, rootNextCursor:null } };
const args = { project_id:projectId, scope:'references' };
const first = ruleView(rules, args, { session:'fixture' });
const repeated = ruleView(rules, args, { session:'fixture', known:first.data.stamp });
const startup = server ? { npmBridge: await npm(), apiRemote: await remote('sd_fixture'), oauthPlugin: await remote('fdo_at_plugin'), chatgptOnly: await remote('fdo_at_chatgpt') } : 'skipped (no server checkout)';
console.log(JSON.stringify({
  encoding: 'o200k_base', startup, skills: { npm:entries(installed), plugin:entries(inline) },
  update: { pinned, files:files.length, inline:tokens({ version, files:inline }), fileList:tokens(fileList), manifest:tokens(compact),
    unchanged:tokens(getSkills ? getSkills({ known_version: release.version }) : { version, unchanged:true }), bundled:0 },
  ruleFixture: { oneMcpResult:tokens(rules), firstCompactCli:tokens(first), knownStampCli:tokens(repeated), hostReusesSameVisibleResult:0 },
}, null, 2));
