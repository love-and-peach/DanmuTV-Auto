import type { StreamInfo } from './utils';

type Inspect = (url: string, signal: AbortSignal) => Promise<StreamInfo>;

// Keep signed URLs in memory only. A cancelled hover must not blacklist a stream.
export function createStreamCache(inspect: Inspect) {
  const cache = new Map<string, { info: StreamInfo; expires: number }>();
  function read(url: string) {
    const entry = cache.get(url);
    if (entry && entry.expires > Date.now()) return entry.info;
    cache.delete(url);
  }
  async function scan(urls: string[], signal: AbortSignal,
    report?: (url: string, info: StreamInfo) => void, concurrency = 3) {
    const queue = Array.from(new Set(urls.filter(Boolean)));
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (!signal.aborted && cursor < queue.length) {
        const url = queue[cursor++];
        let info = read(url);
        if (!info) {
          try {
            info = await inspect(url, signal);
          } catch {
            if (signal.aborted) return;
            info = { status: 'unknown', quality: '未知', loadSpeed: '未知', pingTime: 0 };
          }
          if (signal.aborted) return;
          const ttl = { ok: 180000, invalid: 45000, unknown: 12000 }[info.status];
          if (cache.size >= 120) cache.delete(cache.keys().next().value!);
          cache.set(url, { info, expires: Date.now() + ttl });
        }
        report?.(url, info);
      }
    }));
  }
  return { read, scan, drop: (url: string) => cache.delete(url) };
}

export function watchProgress() {
  let lastTime: number | undefined;
  let lastPosition = 0;
  let wasSeeking = false;
  let notified = false;
  return {
    position: () => lastPosition,
    sample(now: number, position: number, playing: boolean, seeking = false) {
      if (!playing || !Number.isFinite(position)) {
        lastTime = undefined;
        return false;
      }
      // A seek may never finish on a broken segment. Allow an extra six
      // seconds, starting over for each new target and when playback resumes.
      if (lastTime === undefined || position !== lastPosition || seeking !== wasSeeking) {
        lastPosition = position;
        lastTime = now;
        wasSeeking = seeking;
      }
      if (notified || now - lastTime < (seeking ? 18000 : 12000)) return false;
      notified = true;
      return true;
    },
  };
}
