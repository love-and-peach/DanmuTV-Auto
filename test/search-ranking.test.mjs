import test from 'node:test';
import assert from 'node:assert/strict';
import * as ranking from '../src/lib/search-ranking.ts';
import {
  groupSearchResults, matchesWork, mediaKind, rankSearchResults, sameCatalogTitle,
} from '../src/lib/search-ranking.ts';

test('续播等待同一季的慢来源，兼容空格、季号与年份后缀', () => {
  assert.equal(sameCatalogTitle('长路 第二季', '2024', '长路第2季', '2024年'), true);
  assert.equal(sameCatalogTitle('长路 第二季', '2024', '长路第2季', '2025年'), false);
  assert.equal(sameCatalogTitle('长路 第二季', '2024', '长路第3季', '2024'), false);
});

function film(title, year, extra = {}) {
  return {
    title, year, episodes: ['url'], id: title, source: 'test',
    source_name: 'test', poster: '', ...extra,
  };
}

test('中文续集写法用系列名查片源，再用原始搜索词筛选，普通片名保留原样', () => {
  for (const term of ['星海二', '星海 第二部']) {
    assert.equal(ranking.providerQuery?.(term), '星海');
    const rows = [film('星海', '2016'), film('星海2：归来', '2022')];
    assert.deepEqual(rankSearchResults(rows, term), [rows[1]]);
  }
  for (const term of ['星海2', '星海 第二季', '星际穿越', '十一', '十三', '2012', '十二怒汉']) {
    assert.equal(ranking.providerQuery(term), term);
  }
});

test('同名电影的配音、片名年份和多地址合并，续作排在旧版动画之前，解说与预告分开', () => {
  const first = { douban_id: 3025375, type_name: '科幻片' };
  const original = film('奇异博士', '2016', first);
  const sequel = film('奇异博士2：疯狂多元宇宙', '2022', { douban_id: 30304994 });
  const cartoon = { douban_id: 2173349, type_name: '动画片' };
  const rows = [
    ...Array.from({ length: 20 }, (_, i) => film('爱的烙印' + i, '2026')),
    film('奇异博士', '2016', { ...first, type_name: '电影解说' }),
    film('奇异博士（预告片）', '2016', first),
    film('奇异博士', '2007', cartoon),
    film('奇异博士 动画版', '2007', cartoon),
    sequel,
    film('奇异博士（原声版）', '2016年'),
    film('奇异博士2016', '2016', first),
    film('奇异博士（国语版）', '2016', { episodes: ['HD国语', 'HD中字'], isMovieVersionList: true }),
    film('奇异博士(普通话版)', '2016'),
    original,
  ];
  const ranked = rankSearchResults(Object.freeze(rows), '奇异博士');
  const groups = groupSearchResults(ranked).map(([, items]) => items);
  assert.deepEqual(groups.map(g => g.length), [5, 1, 2, 1, 1]);
  assert.ok(groups[0].includes(original));
  assert.equal(groups[1][0], sequel);
  assert.ok(groups[2].every(i => i.year === '2007'));
  assert.ok(groups[0].every(i => matchesWork(i, original.title, '2016', 'movie', '3025375')));
  assert.ok(groups.slice(1).flat().every(i => !matchesWork(i, original.title, '2016', 'movie', '3025375')));
});

test('中文数字、全角和阿拉伯数字续作互认，不把第 2 部与第 20 部或原作混淆', () => {
  const second = film('星海二：归来', '2023');
  const numeric = film('星海２：归来', '2023');
  const noisy = [film('星海', '2023'), film('星海20', '2023'), film('星海3', '2023')];
  for (const term of ['星海2', '星海二']) {
    const ranked = rankSearchResults([second, numeric, ...noisy], term);
    assert.equal(ranked.length, 2);
    assert.equal(groupSearchResults(ranked).length, 1);
    assert.ok(ranked.every(row => matchesWork(row, term, '2023', 'movie')));
  }
  assert.equal(matchesWork(second, '星海', '2023', 'movie'), false);
  assert.equal(matchesWork({ ...second, douban_id: 12 }, '星海3', '2023', 'movie', '12'), false);
});

test('同年冲突编号、导演剪辑版和无编号的歧义记录不会互相串片', () => {
  const a = film('回声', '2021', { douban_id: 11 });
  const b = film('回声', '2021', { douban_id: 12 });
  const missing = film('回声（粤语版）', '2021');
  const cut = film('回声（导演剪辑版）', '2021', { douban_id: 11 });
  for (const input of [[missing, b, a, cut], [a, b, cut, missing]]) {
    const groups = groupSearchResults(input);
    assert.equal(new Set(groups.map(([key]) => key)).size, 4);
  }
  assert.equal(matchesWork(b, a.title, a.year, 'movie', '11'), false);
  assert.equal(matchesWork(cut, a.title, a.year, 'movie', '11'), false);
  assert.equal(matchesWork(a, a.title, '2022', 'movie'), false);
  assert.equal(matchesWork(a, a.title, a.year, 'tv'), false);
});

test('剧集首播只有一集仍是剧集，季号保持独立；电影多个配音地址仍是电影', () => {
  const premiere = film('远方 第二季', '2023', { type_name: '欧美剧' });
  const season = film('远方 第2季', '2023', { episodes: ['1', '2', '3'] });
  const other = film('远方 第一季', '2023', { type_name: '电视剧' });
  const movie = film('远方', '2023', { type_name: '喜剧片', episodes: ['国语', '原声'] });
  assert.equal(mediaKind(premiere), 'tv');
  assert.equal(mediaKind(movie), 'movie');
  assert.equal(mediaKind({ ...movie, type_name: '', isMovieVersionList: true }), 'movie');
  assert.equal(groupSearchResults([premiere, season, other, movie]).length, 3);
  assert.equal(matchesWork(premiere, season.title, season.year, 'tv'), true);
  assert.equal(matchesWork(other, season.title, season.year, 'tv'), false);
});

test('明确别名参与搜索和播放匹配，简介、来源和纯数字电影名不误匹配', () => {
  const alias = film('漫长的路', '2024', { alternateTitles: ['The Long Road', '远行'] });
  const wrong = film('无关', '2024', { desc: '远行', source_name: '远行' });
  assert.deepEqual(rankSearchResults([wrong, alias], '远行'), [alias]);
  assert.deepEqual(rankSearchResults([alias], 'THE LONG ROAD'), [alias]);
  assert.equal(matchesWork(alias, '远行', '2024', 'movie'), true);
  assert.equal(matchesWork(alias, '漫长', '2024', 'movie'), false);
  assert.deepEqual(rankSearchResults([film('2012', '2009'), wrong], '2012').map(r => r.title), ['2012']);
  assert.deepEqual(rankSearchResults([alias], ' '), []);
});

test('搜索词带有明确年份时保留对应版本，片名里的未来年份和纯数字不能被截掉', () => {
  const year = film('回声2016（原声版）', '2016');
  const plain = film('回声', '2016');
  const early = film('回声', '2007');
  assert.deepEqual(rankSearchResults([early, year, plain], '回声2016'), [plain, year]);
  const title = film('银翼杀手2049', '2017');
  assert.deepEqual(rankSearchResults([title, film('银翼杀手', '1982')], title.title), [title]);
  assert.equal(matchesWork(film('20120', '2009'), '2012', '2009', 'movie'), false);
});

test('片名末尾的字母 s 与续集数字不能误读为剧集，片名和别名冲突时保留续集顺序', () => {
  const sequel = film('Jaws2', '1978', { alternateTitles: ['Jaws'] });
  const first = film('Jaws', '1975');
  assert.equal(mediaKind(sequel), 'movie');
  assert.deepEqual(rankSearchResults([sequel, first], 'Jaws'), [first, sequel]);
  assert.equal(matchesWork(sequel, first.title, '', 'movie'), false);
  assert.equal(matchesWork(film('远方 S02', '2024'), '远方第二季', '2024', 'tv'), true);
});
