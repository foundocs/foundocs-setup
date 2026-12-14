import { createHash } from 'node:crypto';

// Only compact a complete, known schema. Preserve cursors, legacy roots,
// missing descriptions and new server fields verbatim for normal discovery.
const shape = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).every(k => keys.includes(k));
const text = v => typeof v === 'string' && v.trim() !== '';
function isRule(row) {
  return shape(row, ['file', 'title', 'tldr', 'tags'])
    && [row.file, row.title, row.tldr].every(text)
    && (row.tags === undefined || (Array.isArray(row.tags) && row.tags.every(text)));
}
const tuple = ({file, title, tldr, tags}) =>
  tags === undefined ? [file, title, tldr] : [file, title, tldr, tags];

export function ruleView(result, args, scope = {}) {
  if (!shape(result, ['ok','data']) || result.ok !== true || args.cursor ||
      !shape(args, ['project_id','directory']) || !text(args.project_id)) return result;
  const data = result.data;
  let rows;
  if (args.directory !== undefined) {
    if (!text(args.directory) || !shape(data, ['rules','nextCursor']) || data.nextCursor != null ||
        !Array.isArray(data.rules) || !data.rules.every(isRule)) return result;
    rows = {rules: data.rules.map(tuple)};
  } else {
    if (!shape(data, ['directories','rootRules','nextCursor','rootNextCursor']) ||
        data.nextCursor != null || data.rootNextCursor != null ||
        !Array.isArray(data.directories) || !Array.isArray(data.rootRules) ||
        !data.rootRules.every(isRule) || !data.directories.every(d =>
          shape(d, ['directory','description']) && text(d.directory) && text(d.description))) return result;
    rows = {directories: data.directories.map(d => [d.directory, d.description]),
      rootRules: data.rootRules.map(tuple)};
  }
  if (!text(scope.session)) return {ok:true, data:rows};
  // The caller holds the prior rows in the current conversation. Re-read the
  // server on every invocation. This token never validates a rule body.
  const stamp = createHash('sha256').update(JSON.stringify([
    'rule-view-v1', scope.session, scope.root, scope.workspace, scope.client, scope.storage,
    args.project_id, args.directory, rows,
  ])).digest('base64url').slice(0, 20).replace(/^-/, '.');
  return scope.known === stamp ? {ok:true, data:{unchanged:true}} : {ok:true, data:{stamp,...rows}};
}
