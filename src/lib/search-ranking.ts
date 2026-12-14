import type { SearchResult } from './types';

function yearOf(year: string) {
  return String(year || '').match(/(?:18|19|20)\d{2}/)?.[0] || '';
}

function subject(id?: string | number) {
  const value = String(id ?? '').trim();
  return /^[1-9]\d*$/.test(value) ? value : '';
}

function ordinal(raw: string) {
  if (/^\d+$/.test(raw)) return String(Number(raw));
  const digit = (c: string) => '零一二三四五六七八九'.indexOf(c);
  if (raw.length === 1 && raw !== '十') return String(digit(raw));
  const tens = raw.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/);
  return tens ? String((tens[1] ? digit(tens[1]) : 1) * 10 + (tens[2] ? digit(tens[2]) : 0)) : raw;
}

// 有些目录只认片名中的阿拉伯数字。用系列名获取候选，仍按用户输入的部数过滤。
export function providerQuery(query: string) {
  const term = query.trim().normalize('NFKC');
  const sequel = term.match(/^(.+?[^\d\s一二三四五六七八九十第])\s*(?:第([2-9二三四五六七八九])部|[二三四五六七八九])$/);
  return sequel && /[\u3400-\u9fff]/.test(sequel[1]) ? sequel[1] : term;
}

// 只去掉语言、清晰度和重复标注的上映年份。季号、续集编号和剪辑版本是作品身份的一部分。
function keyOf(value: string, year: string) {
  let title = value.normalize('NFKC').toLowerCase().trim()
    .replace(/第\s*([0-9一二三四五六七八九十]+)\s*([部季])/g,
      (_, n, unit) => unit === '季' ? '第' + ordinal(n) + '季' : ordinal(n))
    .replace(/\bs(\d{1,2})\b/g, (_, n) => '第' + ordinal(n) + '季')
    .replace(/([一二三四五六七八九十]+)(?=$|[\s:·(【\[-])/g, ordinal)
    .replace(/[\s.,:;!?'"，。！？、·《》〈〉【】「」『』()[\]_-]+/g, '');
  const language = /(?:普通话|国语|粤语|原声|原音|英语|日语|中字|双语|中英双字|简体中文|繁体中文|超清|高清|1080p|4k)(?:配音)?(?:版)?$/;
  for (;;) {
    const before = title;
    title = title.replace(language, '') || title;
    if (year && title.length > 4 && title.endsWith(year)) title = title.slice(0, -4);
    if (before === title) return title;
  }
}

export function sameCatalogTitle(a: string, yearA: string, b: string, yearB: string) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  const left = yearOf(yearA);
  const right = yearOf(yearB);
  return (!left || !right || left === right) && keyOf(a, left) === keyOf(b, right);
}

function names(item: SearchResult) {
  const year = yearOf(item.year);
  return [item.title, ...(item.alternateTitles || [])]
    .map(value => keyOf(value, year)).filter(Boolean);
}

function role(title: string, category = '') {
  const text = title + ' ' + category;
  if (/解说|影评|速看/.test(text)) return 'commentary';
  if (/预告|片花/.test(text)) return 'trailer';
  if (/花絮|幕后特辑/.test(text)) return 'extra';
  return 'main';
}

export function mediaKind(item: SearchResult): 'movie' | 'tv' {
  const genre = [item.type_name, item.class].join(' ');
  if (/电影|动画片|喜剧片|剧情片|科幻片|动作片|爱情片|恐怖片|悬疑片|战争片/.test(genre)) return 'movie';
  if (/连续剧|电视剧|剧集|美剧|日剧|韩剧|英剧|港剧|泰剧|台剧|短剧|国产剧|欧美剧|香港剧|台湾剧|综艺/.test(genre) ||
      /第\s*[\d一二三四五六七八九十]+\s*季|\bs\d{1,2}\b/i.test(item.title)) return 'tv';
  return item.isMovieVersionList || item.episodes.length === 1 ? 'movie' : 'tv';
}

function version(title: string) {
  const season = title.match(/第\d+季/)?.[0];
  const part = season || title.match(/\D(\d{1,2})(?!\d)/)?.[1] || '';
  const cut = title.match(/导演剪辑版?|加长版|重制版|未删减版|剧场版|真人版/)?.[0] || '';
  return part + '/' + cut;
}

function relevance(name: string, term: string) {
  if (!term) return Infinity;
  if (name === term) return 0;
  const start = name.indexOf(term);
  if (start < 0) return Infinity;
  const rest = name.slice(start + term.length);
  if (/\d$/.test(term) && /^\d/.test(rest)) return Infinity;
  if (start > 0) return 4;
  if (/^(?:\d{1,2}(?!\d)|第\d+季)/.test(rest)) return 1;
  return 3;
}

export function rankSearchResults(items: SearchResult[], query: string): SearchResult[] {
  const term = keyOf(query, '');
  if (!term) return [];
  const candidates = items.map(item => {
    const release = yearOf(item.year);
    const year = Number(release);
    const titles = names(item);
    const needle = release && term.length > 4 && term.endsWith(release) ? term.slice(0, -4) : term;
    const primary = relevance(titles[0] || '', needle);
    // 有些续作也把系列名列为别名。主标题带有明确编号时，别名不能覆盖它。
    const tier = primary <= 1 ? primary : Math.min(...titles.map(name => relevance(name, needle)));
    const extra = role(item.title, item.type_name) !== 'main';
    return { item, year, tier, extra };
  }).filter(row => Number.isFinite(row.tier));
  // 旧版同名作品仍然保留，但不要把当前系列的编号续集挤到它们后面。
  const latest = candidates.reduce((best, row) =>
    row.tier === 0 && !row.extra ? Math.max(best, row.year) : best, 0);
  const priority = (row: typeof candidates[number]) =>
    (row.extra ? 10 : 0) + (row.tier === 0 && row.year < latest ? 2 : row.tier);
  return candidates.sort((a, b) => priority(a) - priority(b) || b.year - a.year ||
    a.item.title.length - b.item.title.length || a.item.title.localeCompare(b.item.title))
    .map(row => row.item);
}

export function groupSearchResults(sorted: SearchResult[]): Array<[string, SearchResult[]]> {
  // 先索引有编号的记录。未标注编号的记录只能归到唯一候选，不能把两个不同编号连起来。
  const subjects = new Map<string, Set<string>>();
  const rows = sorted.map(item => {
    const titles = names(item);
    const scope = [yearOf(item.year), mediaKind(item), role(item.title, item.type_name), version(titles[0] || '')].join('|');
    const id = subject(item.douban_id);
    const keys = titles.map(title => scope + '|name:' + title);
    if (id) {
      for (const key of keys) {
        if (!subjects.has(key)) subjects.set(key, new Set());
        subjects.get(key)!.add(id);
      }
    }
    return { item, scope, id, keys };
  });
  const groups = new Map<string, SearchResult[]>();
  for (const { item, scope, id, keys } of rows) {
    const known = subjects.get(keys[0]);
    const match = id || (known?.size === 1 ? Array.from(known)[0] : '');
    const key = match ? scope + '|id:' + match : keys[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  return Array.from(groups.entries());
}

export function matchesWork(
  item: SearchResult, title: string, year: string, kind: string, doubanId?: string
): boolean {
  if ((kind === 'movie' || kind === 'tv') && mediaKind(item) !== kind) return false;
  if (role(item.title, item.type_name) !== role(title)) return false;
  const targetYear = yearOf(year);
  if (targetYear && yearOf(item.year) && targetYear !== yearOf(item.year)) return false;
  const target = keyOf(title, targetYear);
  const titles = names(item);
  if (!target || !titles.length || version(titles[0]) !== version(target)) return false;
  const id = subject(item.douban_id);
  const expected = subject(doubanId);
  if (id && expected) return id === expected;
  return titles.some(name => name === target ||
    (/\D\d{1,2}$/.test(target) && name.startsWith(target)) ||
    (/\D\d{1,2}$/.test(name) && target.startsWith(name)));
}
