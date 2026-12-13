import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Resolve the app's TS relative import without starting Next or a local server.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === './catalog' ? './catalog.ts' : specifier, context);
  },
});
const client = await import('../src/lib/douban.client.ts');
hooks.deregister();

function setup(t, mode, respond) {
  globalThis.localStorage = { getItem: key => key === 'doubanDataSource' ? mode : null };
  globalThis.window = { dispatchEvent() {} };
  t.after(() => { delete globalThis.window; delete globalThis.localStorage; });
  t.mock.method(globalThis, 'fetch', respond);
}

test('自定义标签中的特殊字符不能篡改分页，直连线路为读取正文设置时限', async t => {
  let request;
  setup(t, 'direct', async (url, options) => {
    request = { url: new URL(url, 'http://localhost'), signal: options?.signal };
    return { ok: true, json: async () => ({ code: 200, list: [] }) };
  });
  const tag = 'A&B#C';
  await client.getDoubanList({ tag, type: 'movie', pageStart: 25 });
  assert.equal(request.url.searchParams.get('tag'), tag);
  assert.equal(request.url.searchParams.get('pageStart'), '25');
  assert.ok(request.signal instanceof AbortSignal);
});

test('自动线路遇到自定义标签接口故障，自动尝试另一条既有 CDN', async t => {
  const calls = [];
  setup(t, 'auto', async url => {
    calls.push(new URL(url).hostname);
    if (calls.length === 1) return { ok: false, status: 502 };
    return { ok: true, json: async () => ({ subjects: [{ id:'1', title:'测试', rate:'8.0', cover:'' }] }) };
  });
  const result = await client.getDoubanList({ tag: '科幻', type:'movie' });
  assert.equal(result.list[0].title, '测试');
  assert.deepEqual(calls, ['movie.douban.cmliussss.net', 'movie.douban.cmliussss.com']);
});

test('指定的单条线路失败时不会联系其他供应商', async t => {
  let calls = 0;
  setup(t, 'cmliussss-cdn-ali', async () => { calls++; throw Error('offline'); });
  await assert.rejects(client.getDoubanList({ tag: '剧情', type:'movie' }));
  assert.equal(calls, 1);
});
