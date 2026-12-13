import type { PlayRecord } from './types';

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
    next(stillEnded: () => boolean, advance: () => void) {
      if (state !== 'ready') return;
      clearTimeout(nextTimer);
      nextTimer = setTimeout(() => {
        if (state === 'ready' && stillEnded()) advance();
      }, 1000);
    },
  };
}
