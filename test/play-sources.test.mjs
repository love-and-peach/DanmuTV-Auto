import test from 'node:test';
import assert from 'node:assert/strict';
import { collectPlaySources, probeUrl, createProbeQueue, preferMovieDuration, alternateEdition } from '../src/lib/play-sources.ts';
import { getVideoResolutionFromM3u8 } from '../src/lib/utils.ts';
import Hls from 'hls.js';
import { mergeMedia } from '../src/lib/media-language.ts';

const a = { source: 'a', id: '1', episodes: ['https://example.invalid/a.m3u8'] };
const b = { source: 'b', id: '1', episodes: ['https://example.invalid/b.mp4'] };
const flush = () => new Promise(done => setImmediate(done));
test('详情先返回且缺失语言时，后到的搜索标注仍进入换源列表', async () => {
  const all = Promise.withResolvers();
  const snapshots = [];
  const selected = collectPlaySources({
    signal: new AbortController().signal, search: () => all.promise,
    direct: Promise.resolve(a), optimize: false, mergeDetail: mergeMedia,
    onSources: items => snapshots.push(items),
  });
  assert.deepEqual(await selected, [a]);
  all.resolve([{ ...a, mediaLabels: [{ audio: '英语', subtitles: '中文' }] }, b]);
  await flush();
  assert.equal(snapshots.at(-1)[0].mediaLabels?.[0].subtitles, '中文');
  assert.equal(snapshots.at(-1)[1].mediaLabels, undefined);
});
function trial({ optimize = false, exact = true } = {}) {
  const direct = Promise.withResolvers();
  const all = Promise.withResolvers();
  const controller = new AbortController();
  const snapshots = [];
  let batch;
  const selected = collectPlaySources({
    signal: controller.signal,
    search: report => { batch = report; return all.promise; },
    direct: direct.promise,
    exact: exact ? item => item.source === 'a' : undefined,
    optimize,
    onSources: items => snapshots.push(items),
  });
  return { selected, controller, direct, all, snapshots, batch };
}

test('指定来源无须等其他接口，后到的候选只补列表', async () => {
  const job = trial();
  assert.equal(job.snapshots.length, 0);
  job.direct.resolve(a);
  assert.deepEqual(await job.selected, [a]);
  job.all.resolve([b, a]);
  await flush();
  assert.deepEqual(job.snapshots, [[a], [a, b]]);
});

test('搜索先命中指定源时不等详情，指定源确认失效前不抢播其他源', async () => {
  const fast = trial();
  fast.batch([a]);
  assert.deepEqual(await fast.selected, [a]);
  fast.controller.abort();
  const job = trial();
  job.all.resolve([b]);
  await flush();
  assert.deepEqual(job.snapshots, []);
  job.direct.resolve(null);
  assert.deepEqual(await job.selected, [b]);
});

test('优选只等待首批可用结果，取消后不再发布，关闭优选即时可用', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const job = trial({ optimize: true, exact: false });
  job.batch([a]);
  t.mock.timers.tick(200);
  assert.equal(job.snapshots.length, 0);
  job.batch([a, b]);
  t.mock.timers.tick(200);
  assert.deepEqual(await job.selected, [a, b]);
  job.controller.abort();
  job.all.resolve([b]);
  job.direct.resolve(null);
  await flush();
  assert.equal(job.snapshots.length, 1);
  const fast = trial({ exact: false });
  fast.batch([b]);
  assert.deepEqual(await fast.selected, [b]);
});

test('聚合电影只返回一条未知时长的结果时，给稍慢的片长信息一次机会', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const job = trial({ optimize: true, exact: false });
  job.batch([short]);
  t.mock.timers.tick(500);
  assert.equal(job.snapshots.length, 0);
  job.batch([short, full]);
  t.mock.timers.tick(400);
  assert.deepEqual(await job.selected, [short, full]);
  job.controller.abort();
});

test('非 HLS 不测速，重复网址只测一次，后台最多同时两个，离开不再追加', async () => {
  assert.equal(probeUrl(b), '');
  assert.equal(probeUrl(a), a.episodes[0]);
  const gate = Promise.withResolvers();
  const requests = [];
  const queue = createProbeQueue(async (url, signal) => {
    requests.push({ url, signal });
    await gate.promise;
  });
  queue.add(['A', 'A', '', 'B', 'C']);
  queue.add(['A', 'D']);
  assert.deepEqual(requests.map(item => item.url), ['A', 'B']);
  gate.resolve();
  await flush();
  assert.deepEqual(requests.map(item => item.url), ['A', 'B', 'C', 'D']);
  queue.stop();
  queue.add(['E']);
  assert.equal(requests.length, 4);
  assert.ok(requests.every(item => item.signal.aborted));
});

test('取消测速会释放 HLS 视频与隐藏元素，无额外 HEAD 请求', async t => {
  let removed = 0;
  let destroyed = 0;
  const old = globalThis.document;
  globalThis.document = { createElement: () => ({ remove() { removed++; } }) };
  t.after(() => { if (old === undefined) delete globalThis.document; else globalThis.document = old; });
  t.mock.method(Hls.prototype, 'loadSource', () => {});
  t.mock.method(Hls.prototype, 'attachMedia', () => {});
  t.mock.method(Hls.prototype, 'destroy', () => { destroyed++; });
  const request = t.mock.method(globalThis, 'fetch', async () => {});
  const controller = new AbortController();
  const durations = [];
  const pending = getVideoResolutionFromM3u8(a.episodes[0], controller.signal, seconds => durations.push(seconds));
  const hls = Hls.prototype.loadSource.mock.calls[0].this;
  const report = hls.listeners(Hls.Events.LEVEL_LOADED).at(-1);
  for (const [live, totalduration] of [[true, 60], [false, NaN], [false, 0], [false, 10261.2]]) {
    report(Hls.Events.LEVEL_LOADED, { details: { live, totalduration } });
  }
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  report(Hls.Events.LEVEL_LOADED, { details: { live: false, totalduration: 100 } });
  assert.deepEqual(durations, [10261]);
  assert.equal(destroyed, 1);
  assert.equal(removed, 1);
  assert.equal(request.mock.callCount(), 0);
});

function film(source, durationSeconds) {
  return { source, title: '星际穿越', year: '2014', type_name: '剧情片', durationSeconds,
    episodes: ['https://example.invalid/' + source + '.m3u8'] };
}
const short = film('short');
const full = film('full', 169 * 60);
const copy = film('copy');
const runtime = (...pairs) => new Map(pairs.map(([source, seconds]) => [probeUrl(source), seconds]));

test('同片不同配音不会取消电影片长校验', () => {
  const dubbed = { ...short, isMovieVersionList: true, episodes: [...short.episodes, 'https://example.invalid/zh.m3u8'] };
  assert.deepEqual(preferMovieDuration([dubbed, full], runtime([short, 120], [full, 10261])), [full]);
});

test('剧情片按目录时长选版本，保留 150 秒容差，陈旧提示不导致无片可选', () => {
  const choices = [short, full];
  assert.deepEqual(preferMovieDuration(choices, runtime([short, 8267], [full, 10261])), [full]);
  assert.deepEqual(preferMovieDuration(choices, runtime([short, 9989], [full, 10290])), [full]);
  assert.deepEqual(preferMovieDuration(choices, runtime([short, 8267])), [full]);
  assert.deepEqual(preferMovieDuration(choices, runtime([short, 8267], [full, 9000])), choices);
  assert.deepEqual(preferMovieDuration(choices, new Map()), choices);
});

test('选择已开始播放的替代版本需要同年同名、不同地址及可信片长', () => {
  assert.equal(alternateEdition(short, [short, full], 8267), full);
  assert.equal(alternateEdition(short, [short, copy], 8267), undefined);
  assert.equal(alternateEdition(short, [short, full], 10120), undefined);
  assert.equal(alternateEdition(short, [short, { ...full, year: '2012' }], 8267), undefined);
  assert.equal(alternateEdition(short, [short, { ...full, episodes: short.episodes }], 8267), undefined);
  assert.equal(alternateEdition(short, [short, full, { ...copy, durationSeconds: 9500 }], 8267), undefined);
});

test('仅以不同 HLS 地址形成的明确多数排除离群版本，重复、平票和模糊交叉均保留', () => {
  const third = film('third');
  const choices = [short, copy, third];
  const votes = runtime([short, 8267], [copy, 10261], [third, 10140]);
  assert.deepEqual(preferMovieDuration(choices, votes), [copy, third]);
  assert.deepEqual(preferMovieDuration(choices, runtime([short, 13000], [copy, 10261], [third, 10140])), [copy, third]);
  const aliases = [short, copy, { ...copy, source: 'alias' }];
  assert.deepEqual(preferMovieDuration(aliases, votes), aliases);
  assert.deepEqual(preferMovieDuration(choices, runtime([short, 10000], [copy, 10140], [third, 10252])), choices);
  assert.deepEqual(preferMovieDuration(choices, runtime([short, 8267], [copy, 10261])), choices);
  assert.deepEqual(preferMovieDuration(choices, runtime([short, 120], [copy, 115], [third, 10261])), choices);
});

test('单集电视剧、不同年份、片名混杂、目录提示冲突时不贸然选版', () => {
  const votes = runtime([short, 8267], [full, 10261]);
  for (const change of [{ type_name: '欧美剧' }, { year: '2020' }, { title: '另一部电影' },
    { episodes: [...short.episodes, 'https://example.invalid/2.m3u8'] }, { durationSeconds: 8267 }]) {
    const choices = [{ ...short, ...change }, full];
    assert.deepEqual(preferMovieDuration(choices, votes), choices);
  }
});
