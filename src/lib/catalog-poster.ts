type Poster = {
  src: string;
  alternate: string;
  status: 'loading' | 'loaded' | 'failed';
};

export function startPoster(src: string): Poster {
  if (!src) return { src: '', alternate: '', status: 'failed' };
  const alternate = src.replace(
    /^https:\/\/img\.doubanio\.cmliussss\.(net|com)\//,
    (_, domain) => 'https://img.doubanio.cmliussss.' + (domain === 'net' ? 'com' : 'net') + '/'
  );
  return { src, alternate: alternate === src ? '' : alternate, status: 'loading' };
}

export function settlePoster(current: Poster, src: string, loaded: boolean): Poster {
  if (current.status !== 'loading' || current.src !== src) return current;
  if (loaded) return { ...current, status: 'loaded' };
  if (!current.alternate) return { ...current, status: 'failed' };
  return { src: current.alternate, alternate: '', status: 'loading' };
}

// Native image lazy loading may defer a request indefinitely outside the viewport.
// Give each route a full timeout when the poster becomes visible again.
export function watchPoster(target: Element, onTimeout: () => void, delay = 4500) {
  const page = target.ownerDocument;
  let timer: ReturnType<typeof setTimeout>;
  let visible = false;
  let stopped = false;
  function schedule() {
    clearTimeout(timer);
    if (!stopped && visible && !page.hidden) timer = setTimeout(onTimeout, delay);
  }
  const observer = new IntersectionObserver(entries => {
    visible = entries[entries.length - 1].isIntersecting;
    schedule();
  });
  observer.observe(target);
  page.addEventListener('visibilitychange', schedule);
  return () => {
    stopped = true;
    clearTimeout(timer);
    observer.disconnect();
    page.removeEventListener('visibilitychange', schedule);
  };
}
