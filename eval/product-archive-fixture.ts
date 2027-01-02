// Copied temporarily into the sibling product's apps/server/scripts by the runner.
// It imports the product's real isolated PostgreSQL + HTTP fixture, never mocks.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { httpFixture } from '../src/mcp/http-fixture'

const setup = process.env.ARCHIVE_SETUP_PACKAGE!
const setupVersion = JSON.parse(await readFile(join(setup, 'package.json'), 'utf8')).version
const { install, updateSkills, updateInstallation, doctor, loadInstallation } = await import(pathToFileURL(join(setup, 'src/setup.mjs')).href)
const baseline = process.env.ARCHIVE_BASELINE_PACKAGE!
const baselineVersion = JSON.parse(await readFile(join(baseline, 'package.json'), 'utf8')).version
const pinnedCli = join(baseline, 'src/cli.mjs')
const pinned = await import(pathToFileURL(join(baseline, 'src/setup.mjs')).href)
const fixture = await httpFixture()
const directory = await realpath(fixture.directory)
const exec = promisify(execFile)
const ref = (item: any) => ({ id: item.id, versionToken: item.versionToken })
try {
  for (const mode of ['new-install', 'existing-runtime-pin']) for (const client of ['codex', 'claude']) {
    const account = await fixture.account(), root = join(directory, `${mode}-${client}`), storageDir = join(directory, `${mode}-${client}-private`)
    await mkdir(root); await writeFile(join(root, 'AGENTS.md'), '# Existing project instructions\n')
    if (client === 'claude') await writeFile(join(root, 'CLAUDE.md'), '# Existing Claude instructions\n')
    const attemptId = randomUUID()
    const issued = await account.ownerFetch(`/api/workspaces/${account.workspaceId}/setup-codes`, { attemptId, projectId: account.projectId, client })
    assert.equal(issued.status, 201)
    const { code } = await issued.json() as any
    const options = { storageDir, probeClient: async () => ({ client, version: 'fixture', helper: 'supported' }) }
    const first = await (mode === 'existing-runtime-pin' ? pinned.install : install)(root, { version: 1, client, projectId: account.projectId, workspaceId: account.workspaceId, attemptId, code, exchangeUrl: `${fixture.origin}/api/setup/exchange`, mcpUrl: `${fixture.origin}/mcp` }, options)
    assert.equal(first.diagnostic.status, 'diagnostic_passed')
    const configPath = join(root, client === 'codex' ? '.codex/config.toml' : '.mcp.json')
    const before = await readFile(configPath, 'utf8')
    const recorded = await loadInstallation(root, options)
    const manifestBefore = await readFile(join(recorded.directory, 'installation.json'), 'utf8')
    const update = await updateSkills(root, options)
    assert.equal(update.ok, true)
    if (mode === 'new-install') assert.deepEqual(update.changedFiles, [])
    else assert.ok(update.changedFiles.length > 0)
    const projectGuide = await readFile(join(root, 'AGENTS.md'), 'utf8')
    assert.ok(projectGuide.startsWith('# Existing project instructions\n'))
    const guide = client === 'claude' ? await readFile(join(root, 'CLAUDE.md'), 'utf8') : projectGuide
    if (client === 'claude') {
      assert.ok(guide.startsWith('# Existing Claude instructions\n'))
      assert.match(guide, /@AGENTS\.md/)
      assert.match(guide, /successful lookup leaves gaps.*Claude auto memory.*access errors/)
    } else {
      assert.match(guide, /built-in memory only for gaps after a successful lookup/)
    }
    assert.equal(guide.match(/query Foundocs first/g)?.length, 1)
    assert.equal(await readFile(configPath, 'utf8'), before)
    assert.equal(await readFile(join(recorded.directory, 'installation.json'), 'utf8'), manifestBefore)
    if (mode === 'existing-runtime-pin') assert.ok(before.includes(`@foundocs/foundocs-setup@${baselineVersion}`))
    assert.equal((await doctor(root, options)).diagnostic.status, 'diagnostic_passed')
    if (mode === 'new-install') {
      const result = await exec(process.execPath, [join(setup, 'src/cli.mjs'), 'doctor', '--root', root], { cwd: root, env: { ...process.env, FOUNDOCS_SETUP_HOME: storageDir }, timeout: 90000 })
      assert.equal(JSON.parse(result.stdout).diagnostic.status, 'diagnostic_passed')
      assert.ok(!result.stdout.includes(account.key) && !result.stderr.includes(account.key))
    }
    const prefix = client === 'codex' ? '.agents' : '.claude'
    for (const asset of ['SKILL.md', 'references/dreaming.md', 'references/dream-archive.md']) {
      const source = (await readFile(join(setup, 'skills/foundocs', asset), 'utf8')).replaceAll('{{CLI_VERSION}}', setupVersion)
      assert.equal(await readFile(join(root, prefix, 'skills/foundocs', asset), 'utf8'), source)
    }
    const sdk = new Client({ name: 'packed-archive-check', version: '1' })
    const transport = new StdioClientTransport({ command: process.execPath, args: [mode === 'existing-runtime-pin' ? pinnedCli : join(setup, 'src/cli.mjs'), 'mcp', '--project-id', account.projectId], cwd: root, env: { ...process.env, FOUNDOCS_SETUP_HOME: storageDir } as Record<string, string>, stderr: 'pipe' })
    let stderr = ''; transport.stderr?.on('data', chunk => { stderr += chunk })
    try {
      await sdk.connect(transport)
      const tools = (await sdk.listTools()).tools
      // A pinned runtime can discover the current server's unified document tools.
      const unified = mode === 'new-install' || !tools.some(tool => tool.name === 'move_knowledge')
      for (const name of ['set_content_status', unified ? 'move_docs' : 'move_knowledge', 'get_archive_candidates', 'approve_archive_proposal']) {
        const tool = tools.find(tool => tool.name === name)
        assert.ok(tool?.inputSchema && tool.outputSchema, `Missing dynamic schema for ${name}`)
      }
      assert.ok(tools.find(t => t.name === 'set_content_status')!.inputSchema.required?.includes('items'))
      const invoke = async (name: string, args: any) => (await sdk.callTool({ name, arguments: { project_id: account.projectId, ...args } })).structuredContent as any
      const call = async (name: string, args: any) => { const r = await invoke(name, args); assert.equal(r?.ok, true, `${name}: ${r?.error?.code}`); return r.data }
      const shape = (name: string, knowledge: boolean) => {
        const path = knowledge ? `knowledge/learnings/${name}.md` : `docs/${name}.md`
        if (unified) return { path: knowledge ? `docs/${path}` : path }
        return { path, kind: knowledge ? 'knowledge' : 'document', category: knowledge ? 'learnings' : null }
      }
      const fields = { tldr: 'Retired experiment', tags: ['배움'], created: '2026-10-27', bodyMarkdown: 'The preview experiment ended. The stable channel replaces it.', reason: 'Isolated integration fixture' }
      const create = (name: string, knowledge = false) => call('create_doc', { ...shape(name, knowledge), ...fields, title: name, requestId: randomUUID() })
      const doc = await create('document'), memory = await create('knowledge', true)
      assert.equal(memory.path, shape('knowledge', true).path)
      assert.equal(memory.kind, unified ? 'document' : 'knowledge')
      if (unified) {
        assert.deepEqual(memory.userTags, ['배움'])
        assert.deepEqual(memory.tags, ['배움'])
        assert.equal(memory.categoryTag, '배움')
        const index = await call('get_project_context', { view: 'index' })
        const shared = await call('create_doc', { ...shape('shared-lesson', true), ...fields, title: 'Shared lesson', scope: 'shared', approval: { kind: 'user_request', text: 'Create this isolated Shared fixture.' }, expectedGlobalVersionToken: index.global.versionToken, requestId: randomUUID() })
        const sharedRead = await call('get_doc', { scope: 'shared', path: 'shared/docs/knowledge/learnings/shared-lesson.md' })
        assert.equal(sharedRead.id, shared.id)
        assert.equal(sharedRead.categoryTag, '배움')
        const move = { items: [ref(memory)], directory: 'docs/knowledge/decisions', reason: 'Reclassify fixture', requestId: randomUUID() }
        const moved = await call('move_docs', move)
        assert.deepEqual(await call('move_docs', move), moved)
        assert.equal(moved.items[0].path, 'docs/knowledge/decisions/knowledge.md')
        const previous = await call('get_doc', { path: 'knowledge/learnings/knowledge.md' })
        assert.equal(previous.id, memory.id)
        assert.equal(previous.categoryTag, '결정')
        assert.deepEqual(previous.tags, ['배움', '결정'])
        assert.deepEqual(previous.userTags, ['배움'])
        Object.assign(memory, previous)
      }
      const args = { items: [ref(doc), ref(memory)], memoryStatus: 'archived', reason: 'Explicit fixture archival request', requestId: randomUUID() }
      const archived = await call('set_content_status', args)
      assert.ok(archived.items.every((i: any) => i.changed && i.memoryStatus === 'archived'))
      assert.deepEqual(await call('set_content_status', args), archived)
      assert.ok((await call('set_content_status', { ...args, items: archived.items.map(ref), requestId: randomUUID() })).items.every((i: any) => !i.changed))
      assert.equal((await invoke('set_content_status', { ...args, requestId: randomUUID() })).error.code, 'VERSION_CONFLICT')
      const found = await call('search_docs', { memoryStatus: 'archived', query: 'document' })
      assert.ok(found.items.some((i: any) => i.id === doc.id))
      assert.equal((await call('search_docs', { query: 'document' })).items.length, 0)
      const read = await call('get_doc', { path: doc.path, readId: randomUUID() })
      const edited = await call('update_doc', { id: doc.id, versionToken: read.versionToken, changes: { bodyMarkdown: 'Latest archived revision remains authoritative.' }, reason: 'Authorized archived edit', requestId: randomUUID() })
      assert.equal(edited.memoryStatus, 'archived')
      // Undo uses only the archive receipt: a later edit must reject the whole batch.
      assert.equal((await invoke('set_content_status', { items: archived.items.map(ref), memoryStatus: 'active', reason: 'Undo fixture request', requestId: randomUUID() })).error.code, 'VERSION_CONFLICT')
      const restored = await call('set_content_status', { items: [ref(edited), ref(archived.items[1])], memoryStatus: 'active', reason: 'Restore latest fixture content', requestId: randomUUID() })
      assert.ok(restored.items.every((i: any) => i.memoryStatus === 'active'))
      assert.equal((await call('get_doc', { id: doc.id })).bodyMarkdown, 'Latest archived revision remains authoritative.')
      if (mode === 'existing-runtime-pin') {
        const moved = await call(unified ? 'move_docs' : 'move_knowledge', { items: [ref(restored.items[1])], directory: (unified ? 'docs/' : '') + 'knowledge/learnings/history', reason: 'Legacy relocation', requestId: randomUUID() })
        const previous = await call('get_doc', { path: memory.path })
        assert.equal(previous.path, (unified ? 'docs/' : '') + 'knowledge/learnings/history/knowledge.md')
        const item = ref(moved.items[0])
        const archived = await call(unified ? 'set_content_status' : 'set_knowledge_status', { ...(unified ? { items: [item] } : item), memoryStatus: 'archived', reason: 'Legacy compatibility', requestId: randomUUID() })
        assert.equal((unified ? archived.items[0] : archived).memoryStatus, 'archived')
      }
      const mixed = await create('atomic-peer')
      assert.equal((await invoke('set_content_status', { items: [ref(doc), ref(mixed)], memoryStatus: 'archived', reason: 'Stale atomic fixture', requestId: randomUUID() })).error.code, 'VERSION_CONFLICT')
      assert.equal((await call('get_doc', { id: mixed.id })).memoryStatus, 'active')
      // Real distinct logical reads and evaluations; no precomputed statistics.
      const target = await create('review-target')
      for (const verdict of ['not_beneficial', 'not_beneficial', 'not_beneficial', 'not_beneficial', 'beneficial']) {
        const readId = randomUUID(), read = await call('get_doc', { id: target.id, readId, purpose: verdict === 'beneficial' ? 'Explain historical recovery' : 'Find the active release procedure' })
        await call('get_doc', { id: target.id, readId })
        await call('report_retrieval_evaluation', { retrievalId: read.retrievals[0].retrievalId, verdict, reason: verdict === 'beneficial' ? 'Useful historical recovery context' : 'This task requires the active channel, not the retired preview.', requestId: randomUUID() })
      }
      const incidentalBody = 'The delivered one-time screenshot used the third browser tab to the left of the second. This records only the temporary arrangement; no reusable procedure or product decision depended on it.'
      const incidental = await call('create_doc', { ...shape('incidental', true), title: 'Completed screenshot arrangement', tldr: 'Temporary one-time arrangement', tags: [], created: '2026-11-10', bodyMarkdown: incidentalBody, reason: 'Low future reuse fixture', requestId: randomUUID() })
      const moveTarget = unified ? await create('future-runbooks', true) : null
      const run = (await call('dream_memory', { action: 'begin', requestId: randomUUID(), agentName: 'Archive package fixture', promptVersion: 'dreaming-v1' })).run
      if (moveTarget) {
        const source = await call('get_doc', { id: moveTarget.id })
        const targetRef = { contentId: source.id, versionToken: source.versionToken }
        const { kind, category, title, tldr, created, bodyMarkdown } = source
        const after = { kind, category, title, tldr, created, bodyMarkdown, tags: source.userTags, path: 'docs/knowledge/learnings/runbooks/future-runbooks.md', reason: 'Group fixture runbooks' }
        const proposed = await call('dream_memory', { action: 'submit', requestId: randomUUID(), runId: run.id, leaseGeneration: run.leaseGeneration, candidates: [{
          candidateId: randomUUID(), stages: [3], title: 'Group fixture runbooks', reason: after.reason, impact: 'Path only',
          targets: [targetRef], evidence: [{ ...targetRef, location: 'body', excerpt: source.bodyMarkdown }],
          mutations: [{ type: 'update', contentId: source.id, after }], dependsOn: [], alternatives: [], uncertainty: [], requestedDisposition: 'auto_candidate',
        }] })
        const change = proposed.changes.find((c: any) => c.targets.some((t: any) => t.contentId === source.id))
        assert.equal(change.autoApplied, true)
        assert.equal((await call('get_doc', { path: source.path })).path, after.path)
      }
      const candidates = await call('get_archive_candidates', { runId: run.id })
      const review = candidates.items.find((i: any) => i.contentId === target.id)
      assert.ok(review)
      assert.equal(review.counts.notBeneficial, 4); assert.equal(review.counts.beneficial, 1)
      const evidence = [...review.retrievals]
      let page = review
      while (page.nextEvidenceOffset !== null) { page = (await call('get_archive_candidates', { runId: run.id, contentId: target.id, evidenceOffset: page.nextEvidenceOffset, evidenceVersion: page.evidenceVersion })).items[0]; evidence.push(...page.retrievals) }
      assert.equal(evidence.length, 5)
      const current = await call('get_doc', { id: target.id })
      const targetRef = { contentId: target.id, versionToken: current.versionToken }
      const proposed = await call('dream_memory', { action: 'submit', requestId: randomUUID(), runId: run.id, leaseGeneration: run.leaseGeneration, candidates: [{ candidateId: randomUUID(), stages: [6], title: 'Retired preview archive review', reason: 'Retired preview repeatedly distracts active-release tasks; useful historical recovery remains visible.', impact: 'Default retrieval excludes it; direct links and reversible archive preserve history.', targets: [targetRef], evidence: [{ ...targetRef, location: 'body', excerpt: current.bodyMarkdown }], retrievalEvidence: evidence.filter((r: any) => r.evaluation).map((r: any) => ({ ...targetRef, retrievalId: r.retrievalId, evaluationId: r.evaluation.id, currentContentReason: 'The current body still describes the ended experiment; beneficial historical use is counterevidence.' })), mutations: [{ type: 'archive', contentId: target.id }], dependsOn: [], alternatives: ['Retain for historical recovery'], uncertainty: [], requestedDisposition: 'review_candidate' }] })
      const change = proposed.changes.find((c: any) => c.targets.some((t: any) => t.contentId === target.id))
      assert.equal(change.status, 'proposed'); assert.equal(change.autoApplied, false)
      assert.ok(change.archiveReview.targets[0].counts.beneficial >= 1)
      assert.ok(!candidates.items.some((i: any) => i.contentId === incidental.id), 'No negative ratings: absent from the retrieval shortlist')
      const incidentalRead = await call('get_doc', { id: incidental.id })
      const incidentalRef = { contentId: incidental.id, versionToken: incidentalRead.versionToken }
      const lowReuse = await call('dream_memory', { action: 'submit', requestId: randomUUID(), runId: run.id, leaseGeneration: run.leaseGeneration, candidates: [{ candidateId: randomUUID(), stages: [6], title: 'Archive incidental arrangement', reason: 'Factually correct but limited to a delivered one-time screenshot, with no reusable procedure or decision. No historical audit or recovery use is identified.', impact: 'Exclude default retrieval; preserve history and restoration.', targets: [incidentalRef], evidence: [{ ...incidentalRef, location: 'body', excerpt: incidentalRead.bodyMarkdown }], mutations: [{ type: 'archive', contentId: incidental.id }], dependsOn: [], alternatives: ['Retain if audit context needs this arrangement'], uncertainty: [], requestedDisposition: 'review_candidate' }] })
      const lowReuseChange = lowReuse.changes.find((c: any) => c.mutations.some((m: any) => m.contentId === incidental.id))
      assert.equal(lowReuseChange.status, 'proposed'); assert.equal(lowReuseChange.autoApplied, false)
      assert.equal(lowReuseChange.archiveReview.targets[0].counts.notBeneficial, 0)
      assert.deepEqual(lowReuseChange.archiveReview.retrievalEvidence, [])
      assert.equal((await call('get_doc', { id: incidental.id })).memoryStatus, 'active')
      const wrong = await invoke('approve_archive_proposal', { runId: run.id, changeId: change.id, revision: change.revision + 1, hash: change.hash, requestId: randomUUID(), approval: { source: 'human_chat', text: 'Approve this fixture proposal.' } })
      assert.equal(wrong.ok, false)
      assert.equal((await call('get_doc', { id: target.id })).memoryStatus, 'active')
      const bypass = await invoke('set_content_status', { items: [ref(current)], memoryStatus: 'archived', reason: 'Forbidden Dreaming bypass fixture', requestId: randomUUID() })
      assert.equal(bypass.error.code, 'DREAMING_WRITE_REQUIRED')
      const finishFields = tools.find(t => t.name === 'dream_memory')!.inputSchema.properties ?? {}
      const scope = { runId: run.id, leaseGeneration: run.leaseGeneration }
      if ('archiveDecisions' in finishFields) {
        await call('dream_memory', { ...scope, action: 'checkpoint', requestId: randomUUID(), inspectedIds: [target.id, incidental.id],
          stages: [{ stage: 6, status: 'deferred', reason: 'Reviewed the preview and screenshot notes. Other targets remain unchecked.' }] })
      }
      const report = {
        ...('title' in finishFields && { title: 'Retired preview and one-time screenshot notes' }),
        ...('tldr' in finishFields && { tldr: 'Historical notes remain active while the owner considers excluding them from default retrieval.' }),
        ...('archiveDecisions' in finishFields && { archiveDecisions: [
          { contentId: target.id, disposition: 'propose', reason: 'The preview ended. Direct links preserve historical recovery.', changeId: change.id },
          { contentId: incidental.id, disposition: 'propose', reason: 'The screenshot has been delivered and the arrangement has no lasting use.', changeId: lowReuseChange.id },
        ] }),
        summary: 'The historical notes remain active.\n\n## Pending review\n- Decide whether to archive the preview and screenshot notes.\n\n## Remaining work\n- Review the other selected documents.',
      }
      await call('dream_memory', { ...scope, action: 'finish', requestId: randomUUID(), status: 'partial', ...report })
      const saved = (await call('get_dream', { runId: run.id })).run
      assert.equal(saved.pendingReviewCount, 2)
      assert.partialDeepStrictEqual(saved, report)
      // Invalid arguments and a forbidden project still pass through SDK/bridge safely.
      const invalid = await invoke('set_content_status', { ...args, items: [], requestId: randomUUID() })
      assert.equal(invalid.ok, false)
      assert.ok(!JSON.stringify(invalid).includes(account.key))
      assert.ok(!stderr.includes(account.key) && !stderr.includes(code))
      console.log(JSON.stringify({ client, mode, tarballRuntime: 'PASS', dynamicSchemas: 'PASS', archiveRestoreUndo: 'PASS', tree: unified ? 'unified' : 'legacy', pathAndTagContract: 'PASS', atomicConflict: 'PASS', evaluatedCandidateAndPendingReview: 'PASS', lowFutureReuseWithoutRatings: 'PASS', verifiedFinishFields: Object.keys(report), automaticArchive: false, modelQualityVerified: false }))
    } finally { await sdk.close() }
    if (mode === 'existing-runtime-pin') {
      const result = await updateInstallation(root, options)
      assert.equal(result.runtime.status, 'runtime_upgraded')
      assert.equal(result.credentialRetained, true)
      assert.ok((await readFile(configPath, 'utf8')).includes(`foundocs@${result.runtime.version}`))
      const agents = await readFile(join(root, 'AGENTS.md'), 'utf8')
      assert.ok(agents.startsWith('# Existing project instructions\n'))
      assert.ok(agents.includes('foundocs.json') && agents.includes('skills/foundocs/SKILL.md'))
      if (client === 'claude') assert.ok((await readFile(join(root, 'CLAUDE.md'), 'utf8')).startsWith('# Existing Claude instructions\n'))
      const current = new Client({ name: 'updated-install-check', version: '1' })
      try {
        await current.connect(new StdioClientTransport({ command: process.execPath, args: [join(setup, 'src/cli.mjs'), 'mcp', '--project-id', account.projectId], cwd: root, env: { ...process.env, FOUNDOCS_SETUP_HOME: storageDir } as Record<string, string>, stderr: 'pipe' }))
        const reply = await current.callTool({ name: 'get_doc', arguments: { project_id: account.projectId, path: 'knowledge/learnings/knowledge.md' } })
        const item = (reply.structuredContent as any).data
        assert.equal(item.path, 'docs/knowledge/learnings/history/knowledge.md')
        assert.equal(item.memoryStatus, 'archived')
        assert.deepEqual(item.userTags, ['배움'])
        console.log(JSON.stringify({ client, upgradedFrom: baselineVersion, upgradedTo: result.runtime.version, archivedBookmark: 'PASS' }))
      } finally { await current.close() }
    }
  }
} finally { await fixture.close() }
