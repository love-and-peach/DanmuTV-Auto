import test from 'node:test';
import assert from 'node:assert/strict';
import * as search from '../src/lib/client-search.ts';

const source = key => ({ key, name: key, api: 'https://' + key + '.invalid/api' });
const item = (id = 7) => ({
  vod_id: id, vod_name: '示例', vod_play_url: '正片$https://video.invalid/1.m3u8',
});
const response = (...list) => ({ ok: true, json: async () => ({ list }) });

function setup(t, sources, fetchMock, blocked = []) {
  const saved = { danmutv_video_sources: sources, danmutv_blocked_sources: blocked };
  const storage = { getItem: key => JSON.stringify(saved[key]) };
  for (const [key, value] of Object.entries({
    window: { localStorage: storage }, localStorage: storage, fetch: fetchMock,
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
}

test('片源片长统一为秒，忽略缺失值、歧义格式和不合理数值', () => {
  const field = value => search.toSearchResult({ ...item(), vod_duration:value }, source('test')).durationSeconds;
  for (const value of [169, '169', '169分钟', '02:49:00']) assert.equal(field(value), 10140);
  for (const value of [null, '', '00:00:00', '169-180', '12345', '02:60:00', '一集45分钟']) {
    assert.equal(field(value), undefined);
  }
});

test('测速不能把 HTTP 200 的错误页或卡住的正文当成可用片源', { timeout: 1000 }, async t => {
  const results = [
    { ok: true, json: async () => { throw new SyntaxError('HTML'); } },
    { ok: true, json: async () => ({ message: 'error' }) },
    { ok: true, json: () => new Promise(() => {}) },
    response(item()),
  ];
  const provider = source('test');
  setup(t, [provider], async () => results.shift());
  for (const expected of [false, false, false, true]) {
    const status = await search.probeSource(provider, { timeoutMs: 25 });
    assert.equal(status.isAvailable, expected);
    assert.equal(status.responseTime >= 0, expected);
  }
});

test('搜索先展示可用结果，卡在连接和正文的请求都在期限内取消', { timeout: 1000 }, async t => {
  const pending = [];
  const snapshots = [];
  setup(t, ['slow', 'body', 'fast'].map(source), async (url, { signal }) => {
    const host = new URL(url).hostname;
    if (host === 'fast.invalid') return response(item());
    pending.push(signal);
    if (host === 'body.invalid') return { ok: true, json: () => new Promise(() => {}) };
    return new Promise(() => {});
  });
  const found = await search.searchFromAllSources('示例', {
    timeoutMs: 40,
    onResults: results => snapshots.push([results[0].source, pending.some(s => !s.aborted)]),
  });
  assert.deepEqual(snapshots, [['fast', true]]);
  assert.deepEqual(found.map(r => r.source), ['fast']);
  assert.equal(pending.length, 2);
  assert.ok(pending.every(s => s.aborted));
});

test('换搜索词后旧请求即使迟到也无法覆盖新结果，每源每个词只请求一次', async t => {
  const late = Promise.withResolvers();
  const calls = [];
  const shown = [];
  setup(t, [source('one')], async url => {
    const word = new URL(url).searchParams.get('wd');
    calls.push(word);
    return word === '旧' ? late.promise : response(item(2));
  });
  const controller = new AbortController();
  const onResults = rows => shown.push(rows[0].id);
  const old = search.searchFromAllSources('旧', { signal: controller.signal, onResults });
  controller.abort();
  await search.searchFromAllSources('新', { onResults });
  late.resolve(response(item(1)));
  assert.deepEqual(await old, []);
  assert.deepEqual(calls, ['旧', '新']);
  assert.deepEqual(shown, ['2']);
});

test('临时测速名单只影响批量搜索，历史可按编号取回，手动禁用仍生效', async t => {
  const calls = [];
  setup(t, [source('normal'), source('rank21'), { ...source('off'), disabled: true }], async url => {
    const { hostname, searchParams } = new URL(url);
    calls.push(hostname);
    return searchParams.has('ids') ? response(item(1), item(7)) : response(item(3));
  }, ['rank21']);
  assert.deepEqual((await search.searchFromAllSources('示例')).map(r => r.id), ['3']);
  assert.equal((await search.getVideoDetail('rank21', '7'))?.vod_id, 7);
  assert.equal(await search.getVideoDetail('off', '7'), null);
  assert.deepEqual(calls, ['normal.invalid', 'rank21.invalid']);
});

test('详情接口不能误用第一条，支持从无效详情地址退回 API，保留已有查询参数', async t => {
  const saved = { ...source('one'), api: 'https://one.invalid/api?format=json', detail: 'https://one.invalid/page' };
  setup(t, [saved], async url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/page' || searchParams.get('format') !== 'json') return response(item(3));
    return response(item(9));
  });
  assert.equal((await search.getVideoDetail('one', 9))?.vod_id, 9);
  assert.equal(await search.getVideoDetail('one', 8), null);
});

test('详情收到响应头后正文超时也会结束等待', { timeout: 1000 }, async t => {
  let signal;
  setup(t, [source('one')], async (_url, options) => {
    signal = options.signal;
    return { ok: true, json: () => new Promise(() => {}) };
  });
  assert.equal(await search.getVideoDetail('one', 7, { timeoutMs: 30 }), null);
  assert.ok(signal.aborted);
});

test('无效条目不破坏整批结果，优先可播放分组，保留带美元符的签名', async t => {
  const signed = 'https://video.invalid/v.m3u8?sig=a$b';
  const valid = { ...item(), vod_play_url: '正片$https://example.invalid/page$$$正片$' + signed };
  setup(t, [source('one')], async () => response(null, {}, { ...item(5), vod_name: 9 }, valid));
  const found = await search.searchFromAllSources('示例');
  assert.deepEqual(found.map(r => r.episodes), [[signed]]);
});

test('能够区分无匹配、全部失败和已取消，重新查询无需重启', async t => {
  const reasons = [];
  setup(t, [source('one')], async url => {
    if (new URL(url).searchParams.get('wd') === '无匹配') return response();
    return { ok: true, json: async () => { throw new Error('invalid JSON'); } };
  });
  for (const keyword of ['离线', '无匹配', '已取消']) {
    assert.deepEqual(await search.searchFromAllSources(keyword, {
      signal: keyword === '已取消' ? AbortSignal.abort() : undefined,
      onUnavailable: () => reasons.push(keyword),
    }), []);
  }
  assert.deepEqual(reasons, ['离线']);
});

test('坏片源不影响其他来源，分类和简介不会污染片名，重复条目只展示一次', async t => {
  const movie = {
    ...item(), vod_content: '<p>简介&nbsp;&amp; 演员</p>', type_name: '科幻',
    vod_douban_id: '234', vod_year: 2026,
  };
  setup(t, ['bad', 'good'].map(source), async url => {
    if (new URL(url).hostname === 'bad.invalid') throw new Error('offline');
    return response(movie, movie);
  });
  const found = await search.searchFromAllSources('示例');
  assert.equal(found.length, 1);
  assert.equal(found[0].title, '示例');
  assert.equal(found[0].type_name, '科幻');
  assert.equal(found[0].desc, '简介 & 演员');
  assert.equal(found[0].douban_id, 234);
  assert.equal(found[0].year, '2026');
});
