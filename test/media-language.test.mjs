import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEpisodes, toSearchResult } from '../src/lib/client-search.ts';

const original = 'https://video.invalid/original.m3u8?sig=a$b';
const dubbed = 'https://video.invalid/dub.mp4';
const sample = (changes = {}) => toSearchResult({
  vod_id: 12, vod_name: '奇异博士', type_name: '动作片', vod_lang: '英语',
  vod_remarks: 'HD中字|国语',
  vod_play_url: 'HD中字$' + original + '#HD国语$' + dubbed +
    '$$$HD国语$https://other.invalid/1.m3u8#HD中字$https://other.invalid/2.m3u8',
  ...changes,
}, { key: 'demo', name: '示例' });

test('分集链接缺失或倒序时保留原集号和语言标签，电影清晰度不识别为集数', () => {
  const broken = sample({ type_name:'美剧', vod_play_url:
    '第03集国语$' + dubbed + '#第02集$无#第01集中字$' + original });
  assert.deepEqual(broken.episodes, [original, '', dubbed]);
  assert.equal(broken.mediaLabels[2].audio, '国语');
  assert.equal(broken.mediaLabels[0].subtitles, '中文');
  const startsLate = sample({ type_name: '国产剧', vod_play_url: 'EP03$' + original });
  assert.deepEqual(startsLate.episodes, ['', '', original]);
  assert.deepEqual(sample({ vod_play_url: '1080$' + original }).episodes, [original]);
});

test('同组电影版本按播放地址保留各自音轨和字幕，忽略后续线路的相反顺序', () => {
  const item = sample();
  assert.deepEqual(item.episodes, [original, dubbed]);
  assert.equal(item.isMovieVersionList, true);
  assert.deepEqual(item.mediaLabels, [
    { label: 'HD中字', audio: '英语', subtitles: '中文' },
    { label: 'HD国语', audio: '国语' },
  ]);
});

test('过滤无效地址、跳过网页组后，顺序和签名仍一致，国语不污染中字幕版', () => {
  const vod_play_url = '粤语$https://site.invalid/page$$$坏地址$bad#HD国语$' + dubbed + '#HD中字$' + original;
  const item = sample({ vod_play_url, vod_lang: '国语' });
  assert.deepEqual(parseEpisodes(vod_play_url), [dubbed, original]);
  assert.deepEqual(item.mediaLabels, [
    { label: 'HD国语', audio: '国语' },
    { label: 'HD中字', subtitles: '中文' },
  ]);
});

test('明确的版本标签优先于片名和通用语言，不按片名正文、产地、简介猜测', () => {
  for (const name of ['奇异博士（国语版）', '奇异博士(普通话版)', '奇异博士国语']) {
    const item = sample({ vod_name: name, vod_remarks: '', vod_play_url: '正片$' + original });
    assert.match(item.mediaLabels[0].audio, /国语|普通话/);
    assert.equal(item.mediaLabels[0].subtitles, undefined);
    assert.equal(sample({ vod_name: name, vod_play_url: '粤语$' + dubbed }).mediaLabels[0].audio, '粤语');
  }
  const item = sample({ vod_name: '学英语', vod_lang: '', vod_area: '美国', vod_content: '国语中字',
    vod_remarks: '', vod_play_url: original });
  assert.deepEqual(item.mediaLabels, [{}]);
});

test('聚合卡片优先显示国语和英语，不能让原声和其他语种把国语挤掉', async () => {
  const { summarizeMedia } = await import('../src/lib/media-language.ts');
  const row = lang => sample({ vod_lang: lang, vod_play_url: '正片$' + original });
  const summary = summarizeMedia(['英语', '日语', '国语'].map(row));
  assert.match(summary, /国语/);
  assert.match(summary, /英语/);
});

test('原声不推断为英语，中英双字和英语字幕不被当作音轨', () => {
  const label = word => sample({ vod_lang: '', vod_remarks: '', vod_play_url: word + '$' + original }).mediaLabels[0];
  assert.equal(label('原声版').audio, '原声');
  assert.equal(label('HD中字').audio, undefined);
  assert.equal(label('英语字幕').audio, undefined);
  assert.equal(label('英语字幕').subtitles, '英语');
  assert.equal(label('中英双字').subtitles, '中英');
  assert.equal(label('日语中字').audio, '日语');
  assert.equal(label('无字幕').subtitles, '无');
});

test('多集剧和带明确集号的条目不能当作多个电影版本', () => {
  const list = '第01集国语$' + dubbed + '#第02集中字$' + original;
  assert.ok(!sample({ type_name: '欧美剧' }).isMovieVersionList);
  assert.ok(!sample({ vod_play_url: list }).isMovieVersionList);
  assert.ok(!sample({ vod_play_url: '第01集$' + dubbed + '#第02集$' + original }).isMovieVersionList);
});

test('少见语种取自语言字段，双语配音和双语字幕分开，含糊的字段不推断', () => {
  const tag = (vod_lang, label = '正片') => sample({
    vod_lang, vod_play_url: label + '$' + original, vod_remarks: '',
  }).mediaLabels[0];
  assert.equal(tag('瑞典语 / 芬兰语').audio, '瑞典语/芬兰语');
  assert.equal(tag('English').audio, '英语');
  assert.equal(tag('未标注').audio, undefined);
  assert.equal(tag('其他').audio, undefined);
  assert.equal(tag('', '国英双语').audio, '国语/英语');
  assert.equal(tag('', '国粤双语').audio, '国语/粤语');
  assert.equal(tag('', '中英文字幕').subtitles, '中英');
  assert.equal(tag('', '中英双字幕').audio, undefined);
  assert.equal(tag('', '西班牙语字幕').audio, undefined);
  assert.equal(tag('', '西班牙语字幕').subtitles, '西班牙语');
});

test('别名只取片源的名称字段，不从简介提取，也不把 vod_sub 解释为字幕', () => {
  const item = sample({ vod_play_url: original, vod_lang: '', vod_remarks: '',
    vod_sub: '奇异博士 / 斯特兰奇博士, Doctor Strange', vod_en: 'Doctor Strange',
    vod_alias: '奇異博士', vod_content: '这是影片介绍，中文字幕', vod_area: '美国' });
  assert.deepEqual(item.alternateTitles, ['斯特兰奇博士', 'Doctor Strange', '奇異博士']);
  assert.deepEqual(item.mediaLabels, [{}]);
});

test('卡片标明不同语言来自多个版本，播放页只显示当前地址，缺失明确提示', async () => {
  const { summarizeMedia, formatMedia, episodeLabel } = await import('../src/lib/media-language.ts');
  const item = sample();
  assert.equal(formatMedia(item, 0), '音轨 英语 · 字幕 中文');
  assert.equal(formatMedia(item, 1), '音轨 国语 · 字幕 未标注');
  assert.equal(episodeLabel(item, 1), 'HD国语');
  assert.equal(episodeLabel(item, 10), '');
  const blank = sample({ vod_play_url: original, vod_lang: '', vod_remarks: '' });
  assert.equal(episodeLabel(blank, 0), '');
  assert.equal(summarizeMedia([blank]), '音轨 未标注 · 字幕 未标注');
  const summary = summarizeMedia([item]);
  assert.match(summary, /英语/);
  assert.match(summary, /国语/);
  assert.match(summary, /部分.*中字/);
});

test('详情和列表按源、ID、地址合并，不能按顺序串版或覆盖原有标记', async () => {
  const { mergeMedia } = await import('../src/lib/media-language.ts');
  const fallback = sample({ vod_en: 'Doctor Strange' });
  const primary = { ...fallback, episodes: [dubbed, original], mediaLabels: [{ audio: '粤语' }, {}],
    alternateTitles: undefined, isMovieVersionList: undefined };
  const merged = mergeMedia(primary, fallback);
  assert.equal(merged.mediaLabels[0].audio, '粤语');
  assert.equal(merged.mediaLabels[0].subtitles, undefined);
  assert.deepEqual(merged.mediaLabels[1], { label: 'HD中字', audio: '英语', subtitles: '中文' });
  assert.equal(merged.isMovieVersionList, true);
  assert.deepEqual(merged.alternateTitles, ['Doctor Strange']);
  assert.deepEqual(primary.mediaLabels, [{ audio: '粤语' }, {}]);
  for (const change of [{ source: 'other' }, { id: '88' }, { episodes: ['https://other.invalid/a.mp4'] }]) {
    assert.deepEqual(mergeMedia(primary, { ...fallback, ...change }), primary);
  }
});

test('同一地址存在重复或冲突标注时不拼出另一版本的语言组合', async () => {
  const { mergeMedia } = await import('../src/lib/media-language.ts');
  const fallback = sample();
  const primary = { ...fallback, mediaLabels: [{ label: 'HD国语', audio: '国语' }, {}] };
  const merged = mergeMedia(primary, fallback);
  assert.deepEqual(merged.mediaLabels[0], { label: 'HD国语', audio: '国语' });
  const repeated = { ...primary, episodes: [original, original], mediaLabels: [{}, {}] };
  assert.deepEqual(mergeMedia(repeated, fallback), repeated);
  assert.deepEqual(mergeMedia(primary, repeated), primary);
});

test('电影配音顺序变化时按保存的标签继续播放，旧记录仍可按序号恢复', async () => {
  const media = await import('../src/lib/media-language.ts');
  const switched = sample({ vod_play_url: 'HD国语$' + dubbed + '#HD中字$' + original });
  assert.equal(media.versionIndex?.(switched, 1, 'HD中字'), 2);
  assert.equal(media.versionIndex(switched, 2), 2);
  assert.equal(media.versionIndex(switched, 1, '未知版本'), 1);
  assert.equal(media.versionIndex({ ...switched, isMovieVersionList: false }, 1, 'HD中字'), 1);
});
