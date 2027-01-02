// The installer places a self-contained bundle of this file outside the checkout alongside its private binding.
import { lstat, readFile, realpath } from 'node:fs/promises'
import { dirname, join, relative, sep, isAbsolute, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'
import { efficientSession } from './efficient.mjs'

export class SetupError extends Error {}
export function check(ok, message) {
  if (!ok) throw new SetupError(message)
}

export function serverOrigin(value) {
  let url
  try { url = new URL(value) } catch { throw new SetupError('Enter a valid server origin.') }
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  check(url.protocol === 'https:' || (local && url.protocol === 'http:'), 'Use HTTPS for a non-loopback server.')
  check(!url.username && !url.password && !url.search && !url.hash && ['/', '/api', '/api/'].includes(url.pathname), 'Use a bare server origin without credentials or query parameters.')
  return url.origin
}

async function request(origin, path, data, token, version) {
  const headers = { accept: 'application/json, text/event-stream' }
  if (data) headers['content-type'] = 'application/json'
  if (token) headers.authorization = 'Bearer ' + token
  if (version) headers['mcp-protocol-version'] = version
  const declared = data?.params?._meta?.['io.modelcontextprotocol/protocolVersion']
  if (declared && path === '/mcp') {
    headers['mcp-protocol-version'] = declared
    headers['mcp-method'] = data.method
    if (data.method === 'tools/call') headers['mcp-name'] = data.params.name
  }
  let response
  try {
    response = await fetch(origin + path, {
      method: data ? 'POST' : 'GET', redirect: 'error', headers,
      signal: AbortSignal.timeout(20000), body: data && JSON.stringify(data),
    })
  } catch {
    throw new SetupError('Connection unavailable. Start the selected server and retry.')
  }
  check(response.ok, response.status === 401 || response.status === 403
    ? 'Access denied. Check the selected project, code or revoked key.'
    : 'The selected server rejected the request (HTTP ' + response.status + ').')
  if (response.status === 202) return null
  try { return await response.json() } catch { throw new SetupError('Invalid response from this server.') }
}

const isId = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)

async function identify(serverUrl, serverId) {
  check(isId(serverId), 'Missing server identity. Paste the complete pairing JSON from Desktop.')
  const info = await request(serverOrigin(serverUrl), '/api/local/capabilities')
  const features = info?.capabilities?.features
  check(Array.isArray(features) && features.includes('mcp'), 'This server does not support Foundocs Local MCP.')
  check(info.serverId === serverId, 'Server identity changed. Check the address and pair again.')
  return info.serverId
}

export async function exchange(input, { client, name } = {}) {
  const serverUrl = serverOrigin(input?.serverUrl)
  const { code, projectId } = input
  check(typeof code === 'string' && code.length > 0 && isId(projectId), 'Paste the complete pairing JSON from Desktop.')
  const serverId = await identify(serverUrl, input.serverId)
  const body = name === undefined ? { code, projectId } : { code, projectId, client, name }
  const reply = await request(serverUrl, '/api/local/exchange', body)
  check(reply?.projectId === projectId && reply.serverId === serverId && typeof reply.token === 'string' && reply.token, 'The server returned a different project or an invalid credential.')
  return { serverUrl, serverId, projectId, token: reply.token }
}

export async function loadBinding(directory, cwd) {
  const file = join(directory, 'connection.json')
  const [folder, info] = await Promise.all([lstat(directory), lstat(file)])
  check(folder.isDirectory() && info.isFile() && info.nlink === 1 && !((info.mode | folder.mode) & 0o077) &&
    info.uid === process.getuid() && folder.uid === process.getuid(), 'Unsafe private binding. Check file ownership and permissions.')
  const saved = JSON.parse(await readFile(file, 'utf8'))
  check(isId(saved.serverId) && isId(saved.projectId) && typeof saved.token === 'string' && saved.token &&
    serverOrigin(saved.serverUrl) === saved.serverUrl, 'Incomplete private binding. Check the installation.')
  const child = relative(saved.root, await realpath(cwd))
  check(!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep), 'Run inside the original project checkout.')
  return saved
}

export function session(binding) {
  let version
  const send = async frame => {
    // Desktop and independent servers may reuse a port after a restart.
    await identify(binding.serverUrl, binding.serverId)
    const response = await request(serverOrigin(binding.serverUrl), '/mcp', frame, binding.token, version)
    if (frame.id !== undefined) check(response?.id === frame.id && response.jsonrpc === '2.0', 'Unexpected MCP response.')
    if (frame.method === 'initialize') version = response?.result?.protocolVersion
    return response
  }
  const rpc = efficientSession(binding, send, safeError)
  return async frame => {
    const ask = frame.method === 'tools/call' && frame.params?.name === 'ask_docs'
    if (frame.method === 'tools/call') {
      const args = frame.params?.arguments
      // Only the new read accepts an implicit project. Never replace a
      // caller-supplied ID, even an empty or null one. Native HTTP always
      // receives the ID and independently authorizes the key on every call.
      if (ask && args && typeof args === 'object' && !Array.isArray(args) && !Object.hasOwn(args, 'project_id')) {
        frame = { ...frame, params: { ...frame.params, arguments: { ...args, project_id: binding.projectId } } }
      }
      check(frame.params?.arguments?.project_id === binding.projectId, 'Use only the project ID from this local binding.')
    }
    const reply = await rpc(frame)
    const result = reply?.result
    if (frame.method === 'tools/list' && Array.isArray(result?.tools)) {
      const schema = result.tools.find(tool => tool.name === 'ask_docs')?.inputSchema
      if (schema?.properties?.project_id && Array.isArray(schema.required)) {
        delete schema.properties.project_id
        schema.required = schema.required.filter(key => key !== 'project_id')
      }
    }
    const body = result?.structuredContent
    if (ask && !result?.isError && body?.ok === true && typeof body.data?.text === 'string') {
      // The native HTTP reply contains the normal JSON mirror. Deliver the
      // cited passages once on stdio. Keep receipts for clients in MCP metadata
      // alongside (not in place of) the server's protocol metadata.
      const { text, readId, retrievals, retrievalWarnings } = body.data
      if (readId != null || retrievals != null || retrievalWarnings != null) {
        result._meta = { ...result._meta, 'io.foundocs/read': { readId, retrievals, retrievalWarnings } }
      }
      delete result.structuredContent
      result.content = [{ type: 'text', text }]
    }
    return reply
  }
}

export async function doctor(binding) {
  const rpc = session(binding)
  await rpc({ jsonrpc:'2.0', id:1, method:'initialize', params:{
    protocolVersion:'2025-11-25', capabilities:{}, clientInfo:{name:'foundocs-local',version:'0.1.0'},
  } })
  await rpc({ jsonrpc:'2.0', method:'notifications/initialized' })
  const tools = (await rpc({ jsonrpc:'2.0', id:2, method:'tools/list' })).result?.tools
  check(tools?.some(tool => tool.name === 'get_server_capabilities'), 'Server capability discovery is unavailable.')
  const reply = await rpc({ jsonrpc:'2.0', id:3, method:'tools/call', params:{
    name:'get_server_capabilities', arguments:{ project_id:binding.projectId },
  } })
  const result = reply.result?.structuredContent
  check(result?.ok && result.data.projectId === binding.projectId, 'Could not verify project access.')
  return { projectId:binding.projectId, serverId:binding.serverId, canWrite:result.data.canWrite, toolCount:tools.length }
}

export function safeError(error) {
  return error instanceof SetupError ? error.message : 'Local connection unavailable. Check installation, file permissions and server status.'
}

async function main() {
  const directory = dirname(fileURLToPath(import.meta.url))
  const rpc = session(await loadBinding(directory, process.cwd()))
  const lines = createInterface({ input:process.stdin, crlfDelay:Infinity, terminal:false })
  for await (const line of lines) {
    let frame
    try {
      frame = JSON.parse(line)
      const reply = await rpc(frame)
      if (reply) process.stdout.write(JSON.stringify(reply) + '\n')
    } catch (error) {
      if (frame && frame.id === undefined) continue
      const message = safeError(error)
      process.stdout.write(JSON.stringify({ jsonrpc:'2.0', id:frame?.id ?? null,
        error:{code:frame ? -32000 : -32700, message} }) + '\n')
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(resolve(process.argv[1]))).href) {
  main().catch(error => { console.error(safeError(error)); process.exitCode = 1 })
}
