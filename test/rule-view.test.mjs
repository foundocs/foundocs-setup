import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ruleView } from '../src/rule-view.mjs';

const rule = {file: 'review.md', title: 'Review', tldr: 'Check, then verify.\n| "quotes" 🔎'};
const directories = [{directory: 'ui', description: 'Use when designing 화면'}];
const result = {ok:true, data:{directories,rootRules:[rule],nextCursor:null,rootNextCursor:null}};
const args = {project_id:'project'};
const scope = {session:'chat', workspace:'workspace', client:'codex', root:'/checkout', storage:'/private'};
const view = ruleView(result, args, scope);
const known = {...scope,known:view.data.stamp};

test('keeps exact title, summary, description, filename and tags', () => {
  assert.deepEqual(view.data.directories, [['ui',directories[0].description]]);
  assert.deepEqual(view.data.rootRules, [[rule.file, rule.title, rule.tldr]]);
  const folder = {ok:true, data:{rules:[{...rule,tags:['검증','UI']}],nextCursor:null}};
  const selected = ruleView(folder, {...args,directory:'ui'},known);
  assert.deepEqual(selected.data.rules,[[rule.file,rule.title,rule.tldr,['검증','UI']]]);
  assert.notEqual(selected.data.stamp,known.known);
  assert.notEqual(ruleView(folder,{...args,directory:'web'},{...scope,known:selected.data.stamp}).data.stamp,selected.data.stamp);
});

test('reuse requires explicit prior stamp, identical session, binding, host and complete content', () => {
  assert.deepEqual(ruleView(result,args,known),{ok:true,data:{unchanged:true}});
  assert.equal(ruleView(result,args).data.stamp,undefined);
  assert.ok(ruleView(result,{project_id:'other'},known).data.rootRules);
  for (const key of Object.keys(scope)) {
    assert.ok(ruleView(result,args,{...known,[key]:'other'}).data.rootRules);
  }
  for (const key of Object.keys(rule)) {
    const changed = {...result.data,rootRules:[{...rule,[key]:'new'}]};
    assert.notEqual(ruleView({ok:true,data:changed},args,known).data.stamp,known.known);
  }
  const changed = {...result.data,directories:[{directory:'ui',description:'changed'}]};
  assert.deepEqual(ruleView({ok:true,data:changed},args,known).data.directories,[['ui','changed']]);
});

test('errors, new fields, cursors, incomplete descriptions and legacy shapes remain verbatim', () => {
  for (const input of [{ok:false,error:{code:'DENIED'}}, {ok:true,data:{directories}}, null,
    ...[{rootNextCursor:'a'}, {nextCursor:'b'}, {more:true},
      {directories:[{directory:'test',description:null}]},
      {rootRules:[{...rule,unknown:'new metadata'}]}, {rootRules:[null]}]
      .map(extra=>({ok:true,data:{...result.data,...extra}}))]) {
    assert.equal(ruleView(input,args,known),input);
  }
  assert.equal(ruleView(result,{...args,cursor:'last'},known),result);
  const page={ok:true,data:{rules:[rule],nextCursor:'c'}};
  assert.equal(ruleView(page,{...args,directory:'ui'},known),page);
});

test('stamps remain usable as standalone CLI option values', () => {
  for (let i = 0; i < 256; i++) {
    const { stamp } = ruleView(result, args, {...scope, session: String(i)}).data;
    assert.match(stamp, /^[a-zA-Z0-9_.][a-zA-Z0-9_-]{19}$/);
  }
});
