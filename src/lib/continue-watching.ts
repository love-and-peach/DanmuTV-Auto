import type { PlayRecord } from './db.client';
import type { MediaLabel, SearchResult } from './types';

interface Target {
  title: string;
  year: string;
  kind: string;
  source?: string;
  id?: string;
  aggregate?: boolean;
  matches?: (item: SearchResult, title: string, year: string, kind: string) => boolean;
  key?: (source: string, id: string) => string;
}

export interface ResumePlan {
  // Playlist indices are zero-based. A movie version is chosen separately after probing.
  index: number;
  time: number;
  items: SearchResult[];
  source?: string;
  id?: string;
  version?: string;
  audio?: string;
  subtitles?: string;
}

type Stream = { source: SearchResult; index: number; url: string };
type Saved = { source: string; id: string; record: PlayRecord; item?: SearchResult };

const yearOf = (value: string) => value?.match(/\d{4}/)?.[0];
const nameOf = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s/g, '')
  .replace(/[(【\[]?(?:国语|普通话|粤语|英语|原声|原音|中字)版?[)】\]]?$/, '');

function matches(item: SearchResult, target: Target) {
  if (target.matches) return target.matches(item, target.title, target.year, target.kind);
  return (!target.title || nameOf(item.title) === nameOf(target.title)) &&
    (!yearOf(target.year) || !yearOf(item.year) || yearOf(target.year) === yearOf(item.year));
}

function validRecord(record: PlayRecord, title: string, year: string) {
  if (!record || typeof record.title !== 'string' || !record.title ||
    typeof record.year !== 'string' || !Number.isSafeInteger(record.index) || record.index <= 0 ||
    !Number.isSafeInteger(record.total_episodes) || record.index > record.total_episodes ||
    !Number.isFinite(record.play_time) || record.play_time < 0 ||
    !Number.isFinite(record.total_time) || record.total_time <= 0 || record.play_time > record.total_time ||
    !Number.isFinite(record.save_time)) return false;
  return (!title || nameOf(title) === nameOf(record.title)) &&
    (!yearOf(year) || !yearOf(record.year) || yearOf(year) === yearOf(record.year));
}

function hasEpisode(item: SearchResult, index: number) {
  if (item.isMovieVersionList) return index === 0;
  if (!item.episodes[index]) return false;
  const label = item.mediaLabels?.[index]?.label;
  const n = label?.match(/^(?:第\s*|ep\s*)?(\d{1,4})(?:\s*[集话期]|$)/i);
  return !n || Number(n[1]) === index + 1;
}

function audioFrom(version?: string) {
  const audio = version?.replace(/(?:英语|英文|中文)字幕/g, '')
    .match(/国语|普通话|粤语|英语|英文|日语|韩语|原声/)?.[0];
  return audio === '普通话' ? '国语' : audio === '英文' ? '英语' : audio;
}

export function resolveResume(
  items: SearchResult[], records: Record<string, PlayRecord>, target: Target
): ResumePlan {
  const candidates = items.filter(item => matches(item, target));
  const key = target.key || ((source: string, id: string) => source + '+' + id);
  const choices: Saved[] = [];
  // Resuming from a history card must work even when the old source is offline.
  if (target.source && target.id) {
    const { source, id } = target;
    const item = candidates.find(s => s.source === source && s.id === id);
    const record = records[key(source, id)];
    if (validRecord(record, item?.title || target.title, yearOf(item?.year || '') || target.year)) {
      choices.push({ source, id, record, item });
    }
  }
  if (target.aggregate || !target.source || !target.id) {
    for (const item of candidates) {
      const record = records[key(item.source, item.id)];
      if (validRecord(record, item.title, yearOf(item.year) || target.year)) {
        choices.push({ source: item.source, id: item.id, record, item });
      }
    }
  }
  const saved = choices.sort((a, b) => b.record.save_time - a.record.save_time)[0];
  if (!saved) return { index: 0, time: 0, items: candidates };
  const { source, id, record, item } = saved;
  const knownYear = yearOf(record.year);
  const compatible = candidates.filter(row =>
    (!knownYear || !yearOf(row.year) || knownYear === yearOf(row.year)) &&
    (!item?.douban_id || !row.douban_id || item.douban_id === row.douban_id));
  const movie = target.kind === 'movie' || (!target.kind && (
    !!record.movie_version || compatible.some(s => s.isMovieVersionList) ||
    (record.total_episodes === 1 && compatible.every(s => s.episodes.length === 1 && /电影|片$/.test(s.type_name || '')))
  ));
  let index = movie ? 0 : record.index - 1;
  const finished = record.total_time - record.play_time <= 10 && record.play_time >= record.total_time * .95;
  if (finished && !movie && compatible.some(row => hasEpisode(row, index + 1))) index++;
  const eligible = movie ? compatible : compatible.filter(row => hasEpisode(row, index));
  const version = typeof record.movie_version === 'string' ? record.movie_version : undefined;
  const labels = item?.mediaLabels;
  const label = version ? labels?.find(entry => entry.label === version)
    : labels?.[movie ? record.index - 1 : index];
  return {
    index, time: finished ? 0 : record.play_time, source, id, items: eligible,
    version: movie ? version || (item?.isMovieVersionList ? label?.label : undefined) : undefined,
    audio: label?.audio || audioFrom(version || record.title.match(/(?:国语|普通话|粤语|原声)版?[)）]?$/)?.[0]),
    subtitles: label?.subtitles || (version?.includes('中字') ? '中文' : undefined),
  };
}

export const languageKey = 'danmutv:language:v1';
export const languageOptions = [
  ['auto', '画质优先'], ['zh', '优先中字'], ['en-zh', '英语中字'], ['mandarin', '国语优先'],
];

export function readLanguage() {
  try {
    const value = localStorage.getItem(languageKey);
    if (value && languageOptions.some(([key]) => key === value)) return value;
  } catch { /* 无痕模式使用默认选择 */ }
  return 'auto';
}

export function withLanguage(plan: ResumePlan, option: string): ResumePlan {
  if (plan.audio || plan.version || plan.subtitles) return plan;
  if (option === 'zh') return { ...plan, subtitles: '中文' };
  if (option === 'en-zh') return { ...plan, audio: '英语', subtitles: '中文' };
  if (option === 'mandarin') return { ...plan, audio: '国语' };
  return plan;
}

function preference(plan: ResumePlan, label?: MediaLabel) {
  if (!label) return 0;
  const audio = label.audio || audioFrom(label.label);
  const sound = !plan.audio || !audio ? 0 : audio.split('/').includes(plan.audio) ? 3 : -3;
  const text = !plan.subtitles || !label.subtitles ? 0 :
    plan.subtitles === label.subtitles || (plan.subtitles === '中文' && label.subtitles === '中英') ? 1 : -1;
  return sound + text + (plan.version && label.label === plan.version ? .5 : 0);
}

// Preserve quality ordering within each language preference and never revive
// an address that was filtered out by rankStreams.
export function pickResumeStream(ranked: Stream[], plan: ResumePlan): Stream | undefined {
  let best: Stream | undefined;
  let score = -Infinity;
  for (const row of ranked) {
    if (!plan.items.includes(row.source) || (!row.source.isMovieVersionList && row.index !== plan.index)) continue;
    const candidate = preference(plan, row.source.mediaLabels?.[row.index]);
    if (candidate > score) {
      score = candidate;
      best = row;
    }
  }
  return best;
}
