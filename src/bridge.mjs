// Bundled once at publication, copied into private storage at installation.
// Codex reserves Authorization in http_headers_helper. Its stdio transport
// therefore uses this local adapter to authenticate to the unchanged remote MCP.
import { Client, StreamableHTTPClientTransport, SdkError, SdkErrorCode, SdkHttpError, UnauthorizedError } from '@modelcontextprotocol/client';
import { Server, ProtocolError, ProtocolErrorCode } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { readCredential } from './auth.mjs';
import { pathToFileURL } from 'node:url';
import { resolve, dirname } from 'node:path';
import { AutomaticMeasurement, automaticTool, automaticStore } from './effect-automatic.mjs';
import { episodeCheckpoint } from '../skills/foundocs/scripts/episode-checkpoint.mjs';

const scopedReadNames = new Set(['get_project_context', 'search_docs', 'explore_docs', 'get_doc', 'get_docs']);

// A discriminated action tool may advertise its fields on each object variant.
function advertisesUnifiedTree(schema) {
  const tree = schema.properties?.tree;
  if (tree?.const === 'unified' || (Array.isArray(tree?.enum) && tree.enum.includes('unified'))) return true;
  const variants = schema.oneOf ?? schema.anyOf;
  return Array.isArray(variants) && variants.length > 0 && variants.every(advertisesUnifiedTree);
}

function advertisesRetrievalContext(schema) {
  const option = schema.properties?.includeRetrievalContext;
  if (option?.const !== undefined) return option.const === true;
  if (Array.isArray(option?.enum)) return option.enum.includes(true);
  return option?.type === 'boolean';
}

// Forward only a stable category and safe context, never raw remote messages or data.
function requestError(error, name) {
  const tool = typeof name === 'string' && /^[a-z][a-z0-9_]{0,63}$/i.test(name) ? name : undefined;
  let code = 'REQUEST_FAILED', retryable = false, message = 'The MCP request failed. Run foundocs-setup doctor for connection diagnostics.';
  let httpStatus, remoteCode;
  const schemaError = error instanceof ProtocolError && (
    (error.code === ProtocolErrorCode.InvalidParams && (
      error.message.startsWith("Structured content does not match the tool's output schema:") ||
      error.message.startsWith('Failed to validate structured content:') ||
      /^Tool '[^']+' has an invalid outputSchema:/.test(error.message)
    )) || (error.code === ProtocolErrorCode.InvalidRequest && /^Tool .+ has an output schema but did not return structured content$/.test(error.message))
  );
  if (schemaError) {
    code = 'OUTPUT_VALIDATION_ERROR';
    message = 'The server response does not match the advertised tool output schema. Update the server tool contract; changing credentials will not fix this error.';
  } else if (error instanceof SdkHttpError || error instanceof UnauthorizedError) {
    httpStatus = error instanceof UnauthorizedError ? 401 : error.status;
    if (httpStatus === 401) { code = 'UNAUTHENTICATED'; message = 'Authentication failed (HTTP 401). Run foundocs-setup doctor and check the configured workspace key.'; }
    else if (httpStatus === 403) { code = 'FORBIDDEN'; message = 'Access was denied (HTTP 403). Check the workspace key permissions for this project.'; }
    else if (httpStatus === 429) { code = 'RATE_LIMITED'; retryable = true; message = 'The server rate limit was reached (HTTP 429). Wait before retrying.'; }
    else { code = 'REMOTE_HTTP_ERROR'; retryable = httpStatus >= 500; message = `The remote MCP server returned HTTP ${httpStatus}. Check the server status.`; }
  } else if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
    code = 'REQUEST_TIMEOUT'; retryable = true; message = 'The remote MCP request timed out.';
  } else if ((error instanceof SdkError && [SdkErrorCode.InvalidResult, SdkErrorCode.UnsupportedResultType].includes(error.code))) {
    code = 'INVALID_REMOTE_RESPONSE'; message = 'The remote MCP response is malformed. Check the server protocol and response schema.';
  } else if ((error instanceof SdkError && [SdkErrorCode.NotConnected, SdkErrorCode.ConnectionClosed, SdkErrorCode.SendFailed].includes(error.code)) ||
    (error instanceof TypeError && error.message === 'fetch failed') || ['AbortError', 'TimeoutError'].includes(error?.name)) {
    code = 'CONNECTION_ERROR'; retryable = true; message = 'The remote MCP connection failed or was interrupted. Check connectivity and the server status.';
  } else if (error instanceof ProtocolError) {
    code = 'REMOTE_PROTOCOL_ERROR'; remoteCode = error.code;
    message = 'The remote MCP server returned a protocol error. Check the requested tool and arguments.';
  }
  return new ProtocolError(ProtocolErrorCode.InternalError,
    `Foundocs ${tool ?? 'request'} [${code}]: ${message} Writes may already have succeeded; retry only with the same requestId and input.`,
    { code, retryable, ...(tool ? { tool } : {}), ...(httpStatus !== undefined ? { httpStatus } : {}), ...(remoteCode !== undefined ? { remoteCode } : {}) });
}

export async function runBridge({ credentialPath, projectId, workspaceId, mcpUrl: endpoint, root, client, automaticFactory, automaticBase, folderProject }) {
let automatic, automaticSupported = false, recovered = false;
let remote, local, checkpointRoute = 'remote', checkpointWasLocal = false;
let argumentDefaults, inventoryRequest;
const checkpointTool = {
  name: 'episode_checkpoint',
  description: 'Local installer checkpoint bookkeeping, not remote capture. Use the ID delivered by the trusted UserPromptSubmit/Stop hook. Prepare once when a project discussion concludes or an implementation package reaches its delivery boundary. Skip intermediate steps. Prepare persists an exact private payload, call remote capture_episode with returned payload, then ack the successful result. Pending returns at most 3 exact retries. Never use this as semantic evidence or put transcripts/secrets in capture. No model/network invocation; failures never block the primary task.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['project_id', 'operation', 'checkpoint'], properties: {
    project_id: { type: 'string', format: 'uuid' }, operation: { type: 'string', enum: ['prepare', 'ack', 'skip', 'pending', 'discard'] },
    checkpoint: { type: 'string', maxLength: 200 }, slot: { type: 'string', pattern: '^[a-z0-9_-]{1,40}$' },
    capture: { type: 'object' }, requestId: { type: 'string', format: 'uuid' }, result: { type: 'object' },
  } },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
};
async function close() {
  await automatic?.drain();
  await remote?.close().catch(() => {});
  await local?.close().catch(() => {});
}
function refreshToolInventory() {
  if (!inventoryRequest) {
    argumentDefaults = undefined;
    automaticSupported = false;
    inventoryRequest = remote.listTools(undefined, { cacheMode: 'refresh' }).then(async ({ tools }) => {
      if (tools.length > 2000) throw new Error('tool inventory exceeds bound');
      const defaults = new Map();
      for (const { name, inputSchema } of tools) {
        if (defaults.has(name)) {
          defaults.set(name, {}); // Ambiguous tool names cannot establish a capability.
          continue;
        }
        const options = {};
        const scopes = inputSchema.properties?.scope?.enum;
        if (scopedReadNames.has(name) && Array.isArray(scopes) && scopes.includes('all')) options.scope = 'all';
        if (advertisesUnifiedTree(inputSchema)) options.tree = 'unified';
        if (name === 'get_project_context' && advertisesRetrievalContext(inputSchema)) options.includeRetrievalContext = true;
        defaults.set(name, options);
      }
      automaticSupported = !!automatic && ['get_effect_measurement_policy', 'prepare_effect_measurement', 'report_effect_diagnostic', 'report_retrieval_evaluation'].every(name => defaults.has(name));
      if (automaticSupported && !recovered) {
        try { await automatic.recover(); } catch { process.stderr.write('Foundocs measurement recovery unavailable; ordinary MCP continues.\n'); }
        recovered = true;
      }
      argumentDefaults = defaults;
      return tools;
    }).finally(() => { inventoryRequest = undefined; });
  }
  return inventoryRequest;
}
try {
  const url = new URL(endpoint);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) || url.username || url.password || url.search || url.hash) throw new Error();
  const connectRemote = async () => {
    const key = await readCredential(credentialPath, projectId, workspaceId);
    const next = new Client({ name: 'foundocs-local-auth', version: '0.2.0' }, { listMaxPages: 20 });
    const transport = new StreamableHTTPClientTransport(url, {
      requestInit: { headers: { Authorization: `Bearer ${key}` } },
      fetch: (target, init) => {
        if (new URL(typeof target === 'string' || target instanceof URL ? target : target.url).origin !== url.origin) throw new Error('Origin changed');
        return fetch(target, { ...init, redirect: 'error', signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(20000)]) : AbortSignal.timeout(20000) });
      },
    });
    try { await next.connect(transport, { timeout: 20000 }); }
    catch (error) { await next.close().catch(() => {}); throw error; }
    remote = next;
    remote.onerror = () => process.stderr.write('Foundocs remote MCP transport error.\n');
  };
  let connecting;
  const ensureConnected = () => remote || (connecting ??= connectRemote().finally(() => { connecting = undefined; }));
  if (!folderProject) await ensureConnected();
  if (automaticFactory && automaticBase) automatic = new AutomaticMeasurement({ projectId,
    factory: automaticFactory, store: automaticStore(automaticBase), warn: message => process.stderr.write(message + '\n'),
    remote: async (name, args, raw = false) => {
      const result = await remote.callTool({ name, arguments: { ...args, project_id: args.project_id ?? projectId } });
      if (raw) return result;
      const body = result.structuredContent ?? JSON.parse(result.content.find(c => c.type === 'text').text);
      if (!body.ok || result.isError) { const error = new Error('Measurement request failed'); error.code = body.error?.code; throw error; }
      return body.data;
    },
  });
  local = new Server({ name: 'foundocs', version: '0.2.0' }, { capabilities: { tools: {} }, instructions: remote?.getInstructions() });
  local.setRequestHandler('tools/list', async () => {
    try {
      if (folderProject) {
        if (!await folderProject(local)) return { tools: [] };
        await ensureConnected();
      }
      // The SDK collects all pages before we consider adding a local name.
      const tools = await refreshToolInventory();
      const collision = tools.some(tool => tool.name === checkpointTool.name);
      const supported = !!root && ['codex', 'claude'].includes(client) && tools.some(tool => tool.name === 'capture_episode') && !collision;
      checkpointRoute = supported ? 'local' : checkpointWasLocal ? 'blocked' : 'remote';
      if (supported) checkpointWasLocal = true;
      const visible = supported ? [...tools, checkpointTool] : checkpointRoute === 'blocked' ? tools.filter(tool => tool.name !== checkpointTool.name) : tools;
      return { tools: automaticSupported ? visible.map(automaticTool) : visible };
    }
    catch (error) { throw requestError(error, 'tools_list'); }
  });
  local.setRequestHandler('tools/call', async (request) => {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(request.params.arguments?.project_id)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Read and pass the explicit project_id from the governing foundocs.json.');
    if (folderProject) {
      if (await folderProject(local) !== request.params.arguments.project_id) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'No matching Foundocs binding in this folder.');
      }
      await ensureConnected();
    }
    if (checkpointRoute !== 'remote' && request.params.name === checkpointTool.name) {
      const args = request.params.arguments;
      if (args.project_id !== projectId) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Local checkpoint project differs from this installation.');
      let data;
      try {
        if (checkpointRoute !== 'local' || !['prepare', 'ack', 'skip', 'pending', 'discard'].includes(args.operation)) throw new Error();
        // Credential layout is validated by resolveRuntime; use that same private base.
        const storageDir = dirname(dirname(dirname(dirname(dirname(credentialPath)))));
        data = await episodeCheckpoint(args.operation, root, args, { client, storageDir, projectId });
      } catch { data = { status: 'unavailable' }; }
      const response = { ok: true, data };
      return { structuredContent: response, content: [{ type: 'text', text: JSON.stringify(response) }], isError: false };
    }
    try {
      const { name, arguments: args } = request.params;
      // A host may reuse a cached tool without listing this bridge first.
      if (!argumentDefaults) await refreshToolInventory().catch(() => {});
      const defaults = { ...argumentDefaults?.get(name) };
      if (args?.view !== 'index') delete defaults.includeRetrievalContext;
      const params = Object.keys(defaults).length > 0 ? { ...request.params, arguments: { ...defaults, ...args } } : request.params;
      if (automaticSupported) return await automatic.call(params);
      if (args && ['effectTask', 'effectTaskId', 'effectTaskComplete'].some(key => Object.hasOwn(args, key))) {
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Automatic measurement metadata requires the current installer and server.');
      }
      return await remote.callTool(params);
    }
    catch (error) { throw requestError(error, request.params.name); }
  });
  local.onerror = () => process.stderr.write('Foundocs local MCP transport error.\n');
  process.stdin.on('end', () => { void close(); });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void close().finally(() => process.exit(0)); });
  await local.connect(new StdioServerTransport());
} catch (error) {
  process.stderr.write(`Foundocs MCP bridge unavailable. ${requestError(error, 'initialize').message}\n`);
  await close(); process.exitCode = 1;
}

}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [credentialPath, projectId, workspaceId, mcpUrl] = process.argv.slice(2);
  await runBridge({ credentialPath, projectId, workspaceId, mcpUrl });
}
