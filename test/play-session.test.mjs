import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPlaySession, resumePosition, shouldUseSavedComments, createSkipGuard, readPreferences,
} from '../src/lib/play-session.ts';
import { mergePlaySources } from '../src/lib/play-sources.ts';

test('指定详情失败仍保留候选，详情成功不覆盖其他源或重复列出当前源', () => {
  const a = { source: 'a', id: '1', episodes: ['A'] };
  const b = { source: 'b', id: '1', episodes: ['B'] };
  const invalid = { source: 'c', id: '2', episodes: [] };
  assert.deepEqual(mergePlaySources([b, invalid], null), [b]);
  assert.deepEqual(mergePlaySources([b, a], { ...a, episodes: ['新'] }),
    [{ ...a, episodes: ['新'] }, b]);
});

test('旧记录集数越界时不把进度套到第一集，异常进度从头播放', () => {
  assert.deepEqual(resumePosition(2, { index: 3, play_time: 42 }), { index: 0, time: 0 });
  assert.deepEqual(resumePosition(2, { index: 2, play_time: Infinity }), { index: 1, time: 0 });
  assert.deepEqual(resumePosition(2, { index: 2, play_time: 42 }), { index: 1, time: 42 });
  assert.deepEqual(resumePosition(2), { index: 0, time: 0 });
});

test('失败、超时或换源时冻结进度，过期播放事件不会覆盖新状态', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const failures = [];
  const create = () => createPlaySession('video', reason => failures.push(reason));
  const a = create();
  assert.equal(a.canSave(), false);
  assert.equal(a.ready(), true);
  assert.equal(a.canSave(), true);
  a.stop();
  assert.equal(a.canSave(), false);
  a.fail('旧请求');
  const b = create();
  b.fail('404');
  assert.equal(b.ready(), false);
  assert.equal(b.canSave(), false);
  const c = create();
  t.mock.timers.tick(20000);
  assert.equal(c.ready(), false);
  assert.equal(c.canSave(), false);
  assert.equal(failures.length, 2);
  assert.equal(failures[0], '404');
  assert.match(failures[1], /超时/);
});

test('连播等待时手选、换源、离开或重播均不跳集，正常结束只跳一次', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let jumps = 0;
  const done = () => { jumps++; };
  const a = createPlaySession('video', assert.fail);
  a.ready();
  a.next(() => true, done);
  t.mock.timers.tick(900);
  a.stop();
  const b = createPlaySession('video', assert.fail);
  b.ready();
  b.next(() => false, done);
  t.mock.timers.tick(1100);
  assert.equal(jumps, 0);
  b.next(() => true, done);
  b.next(() => true, done);
  t.mock.timers.tick(1100);
  assert.equal(jumps, 1);
});

test('临时自动匹配只跳过本集手动来源，关闭自动或切集后仍保留手动偏好', () => {
  assert.equal(shouldUseSavedComments(true, 'ep1', 'ep1'), false);
  assert.equal(shouldUseSavedComments(true, 'ep1', 'ep2'), true);
  assert.equal(shouldUseSavedComments(false, 'ep1', 'ep1'), true);
  assert.equal(shouldUseSavedComments(true, '', 'ep1'), true);
});

test('连播倒计时可以取消，旧倒计时不能在换集后触发', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = createPlaySession('ep1', assert.fail);
  session.ready();
  let jumps = 0;
  session.next(() => true, () => jumps++, 5000);
  t.mock.timers.tick(4999);
  assert.equal(jumps, 0);
  session.cancelNext();
  t.mock.timers.tick(1000);
  assert.equal(jumps, 0);
  session.next(() => true, () => jumps++, 5000);
  t.mock.timers.tick(5000);
  assert.equal(jumps, 1);
});

test('跳过片头、片尾只执行一次，主动回看、从中段续播、异常设置不误跳', () => {
  const config = { enable: true, intro_time: 30, outro_time: -60 };
  const guard = createSkipGuard();
  assert.equal(guard.check(config, 0, NaN), null);
  assert.equal(guard.check(config, 0.2, 1800), 'intro');
  assert.equal(guard.check(config, 10, 1800), null);
  assert.equal(guard.check(config, 1741, 1800), 'outro');
  assert.equal(guard.check(config, 1745, 1800), null);
  const resumed = createSkipGuard();
  assert.equal(resumed.check(config, 641, 1800), null);
  assert.equal(resumed.check(config, 5, 1800), null);
  assert.equal(createSkipGuard().check(config, 0.1, 75), null);
  assert.equal(createSkipGuard().check({ ...config, enable: false }, 0.1, 1800), null);
});

test('播放偏好仅接受合理音量、静音、连播和受支持倍速，损坏的存储可忽略', () => {
  const defaults = { volume: 0.7, muted: false, rate: 1, autoNext: true };
  assert.deepEqual(readPreferences('xxx'), defaults);
  assert.deepEqual(readPreferences(null), defaults);
  assert.deepEqual(readPreferences('{"volume":-1,"rate":50,"autoNext":"false","muted":"false"}'), defaults);
  const personal = { volume: 0, muted: true, rate: 1.5, autoNext: false };
  assert.deepEqual(readPreferences(JSON.stringify(personal)), personal);
});
