import assert from 'node:assert/strict';
import test from 'node:test';
import { startPoster, settlePoster, watchPoster } from '../src/lib/catalog-poster.ts';

const primary = 'https://img.doubanio.cmliussss.net/a.jpg';
const alternate = 'https://img.doubanio.cmliussss.com/a.jpg';

test('空海报直接结束，非公共图源失败时不会转发给其他站点', () => {
  assert.equal(startPoster('').status, 'failed');
  const custom = 'https://example.test/a.jpg';
  assert.equal(settlePoster(startPoster(custom), custom, false).status, 'failed');
});

test('只切换一次海报线路，忽略旧线路的晚到事件和成功后的超时', () => {
  const next = settlePoster(startPoster(primary), primary, false);
  assert.equal(next.src, alternate);
  assert.equal(next.status, 'loading');
  assert.equal(settlePoster(next, primary, true), next);
  assert.equal(settlePoster(next, primary, false), next);
  assert.equal(settlePoster(next, alternate, false).status, 'failed');
  const loaded = settlePoster(next, alternate, true);
  assert.equal(loaded.status, 'loaded');
  assert.equal(settlePoster(loaded, alternate, false), loaded);
  assert.equal(settlePoster(startPoster(alternate), alternate, false).src, primary);
});

test('海报在视区外、窗口隐藏或已卸载时不会消耗超时预算', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const page = new EventTarget();
  const target = { ownerDocument: page };
  let visible, disconnected = 0, errors = 0;
  const original = globalThis.IntersectionObserver;
  t.after(() => {
    if (original) globalThis.IntersectionObserver = original;
    else delete globalThis.IntersectionObserver;
  });
  globalThis.IntersectionObserver = class {
    constructor(cb) { visible = value => cb([{isIntersecting:value}]); }
    observe(el) { assert.equal(el, target); }
    disconnect() { disconnected++; }
  };
  const stop = watchPoster(target, () => errors++, 100);
  t.mock.timers.tick(5000);
  visible(true);
  t.mock.timers.tick(99);
  visible(false);
  t.mock.timers.tick(5000);
  page.hidden = true;
  visible(true);
  t.mock.timers.tick(5000);
  assert.equal(errors, 0);
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(100);
  assert.equal(errors, 1);
  stop();
  const stopNext = watchPoster(target, () => errors++, 100);
  visible(true);
  stopNext();
  visible(true);
  page.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(5000);
  assert.equal(disconnected, 2);
  assert.equal(errors, 1);
});
