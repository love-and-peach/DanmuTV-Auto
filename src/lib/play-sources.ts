import type { SearchResult } from './types';

type Report = (items: SearchResult[]) => void;
type MergeDetail = (detail: SearchResult, listed: SearchResult) => SearchResult;

export function mergePlaySources(results: SearchResult[], direct: SearchResult | null, mergeDetail?: MergeDetail) {
  const listed = results.filter(item => item.episodes?.length);
  if (!direct?.episodes?.length) return listed;
  const same = (item: SearchResult) => item.source === direct.source && item.id === direct.id;
  const row = listed.find(same);
  const merged = row && mergeDetail ? mergeDetail(direct, row) : direct;
  return [merged, ...listed.filter(item => !same(item))];
}

// Publish the first usable snapshot and the final list independently. A missing
// explicit source must be confirmed by both requests before offering alternatives.
export function collectPlaySources({
  signal, search, direct, exact, optimize, onSources, mergeDetail, onComplete,
}: {
  signal: AbortSignal;
  search: (report: Report) => Promise<SearchResult[]>;
  direct: Promise<SearchResult | null>;
  exact?: (item: SearchResult) => boolean;
  optimize: boolean;
  onSources: Report;
  mergeDetail?: MergeDetail;
  onComplete?: () => void;
}) {
  return new Promise<SearchResult[]>(resolve => {
    let results: SearchResult[] = [];
    let detail: SearchResult | null = null;
    let started = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      clearTimeout(timer);
      resolve([]);
    };
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    function publish(final = false) {
      if (signal.aborted || (started && !final)) return;
      const items = mergePlaySources(results, detail, mergeDetail);
      if (!final) {
        if (!items.length || (exact && !items.some(exact))) return;
        if (optimize && items.length < 3) {
          // If the first film has no runtime, give a second version a short
          // chance to arrive. All providers settling still ends the wait early.
          const onlyUnknownFilm = items.length === 1 && !items[0].durationSeconds &&
            items[0].episodes.length === 1 && /电影|片$/.test(items[0].type_name || '');
          timer ??= setTimeout(() => publish(true), onlyUnknownFilm ? 900 : 350);
          return;
        }
      }
      clearTimeout(timer);
      started = true;
      onSources(items);
      resolve(items);
    }
    const hit = direct.then(item => {
      detail = item;
      if (item) publish();
    });
    const list = search(items => {
      results = items;
      publish();
    }).then(items => {
      results = items;
    });
    void Promise.allSettled([hit, list]).then(() => {
      signal.removeEventListener('abort', cancel);
      publish(true);
      onComplete?.();
    });
  });
}

export function probeUrl(item: SearchResult) {
  const url = item.episodes[0] || '';
  return /\.m3u8(?:[?#]|$)/i.test(url) ? url : '';
}

// Narrow the automatic choice only. The switcher keeps the full source list.
export function preferMovieDuration(sources: SearchResult[], measured: ReadonlyMap<string, number>) {
  if (sources.length < 2 || sources.some(item => item.episodes.length !== 1 && !item.isMovieVersionList)) return sources;
  const titles = new Set(sources.map(item => item.title.replace(/\s/g, '').toLowerCase()));
  const years = new Set(sources.map(item => item.year).filter(year => /^\d{4}$/.test(year)));
  if (titles.size !== 1 || years.size > 1) return sources;
  const categories = sources.map(item => item.type_name || '');
  if (categories.some(type => /剧$|电视剧|剧集|连续剧|综艺|动漫|番剧|短剧/.test(type)) ||
      !categories.some(type => /电影|片$|^(科幻|动作|悬疑|爱情|恐怖)$/.test(type))) return sources;

  const tolerance = 150;
  const perUrl = new Map<string, number>();
  const hints = new Set<number>();
  for (const source of sources) {
    const url = probeUrl(source);
    const duration = measured.get(url);
    if (url && duration && Number.isFinite(duration) && duration > 0) perUrl.set(url, duration);
    const hint = source.durationSeconds;
    if (hint && Number.isFinite(hint) && hint > 0) hints.add(hint);
  }
  if (!perUrl.size) return sources;
  if (hints.size === 1) {
    const [expected] = Array.from(hints);
    const matches = sources.filter(item => {
      const duration = perUrl.get(probeUrl(item));
      return duration && Math.abs(duration - expected) <= tolerance;
    });
    if (matches.length) return matches;
    const unknown = sources.filter(item => !perUrl.has(probeUrl(item)));
    return unknown.length ? unknown : sources;
  }

  // Count distinct playlists, not aliases. Avoid chaining several small
  // differences into a false majority across incompatible running times.
  const times = Array.from(perUrl.values()).sort((x, y) => x - y);
  if (times.length < 3) return sources;
  let start = 0;
  for (let end = 1; end <= times.length; end++) {
    if (end < times.length && times[end] - times[end - 1] <= tolerance) continue;
    const low = times[start];
    const high = times[end - 1];
    // Two trailers or ad slates must not outvote a full film. Without an
    // explicit catalog hint leave short-form or unusually long items alone.
    if (low >= 40 * 60 && high <= 8 * 3600 &&
        end - start > times.length / 2 && high - low <= tolerance) {
      return sources.filter(item => {
        const duration = perUrl.get(probeUrl(item));
        return !duration || (duration >= low && duration <= high);
      });
    }
    start = end;
  }
  return sources;
}

// A slower provider may arrive after playback starts. Only suggest a switch,
// never replace a running video based on a delayed request.
export function alternateEdition(current: SearchResult, sources: SearchResult[], duration: number, expected?: number) {
  if (!Number.isFinite(duration) || duration <= 0 || current.episodes.length !== 1 ||
      !/^\d{4}$/.test(current.year)) return;
  const others = sources.filter(item => item.title === current.title && item.year === current.year &&
    item.episodes.length === 1 && item.episodes[0] !== current.episodes[0] &&
    item.durationSeconds && Math.abs(item.durationSeconds - duration) > 150 &&
    (!expected || Math.abs(item.durationSeconds - expected) <= 150));
  if (others.length && new Set(others.map(item => item.durationSeconds)).size === 1) return others[0];
}

export function createProbeQueue(probe: (url: string, signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController();
  const { signal } = controller;
  const seen = new Set<string>();
  const pending: string[] = [];
  let running = 0;
  function drain() {
    while (!signal.aborted && running < 2 && pending.length) {
      running++;
      void probe(pending.shift()!, signal).finally(() => {
        running--;
        drain();
      });
    }
  }
  return {
    add(urls: string[]) {
      if (signal.aborted) return;
      for (const url of urls) {
        if (!url || seen.has(url)) continue;
        seen.add(url);
        pending.push(url);
      }
      drain();
    },
    stop: () => controller.abort(),
  };
}
