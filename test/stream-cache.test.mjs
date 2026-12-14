import test from 'node:test';
import assert from 'node:assert/strict';
import { createStreamCache, watchProgress } from '../src/lib/stream-cache.ts';

const ok = { status: 'ok' };

test('卡片和播放器共享短期结果，失效或超时需要更早重新检测', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const calls = [];
  const cache = createStreamCache(async url => { calls.push(url); return {status:url}; });
  const urls = ['ok','invalid','unknown','ok'];
  const signal = new AbortController().signal;
  await cache.scan(urls, signal);
  await cache.scan(urls, signal);
  assert.deepEqual(calls, urls.slice(0,3));
  t.mock.timers.tick(65000);
  assert.equal(cache.read('ok').status,'ok');
  assert.equal(cache.read('invalid'), undefined);
  assert.equal(cache.read('unknown'), undefined);
  cache.drop('ok');
  assert.equal(cache.read('ok'), undefined);
});

test('检测并发受限，取消后不再启动新请求，不缓存被取消的检测', async () => {
  const job = new AbortController();
  const callbacks = [];
  const cache = createStreamCache((url, signal) => new Promise(resolve => {
    callbacks.push(url);
    signal.addEventListener('abort', () => resolve(ok));
  }));
  const done = cache.scan(['a','b','c','d','e'], job.signal, () => assert.fail('late update'));
  assert.deepEqual(callbacks,['a','b','c']);
  job.abort();
  await done;
  assert.equal(callbacks.length, 3);
  assert.equal(cache.read('a'), undefined);
});

test('暂停或正常前进不会误判，断流只触发一次并保留断流前位置', () => {
  const tracker = watchProgress();
  assert.equal(tracker.sample(0, 5, true), false);
  assert.equal(tracker.sample(17000, 5, false), false);
  assert.equal(tracker.sample(24000, 5, true), false);
  assert.equal(tracker.sample(36000, 56, true), false);
  assert.equal(tracker.sample(51000, 56, true), true);
  assert.equal(tracker.sample(55000, 56, true), false);
  assert.equal(tracker.position(), 56);
});

test('持续拖动重置目标，停在同一跳转点 18 秒才触发一次恢复', () => {
  const tracker = watchProgress();
  assert.equal(tracker.sample(0, 55, true), false);
  assert.equal(tracker.sample(1000, 600, true, true), false);
  assert.equal(tracker.sample(15000, 360, true, true), false);
  assert.equal(tracker.sample(32999, 360, true, true), false);
  assert.equal(tracker.sample(33000, 360, true, true), true);
  assert.equal(tracker.sample(52000, 360, true, true), false);
  assert.equal(tracker.position(), 360);
});

test('进入和结束跳转各自重新计时，跳转完成后普通断流阈值恢复为 12 秒', () => {
  const tracker = watchProgress();
  assert.equal(tracker.sample(0, 180, true), false);
  assert.equal(tracker.sample(11000, 180, true, true), false);
  assert.equal(tracker.sample(28000, 180, true, false), false);
  assert.equal(tracker.sample(39999, 180, true), false);
  assert.equal(tracker.sample(40000, 180, true), true);
});

test('暂停期间拖动不触发换源，继续播放后从当前目标重新计时', () => {
  const tracker = watchProgress();
  assert.equal(tracker.sample(0, 25, true, true), false);
  assert.equal(tracker.sample(18000, 25, false, true), false);
  assert.equal(tracker.sample(50000, 88, false, true), false);
  assert.equal(tracker.sample(100000, 88, true, true), false);
  assert.equal(tracker.sample(117999, 88, true, true), false);
  assert.equal(tracker.sample(118000, 88.5, true, false), false);
  assert.equal(tracker.sample(130000, 89, true), false);
});
