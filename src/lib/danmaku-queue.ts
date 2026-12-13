type Comment = { text: string; time: number; mode?: number; color?: string };

export function episodeForMatch(category: string, total: number, index: number) {
  // Some providers list several editions of one film or just the first episode of a series.
  if (/电影|片$/.test(category)) return 0;
  if (/剧|动漫|动画连续/.test(category)) return index + 1;
  if (total === 1) return 0;
  return index + 1;
}

// Artplayer mutates input objects and treats time=0 as "send now".
export function timedComments<T extends Comment>(raw: T[], offset: number) {
  return raw.filter(item => item && typeof item.text === 'string' && item.text.trim() &&
    Number.isFinite(item.time) && item.time + offset >= 0)
    .map(item => ({ ...item, time: Math.max(0.001, item.time + offset) }))
    .sort((a, b) => a.time - b.time);
}

// Uniform sampling keeps both the beginning and the end, even on very long films.
export function sampleComments<T>(ordered: T[], limit: number): T[] {
  if (limit <= 0 || ordered.length <= limit) return ordered;
  if (limit === 1) return [ordered[0]];
  return Array.from({length: limit}, (_, i) =>
    ordered[Math.round(i * (ordered.length - 1) / (limit - 1))]);
}

type Plugin = { config: (settings: { danmuku: Comment[] }) => void; load: (data?: Comment[]) => Promise<unknown> };
const revisions = new WeakMap<Plugin, number>();

// load([]) means append nothing. Only load() clears the previous queue.
export async function replaceComments(plugin: Plugin, items: Comment[], signal?: AbortSignal) {
  if (signal?.aborted) return false;
  const revision = (revisions.get(plugin) || 0) + 1;
  revisions.set(plugin, revision);
  plugin.config({ danmuku: [] });
  await plugin.load();
  if (signal?.aborted || revisions.get(plugin) !== revision) return false;
  if (items.length) await plugin.load(items);
  return !signal?.aborted && revisions.get(plugin) === revision;
}
