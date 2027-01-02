import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { encode } from 'gpt-tokenizer/encoding/o200k_base'
import { efficientSession } from '../efficient.mjs'

const root = fileURLToPath(new URL('../skills/', import.meta.url))
const projectId = randomUUID()
const names = ['foundocs-local', 'foundocs-local-capture-episode', 'foundocs-local-capture-knowledge', 'foundocs-local-initial-import']
const files = new Map(readdirSync(root, { recursive: true }).filter(path => path.endsWith('.md')).map(path =>
  [join(root, path), readFileSync(join(root, path), 'utf8')]))
const render = (body, client) => body.replaceAll('{{CLIENT}}', client).replaceAll('{{PROJECT_ID}}', projectId)
const examples = [...files.values()].flatMap(body => [...render(body, 'codex').matchAll(/```json\n([\s\S]*?)\n```/g)].map(match => JSON.parse(match[1])))

test('four short local entry points render with the exact host, server, and checkout project', () => {
  assert.deepEqual(readdirSync(root).sort(), names)
  for (const client of ['claude', 'codex']) {
    for (const name of names) {
      const body = render(files.get(join(root, name, 'SKILL.md')), client)
      assert.ok(body.startsWith('---\nname: ' + name + '\ndescription: '))
      assert.match(body, /description: [^\n]+\n---\n/)
      for (const expected of [client, 'foundocs_local', 'project_id', projectId, 'canWrite']) {
        assert.ok(body.includes(expected), name + ' missing ' + expected)
      }
      // The host can load the requested skill without loading all references.
      assert.ok(encode(body).length < (name === 'foundocs-local' ? 400 : 650), name)
    }
  }
})

test('questions can start with a bound call and have a documented fallback and scoped follow-ups', () => {
  const entry = files.get(join(root,'foundocs-local/SKILL.md'))
  const lookup = files.get(join(root,'foundocs-local/references/lookup.md'))
  assert.match(entry, /`ask_docs` with `\{"question":"EXACT QUESTION"\}`/)
  assert.match(entry, /In Claude Code, query Local first.*auto memory only for gaps after a successful lookup/)
  assert.match(entry, /Never use memory to bypass pairing, connection or access errors/)
  assert.match(entry, /For gaps reuse directly.*distinctive terms or synonyms.*citation arrays `expand`.*`seen`/)
  assert.match(entry, /other tools require `project_id` `\{\{PROJECT_ID\}\}`/)
  assert.match(lookup, /`expand`.*`seen`/)
  assert.match(lookup, /Reuse `ask_docs` directly without tool discovery or bulk reads.*alternate spellings/)
  assert.match(lookup, /If `ask_docs` is unavailable, use `explore_docs`.*`search_docs`/)
})

test('all guides are reachable from the main skill with no broken or outside references', () => {
  const visited = new Set()
  function visit(path) {
    if (visited.has(path)) return
    visited.add(path)
    assert.ok(path.startsWith(root) && files.has(path), path)
    const body = render(files.get(path), 'codex')
    assert.doesNotMatch(body, /{{|https?:\/\/|\bnpx\b|\.foundocs-local\/|semantic_search_docs|index-v3|scope[" ]*: *"(shared|references|workspace)"/)
    for (const [, target] of body.matchAll(/\]\(([^)]+)\)/g)) visit(resolve(dirname(path), target))
  }
  visit(join(root, 'foundocs-local', 'SKILL.md'))
  assert.equal(visited.size, files.size)
})

test('examples are project-bound and use the local document and episode contracts', () => {
  assert.equal(examples.length, 4)
  for (const args of examples) assert.equal(args.project_id, projectId)
  const doc = examples.find(args => args.bodyMarkdown)
  assert.equal(doc.path, 'docs/limits.md')
  assert.ok(doc.title && doc.tldr && doc.reason && doc.created && doc.requestId && Array.isArray(doc.tags))
  const capture = examples.find(args => args.event)
  assert.equal(capture.expectedEpisodeVersion, 0)
  assert.equal(capture.episode.kind, capture.event.kind)
  assert.deepEqual(capture.judgment.evidenceRefs, capture.event.evidence.map(entry => entry.sourceRef))
  assert.equal(capture.episode.remainingWork, null)
})

test('compact and composed skill examples run through the connector and return only selected fields', async () => {
  const doc = examples.find(args => args.bodyMarkdown)
  const project = { projectId, serverId: 'fixture', serverUrl: 'loopback', token: 'local' }
  const seen = []
  const rpc = efficientSession(project, async frame => {
    if (frame.method === 'tools/list') return { result: { tools: ['get_rules_index', 'get_doc', 'search_docs'].map(name => ({ name })) } }
    const { name, arguments: args } = frame.params
    seen.push([name, args])
    const data = {
      get_rules_index: { directories: [], rootRules: [], rootNextCursor: null, nextCursor: null },
      get_doc: { ...doc, version: 3, readId: 'observed' },
      search_docs: { items: [doc, { path: 'docs/related.md' }] },
    }[name]
    return { result: { structuredContent: { ok: true, data } } }
  }, () => 'Unexpected call')
  const call = async (name, args) => {
    const reply = await rpc({ id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args } })
    const body = reply.result.structuredContent
    assert.equal(body.ok, true, body.error?.message)
    return body.data
  }
  const compact = examples.find(args => args.tool)
  const first = await call('read_compact', compact)
  assert.ok(first.stamp)
  assert.deepEqual(await call('read_compact', { ...compact, knownStamp: first.stamp }), { unchanged: true })
  const result = await call('execute_read', examples.find(args => args.code))
  assert.deepEqual(result.value, { source: [doc.path, 3], excerpt: doc.bodyMarkdown, related: ['docs/related.md'] })
  assert.equal(result.reads[0].readId, 'observed')
  assert.deepEqual(seen.map(([name]) => name), ['get_rules_index', 'get_rules_index', 'get_doc', 'search_docs'])
  assert.ok(seen.every(([, args]) => args.project_id === projectId))
  assert.equal(seen[2][1].path, doc.path)
  assert.equal(seen[3][1].query, doc.title)
})
