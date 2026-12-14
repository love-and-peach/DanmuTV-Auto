'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clock3, Keyboard } from 'lucide-react';
import { preferenceKey, readPreferences, type createPlaySession } from '@/lib/play-session';

type Session = ReturnType<typeof createPlaySession>;
type Options = ReturnType<typeof readPreferences>;
type Pending = { session: Session; host: HTMLElement; video: HTMLVideoElement; skip: boolean; advance: () => void };
type Nap = 'end' | number | null;

function loadOptions() {
  try { return readPreferences(localStorage.getItem(preferenceKey)); }
  catch { return readPreferences(null); }
}

function NextEpisode({ next, cancel }: { next: Pending; cancel: () => void }) {
  const [seconds, setSeconds] = useState(5);
  useEffect(() => {
    const id = setInterval(() => setSeconds(n => Math.max(1, n - 1)), 1000);
    return () => clearInterval(id);
  }, []);
  return createPortal(
    <div className="absolute bottom-20 right-5 z-[100] flex items-center gap-4 rounded-xl bg-black/90 px-4 py-3 text-sm text-white shadow-xl"
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <button type="button" className="hover:underline" onClick={cancel}>{next.skip ? '继续看片尾' : '取消连播'}</button>
      <button type="button" className="rounded-lg bg-green-700 px-3 py-2 font-semibold hover:bg-green-600" onClick={next.advance}>
        下一集 · {seconds} 秒
      </button>
    </div>, next.host);
}

export function useWatchTools(video: () => HTMLVideoElement | undefined, notify: (message: string) => void) {
  const options = useRef<Options | null>(null);
  const get = () => options.current ??= loadOptions();
  const [autoNext, setAutoNext] = useState(true);
  useEffect(() => { setAutoNext(get().autoNext); }, []);
  const save = (changes: Partial<Options>) => {
    options.current = { ...get(), ...changes };
    try { localStorage.setItem(preferenceKey, JSON.stringify(options.current)); } catch { /* session only */ }
  };
  const pending = useRef<Pending | null>(null);
  const [next, setNext] = useState<Pending | null>(null);
  const deadline = useRef<Nap>(null);
  const [nap, setNap] = useState<Nap>(null);
  const [minutes, setMinutes] = useState(0);
  const pauseOnReady = useRef(false);
  const setTimer = (value: Nap) => {
    deadline.current = value;
    setNap(value);
    if (typeof value === 'number') setMinutes(Math.ceil((value - Date.now()) / 60000));
  };
  const cancel = (resumeCredits = false) => {
    const item = pending.current;
    if (!item) return;
    item.session.cancelNext();
    pending.current = null;
    setNext(null);
    if (resumeCredits && item.skip && item.session.canSave()) void item.video.play().catch(() => {});
  };

  useEffect(() => {
    if (typeof nap !== 'number') return;
    const tick = () => {
      if (deadline.current !== nap) return;
      const remaining = nap - Date.now();
      if (remaining > 0) return setMinutes(Math.ceil(remaining / 60000));
      cancel();
      setTimer(null);
      const player = video();
      pauseOnReady.current = !player || player.readyState < 3;
      player?.pause();
      notify('已定时暂停');
    };
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [nap]);

  function finish(session: Session, host: HTMLElement, advance: (() => void) | null, skip = false) {
    const media = video();
    if (!media || !session.canSave() || pending.current) return;
    if (deadline.current === 'end') {
      if (!skip) { setTimer(null); notify('本集播完，已停止连播'); }
      return;
    }
    if (!advance || !get().autoNext) return;
    if (skip) media.pause();
    const valid = () => pending.current === item && session.canSave() && media === video() &&
      get().autoNext && (skip ? media.paused : media.ended);
    const item: Pending = { session, host, video: media, skip, advance: () => {
      if (!valid()) return;
      cancel();
      advance();
    }};
    pending.current = item;
    setNext(item);
    session.next(valid, item.advance, 5000);
  }

  const controls = (
    <>
      <button type="button" aria-pressed={autoNext} className="rounded-full border px-3 py-1 hover:border-green-500"
        onClick={() => {
          save({ autoNext: !autoNext });
          setAutoNext(!autoNext);
          if (autoNext) cancel(true);
        }}>自动连播 {autoNext ? '开' : '关'}</button>
      <label className="inline-flex items-center gap-1">
        <Clock3 size={15} aria-hidden />
        <select aria-label="定时暂停" className="cursor-pointer rounded-md bg-transparent py-1 dark:bg-gray-950"
          value={nap === null ? '' : nap === 'end' ? 'end' : 'timer'}
          onChange={event => {
            const value = event.target.value;
            if (value === 'end') cancel(true);
            setTimer(!value ? null : value === 'end' ? 'end' : Date.now() + Number(value) * 60000);
          }}>
          <option value="">{nap === null ? '定时暂停' : '取消定时'}</option>
          {typeof nap === 'number' && <option value="timer" disabled>还剩 {minutes} 分钟</option>}
          {[15, 30, 60, 90].map(n => <option key={n} value={n}>{n} 分钟后</option>)}
          <option value="end">播完本集停</option>
        </select>
      </label>
      <details className="relative" onKeyDown={e => { if (e.key === 'Escape') e.currentTarget.open = false; }}
        onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
        <summary className="flex cursor-pointer items-center gap-1 hover:underline"><Keyboard size={16} /> 快捷键</summary>
        <div className="absolute right-0 top-8 z-[550] grid w-72 grid-cols-2 gap-y-2 rounded-xl border bg-white p-4 shadow-xl dark:border-gray-700 dark:bg-gray-900">
          <span>播放或暂停</span><kbd>空格 / K</kbd>
          <span>后退或前进 10 秒</span><kbd>← → / J L</kbd>
          <span>按比例跳转</span><kbd>0 – 9</kbd>
          <span>撤销跳转</span><kbd>Shift + 退格</kbd>
          <span>音量 / 静音</span><kbd>↑ ↓ / M</kbd>
          <span>切换全屏 / 退出</span><kbd>F / Esc</kbd>
          <span>上一集 / 下一集</span><kbd>Alt + ← →</kbd>
        </div>
      </details>
      {next && <NextEpisode next={next} cancel={() => cancel(true)} />}
    </>
  );
  return { controls, get, save, finish, cancel, pauseOnReady };
}
