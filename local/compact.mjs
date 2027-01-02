// Compact read format, adapted to the local server's project-only rows.
// Unknown, partial or mixed-scope rule pages never produce an "unchanged" reply.
import { createHash } from 'node:crypto'

const object = value => !!value && typeof value === 'object' && !Array.isArray(value)
const rows = value => Array.isArray(value) && value.every(object)
const text = value => typeof value === 'string' && value.trim() !== ''
const only = (row, keys) => Object.keys(row).every(key => keys.includes(key))
const policies = ['recordingPolicy', 'dreamingPolicy', 'readEvaluationPolicy']

function omit(row, ...keys) {
  const copy = { ...row }
  for (const key of keys) delete copy[key]
  return copy
}

function validRule(row) {
  return only(row, ['file', 'title', 'tldr', 'tags']) && [row.file, row.title, row.tldr].every(text)
    && (row.tags === undefined || (Array.isArray(row.tags) && row.tags.every(text)))
}

function rule({ file, title, tldr, tags }) {
  return tags === undefined ? [file, title, tldr] : [file, title, tldr, tags]
}

// A stamp is a summary of a *fresh* authorized response, never a document cache.
function rulesIndex(args, result, { identity, sessionId, knownStamp }) {
  const { data } = result
  if (!only(result, ['ok', 'data']) || !only(args, ['project_id', 'directory', 'limit'])
    || data.nextCursor !== null) return result
  let view
  if (args.directory !== undefined) {
    if (!text(args.directory) || !only(data, ['rules', 'nextCursor', ...policies])
      || !rows(data.rules) || !data.rules.every(validRule)) return result
    view = { rules: data.rules.map(rule) }
  } else {
    if (!only(data, ['directories', 'rootRules', 'rootNextCursor', 'nextCursor', ...policies])
      || data.rootNextCursor !== null || !rows(data.rootRules) || !data.rootRules.every(validRule)
      || !rows(data.directories) || !data.directories.every(dir =>
        only(dir, ['directory', 'description']) && text(dir.directory)
        && (dir.description === null || text(dir.description)))) return result
    view = {
      directories: data.directories.map(dir => [dir.directory, dir.description]),
      rootRules: data.rootRules.map(rule),
    }
  }
  for (const key of policies) {
    if (!Object.hasOwn(data, key)) continue
    if (!object(data[key])) return result
    view[key] = data[key]
  }
  if (!sessionId) return { ok: true, data: view }
  const stamp = createHash('sha256').update(JSON.stringify([
    'local-rules-v1', identity, sessionId, args.project_id, args.directory, view,
  ])).digest('base64url').slice(0, 20)
  return { ok: true, data: stamp === knownStamp ? { unchanged: true } : { stamp, ...view } }
}

function local(row, project) {
  return row.projectId === project && text(row.path)
    && (row.scope === undefined || row.scope === 'project')
    && (row.scopedPath === undefined || row.scopedPath === row.path)
    && !row.sharedLink && !row.previousShared && !row.deletedAt
}

function preview(row) {
  return omit(row, 'id', 'projectId', 'scopedPath')
}

function document(row, project) {
  if (!local(row, project) || (typeof row.bodyMarkdown !== 'string' && typeof row.artifactHtml !== 'string')) return row
  return omit(row, 'workspaceId', 'projectId', 'projectSlug', 'scopedPath', 'deletedAt')
}

export function compactRead(name, args, result, options) {
  const { data } = result
  const project = args.project_id
  if (result.ok !== true || !object(data)) return result
  if (name === 'get_rules_index') return rulesIndex(args, result, options)
  if (name === 'explore_docs' && data.projectId === project && data.complete === true && data.exitCode === 0
    && !data.nextCursor && !data.stopReason && rows(data.sources)
    && data.sources.every(row => local(row, project) && row.logicalPath === row.path)) {
    return { ...result, data: { ...data, sources: data.sources.map(row => omit(row, 'projectId', 'logicalPath')) } }
  }
  if (name === 'search_docs' && args.view === 'preview' && data.view === 'preview'
    && rows(data.items) && data.items.every(row => local(row, project))) {
    return { ...result, data: { ...data, items: data.items.map(preview) } }
  }
  if (name === 'get_project_context' && ['index', 'index-v2'].includes(data.view)
    && rows(data.documents?.items) && data.documents.items.every(row => local(row, project))) {
    return { ...result, data: { ...data, documents: { ...data.documents, items: data.documents.items.map(preview) } } }
  }
  if (name === 'get_doc') return { ...result, data: document(data, project) }
  if (name === 'get_docs' && rows(data.items)) {
    return { ...result, data: { ...data, items: data.items.map(item =>
      item.ok === true && object(item.data) ? { ...item, data: document(item.data, project) } : item) } }
  }
  return result
}
