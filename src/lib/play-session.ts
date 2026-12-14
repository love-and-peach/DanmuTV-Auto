import type { PlayRecord } from './types';

export const speedOptions = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
export const preferenceKey = 'danmutv:playback:v1';
export function readPreferences(value: string | null) {
  const defaults = { volume: 0.7, muted: false, rate: 1, autoNext: true };
  try {
    const data = JSON.parse(value || '{}');
    if (Number.isFinite(data.volume) && data.volume >= 0 && data.volume <= 1) defaults.volume = data.volume;
    if (speedOptions.includes(data.rate)) defaults.rate = data.rate;
    if (typeof data.muted === 'boolean') defaults.muted = data.muted;
    if (typeof data.autoNext === 'boolean') defaults.autoNext = data.autoNext;
  } catch { /* 启动时忽略损坏的偏好 */ }
  return defaults;
}

// One pass per episode. Seeking back into the opening/credits is intentional.
export function createSkipGuard() {
  let opening = true;
  let credits = true;
  return {
    check(config: {enable: boolean; intro_time: number; outro_time: number}, time: number, duration: number) {
      if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(time) || time < 0) return null;
      const intro = Math.max(0, config.intro_time);
      const outro = duration + Math.min(0, config.outro_time);
      if (!(intro < outro)) return null;
      if (opening) {
        opening = false;
        if (config.enable && time < intro) return 'intro';
      }
      if (credits && config.enable && time >= outro && outro < duration) {
        credits = false;
        return 'outro';
      }
      return null;
    },
  };
}

export function resumePosition(total: number, record?: Pick<PlayRecord, 'index' | 'play_time'>) {
  if (!record || !Number.isInteger(record.index) || record.index < 1 || record.index > total) {
    return { index: 0, time: 0 };
  }
  return {
    index: record.index - 1,
    time: Number.isFinite(record.play_time) && record.play_time > 0 ? record.play_time : 0,
  };
}

export function shouldUseSavedComments(auto: boolean, override: string, episode: string) {
  return !auto || override !== episode;
}

// A session owns one source/episode attempt. Stop it before changing the
// identity used by progress writes, even when both providers return the same URL.
export function createPlaySession(url: string, onError: (reason: string) => void) {
  let state: 'waiting' | 'ready' | 'stopped' = 'waiting';
  let nextTimer: ReturnType<typeof setTimeout> | undefined;
  const timeout = setTimeout(() => fail('视频加载超时'), 18000);
  function stop() {
    state = 'stopped';
    clearTimeout(timeout);
    clearTimeout(nextTimer);
  }
  function fail(reason: string) {
    if (state === 'stopped') return;
    stop();
    onError(reason);
  }
  return {
    url, stop, fail,
    active: () => state !== 'stopped',
    canSave: () => state === 'ready',
    ready() {
      if (state !== 'waiting') return false;
      clearTimeout(timeout);
      state = 'ready';
      return true;
    },
    cancelNext() { clearTimeout(nextTimer); },
    next(stillEnded: () => boolean, advance: () => void, delay = 1000) {
      if (state !== 'ready') return;
      clearTimeout(nextTimer);
      nextTimer = setTimeout(() => {
        if (state === 'ready' && stillEnded()) advance();
      }, delay);
    },
  };
}
