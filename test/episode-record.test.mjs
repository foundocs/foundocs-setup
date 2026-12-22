import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { recordEpisode } from '../skills/foundocs-capture-episode/scripts/record.mjs';
import { episodeCheckpoint } from 'foundocs-setup-before-rename/skills/foundocs/scripts/episode-checkpoint.mjs';

async function fixture(t) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'foundocs-record-')));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'project'), storage = join(base, 'private'), projectId = randomUUID();
  await mkdir(root);
  const configure = enabled => writeFile(join(root, 'foundocs.json'), JSON.stringify({ project_id: projectId, episodes: { enabled } }));
  await configure(true);
  return { root, storage, projectId, configure, client: 'codex' };
}

const event = { taskKey: 'release', boundaryKey: 'delivery', kind: 'result', observation: 'Delivered.', evidence: [], links: [] };
const confirmed = () => ({ disposition: 'created', candidate: { id: randomUUID() }, episode: { id: randomUUID(), version: 1 } });

test('record: resume the same prepared request after loss; a settled slot performs no second write', { skip: process.platform === 'win32' }, async t => {
  const f = await fixture(t);
  const hook = await episodeCheckpoint('hook', f.root, { session_id: 'test', turn_id: 'delivery', hook_event_name: 'UserPromptSubmit' }, { client: f.client, storageDir: f.storage });
  const checkpoint = hook.hookSpecificOutput.additionalContext.match(/checkpoint: ([^.]+)\./)[1];
  const input = { checkpoint, slot: 'delivery', capture: { expectedEpisodeVersion: 0, event, judgment: null } };
  // Only a pending payload from an actual previous release is eligible for replay.
  const previous = await episodeCheckpoint('prepare', f.root, input, { client: f.client, storageDir: f.storage });
  const unexpected = () => assert.fail('must not create or submit a new request');
  assert.equal((await recordEpisode({ ...f, input: { ...input, slot: 'another' }, submit: unexpected })).status, 'request_unavailable');
  await f.configure(false);
  assert.equal((await recordEpisode({ ...f, input, submit: unexpected })).status, 'disabled');
  await f.configure(true);
  const committed = new Map(), attempts = [];
  async function submit(payload) {
    attempts.push(structuredClone(payload));
    if (!committed.has(payload.requestId)) {
      committed.set(payload.requestId, confirmed());
      throw new Error('Lost response after commit');
    }
    return committed.get(payload.requestId);
  }
  const record = () => recordEpisode({ ...f, input, submit });
  await assert.rejects(record, /Lost response/);
  assert.equal((await record()).status, 'confirmed');
  assert.equal((await record()).status, 'already_acknowledged');
  assert.deepEqual(attempts[0], previous.payload);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(attempts.length, 2);
  assert.equal(committed.size, 1);
  const changed = { ...input, capture: { ...input.capture, event: { ...event, observation: 'Different event' } } };
  assert.equal((await recordEpisode({ ...f, input: changed, submit })).status, 'payload_conflict');
  assert.equal(attempts.length, 2);
});

test('record: unbound payload, disabled project and an invalid checkpoint cannot fall through to direct capture', async t => {
  const f = await fixture(t);
  const submit = () => assert.fail('unexpected write');
  await assert.rejects(recordEpisode({ ...f, input: { capture: { project_id: randomUUID() } }, submit }), /bound project/);
  await assert.rejects(recordEpisode({ ...f, input: { slot: 'x', capture: {} }, submit }), /checkpoint/);
  await f.configure(false);
  assert.equal((await recordEpisode({ ...f, input: { capture: {} }, submit })).status, 'disabled');
});

test('record: FOUNDOCS_EPISODES=off disables submission even when the project enables episodes', async t => {
  const f = await fixture(t);
  const previous = process.env.FOUNDOCS_EPISODES;
  t.after(() => {
    if (previous === undefined) delete process.env.FOUNDOCS_EPISODES;
    else process.env.FOUNDOCS_EPISODES = previous;
  });
  process.env.FOUNDOCS_EPISODES = 'off';
  const input = { capture: { requestId: randomUUID() } };
  const submit = () => assert.fail('unexpected write');
  assert.equal((await recordEpisode({ ...f, input, submit })).status, 'disabled');
});

for (const client of ['codex', 'claude', 'gemini', 'grok-bot', 'generic']) test(client + ' record: a hookless input keeps its event identity and reports a deferred disposition accurately', async t => {
  const f = await fixture(t);
  const capture = { requestId: randomUUID(), event: { ...event, sourceEventId: 'release:v1', occurredAt: new Date().toISOString() }, expectedEpisodeVersion: 0 };
  const result = await recordEpisode({ ...f, client, input: { capture }, submit: async payload => {
    assert.deepEqual(payload, { ...capture, project_id: f.projectId });
    return { disposition: 'deferred', candidate: { id: randomUUID() }, episode: null };
  } });
  assert.equal(result.disposition, 'deferred');
  assert.equal(result.episode, null);
  await assert.rejects(recordEpisode({ ...f, client, input: { capture }, submit: async () => ({}) }), /Unconfirmed/);
});
