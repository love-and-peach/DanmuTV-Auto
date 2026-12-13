import { createStreamCache } from './stream-cache';
import { probeStream } from './utils';
import type { StreamInfo } from './utils';
import type { SearchResult } from './types';

export const checks = createStreamCache(probeStream);

export function urlsFor(items: SearchResult[], index: number) {
  return Array.from(new Set(items.flatMap(item =>
    item.isMovieVersionList ? item.episodes : [item.episodes[index]]
  ).filter(Boolean)));
}

export function measurements(urls: string[]) {
  const result = new Map<string, StreamInfo>();
  for (const url of urls) {
    const info = checks.read(url);
    if (info) result.set(url, info);
  }
  return result;
}

export function qualityLabel(info?: StreamInfo) {
  if (!info) return '待检测';
  if (info.status === 'invalid') return '不可用';
  if (info.status === 'unknown') return '暂未确认';
  const bitrate = info.bitrateMbps ? ' · 约 ' + info.bitrateMbps.toFixed(1) + ' Mbps' : '';
  return (info.quality && info.quality !== '未知' ? info.quality : '已验证') + bitrate;
}
