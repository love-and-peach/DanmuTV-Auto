export type Query = { title: string; year: string; episode: number; duration: number };
type Row = {
  titleTxt: string; cat_id: string; year: string;
  coverInfo?: { duration?: string };
  playlinks?: Record<string, string>;
  seriesPlaylinks?: Array<{ url: string }>;
};

export function cleanTitle(value: string) {
  return value.normalize('NFKC').trim()
    .replace(/(?:[(【\[]\s*(?:\d{4}|原声版?|国语版?|英语版?|普通话版?|中英双字|中文字幕|高清|4K)\s*[)】\]]\s*)+$/i, '')
    .trim();
}

function key(name: string) {
  return cleanTitle(name).toLowerCase()
    .replace(/第([一二三四五六七八九十])季/g, (_, n) => '第' + ('一二三四五六七八九十'.indexOf(n)+1) + '季')
    .replace(/[\s·:：。!！,，-]/g, '');
}

// Only use identifiers from the catalogue. Never follow a URL supplied by a row.
export function match(rows: Row[], q: Query) {
  const titleKey = key(q.title);
  if (!titleKey || !Array.isArray(rows)) return null;
  const candidates = rows.filter(r => r && typeof r.titleTxt === 'string' &&
    key(r.titleTxt) === titleKey && String(r.cat_id) === (q.episode ? '2' : '1'));
  const dated = candidates.filter(r => q.year && String(r.year) === q.year);
  const pool = (dated.length ? dated : candidates).filter(r => {
    const stamp = String(r.coverInfo?.duration || '');
    const seconds = /^\d{1,2}:[0-5]\d:[0-5]\d$/.test(stamp)
      ? stamp.split(':').reduce((a,b) => a*60 + Number(b), 0) : 0;
    const comparable = !q.episode && seconds > 0 && q.duration > 0;
    if (comparable && Math.abs(seconds - q.duration) > 150) return false;
    // Reissues can have a different year. Require corroborating runtime.
    return !q.year || !r.year || dated.length > 0 || comparable;
  });
  const exact = pool.filter(r => r.titleTxt.normalize('NFKC').trim() === cleanTitle(q.title));
  const matches = exact.length ? exact : pool;
  if (matches.length !== 1) return null;
  const row = matches[0];
  const links = q.episode ? [row.seriesPlaylinks?.[q.episode-1]?.url] : Object.values(row.playlinks || {});
  const biliIds = new Set<string>();
  const qqIds = new Set<string>();
  for (const link of links) {
    if (typeof link !== 'string') continue;
    const ep = link.match(/^https?:\/\/(?:www\.)?bilibili\.com\/bangumi\/play\/ep(\d{1,16})(?:[/?#]|$)/i)?.[1];
    const vid = link.match(/^https?:\/\/v\.qq\.com\/x\/(?:cover\/\w+|page)\/(\w{11})\.html(?:[?#]|$)/i)?.[1];
    if (ep) biliIds.add(ep);
    if (vid) qqIds.add(vid);
  }
  const bili = biliIds.size === 1 ? Array.from(biliIds)[0] : '';
  const qq = qqIds.size === 1 ? Array.from(qqIds)[0] : '';
  return bili || qq ? { bili, qq, title: row.titleTxt, year: row.year } : null;
}

export async function lookup(q: Query, signal: AbortSignal) {
  const url = new URL('https://api.so.360kan.com/index');
  url.searchParams.set('kw', cleanTitle(q.title));
  url.searchParams.set('from', 'so');
  const response = await fetch(url, { signal, redirect: 'error', cache: 'no-store' });
  if (!response.ok) throw new Error('目录暂不可用');
  const json = await response.json();
  if (json.code !== 0) throw new Error('目录查询失败');
  return match(json.data?.longData?.rows || [], q);
}
