import test from 'node:test';
import assert from 'node:assert/strict';
import { rankStreams, streamScore } from '../src/lib/stream-ranking.ts';

const film = (id, extra = {}) => ({
  id, source: id, title: '示例', year: '2022', type_name: '剧情片', episodes: [id], ...extra,
});
const sample = (extra = {}) => ({
  status: 'ok', quality: '1080p', speedMbps: 18, bitrateMbps: 6, pingTime: 52, ...extra,
});
const urls = (...args) => rankStreams(...args).map(row => row.url);

test('实测可流畅播放的高清、高码率排前；速度再快也不挤掉更清晰的可播源', () => {
  const measured = new Map([
    ['slow', sample({ quality: '4K', bitrateMbps: 20, speedMbps: 2 })],
    ['sharp', sample()],
    ['blur', sample({ speedMbps: 500, bitrateMbps: 1 })],
    ['ultra', sample({ quality: '4K', bitrateMbps: 20, speedMbps: 50 })],
    ['uncertain', sample({ status: 'unknown' })],
    ['bad', sample({ status: 'invalid' })],
  ]);
  const items = Object.freeze(['slow', 'blur', 'bad', 'sharp', 'ultra', 'uncertain'].map(id => film(id)));
  assert.deepEqual(urls(items, measured, 0), ['ultra', 'sharp', 'blur', 'slow', 'uncertain']);
  assert.ok(streamScore(sample()) > streamScore(sample({ quality: '720p' })));
  assert.ok(streamScore(sample({ bitrateMbps: NaN, speedMbps: Infinity })) > streamScore());
  assert.ok(streamScore() > streamScore(measured.get('bad')));
});

test('失败地址、重复地址不重试，保留未知地址，签名不同的地址独立检测', () => {
  const list = ['a', 'a', 'b', 'c?token=1', 'c?token=2', 'd', ''].map(id => film(id));
  const measurements = new Map([['d', sample({ status: 'invalid' })]]);
  assert.deepEqual(urls(list, measurements, 0, null, new Set(['b'])), ['a', 'c?token=1', 'c?token=2']);
  assert.deepEqual(urls([film('d')], measurements, 0), []);
});

test('多配音展开到每条地址，换源时保留音轨和字幕，不迁回已经失败的源', () => {
  const english = { audio: '英语', subtitles: '中文' };
  const mandarin = { audio: '国语' };
  const source = film('old', { episodes: ['old-zh', 'old-en'], isMovieVersionList: true, mediaLabels: [mandarin, english] });
  const next = film('new', { episodes: ['new-en', 'new-zh'], isMovieVersionList: true, mediaLabels: [english, mandarin] });
  const single = film('single', { title: '示例（原声版）', mediaLabels: [{ audio: '英语' }] });
  const info = new Map([['new-en', sample({ quality: '720p', bitrateMbps: 3 })], ['new-zh', sample()], ['single', sample()]]);
  assert.deepEqual(urls([next], info, 0), ['new-zh', 'new-en']);
  const ranked = rankStreams([source, single, next], info, 1, source, new Set(['old-zh']));
  assert.deepEqual(ranked.map(row => row.url), ['new-en', 'single', 'new-zh']);
  assert.equal(ranked[0].source, next);
  assert.equal(ranked[0].index, 0);
});

test('换源跳过同名异年、不同影片和冲突的作品编号', () => {
  const current = film('a', { douban_id: 52 });
  const list = [current, film('b', { year: '2021' }), film('c', { title: '新片' }),
    film('d', { douban_id: 53 }), film('e', { title: '示例（国语版）', year: '2022年' })];
  assert.deepEqual(urls(list, new Map(), 0, current), ['e']);
  const resolution = (id, label) => film(id, { mediaLabels: [{ label }] });
  assert.deepEqual(urls([resolution('b', '720')], new Map(), 0, resolution('a', '1080')), ['b']);
});

test('当前剧集不能换成同名电影，季号 11 和 12 即使编号相同也不串季', () => {
  const serial = film('a', { type_name: '欧美剧', episodes: ['a1', 'a2'] });
  const filmVersions = film('b', { isMovieVersionList: true, episodes: ['en', 'zh'] });
  assert.deepEqual(urls([filmVersions], new Map(), 1, serial), []);
  const season = (id, title) => ({ ...serial, id, title, douban_id: 12, episodes: [id+'1', id+'2'] });
  const candidates = [season('b', '示例 第十一季'), season('c', '示例 S12')];
  assert.deepEqual(urls(candidates, new Map(), 1, season('d', '示例 第十二季')), ['c2']);
});

test('剧集仅取当前集，排除缺集、错集及其他季，不套用正片时长规则', () => {
  const series = (id, extra = {}) => film(id, {
    title: '示例 第二季', type_name: '美剧', episodes: [id + '1', id + '2'],
    mediaLabels: [{ label: '第01集' }, { label: '第02集' }], durationSeconds: 3000, ...extra,
  });
  const current = series('a');
  const list = [current, series('b', { title: '示例第一季' }), series('c', { episodes: ['c1'] }),
    series('d', { mediaLabels: [{ label: '第01集' }, { label: '第03集' }] }), series('e')];
  assert.deepEqual(urls(list, new Map([['e2', sample({ duration: 30 })]]), 1, current), ['e2']);
  assert.deepEqual(urls(list, new Map(), 2), []);
});

test('可靠片长或不同地址的多数可排除预告片，单靠重复地址和矛盾片长不排除', () => {
  const trailer = film('trailer');
  const one = film('one');
  const two = film('two');
  const measured = new Map([
    ['one', sample({ duration: 7212 })], ['two', sample({ duration: 7172 })],
    ['trailer', sample({ duration: 110 })],
  ]);
  assert.deepEqual(urls([trailer, one, two], measured, 0), ['one', 'two']);
  assert.equal(urls([trailer, one, one], measured, 0).length, 2);
  const hinted = { ...one, durationSeconds: 7200 };
  assert.deepEqual(urls([trailer, hinted], measured, 0), ['one']);
  assert.equal(urls([{ ...trailer, durationSeconds: 110 }, hinted], measured, 0).length, 2);
});
