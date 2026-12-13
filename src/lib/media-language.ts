import type { MediaLabel, SearchResult } from './types';

export function episodeLabel(item: SearchResult, index: number): string {
  return item.mediaLabels?.[index]?.label || '';
}

// Play records are one-based. A movie's dub is not an episode number.
export function versionIndex(item: SearchResult, savedIndex: number, label?: string): number {
  if (!item.isMovieVersionList || !label) return savedIndex;
  const labels = item.mediaLabels?.map(entry => entry.label) || [];
  const index = labels.indexOf(label);
  return index >= 0 && labels.lastIndexOf(label) === index ? index + 1 : savedIndex;
}

export function formatMedia(item: SearchResult, index: number): string {
  const label = item.mediaLabels?.[index];
  return `音轨 ${label?.audio || '未标注'} · 字幕 ${label?.subtitles || '未标注'}`;
}

export function summarizeMedia(items: SearchResult[]): string {
  const labels = items.flatMap(item => item.episodes.map((_, i) => item.mediaLabels?.[i]));
  const audio = Array.from(new Set(labels.flatMap(label => label?.audio?.split('/') || [])));
  const priority = (name: string) => name === '国语' ? 0 : name === '英语' ? 1 : 2;
  const tracks = audio.sort((a, b) => priority(a) - priority(b)).slice(0, 2).join('/') + (audio.length > 2 ? '等' : '');
  const partial = tracks && labels.some(label => !label?.audio);
  const subtitles = new Set(labels.map(label => label?.subtitles));
  const chinese = subtitles.has('中文') || subtitles.has('中英');
  const caption = subtitles.size > 1
    ? (chinese ? '部分标注中字' : '字幕各异')
    : `字幕 ${labels[0]?.subtitles || '未标注'}`;
  return `${partial ? '部分' : ''}音轨 ${tracks || '未标注'} · ${caption}`;
}

// Providers can reorder versions between search and detail responses.
// Only enrich a uniquely matching playlist URL, never copy by position.
export function mergeMedia(primary: SearchResult, fallback: SearchResult): SearchResult {
  if (primary.source !== fallback.source || primary.id !== fallback.id) return primary;
  const positions = new Map<string, number>();
  fallback.episodes.forEach((url, index) => positions.set(url, positions.has(url) ? -1 : index));
  const seen = new Set<string>();
  for (const url of primary.episodes) {
    if (seen.has(url)) positions.delete(url);
    seen.add(url);
  }
  let matched = 0;
  const mediaLabels = primary.episodes.map((url, index) => {
    const label: MediaLabel = { ...primary.mediaLabels?.[index] };
    const position = positions.get(url);
    if (!url || position === undefined || position < 0) return label;
    matched++;
    const extra = fallback.mediaLabels?.[position];
    if ((label.audio && extra?.audio && label.audio !== extra.audio) ||
        (label.subtitles && extra?.subtitles && label.subtitles !== extra.subtitles)) return label;
    if (!label.audio && extra?.audio) label.audio = extra.audio;
    if (!label.subtitles && extra?.subtitles) label.subtitles = extra.subtitles;
    if (!label.label && extra?.label) label.label = extra.label;
    return label;
  });
  if (!matched) return primary;
  const merged = { ...primary, mediaLabels };
  if (!primary.alternateTitles?.length && fallback.alternateTitles?.length) {
    merged.alternateTitles = fallback.alternateTitles;
  }
  if (matched === primary.episodes.length && matched === fallback.episodes.length && fallback.isMovieVersionList) {
    merged.isMovieVersionList = true;
  }
  return merged;
}
