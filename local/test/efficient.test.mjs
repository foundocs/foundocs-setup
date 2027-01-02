import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { session } from '../dist/bridge.mjs'

const project_id = randomUUID()
const binding = { serverUrl: 'http://127.0.0.1:8801', serverId: randomUUID(), token: randomUUID(), projectId: project_id }
const toolNames = ['get_server_capabilities', 'get_rules_index', 'get_project_context', 'get_doc', 'get_docs', 'search_docs', 'explore_docs', 'create_doc']
const ok = data => ({ ok: true, data })
const denied = { code: 'FORBIDDEN', message: 'Read denied.', retryable: false }
const page = { directories: [{ directory: 'ops', description: null }], rootRules: [{ file: 'a.md', title: 'Guide', tldr: 'Test' }],
  nextCursor: null, rootNextCursor: null }
const doc = { projectId: project_id, id: randomUUID(), path: 'docs/a.md', scopedPath: 'docs/a.md', title: 'Guide', versionToken: 'v1' }

// Exercise the actual generated bridge, including both MCP protocol variants and
// the identity check performed before every inner call. No live service needed.
function host(t, read, names = toolNames) {
  const requests = []
  let current = binding
  let serverId = binding.serverId
  const modern = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (url === current.serverUrl + '/api/local/capabilities') {
      assert.equal(options.headers.authorization, undefined)
      return Response.json({ serverId, capabilities: { features: ['mcp'] } })
    }
    assert.equal(url, current.serverUrl + '/mcp')
    assert.equal(options.headers.authorization, 'Bearer ' + current.token)
    const { method, id, params } = JSON.parse(options.body)
    const result = {}
    if (params?._meta) {
      assert.deepEqual(params._meta, modern)
      assert.equal(options.headers['mcp-protocol-version'], '2026-07-28')
      assert.equal(options.headers['mcp-method'], method)
      assert.equal(options.headers['mcp-name'], params.name)
      result.resultType = 'complete'
      result._meta = { 'io.modelcontextprotocol/serverInfo': { name: 'foundocs-local' } }
    }
    if (method === 'tools/list') result.tools = names.map(name => ({ name }))
    else {
      assert.equal(method, 'tools/call')
      assert.equal(params.arguments.project_id, project_id)
      requests.push(params)
      const body = params.name === 'get_server_capabilities' ? ok({ projectId: project_id, tools: names, canWrite: false })
        : read(params.name, params.arguments, requests.length)
      result.isError = !body.ok
      result.structuredContent = body
      result.content = [{ type: 'text', text: JSON.stringify(body) }]
    }
    return Response.json({ jsonrpc: '2.0', id, result })
  })
  function connect(other = {}) {
    current = { ...binding, ...other }
    const rpc = session(current)
    async function call(name, args, useModern = false) {
      const { result } = await rpc({ jsonrpc: '2.0', id: 42, method: 'tools/call', params: {
        name, arguments: { project_id, ...args }, ...(useModern && { _meta: modern }),
      } })
      assert.equal(result.isError, !result.structuredContent.ok)
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
      if (useModern) assert.equal(result.resultType, 'complete')
      assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 256 * 1024)
      return result.structuredContent
    }
    return {
      rpc, call,
      compact: (tool, args = {}, extra = {}) => call('read_compact', { tool, args, ...extra }),
      program: (code, modern = false) => call('execute_read', { code }, modern),
    }
  }
  return { ...connect(), connect, requests, replaceServer() { serverId = randomUUID() } }
}

test('discovers bridge reads consistently, including modern calls, without replacing native tools', async t => {
  const names = ['get_server_capabilities', 'get_doc', 'read_compact']
  const h = host(t, name => ok({ native: name }), names)
  const list = await h.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
  assert.deepEqual(list.result.tools.map(t => t.name), [...names, 'execute_read'])
  assert.equal(list.result.tools.at(-1).annotations.readOnlyHint, true)
  assert.deepEqual((await h.call('get_server_capabilities')).data.tools, [...names, 'execute_read'])
  assert.deepEqual(await h.compact('get_doc'), ok({ native: 'read_compact' }))
  assert.deepEqual(await h.program('return await fd.get_doc({path:"docs/a.md"})', true), ok({ value: { native: 'get_doc' } }))
  assert.equal((await h.program('return await fd.search_docs({})')).error.code, 'INVALID_INPUT')
  assert.deepEqual(h.requests.map(p => p.name), ['get_server_capabilities', 'read_compact', 'get_doc'])
})

test('rechecks rules every time and isolates stamps by session, credential, directory and policies', async t => {
  let data = page
  const h = host(t, () => ok(data))
  const sessionId = randomUUID()
  const first = await h.compact('get_rules_index', {}, { sessionId })
  const knownStamp = first.data.stamp
  const options = { sessionId, knownStamp }
  assert.deepEqual(first.data.rootRules, [['a.md', 'Guide', 'Test']])
  assert.deepEqual(first.data.directories, [['ops', null]])
  assert.deepEqual(await h.compact('get_rules_index', {}, options), ok({ unchanged: true }))
  assert.equal(h.requests.length, 2)
  assert.deepEqual(h.requests[1].arguments, { project_id })
  assert.notEqual((await h.compact('get_rules_index', {}, { ...options, sessionId: randomUUID() })).data.stamp, knownStamp)
  data = { ...page, recordingPolicy: { level: 'on_demand' } }
  assert.deepEqual((await h.compact('get_rules_index', {}, options)).data.recordingPolicy, data.recordingPolicy)
  for (data of [{ ...page, nextCursor: 'more' }, { ...page, rootNextCursor: 'more' }, { ...page, extra: 'unknown' }]) {
    assert.deepEqual(await h.compact('get_rules_index', {}, options), ok(data))
  }
  data = { rules: [{ ...page.rootRules[0], tags: ['local'] }], nextCursor: null }
  const dir = await h.compact('get_rules_index', { directory: 'ops' }, options)
  assert.deepEqual(dir.data.rules[0][3], ['local'])
  assert.notEqual((await h.compact('get_rules_index', { directory: 'dev' }, options)).data.stamp, dir.data.stamp)
  data = page
  const next = h.connect({ token: randomUUID() })
  assert.notEqual((await next.compact('get_rules_index', {}, options)).data.stamp, knownStamp)
})

test('projects only redundant local metadata and keeps continuations and errors intact', async t => {
  const retrieved = { ...doc, readId: randomUUID(), nextOffset: 20, bodyMarkdown: 'text', documentUrl: 'foundocs://local/example' }
  const failed = { index: 1, ok: false, error: denied }
  const data = {
    get_project_context: { view: 'index-v2', documents: { items: [doc], truncated: true } },
    search_docs: { view: 'preview', items: [doc], nextCursor: 'p2' },
    get_doc: retrieved,
    get_docs: { items: [{ index: 0, ok: true, data: retrieved }, failed] },
    explore_docs: { complete: true, exitCode: 0, projectId: project_id, sources: [{ ...doc, logicalPath: doc.path }] },
  }
  const h = host(t, name => ok(data[name]))
  assert.deepEqual((await h.call('get_doc')).data, retrieved)
  const overview = await h.compact('get_project_context', { view: 'index-v2' })
  assert.equal(overview.data.documents.items[0].id, undefined)
  assert.equal(overview.data.documents.truncated, true)
  const search = await h.compact('search_docs', { view: 'preview' })
  assert.deepEqual(search.data.items[0], { path: doc.path, title: doc.title, versionToken: doc.versionToken })
  assert.equal(search.data.nextCursor, 'p2')
  const single = await h.compact('get_doc', { path: doc.path })
  const { projectId, scopedPath, ...expected } = retrieved
  assert.deepEqual(single, ok(expected))
  const batch = await h.compact('get_docs', { items: [{ path: doc.path }] })
  assert.deepEqual(batch.data.items, [{ index: 0, ok: true, data: expected }, failed])
  const source = (await h.compact('explore_docs')).data.sources[0]
  assert.equal(source.logicalPath, undefined)
  assert.equal(source.versionToken, doc.versionToken)
  data.search_docs.items.push({ ...doc, projectId: randomUUID() })
  assert.deepEqual(await h.compact('search_docs', { view: 'preview' }), ok(data.search_docs))
})

test('chains a modern preview search and batch, preserving omissions without sending intermediate text', async t => {
  const readId = randomUUID(), retrievals = [{ retrievalId: randomUUID() }]
  const h = host(t, name => name === 'search_docs'
    ? ok({ items: [doc, { ...doc, path: 'docs/b.md' }], nextCursor: 'page2' })
    : ok({ readId, retrievals, items: [
      { index: 0, ok: true, data: { ...doc, bodyMarkdown: 'private excerpt', nextOffset: 12 } },
      { index: 1, ok: false, error: denied },
    ] }))
  const result = await h.program(`
    const r = await fd.search_docs({query:"guide",view:"preview"});
    const items = r.items.filter(x=>x.title === "Guide").slice(0,2).map(x=>({path:x.path}));
    const d = await fd.get_docs({items});
    return d.items.map(x=>x.ok ? x.data.title : null)
  `, true)
  assert.deepEqual(result, ok({ value: ['Guide', null], reads: [
    { call: 1, nextCursor: 'page2' },
    { call: 2, readId, retrievals, partial: [{ index: 0, versionToken: doc.versionToken, nextOffset: 12 }, { index: 1, error: denied }] },
  ] }))
  assert.deepEqual(h.requests[1].arguments, { project_id, scope: 'project', items: [{ path: doc.path }, { path: 'docs/b.md' }] })
})

test('halts on denial, preserves earlier read receipts and refuses another server at a reused port', async t => {
  const readId = randomUUID()
  const h = host(t, (_, args, n) => {
    if (n === 2) return { ok: false, error: denied }
    if (n === 3) h.replaceServer()
    return ok({ readId, versionToken: 'v1', nextOffset: 3 })
  })
  const code = 'const r=await fd.get_doc({path:"a"}); return await fd.get_doc({path:"b"})'
  const reads = [{ call: 1, readId, nextOffset: 3, versionToken: 'v1' }]
  assert.deepEqual((await h.program(code)).error, { ...denied, details: { reads } })
  const changed = await h.program(code)
  assert.match(changed.error.message, /identity changed/)
  assert.deepEqual(changed.error.details.reads, reads)
  assert.equal(h.requests.length, 3)
})

test('rejects illegal programs, cross-project reads, writes and malformed stamps before reading', async t => {
  const h = host(t, () => ok({}))
  const args = { query: 'foo' }
  for (const invalid of [
    { tool: 'create_doc' }, { tool: 'search_docs', args, sessionId: randomUUID() },
    { tool: 'get_rules_index', knownStamp: 'x' }, { tool: 'get_rules_index', sessionId: 'oops' },
    { tool: 'get_doc', args: { project_id } }, { tool: 'search_docs', args: { scope: 'all' } },
    { tool: 'get_doc', args: null }, { tool: 'get_doc', ignored: 1 },
  ]) assert.equal((await h.call('read_compact', invalid)).error.code, 'INVALID_INPUT')
  await assert.rejects(h.call('execute_read', { project_id: randomUUID(), code: 'return await fd.search_docs({})' }), /binding/)
  const read = 'await fd.search_docs({})'
  for (const code of [
    'return 1', 'return await fd.create_doc({})', 'return await fd.get_rules_index({})',
    'return await fd.get_doc({project_id:"other"})', 'return await fd.get_doc({scope:"workspace"})',
    'return await fd.search_docs([])', 'return await fd["get_doc"]({})', 'return await fd.get_doc(...[])',
    'return "' + '가'.repeat(2800) + '"', 'return ' + '!'.repeat(40) + read,
    Array.from({ length: 8 }, (_, i) => 'const x' + i + '=' + read + ';').join('') + 'return ' + read,
    ...['true ? 1 : process.env', 'globalThis', 'this', 'await import("fs")', 'eval("1")', 'new Date()', '/re/', '1n', '1e999',
      'r.__proto__', 'r["constructor"]', 'r.prototype', 'r.toString', '{get x(){return 1}}', '{__proto__:r}',
      'r.x = 1', 'r.map(x=>fd.get_docs({}))', 'r.reverse()', 'r.slice(0,1,2)', 'await fd.delete_doc({})',
    ].map(value => 'const r=' + read + ';return ' + value),
  ]) assert.equal((await h.program(code)).error.code, 'INVALID_INPUT', code)
  assert.deepEqual(h.requests, [])
})

test('bounds work and the full mirrored MCP envelope including failed read receipts', async t => {
  const readId = randomUUID()
  let data = { items: Array(180).fill(1) }
  const h = host(t, () => ok(data))
  const search = 'const r=await fd.search_docs({});'
  assert.equal((await h.program(search + 'return r.items.map(x=>r.items.map(y=>x===y))')).error.code, 'INVALID_INPUT')
  const aliases = Array.from({ length: 20 }, (_, i) => 'const x' + (i+1) + '=[x' + i + ',x' + i + '];').join('')
  assert.equal((await h.program(search + 'const x0=r.items;' + aliases + 'return x20')).error.code, 'INVALID_INPUT')
  data = { bodyMarkdown: '가'.repeat(24000), readId }
  const tooLarge = await h.program('const r=await fd.get_doc({});return [r.bodyMarkdown,r.bodyMarkdown]')
  assert.equal(tooLarge.error.code, 'RESULT_TOO_LARGE')
  assert.deepEqual(tooLarge.error.details.reads, [{ call: 1, readId }])
  data = { readId, retrievals: ['x'.repeat(70000)] }
  const overflow = await h.program(search + 'const s=await fd.search_docs({});return null')
  assert.equal(overflow.error.code, 'RESULT_TOO_LARGE')
  assert.deepEqual(overflow.error.details, { reads: [{ call: 1, readId }, { call: 2, readId }], truncated: true })
})

test('admits exactly eight reads at the statement limit, rejects one more before dispatch, and preserves incomplete scans', async t => {
  const h = host(t, () => ok({ complete: false, nextCursor: 'resume', stopReason: 'scan_limit', output: 'excerpt' }))
  const prelude = Array.from({ length: 24 }, (_, i) => 'const n' + i + '=1;').join('')
  const scan = 'await fd.explore_docs({command:"ls docs"})'
  const declarations = n => Array.from({ length: n }, (_, i) => 'const r' + i + '=' + scan + ';').join('')
  const statementLimit = prelude + declarations(7) + 'return ' + scan
  for (const program of [declarations(8) + 'return ' + scan, 'const extra=0;' + statementLimit]) {
    assert.equal((await h.program(program)).error.code, 'INVALID_INPUT')
  }
  assert.equal(h.requests.length, 0)
  const result = await h.program(statementLimit)
  assert.equal(result.data.value.output, 'excerpt')
  assert.deepEqual(result.data.reads, Array.from({ length: 8 }, (_, i) =>
    ({ call: i + 1, complete: false, nextCursor: 'resume', stopReason: 'scan_limit' })))
  assert.equal(h.requests.length, 8)
})
