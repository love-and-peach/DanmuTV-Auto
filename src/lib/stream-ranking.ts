import type { StreamInfo } from './utils';
import type { MediaLabel, SearchResult } from './types';

type Candidate = { source: SearchResult; index: number; url: string };
type Measurements = ReadonlyMap<string, StreamInfo>;

const positive = (n?: number) => n && Number.isFinite(n) && n > 0 ? n : 0;
const widths: Record<string, number> = {
  '4K': 3840, '2K': 2560, '1080p': 1920, '720p': 1280, '480p': 854, SD: 640,
};

// Throughput matters until the connection can sustain this particular encode.
// Buying more bandwidth after that should not outrank a sharper stream.
export function streamScore(info?: StreamInfo): number {
  if (!info || info.status === 'unknown') return 0;
  if (info.status === 'invalid') return -1;
  const width = positive(info.width) || widths[info.quality] || 0;
  const rate = positive(info.bitrateMbps);
  const speed = positive(info.speedMbps);
  const headroom = rate && speed ? speed / rate : 0;
  const pixels = 36 * Math.sqrt(Math.min(1, width / 3840));
  const bitrate = rate ? Math.min(36, Math.log2(1 + rate) * 9) : 10;
  const network = headroom ? Math.min(6, headroom * 3) : 2;
  const latency = 2 / (1 + (positive(info.pingTime) || 500) / 250);
  const score = pixels + bitrate + network + latency;
  if (headroom && headroom < 1) return 1 + 9 * headroom + score / 100;
  return 20 + score;
}

function series(s: SearchResult) {
  return !s.isMovieVersionList && (s.episodes.length > 1 || /剧$|连续剧|剧集|动漫|综艺|番剧/.test(s.type_name || ''));
}

function seasonNumber(token: string) {
  if (/^\d+$/.test(token)) return Number(token);
  const digit = (c: string) => '零一二三四五六七八九'.indexOf(c);
  if (!token.includes('十')) return digit(token);
  const [tens, ones] = token.split('十');
  return (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
}

function sameWork(a: SearchResult, b: SearchResult) {
  // The player has already matched the search query. A later exact detail may,
  // however, supply a previously unknown year, ID, or version.
  const year = (s: SearchResult) => s.year?.match(/\d{4}/)?.[0];
  if (year(a) && year(b) && year(a) !== year(b)) return false;
  if (series(a) !== series(b)) return false;
  if (a.douban_id && b.douban_id && a.douban_id !== b.douban_id) return false;
  const key = (s: SearchResult) => (s.title || '').normalize('NFKC').toLowerCase()
    .replace(/第([一二三四五六七八九十\d]+)季|\bs(\d{1,2})\b/, (_, n, m) => '第' + seasonNumber(n || m) + '季')
    .replace(/\s+/g, '').replace(/[(【\[]?(?:国语|粤语|英语|普通话|原声|原音|中字)版?[)】\]]?$/, '');
  const left = key(a);
  const right = key(b);
  if (left === right) return true;
  const season = (s: string) => s.match(/第\d+季/)?.[0];
  if (season(left) !== season(right)) return false;
  if (a.douban_id && a.douban_id === b.douban_id) return true;
  if ((year(a) && left + year(a) === right) || (year(b) && right + year(b) === left)) return true;
  return !!(a.alternateTitles?.includes(b.title) || b.alternateTitles?.includes(a.title));
}

function preferences(playing?: MediaLabel, next?: MediaLabel) {
  if (!playing) return 0;
  const match = (wanted?: string, offered?: string) => {
    if (!wanted || !offered) return 0;
    return offered.split('/').some(name => wanted.split('/').includes(name)) ? 1 : -1;
  };
  const subs = (lang?: string) => lang === '中英' ? '中文/英语' : lang;
  return 3 * match(playing.audio, next?.audio) + match(subs(playing.subtitles), subs(next?.subtitles));
}

function episodeNumber(label?: string) {
  const n = label?.match(/^(?:第\s*|ep\s*)?(\d{1,4})(?:\s*[集话期]|$)/i);
  return n && Number(n[1]);
}

function filmDuration(items: SearchResult[], candidates: Candidate[], info: Measurements) {
  if (items.some(series)) return 0;
  const hints = Array.from(new Set(items.map(s => positive(s.durationSeconds)).filter(Boolean)));
  if (hints.length === 1 && hints[0] >= 2400) return hints[0];
  const seconds = Array.from(new Set(candidates.map(row => row.url)))
    .map(url => positive(info.get(url)?.duration)).filter(Boolean);
  if (seconds.length < 3) return 0;
  // Count a URL once even if several search providers index the same playlist.
  const sorted = seconds.sort((a, b) => a - b);
  const majority = Math.floor(sorted.length / 2) + 1;
  return sorted.find((start, i) => start >= 2400 &&
    sorted[i + majority - 1] - start <= 150) || 0;
}

export function rankStreams(
  items: SearchResult[], info: Measurements, index: number,
  current?: SearchResult | null, failed?: ReadonlySet<string>
): Candidate[] {
  if (!Number.isInteger(index) || index < 0) return [];
  const playing = current?.mediaLabels?.[index];
  const episode = current && series(current) ? episodeNumber(playing?.label) : undefined;
  const candidates: Candidate[] = [];
  for (const source of items) {
    if (current && !sameWork(current, source)) continue;
    const indices = source.isMovieVersionList
      ? source.episodes.map((_, i) => i) : [current?.isMovieVersionList ? 0 : index];
    for (const i of indices) {
      const url = source.episodes[i];
      if (!url || url === current?.episodes[index] || failed?.has(url) || info.get(url)?.status === 'invalid') continue;
      const target = episodeNumber(source.mediaLabels?.[i]?.label);
      if (episode && target && episode !== target) continue;
      candidates.push({ source, index: i, url });
    }
  }
  const reference = filmDuration(items, candidates, info);
  const seen = new Set<string>();
  return candidates.map(candidate => {
    const probe = info.get(candidate.url);
    const score = streamScore(probe);
    const duration = positive(probe?.duration);
    const language = preferences(playing, candidate.source.mediaLabels?.[candidate.index]);
    // An estimated mismatch is weaker evidence than a definite error. Exclude
    // only very short clips, keep other editions available behind the best fit.
    const clip = duration && duration < 1800 && duration * 3 < reference;
    const mismatch = !!(reference && duration && Math.abs(reference - duration) > 150);
    const tier = !score ? 0 : score < 20 ? 1 : mismatch ? 2 : 3;
    return { candidate, clip, tier, language, score };
  }).filter(row => !row.clip)
    .sort((a, b) => b.tier - a.tier || b.language - a.language || b.score - a.score)
    .map(row => row.candidate)
    .filter(({ url }) => {
      if (seen.has(url)) return false;
      seen.add(url);
      return true;
    });
}
