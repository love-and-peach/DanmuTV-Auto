// Artplayer hotkeys are disabled: the desktop controls and web player share one binding.
export function playerShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'escape') return event.repeat ? null : 'escape';
  const target = event.target as HTMLElement | null;
  if (target?.isContentEditable ||
      target?.closest?.('input, textarea, select, button, summary, a, [role="button"], [role="slider"], [role="dialog"]')) return null;
  if (event.altKey) {
    if (event.shiftKey || event.repeat) return null;
    return key === 'arrowleft' ? 'previous' : key === 'arrowright' ? 'next' : null;
  }
  if (event.shiftKey && key === 'backspace' && !event.repeat) return 'undo';
  if (event.shiftKey && !/^[fjklm]$/.test(key)) return null;
  if (key === 'arrowleft' || key === 'j') return 'back';
  if (key === 'arrowright' || key === 'l') return 'forward';
  if (key === 'arrowup') return 'up';
  if (key === 'arrowdown') return 'down';
  if (event.repeat) return null;
  if (key === ' ' || key === 'k') return 'play';
  if (key === 'm') return 'mute';
  if (key === 'f') return 'fullscreen';
  return /^\d$/.test(key) ? Number(key) : null;
}

export function seekDestination(action: ReturnType<typeof playerShortcut>, at: number, duration: number) {
  if (!Number.isFinite(at) || !Number.isFinite(duration) || duration <= 0) return null;
  if (typeof action === 'number') return duration * action / 10;
  if (action === 'back') return Math.max(0, at - 10);
  if (action === 'forward') return Math.min(duration, at + 10);
  return null;
}

// Capture explicit user gestures only. Automatic resume and intro skips also emit seeking events.
export function createSeekUndo() {
  let previous: number | null = null;
  return {
    record(from: number, to: number) {
      if (Number.isFinite(from) && Number.isFinite(to) && from >= 0 && Math.abs(from - to) >= 5) previous = from;
    },
    take() {
      const target = previous;
      previous = null;
      return target;
    },
    clear() { previous = null; },
  };
}

interface DesktopScreen {
  setFullScreen(flag: boolean): Promise<boolean>;
  onFullScreenChange(callback: (state: boolean) => void): () => void;
}

interface Player {
  template: { $player: HTMLElement };
  video: HTMLVideoElement;
  fullscreen: boolean;
  fullscreenWeb: boolean;
  toggle(): void;
  on(name: string, handler: () => void): void;
  emit(name: string, state: boolean): void;
}

// Use the full browser window for the player while Electron hides the OS chrome.
// Mixing requestFullscreen and BrowserWindow.setFullScreen creates two nested Escape states.
export function bindFullscreen(player: Player, desktop?: DesktopScreen) {
  const root = player.template.$player;
  let native = false;
  const reflect = (active: boolean) => {
    native = active;
    if (player.fullscreenWeb !== active) player.fullscreenWeb = active;
    player.emit('fullscreen', active);
  };
  const setNative = (active: boolean) => {
    if (!desktop || native === active) return;
    reflect(active);
    void desktop.setFullScreen(active).catch(() => {
      if (native === active) reflect(false);
    });
  };
  function exit() {
    if (native) setNative(false);
    if (player.fullscreenWeb) player.fullscreenWeb = false;
    if (player.fullscreen) player.fullscreen = false;
  }
  function toggle() {
    if (desktop) setNative(!native);
    else player.fullscreen = !player.fullscreen;
  }
  if (!desktop) return { toggle, exit };

  const constructor = player.constructor as { DBCLICK_FULLSCREEN?: boolean };
  const original = constructor.DBCLICK_FULLSCREEN;
  constructor.DBCLICK_FULLSCREEN = false;
  let paused = false;
  player.on('click', () => { paused = player.video.paused; });
  player.on('dblclick', () => {
    // Artplayer toggles playback on the first click of a double click.
    if (paused !== player.video.paused && !player.video.ended) player.toggle();
    toggle();
  });
  const capture = (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (!target?.closest?.('.art-control-fullscreen') &&
        !(native && target?.closest?.('.art-control-fullscreenWeb'))) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    toggle();
  };
  root.addEventListener('click', capture, true);
  const unsubscribe = desktop.onFullScreenChange(active => {
    if (native !== active) reflect(active);
  });
  player.on('destroy', () => {
    unsubscribe();
    root.removeEventListener('click', capture, true);
    constructor.DBCLICK_FULLSCREEN = original;
    if (native) {
      native = false;
      void desktop.setFullScreen(false).catch(() => {});
    }
  });
  return { toggle, exit };
}
