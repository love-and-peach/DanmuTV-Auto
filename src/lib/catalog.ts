import type { DoubanItem, DoubanResult } from './types';

export type Category = {
  kind: 'tv' | 'movie';
  category: string;
  type: string;
  pageLimit?: number;
  pageStart?: number;
};

type Result = DoubanResult & { total?: number; stale?: boolean };
export type CategoryPreview = (data: Result) => void;
type Entry = { at: number; data: Result };
type Route = (signal: AbortSignal) => Promise<Result>;

export function doubanSubjectId(value?: string | number | null): string {
  const id = String(value ?? '').trim();
  return /^[1-9]\d*$/.test(id) ? id : '';
}

export function parseCategory(payload: unknown): Result {
  const body = payload as {items?: Record<string, any>[]; total?: number};
  if (!Array.isArray(body?.items)) throw new Error('分类响应格式异常');
  const list: DoubanItem[] = body.items.map(item => {
    if (!item?.id || typeof item.title !== 'string' || !item.title.trim()) {
      throw new Error('分类条目无效');
    }
    const rating = Number(item.rating?.value);
    const poster = item.pic?.normal || item.pic?.large;
    return {
      id: String(item.id), title: item.title,
      poster: typeof poster === 'string' ? poster : '',
      rate: Number.isFinite(rating) && rating > 0 ? rating.toFixed(1) : '',
      year: String(item.card_subtitle || '').match(/\d{4}/)?.[0] || '',
    };
  });
  return {code: 200, message: '获取成功', list,
    total: Number.isSafeInteger(body.total) && Number(body.total) > 0 ? body.total : undefined};
}

// Start another route only if the previous one is slow or failed. Timeout also
// covers reading the body. A failed mirror must not override a successful one.
export function firstCategory(routes: Route[], delay = 850, deadline = 6200): Promise<Result> {
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    let next = 0;
    let active = 0;
    let scheduled: ReturnType<typeof setTimeout>;
    const timeout = setTimeout(() => finish(), deadline);
    function finish(result?: Result) {
      if (controller.signal.aborted) return;
      clearTimeout(scheduled);
      clearTimeout(timeout);
      controller.abort();
      if (result) resolve(result);
      else reject(new Error('榜单暂时无法连接'));
    }
    async function launch() {
      clearTimeout(scheduled);
      if (controller.signal.aborted) return;
      const route = routes[next++];
      if (!route) return finish();
      active++;
      if (next < routes.length) scheduled = setTimeout(launch, delay);
      try {
        const result = await route(controller.signal);
        if (result.code !== 200 || !Array.isArray(result.list)) throw new Error();
        finish(result);
      } catch {
        active--;
        if (controller.signal.aborted) return;
        if (next < routes.length) void launch();
        else if (active === 0) finish();
      }
    }
    void launch();
  });
}

const freshFor = 15 * 60 * 1000;
const maxAge = 24 * 60 * 60 * 1000;
const storageKey = 'danmutv:public-charts:v1';
const pending = new Map<string, Promise<Result>>();
const pages = new Map<string, Entry>();
let restored = false;

function restore() {
  if (restored) return;
  restored = true;
  try {
    const entries = JSON.parse(localStorage.getItem(storageKey) || '[]');
    for (const [key, entry] of entries.slice(-10)) {
      if (typeof key === 'string' && entry?.data?.code === 200 &&
          Array.isArray(entry.data.list) && entry.at <= Date.now() && Date.now() - entry.at < maxAge) {
        pages.set(key, entry);
      }
    }
  } catch { /* Storage may be unavailable. Memory cache still works. */ }
}

export function cachedCategory(
  key: string, load: () => Promise<Result>, onPreview?: CategoryPreview
): Promise<Result> {
  restore();
  const entry = pages.get(key);
  if (entry && Date.now() - entry.at < freshFor) return Promise.resolve(entry.data);
  // Every visible consumer gets the preview, even if prefetch started the request.
  // Only the resolved result commits a page or advances the pagination cursor.
  if (entry && Date.now() - entry.at < maxAge) onPreview?.(entry.data);
  const running = pending.get(key);
  if (running) return running;
  const request = Promise.resolve().then(load).then(data => {
    if (data.list.length) {
      pages.delete(key);
      pages.set(key, {data, at: Date.now()});
      if (pages.size > 24) pages.delete(Array.from(pages.keys())[0]);
      try {
        localStorage.setItem(storageKey, JSON.stringify(Array.from(pages).slice(-10)));
      } catch { /* Never clear user settings or viewing history to make space. */ }
    }
    return data;
  }).catch(error => {
    if (entry && Date.now() - entry.at < maxAge) return {...entry.data, stale:true};
    throw error;
  }).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

export function mergePage(previous: DoubanItem[], page: Result, start: number, limit: number) {
  const ids = new Set(previous.map(item => item.id));
  const added = page.list.filter(item => {
    if (ids.has(item.id)) return false;
    ids.add(item.id);
    return true;
  });
  const next = start + page.list.length;
  const more = added.length > 0 && (page.total != null ? next < page.total : page.list.length === limit);
  return {list: previous.concat(added), next, more};
}
