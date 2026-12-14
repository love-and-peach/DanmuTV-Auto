import test from 'node:test';
import assert from 'node:assert/strict';
import * as resume from '../src/lib/continue-watching.ts';
import { rankStreams } from '../src/lib/stream-ranking.ts';
import { matchesWork } from '../src/lib/search-ranking.ts';

const series = (source, count = 9, more = {}) => ({
  source, id: 'id+1080', title: '长路 第二季', year: '2023', type_name: '欧美剧',
  episodes: Array.from({ length: count }, (_, i) => source + (i + 1)),
  mediaLabels: Array.from({ length: count }, (_, i) => ({ label: '第' + (i + 1) + '集' })),
  ...more,
});
const target = { title: '长路 第二季', year: '2023', kind: 'tv', source: 'A', id: 'id+1080', matches: matchesWork };
const record = (extra = {}) => ({ title: target.title, year: '2023', index: 8, total_episodes: 9,
  play_time: 2280, total_time: 3000, save_time: 100, ...extra });
const key = id => id + '+id+1080';
const planFor = (items, records, options = {}) => resume.resolveResume(items, records, { ...target, ...options });
const pick = plan => resume.pickResumeStream(rankStreams(plan.items, new Map(), plan.index), plan);

test('指定 ID 只用自己的进度，旧来源下架也从同一集继续；收藏无历史时不借别人的进度', () => {
  const rows = [series('B'), series('C', 2)];
  const history = { [key('A')]: record(), [key('B')]: record({ index: 3, save_time: 200 }) };
  const plan = planFor(rows, history);
  assert.equal(plan.index, 7);
  assert.equal(plan.time, 2280);
  assert.equal(plan.source, 'A');
  assert.equal(pick(plan).url, 'B8');
  assert.deepEqual(plan.items, [rows[0]]);
  assert.equal(planFor(rows, { [key('B')]: history[key('B')] }).time, 0);
});

test('聚合跨来源选取最新有效记录，不会拿历史中其他作品的集号', () => {
  const items = [series('A'), series('B'), series('C'), series('D'), series('E')];
  const history = {
    [key('A')]: record(),
    [key('B')]: record({ index: 4, play_time: 330, save_time: 120 }),
    [key('C')]: record({ year: '1999', save_time: 530 }),
    [key('D')]: record({ title: '长路 第一季', save_time: 670 }),
    [key('E')]: record({ index: 99, save_time: 700 }),
    [key('absent')]: record({ index: 5, save_time: 800 }),
  };
  const plan = planFor(items, history, { aggregate: true });
  assert.equal(plan.source, 'B');
  assert.equal(plan.index, 3);
  assert.equal(plan.time, 330);
  assert.equal(pick(plan).url, 'A4');
});

test('缺集、乱序、非同年、错季、解说不能回退第一集', () => {
  const mismatch = series('C');
  mismatch.mediaLabels[7].label = '第09集';
  const plan = planFor([series('B', 7), mismatch, series('D', 8, { year: '2024' }),
    series('E', 9, { title: '长路第一季' }), series('F', 9, { type_name: '电影解说' })],
    { [key('A')]: record() });
  assert.equal(plan.index, 7);
  assert.deepEqual(plan.items, []);
  assert.equal(pick(plan), undefined);
});

test('临近完播时从下一集开头继续，末集重播；短视频正常观看和非法时间分开处理', () => {
  const next = planFor([series('A')], { [key('A')]: record({ play_time: 2996 }) });
  assert.equal(pick(next).url, 'A9');
  assert.equal(next.time, 0);
  const last = planFor([series('A')], { [key('A')]: record({ index: 9, play_time: 3000 }) });
  assert.equal(pick(last).url, 'A9');
  assert.equal(last.time, 0);
  assert.equal(planFor([series('A')], { [key('A')]: record({ play_time: 15, total_time: 21 }) }).time, 15);
  for (const play_time of [NaN, Infinity, -20, 5000]) {
    assert.equal(planFor([series('A')], { [key('A')]: record({ play_time }) }).time, 0);
  }
});

const movie = series('A', 2, { type_name: '剧情片', title: '远行', isMovieVersionList: true,
  mediaLabels: [{ label: 'HD中字', audio: '英语', subtitles: '中文' }, { label: 'HD国语', audio: '国语' }] });
const movieTarget = { title: movie.title, kind: 'movie' };
test('选源偏好区分国语和中文字幕，中英双字可匹配，明确的历史配音不被覆盖', () => {
  const versions = { ...movie, episodes: ['a', 'b', 'c', 'd'], mediaLabels: [
    { audio: '日语' }, { audio: '国语' }, { audio: '日语', subtitles: '中文' },
    { audio: '英语', subtitles: '中英' },
  ] };
  const start = planFor([versions], {}, movieTarget);
  assert.equal(pick(start).url, 'a');
  assert.equal(pick(resume.withLanguage(start, 'zh')).url, 'c');
  assert.equal(pick(resume.withLanguage(start, 'en-zh')).url, 'd');
  assert.equal(pick(resume.withLanguage(start, 'mandarin')).url, 'b');
  assert.equal(pick(resume.withLanguage({ ...start, audio: '国语' }, 'en-zh')).url, 'b');
  assert.equal(pick(resume.withLanguage(start, 'unknown')).url, 'a');
});
const watched = record({ title: movie.title, total_episodes: 1, index: 1, movie_version: 'HD国语' });
test('国语配音跨来源、清晰度和地址顺序变化时仍按同一部电影续播', () => {
  const other = { ...movie, source: 'B', episodes: ['b1', 'b2'],
    mediaLabels: [{ audio: '英语' }, { label: '国语高清', audio: '国语' }] };
  const plan = planFor([other], { [key('A')]: watched }, movieTarget);
  assert.equal(plan.index, 0);
  assert.equal(plan.time, watched.play_time);
  assert.equal(pick(plan).url, 'b2');
  const legacy = planFor([movie], { [key('A')]: { ...watched,
    total_episodes: 2, index: 2, movie_version: undefined } }, movieTarget);
  assert.equal(legacy.index, 0);
  assert.equal(pick(legacy).url, 'A2');
  assert.equal(planFor([movie], { [key('A')]: { ...watched, play_time: 2998 } }, movieTarget).time, 0);
});

test('完成记录不借旧进度，空记录和损坏记录可正常冷启动', () => {
  for (const bad of [null, {}, { ...watched, title: 42 }, { ...watched, index: 0 }]) {
    const plan = planFor([movie], { [key('A')]: bad }, movieTarget);
    assert.equal(plan.time, 0);
    assert.equal(pick(plan).url, 'A1');
  }
});

test('单地址电影的清晰度并非集号，通用标签不能挤掉匹配的音轨', () => {
  const single = (source, label, audio) => ({ ...movie, source, episodes: [source], isMovieVersionList: false,
    mediaLabels: [{ label, audio }] });
  const records = { [key('A')]: { ...watched, movie_version: undefined } };
  const bare = planFor([single('A', '1080', '国语')], records, { ...movieTarget, kind: '' });
  assert.equal(pick(bare)?.url, 'A');
  const rows = [single('C', '正片', '英语'), single('B', '国语', '国语'), single('A', '正片', '国语')];
  assert.equal(pick(planFor(rows, records, movieTarget)).url, 'B');
});

test('无年份的目录条目不能借用其他年份记录；异年明确时仍可从头播放', () => {
  const history = { [key('A')]: record({ year: '2024' }) };
  const plan = planFor([series('A', 9, { year: 'unknown' })], history);
  assert.equal(plan.time, 0);
  assert.equal(plan.index, 0);
});
