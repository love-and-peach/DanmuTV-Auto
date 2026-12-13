import test from 'node:test';
import assert from 'node:assert/strict';
import Hls from 'hls.js';
import * as streams from '../src/lib/utils.ts';

function setup(t) {
  const video = {
    videoWidth: 1920, videoHeight: 1080, readyState: 2,
    load: t.mock.fn(), remove: t.mock.fn(), removeAttribute: t.mock.fn(),
  };
  const old = globalThis.document;
  globalThis.document = { createElement: () => video };
  t.after(() => { if (old === undefined) delete globalThis.document; else globalThis.document = old; });
  const load = t.mock.method(Hls.prototype, 'loadSource', () => {});
  t.mock.method(Hls.prototype, 'attachMedia', () => {});
  const destroy = t.mock.method(Hls.prototype, 'destroy', () => {});
  const request = t.mock.method(globalThis, 'fetch', async () => { throw Error('offline'); });
  const controller = new AbortController();
  const probe = (url = 'https://sample.invalid/v.M3U8?t=1') => streams.probeStream(url, controller.signal);
  const emit = (event, data) => load.mock.calls.at(-1).this.listeners(event).at(-1)(event, data);
  return { video, probe, emit, request, controller, destroy };
}

test('先取得清单、初始化数据与音频都不能证明正片可播，视频片段按媒体时长计算码率', async t => {
  const { video, probe, emit, request, destroy } = setup(t);
  const pending = probe();
  emit(Hls.Events.LEVEL_LOADED, { details: { live: false, totalduration: 7320 } });
  const frag = { sn: 0, duration: 4, type: 'main', stats: { loading: { start: 100, end: 1100 } } };
  emit(Hls.Events.FRAG_LOADED, { frag: { ...frag, sn: 'initSegment' }, payload: new Uint8Array(16) });
  emit(Hls.Events.FRAG_LOADED, { frag: { ...frag, type: 'audio' }, payload: new Uint8Array(128) });
  emit(Hls.Events.FRAG_LOADED, { frag, payload: new Uint8Array(2_000_000) });
  video.onloadedmetadata?.();
  assert.equal(destroy.mock.callCount(), 0);
  video.onloadeddata();
  const result = await pending;
  assert.equal(result.status, 'ok');
  assert.equal(result.quality, '1080p');
  assert.equal(result.duration, 7320);
  assert.equal(result.bitrateMbps, 4);
  assert.equal(result.speedMbps, 16);
  assert.equal(request.mock.callCount(), 0);
  assert.equal(destroy.mock.callCount(), 1);
  assert.equal(video.remove.mock.callCount(), 1);
});

test('HLS 失效和临时故障分开，直播时长不得作为影片长度', async t => {
  const { probe, emit } = setup(t);
  for (const [code, status] of [[404, 'invalid'], [410, 'invalid'], [503, 'unknown'], [429, 'unknown']]) {
    const pending = probe();
    emit(Hls.Events.LEVEL_LOADED, { details: { live: true, totalduration: 60 } });
    emit(Hls.Events.ERROR, { fatal: true, type: 'networkError', response: { code } });
    const result = await pending;
    assert.equal(result.status, status);
    assert.equal(result.duration, undefined);
  }
});

test('HLS 只返回清单后超时，保留点播时长，等待首帧期间不标为可用', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { probe, emit, video } = setup(t);
  const pending = probe();
  emit(Hls.Events.LEVEL_LOADED, { details: { live: false, totalduration: 7134.2 } });
  video.onloadedmetadata?.();
  t.mock.timers.tick(5000);
  const info = await pending;
  assert.equal(info.duration, 7134);
  assert.equal(info.status, 'unknown');
});

test('MP4 按完整文件大小和视频时长估算，不把范围大小当文件大小，首帧后停止下载', async t => {
  const { video, probe, request } = setup(t);
  request.mock.mockImplementation(async () => new Response(new Uint8Array(512), {
    status: 206, headers: { 'Content-Range': 'bytes 0-511/30000000', 'Content-Length': '512' },
  }));
  const pending = probe('https://sample.invalid/film.mp4');
  await new Promise(done => setImmediate(done));
  assert.match(request.mock.calls[0].arguments[1].headers.Range, /^bytes=0-\d+$/);
  video.duration = 60;
  video.onloadeddata();
  const result = await pending;
  assert.equal(result.status, 'ok');
  assert.equal(result.bitrateMbps, 4);
  assert.equal(video.removeAttribute.mock.callCount(), 1);
  assert.equal(video.load.mock.callCount(), 1);
  assert.equal(video.remove.mock.callCount(), 1);
});

test('MP4 不支持 Range 或跨域读取时不误报失效，主动取消释放视频', async t => {
  const { video, probe, controller } = setup(t);
  const ready = probe('https://sample.invalid/film.mp4');
  video.onloadeddata();
  const result = await ready;
  assert.equal(result.status, 'ok');
  assert.equal(result.bitrateMbps, undefined);
  const pending = probe('https://sample.invalid/another.mp4');
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(video.remove.mock.callCount(), 2);
});

test('直接链接 404、损坏的媒体不可用，网络异常留待再次尝试', async t => {
  const { video, probe, request } = setup(t);
  request.mock.mockImplementationOnce(async () => new Response('', { status: 404 }));
  assert.equal((await probe('https://sample.invalid/missing.mp4')).status, 'invalid');
  for (const [code, status] of [[3, 'invalid'], [2, 'unknown']]) {
    const pending = probe('https://sample.invalid/direct.mp4');
    video.error = { code };
    video.onerror();
    assert.equal((await pending).status, status);
  }
});

test('浏览器先报告格式未知时，仍能识别紧跟其后的 MP4 404', async t => {
  const { video, probe, request } = setup(t);
  const headers = Promise.withResolvers();
  request.mock.mockImplementationOnce(() => headers.promise);
  const pending = probe('https://sample.invalid/missing.mp4');
  video.error = { code: 4 };
  video.onerror();
  headers.resolve(new Response('', { status: 404 }));
  assert.equal((await pending).status, 'invalid');
});

test('服务端忽略 Range 时立即取消取样流，不把异常长度用于码率', async t => {
  const { video, probe, request } = setup(t);
  const cancel = t.mock.fn();
  request.mock.mockImplementationOnce(async () => new Response(new ReadableStream({ cancel }), {
    status: 200, headers: { 'Content-Length': '-2' },
  }));
  const pending = probe('https://sample.invalid/direct.mp4');
  await new Promise(done => setImmediate(done));
  video.duration = 60;
  video.onloadeddata();
  const result = await pending;
  assert.equal(result.status, 'ok');
  assert.equal(result.bitrateMbps, undefined);
  assert.equal(cancel.mock.callCount(), 1);
});

test('MP4 首帧先到时也可取得码率，Range 单独报 404 不覆盖播放成功', async t => {
  const { video, probe, request } = setup(t);
  for (const status of [206, 404]) {
    const headers = Promise.withResolvers();
    request.mock.mockImplementationOnce(() => headers.promise);
    const pending = probe('https://sample.invalid/direct.mp4');
    video.duration = 60;
    video.onloadeddata();
    headers.resolve(new Response(new Uint8Array(512), {
      status, headers: { 'Content-Range': 'bytes 0-511/30000000' },
    }));
    const info = await pending;
    assert.equal(info.status, 'ok');
    assert.equal(info.bitrateMbps, status === 206 ? 4 : undefined);
  }
});

test('HLS 探测阶段禁止重复下载，主清单 404 不等重试耗尽', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { probe, emit } = setup(t);
  const pending = probe();
  const config = Hls.prototype.loadSource.mock.calls.at(-1).this.config;
  emit(Hls.Events.ERROR, {
    fatal: false, response: { code: 404 }, details: Hls.ErrorDetails.MANIFEST_LOAD_ERROR,
  });
  t.mock.timers.tick(4500);
  assert.equal((await pending).status, 'invalid');
  for (const policy of [config.manifestLoadPolicy, config.playlistLoadPolicy, config.fragLoadPolicy]) {
    assert.equal(policy.default.errorRetry, null);
    assert.equal(policy.default.timeoutRetry, null);
  }
});
