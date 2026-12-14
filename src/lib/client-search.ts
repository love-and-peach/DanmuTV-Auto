import type { VideoSource } from './default-video-sources';
import type { MediaLabel, SearchResult } from './types';

interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface SearchOptions extends RequestOptions {
  onResults?: (results: SearchResult[]) => void;
  onUnavailable?: () => void;
}

const requestTimeout = 4500;

function savedArray<T>(key: string): T[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function enabledSources() {
  return savedArray<VideoSource>('danmutv_video_sources').filter(
    source => source?.key && !source.disabled && typeof source.api === 'string'
  );
}

// 同一个超时范围涵盖连接、响应正文和 JSON 解析。即使底层请求不响应 abort，也能结束等待。
async function fetchList(
  endpoint: string,
  params: Record<string, string>,
  { signal, timeoutMs = requestTimeout }: RequestOptions
): Promise<unknown[] | null> {
  if (signal?.aborted) return null;
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = new URL(endpoint);
    url.searchParams.set('ac', 'videolist');
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    const pending = fetch(url.toString(), {
      signal: combined,
      headers: { Accept: 'application/json' },
      credentials: 'omit',
    }).then(async response => {
      if (!response.ok || combined.aborted) return null;
      const data = await response.json();
      return Array.isArray(data?.list) ? data.list : null;
    });
    const cancelled = new Promise<null>(resolve => {
      combined.addEventListener('abort', () => resolve(null), { once: true });
    });
    return await Promise.race([pending, cancelled]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// 测速也要等片源列表读完。只测 HTTP 响应头会优先选到快速返回的错误页。
export async function probeSource(source: VideoSource, options: RequestOptions = {}) {
  const start = performance.now();
  const list = await fetchList(source.api, { pg: '1', t: '1' }, { timeoutMs: 8000, ...options });
  return {
    key: source.key,
    name: source.name,
    isAvailable: list !== null,
    responseTime: list !== null ? Math.round(performance.now() - start) : -1,
  };
}

// 每组可能是一套独立的分集地址。优先直接媒体地址，避免将多个版本拼成一部剧。
function parsePlaylist(playUrl: unknown) {
  if (typeof playUrl !== 'string') return [];
  let fallback: { url: string; label: string }[] = [];
  for (const group of playUrl.split('$$$')) {
    const links = group.split('#').map(entry => {
      const value = entry.trim();
      const split = /^https?:\/\//i.test(value) ? -1 : value.indexOf('$');
      return {
        label: split < 0 ? '' : value.slice(0, split).replace(/<[^>]+>/g, '').trim().slice(0, 60),
        url: value.slice(split + 1).trim(),
      };
    }).filter(({ url }) => /^https?:\/\/[^\s]+$/i.test(url));
    if (links.some(({ url }) => /\.(m3u8|mp4)(?:[?#]|$)/i.test(url))) return links;
    if (!fallback.length) fallback = links;
  }
  return fallback;
}

// A missing episode must not move the next episode into its history slot.
// Only expand unambiguous series labels. Dates, resolutions and specials keep provider order.
function alignEpisodes(entries: ReturnType<typeof parsePlaylist>, category: string) {
  if (!entries.length || /电影|片$|综艺/.test(category)) return entries;
  const numbered = /剧$|剧集|连续剧|动漫|番剧/.test(category);
  const numbers = entries.map(({ label }) => {
    const value = label.normalize('NFKC').trim();
    const match = value.match(/^(?:第\s*(\d{1,4})\s*[集话]|EP\s*(\d{1,4})\b)/i);
    if (match) return Number(match[1] || match[2]);
    return numbered && /^\d{1,3}$/.test(value) ? Number(value) : 0;
  });
  if (numbers.some(n => !n || n > 3000) || new Set(numbers).size !== numbers.length) return entries;
  const last = numbers.reduce((max, n) => Math.max(max, n), 0);
  const aligned = Array.from({ length: last }, (_, i) => ({ label: '第' + (i + 1) + '集', url: '' }));
  entries.forEach((entry, i) => { aligned[numbers[i] - 1] = entry; });
  return aligned;
}

export function parseEpisodes(playUrl: unknown): string[] {
  return parsePlaylist(playUrl).map(item => item.url);
}

function field(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function aliases(row: Record<string, unknown>, title: string) {
  const names = [row.vod_sub, row.vod_en, row.vod_alias, row.vod_aka]
    .map(field).filter(value => !/https?:\/\/|[<>]/i.test(value))
    .flatMap(value => value.split(/[|/,，、；;]/))
    .map(value => value.replace(/^(?:又名|别名)[：:]\s*/, '').trim())
    .filter(name => name && name !== title && name.length <= 90 && !/[<>。\r\n]/.test(name));
  return Array.from(new Set(names)).slice(0, 12);
}

// Remove explicit subtitle markers before interpreting audio. In particular,
// “英语字幕” is not an English track and “中字” says nothing about the dub.
const trackNames = /汉语普通话|普通话|国语|广东话|粤语|英语|英文|日语|韩语|法语|德语|泰语|西班牙语|俄语|意大利语|葡萄牙语|印地语|阿拉伯语|闽南语|中文|汉语/g;
const captionNames = new RegExp(
  '无字幕|无字|中英(?:双语字幕|双字幕|文字幕|字幕|双字)|中文字幕|简体中文?|繁体中文?|简中|繁中|中字|英字|' +
  '(?:' + trackNames.source + ')字幕', 'g'
);

function languageTags(value: string): MediaLabel {
  const tags: MediaLabel = {};
  const rest = value.replace(captionNames,
    token => {
      if (token.startsWith('无')) tags.subtitles = '无';
      else if (token.startsWith('中英')) tags.subtitles = '中英';
      else if (/^[简繁中]/.test(token)) tags.subtitles = '中文';
      else tags.subtitles = token.startsWith('英') ? '英语' : token.slice(0, -2);
      return '';
    }).replace(/国英双语/g, '国语/英语').replace(/国粤双语/g, '国语/粤语');
  const languages = rest.match(trackNames);
  if (languages) {
    const normalized = languages.map(lang => {
      if (/普通话/.test(lang)) return '国语';
      if (lang === '英文') return '英语';
      if (lang === '广东话') return '粤语';
      return lang;
    });
    tags.audio = Array.from(new Set(normalized)).join('/');
  } else if (/原声|原音/.test(rest)) tags.audio = '原声';
  return tags;
}

function declaredAudio(value: unknown) {
  const names = field(value).split(/[|/,，、；;]/).map(name => {
    const token = name.trim();
    if (/^english$/i.test(token)) return '英语';
    if (/^mandarin$/i.test(token)) return '国语';
    if (/^cantonese$/i.test(token)) return '粤语';
    const audio = languageTags(token).audio;
    if (audio) return audio;
    if (/^[\u4e00-\u9fa5]{2,7}语$/.test(token) && !/未知|其他|多语|双语/.test(token)) return token;
  }).filter(Boolean);
  return Array.from(new Set(names)).join('/');
}

function mediaMetadata(row: Record<string, unknown>, entries: ReturnType<typeof parsePlaylist>) {
  const title = field(row.vod_name);
  const category = field(row.type_name) || field(row.vod_class);
  const suffix = title.match(/[（(【\[]([^）)】\]]{1,20})[）)】\]]$|((?:国语|普通话|英语|粤语|原声|原音)版|(?:国语|粤语|普通话))$/);
  const byTitle = languageTags(suffix?.[1] || suffix?.[2] || '');
  const remarks = field(row.vod_remarks);
  const byRemark = entries.length === 1 && !/[|/、,，]/.test(remarks) ? languageTags(remarks) : {};
  const commonAudio = declaredAudio(row.vod_lang);
  const labels = entries.map(({ label }) => languageTags(label));
  const isMovieVersionList = entries.length > 1 && /电影|片$/.test(category) &&
    !/电视剧|连续剧|剧集|综艺|动漫/.test(category) &&
    !entries.some(({ label }) => /第.+[集期话]|\bEP\s*\d|^\d+$/.test(label.toUpperCase())) &&
    labels.every(tags => tags.audio || tags.subtitles) &&
    new Set(labels.map(tags => tags.audio + '|' + tags.subtitles)).size > 1;
  const audioInOtherVersion = isMovieVersionList && labels.some(tags =>
    tags.audio && commonAudio.split('/').includes(tags.audio));
  const mediaLabels = entries.map(({ label }, index) => {
    const tags = labels[index];
    const audio = tags.audio || (!isMovieVersionList && byTitle.audio) ||
      byRemark.audio || (!audioInOtherVersion && commonAudio);
    const subtitles = tags.subtitles || (!isMovieVersionList && byTitle.subtitles) || byRemark.subtitles;
    const result: MediaLabel = {};
    if (label) result.label = label;
    if (audio) result.audio = audio;
    if (subtitles) result.subtitles = subtitles;
    return result;
  });
  return { mediaLabels, isMovieVersionList, alternateTitles: aliases(row, title) };
}

function durationSeconds(value: unknown) {
  const raw = typeof value === 'number' ? String(value) : field(value);
  const minutes = raw.match(/^(\d{1,3})(?:\s*分钟)?$/);
  const seconds = minutes ? Number(minutes[1]) * 60
    : /^\d{1,2}:[0-5]\d:[0-5]\d$/.test(raw)
      ? raw.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) : 0;
  return seconds > 0 && seconds <= 8 * 3600 ? seconds : undefined;
}

export function toSearchResult(
  item: unknown,
  source: Pick<VideoSource, 'key' | 'name'>
): SearchResult | null {
  if (!item || typeof item !== 'object') return null;
  const row = item as Record<string, unknown>;
  const id = typeof row.vod_id === 'number' ? String(row.vod_id) : field(row.vod_id);
  const title = field(row.vod_name);
  const entries = alignEpisodes(parsePlaylist(row.vod_play_url), field(row.type_name) || field(row.vod_class));
  const episodes = entries.map(item => item.url);
  if (!id || !title || !episodes.length) return null;
  const doubanId = typeof row.vod_douban_id === 'number' ? row.vod_douban_id : Number(field(row.vod_douban_id));
  const year = typeof row.vod_year === 'number' && row.vod_year ? String(row.vod_year) : field(row.vod_year);
  const desc = field(row.vod_content)
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
  return {
    id, title, episodes,
    ...mediaMetadata(row, entries),
    poster: field(row.vod_pic),
    source: source.key,
    source_name: source.name,
    year: year || 'unknown',
    durationSeconds: durationSeconds(row.vod_duration),
    type_name: field(row.type_name) || field(row.vod_class),
    desc,
    douban_id: Number.isSafeInteger(doubanId) && doubanId > 0 ? doubanId : undefined,
  };
}

export async function searchFromAllSources(
  query: string,
  options: SearchOptions = {}
): Promise<SearchResult[]> {
  if (!query.trim() || typeof window === 'undefined' || options.signal?.aborted) return [];
  const blocked = new Set(savedArray<string>('danmutv_blocked_sources'));
  const sources = enabledSources().filter(source => !blocked.has(source.key));
  const batches: SearchResult[][] = [];
  let available = false;
  await Promise.all(sources.map(async (source, index) => {
    const list = await fetchList(source.api, { wd: query.trim() }, options);
    if (!list || options.signal?.aborted) return;
    available = true;
    const matches: SearchResult[] = [];
    const ids = new Set<string>();
    for (const item of list) {
      const result = toSearchResult(item, source);
      if (!result || ids.has(result.id)) continue;
      ids.add(result.id);
      matches.push(result);
    }
    if (!matches.length) return;
    // 按原片源顺序合并，各批次以独立快照交给界面，避免排序影响后续结果。
    batches[index] = matches;
    options.onResults?.(batches.flat());
  }));
  if (options.signal?.aborted) return [];
  if (!available) options.onUnavailable?.();
  return batches.flat();
}

// 历史和收藏指定了片源。测速的临时排名只用于批量搜索，用户手动禁用仍然生效。
export async function getVideoDetail(
  sourceKey: string,
  videoId: string | number,
  { signal, timeoutMs = requestTimeout }: RequestOptions = {}
): Promise<any> {
  if (typeof window === 'undefined' || signal?.aborted) return null;
  const source = enabledSources().find(item => item.key === sourceKey);
  if (!source) return null;

  const detail = field(source.detail);
  const endpoints = [source.api];
  if (detail && detail !== source.api) {
    // 内置配置的详情地址通常是站点首页，优先用提供 JSON 的 API。
    if (/^https?:\/\/[^/?#]+\/?$/i.test(detail)) endpoints.push(detail);
    else endpoints.unshift(detail);
  }
  const deadline = Date.now() + timeoutMs;
  for (let index = 0; index < endpoints.length; index++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0 || signal?.aborted) break;
    const list = await fetchList(endpoints[index], { ids: String(videoId) }, {
      signal,
      timeoutMs: remaining / (endpoints.length - index),
    });
    if (signal?.aborted) return null;
    const row = list?.find(item => toSearchResult(item, source)?.id === String(videoId));
    if (row) return { ...row, source_name: source.name };
  }
  return null;
}
