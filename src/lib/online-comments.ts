type Entry = { time: number; text: string; mode: number; color: string };

// Only fetch the current 30-second interval and its neighbour. Seek skips unused intervals.
export async function followTencent(
  vid: string, video: HTMLVideoElement, signal: AbortSignal,
  render: (items: Entry[]) => Promise<void>, status: (text: string) => void,
  offset = () => 0
) {
  if (!/^\w{11}$/.test(vid)) throw new Error('无效视频编号');
  const get = async (path: string) => {
    const response = await fetch('https://dm.video.qq.com/barrage/' + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
    });
    if (!response.ok) throw new Error('弹幕服务暂不可用');
    return response.json();
  };
  const index = (await get('base/' + vid)).segment_index || {};
  if (signal.aborted) return;
  const intervals = Object.keys(index).map(Number).filter(Number.isFinite).sort((a,b) => a-b);
  if (!intervals.length) throw new Error('没有弹幕分段');
  let last = -1;
  let generation = 0;
  const cache = new Map<number, Promise<Entry[]>>();
  function segment(time: number): Promise<Entry[]> {
    const name = index[time]?.segment_name;
    if (!/^t\/v\d+\/\d+\/\d+$/.test(name || '')) return Promise.resolve([]);
    const cached = cache.get(time);
    if (cached) return cached;
    if (cache.size >= 6) cache.delete(Array.from(cache.keys())[0]);
    const pending = get('segment/' + vid + '/' + name).then(json =>
      (json.barrage_list || []).slice(0,1000).map((item: {time_offset: string; content: string}) => ({
        time: Number(item.time_offset) / 1000, text: String(item.content || '').slice(0,160),
        mode: 0, color: '#ffffff'
      })).filter((e: Entry) => Number.isFinite(e.time) && e.text.trim())
    ).catch(err => {
      if (cache.get(time) === pending) cache.delete(time);
      throw err;
    });
    cache.set(time, pending);
    return pending;
  }
  async function refresh() {
    if (signal.aborted) return;
    const now = Math.max(0, video.currentTime - offset()) * 1000;
    const next = intervals.findIndex(t => t > now);
    const pos = next < 0 ? intervals.length-1 : Math.max(0, next-1);
    if (pos === last) return;
    last = pos;
    const token = ++generation;
    try {
      // Prefetch must not delay or discard a usable current segment.
      const current = segment(intervals[pos]);
      if (pos + 1 < intervals.length) void segment(intervals[pos+1]).catch(() => {});
      const entries = await current;
      if (signal.aborted || generation !== token) return;
      await render(entries);
      if (!signal.aborted && generation === token) status(entries.length ? '腾讯视频 · 跟随播放' : '本段暂无弹幕');
    } catch {
      if (!signal.aborted && generation === token) status('分段加载失败，可重试');
    }
  }
  video.addEventListener('timeupdate', refresh, { signal });
  video.addEventListener('seeked', refresh, { signal });
  video.addEventListener('danmakuoffset', refresh, { signal });
  await refresh();
}
