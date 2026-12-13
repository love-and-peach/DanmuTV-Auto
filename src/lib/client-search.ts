import type { VideoSource } from './default-video-sources';
import type { SearchResult } from './types';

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
export function parseEpisodes(playUrl: unknown): string[] {
  if (typeof playUrl !== 'string') return [];
  let fallback: string[] = [];
  for (const group of playUrl.split('$$$')) {
    const links = group.split('#').map(entry => {
      const value = entry.trim();
      return /^https?:\/\//i.test(value) ? value : value.slice(value.indexOf('$') + 1).trim();
    }).filter(url => /^https?:\/\/[^\s]+$/i.test(url));
    if (links.some(url => /\.(m3u8|mp4)(?:[?#]|$)/i.test(url))) return links;
    if (!fallback.length) fallback = links;
  }
  return fallback;
}

function field(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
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
  const episodes = parseEpisodes(row.vod_play_url);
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
