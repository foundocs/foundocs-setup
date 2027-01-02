// Only the final projection and read receipts cross stdio.
// Each inner call still goes through the normal local MCP transport and Rust ACL.
import { createHash } from 'node:crypto'
import { compactRead } from './compact.mjs'
import { ReadProgramError, runReadProgram } from './read-program.mjs'

const programReads = ['search_docs', 'get_doc', 'get_docs', 'explore_docs']
const compactReads = [...programReads, 'get_rules_index', 'get_project_context']
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const uuid = { type: 'string', format: 'uuid' }
const schema = (properties, required) => ({
  type: 'object', properties: { project_id: uuid, ...properties }, required: ['project_id', required], additionalProperties: false,
})

function additions(names) {
  const tools = []
  const compact = compactReads.filter(name => names.has(name))
  if (compact.length && !names.has('read_compact')) tools.push({
    name: 'read_compact', annotations,
    description: 'Use normal read args without project_id. Preview and index rows use path. Rules use [directory,description] and [file,title,tldr,tags?]. Only for get_rules_index, reuse a sessionId UUID per chat and send knownStamp if the previous index and policies remain visible. unchanged never covers document bodies.',
    inputSchema: schema({
      tool: { type: 'string', enum: compact }, args: { type: 'object' },
      sessionId: uuid, knownStamp: { type: 'string', minLength: 1, maxLength: 64 },
    }, 'tool'),
  })
  const program = programReads.filter(name => names.has(name))
  if (program.length && !names.has('execute_read')) tools.push({
    name: 'execute_read', annotations,
    description: 'Read-only Code Mode. Up to 8 calls to ' + program.map(name => 'fd.' + name).join(', ')
      + '. Use const r=await fd.search_docs({query:"API"}); return r.items.map(x=>x.title). Pass normal args without project_id. Project only. Use map/filter/slice. No globals or writes.',
    inputSchema: schema({ code: { type: 'string', minLength: 1, maxLength: 8192 } }, 'code'),
  })
  return tools
}

// Keep failed rows, continuations and retrieval receipts even if a projection
// discards the underlying documents, or a later step fails.
function receipt(name, data) {
  const info = {}
  for (const key of ['readId', 'retrievals', 'retrievalWarnings', 'nextCursor', 'nextOffset', 'stopReason']) {
    if (data[key] != null) info[key] = data[key]
  }
  if (data.nextOffset != null) info.versionToken = data.versionToken
  if (data.complete === false) info.complete = false
  if (data.exitCode) info.exitCode = data.exitCode
  if (name === 'get_docs' && Array.isArray(data.items)) {
    const partial = data.items.filter(r => !r.ok || r.data.nextOffset != null).map(r => r.ok
      ? { index: r.index, nextOffset: r.data.nextOffset, versionToken: r.data.versionToken }
      : { index: r.index, error: r.error })
    if (partial.length) info.partial = partial
  }
  return Object.keys(info).length ? info : null
}

function envelope(data, protocol) {
  return { ...protocol, isError: !data.ok, structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] }
}

const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const fits = result => Buffer.byteLength(JSON.stringify(result)) <= 256 * 1024
const invalid = message => { throw new ReadProgramError(message) }
const only = (raw, keys) => Object.keys(raw).every(key => keys.includes(key))
function readArgs(raw, project_id) {
  if (!object(raw) || Object.hasOwn(raw, 'project_id') || (Object.hasOwn(raw, 'scope') && raw.scope !== 'project')) {
    invalid('Use normal read arguments scoped to this project without project_id.')
  }
  return { ...raw, project_id }
}

function validateCompact(raw, names) {
  const { tool, sessionId, knownStamp } = raw
  if (!only(raw, ['project_id', 'tool', 'args', 'sessionId', 'knownStamp']) || !compactReads.includes(tool) || !names.has(tool)) {
    invalid('Choose a listed compact read tool and check its arguments.')
  }
  if ((sessionId !== undefined && (tool !== 'get_rules_index' || typeof sessionId !== 'string'
      || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(sessionId)))
    || (knownStamp !== undefined && (!sessionId || typeof knownStamp !== 'string' || !knownStamp.length || knownStamp.length > 64))) {
    invalid('Only get_rules_index supports stamps. Use a sessionId UUID.')
  }
}

async function execute(frame, names, identity, send, safeError) {
  const { name, arguments: raw, _meta } = frame.params
  const { project_id } = raw
  const reads = []
  const protocol = {}
  if (_meta?.['io.modelcontextprotocol/protocolVersion']) protocol.resultType = 'complete'
  const result = body => envelope(body, protocol)
  function failure(error) {
    const body = result({ ok: false, error: reads.length ? { ...error, details: { ...error.details, reads } } : error })
    if (fits(body)) return body
    const shortened = { reads: reads.map(({ call, readId }) => ({ call, readId })), truncated: true }
    return result({ ok: false, error: { code: error.code, message: error.message, retryable: error.retryable, details: shortened } })
  }
  let failed
  let calls = 0
  async function read(tool, args) {
    const reply = await send({ jsonrpc: '2.0', id: frame.id, method: 'tools/call', params: { _meta, name: tool, arguments: args } })
    const data = reply?.result?.structuredContent
    if (!data || typeof data.ok !== 'boolean') throw new Error('Invalid read response.')
    if (reply.result.resultType) protocol.resultType = reply.result.resultType
    if (reply.result._meta) protocol._meta = reply.result._meta
    if (!data.ok) {
      failed = data.error
      throw new ReadProgramError('Read failed.')
    }
    return data
  }

  try {
    let body
    if (name === 'read_compact') {
      validateCompact(raw, names)
      const { tool, args = {}, sessionId, knownStamp } = raw
      const input = readArgs(args, project_id)
      body = compactRead(tool, input, await read(tool, input), { sessionId, knownStamp, identity })
    } else {
      if (!only(raw, ['project_id', 'code']) || typeof raw.code !== 'string') invalid('Provide a short read program.')
      const value = await runReadProgram(raw.code, async (tool, args) => {
        const { data } = await read(tool, { ...readArgs(args, project_id), scope: 'project' })
        calls++
        const meta = receipt(tool, data)
        if (meta) reads.push({ call: calls, ...meta })
        return data
      }, programReads.filter(tool => names.has(tool)))
      body = { ok: true, data: reads.length ? { value, reads } : { value } }
    }
    const response = result(body)
    return fits(response) ? response : failure({ code: 'RESULT_TOO_LARGE', message: 'Return fewer fields or rows.', retryable: false })
  } catch (error) {
    if (failed) return failure(failed)
    if (error instanceof ReadProgramError) return failure({ code: 'INVALID_INPUT', message: error.message, retryable: false })
    return failure({ code: 'READ_FAILED', message: safeError(error), retryable: false })
  }
}

export function efficientSession(binding, send, safeError) {
  const identity = createHash('sha256').update(JSON.stringify([
    binding.serverId, binding.serverUrl, binding.projectId, binding.token,
  ])).digest('base64url')
  let names
  return async frame => {
    const call = frame.method === 'tools/call' && frame.id !== undefined
    const name = call && frame.params?.name
    if (name === 'read_compact' || name === 'execute_read') {
      // Some hosts invoke a cached tool directly after restarting the bridge.
      if (!names) {
        const reply = await send({ jsonrpc: '2.0', id: frame.id, method: 'tools/list', params: { _meta: frame.params._meta } })
        if (!Array.isArray(reply?.result?.tools)) return reply
        names = new Set(reply.result.tools.map(tool => tool.name))
      }
      // Never shadow a future native implementation or advertise unsupported reads.
      if (additions(names).some(tool => tool.name === name)) {
        return { jsonrpc: '2.0', id: frame.id, result: await execute(frame, names, identity, send, safeError) }
      }
    }
    const reply = await send(frame)
    const result = reply?.result
    if (frame.method === 'tools/list' && Array.isArray(result?.tools)) {
      names = new Set(result.tools.map(tool => tool.name))
      result.tools.push(...additions(names))
    } else if (name === 'get_server_capabilities' && result?.structuredContent?.ok) {
      const body = result.structuredContent
      if (Array.isArray(body.data?.tools)) {
        body.data.tools.push(...additions(new Set(body.data.tools)).map(tool => tool.name))
        result.content = [{ type: 'text', text: JSON.stringify(body) }]
      }
    }
    return reply
  }
}
