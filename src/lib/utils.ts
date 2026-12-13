/* eslint-disable @typescript-eslint/no-explicit-any,no-console */

import Hls from 'hls.js';

/**
 * 获取图片代理 URL 设置
 */
export function getImageProxyUrl(): string | null {
  if (typeof window === 'undefined') return null;

  // 本地未开启图片代理，则不使用代理
  const enableImageProxy = localStorage.getItem('enableImageProxy');
  if (enableImageProxy !== null) {
    if (!JSON.parse(enableImageProxy) as boolean) {
      return null;
    }
  }

  const localImageProxy = localStorage.getItem('imageProxyUrl');
  if (localImageProxy != null) {
    return localImageProxy.trim() ? localImageProxy.trim() : null;
  }

  // 如果未设置，则使用全局对象
  const serverImageProxy = (window as any).RUNTIME_CONFIG?.IMAGE_PROXY;
  return serverImageProxy && serverImageProxy.trim()
    ? serverImageProxy.trim()
    : null;
}

function getDoubanImageProxyConfig(): {
  proxyType:
    | 'direct'
    | 'server'
    | 'img3'
    | 'cmliussss-cdn-tencent'
    | 'cmliussss-cdn-ali'
    | 'custom';
  proxyUrl: string;
} {
  const doubanImageProxyType =
    localStorage.getItem('doubanImageProxyType') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_IMAGE_PROXY_TYPE ||
    'cmliussss-cdn-tencent';
  const doubanImageProxy =
    localStorage.getItem('doubanImageProxyUrl') ||
    (window as any).RUNTIME_CONFIG?.DOUBAN_IMAGE_PROXY ||
    '';
  return {
    proxyType: doubanImageProxyType,
    proxyUrl: doubanImageProxy,
  };
}

/**
 * 处理图片 URL，如果设置了图片代理则使用代理
 */
export function processImageUrl(originalUrl: string): string {
  if (!originalUrl) return originalUrl;

  // 仅处理豆瓣图片代理
  if (originalUrl.includes('doubanio.com')) {
    const { proxyType, proxyUrl } = getDoubanImageProxyConfig();
    switch (proxyType) {
      case 'server':
        return `/api/image-proxy?url=${encodeURIComponent(originalUrl)}`;
      case 'img3':
        return originalUrl.replace(
          /img\d+\.doubanio\.com/g,
          'img3.doubanio.com'
        );
      case 'cmliussss-cdn-tencent':
        return originalUrl.replace(
          /img\d+\.doubanio\.com/g,
          'img.doubanio.cmliussss.net'
        );
      case 'cmliussss-cdn-ali':
        return originalUrl.replace(
          /img\d+\.doubanio\.com/g,
          'img.doubanio.cmliussss.com'
        );
      case 'custom':
        return `${proxyUrl}${encodeURIComponent(originalUrl)}`;
      case 'direct':
      default:
        return originalUrl;
    }
  }

  // 对于其他图片，使用通用图片代理
  const proxyUrl = getImageProxyUrl();
  if (!proxyUrl) return originalUrl;

  return `${proxyUrl}${encodeURIComponent(originalUrl)}`;
}

/**
 * 获取豆瓣代理 URL 设置
 */
export function getDoubanProxyUrl(): string | null {
  if (typeof window === 'undefined') return null;

  // 本地未开启豆瓣代理，则不使用代理
  const enableDoubanProxy = localStorage.getItem('enableDoubanProxy');
  if (enableDoubanProxy !== null) {
    if (!JSON.parse(enableDoubanProxy) as boolean) {
      return null;
    }
  }

  const localDoubanProxy = localStorage.getItem('doubanProxyUrl');
  if (localDoubanProxy != null) {
    return localDoubanProxy.trim() ? localDoubanProxy.trim() : null;
  }

  // 如果未设置，则使用全局对象
  const serverDoubanProxy = (window as any).RUNTIME_CONFIG?.DOUBAN_PROXY;
  return serverDoubanProxy && serverDoubanProxy.trim()
    ? serverDoubanProxy.trim()
    : null;
}

/**
 * 处理豆瓣 URL，如果设置了豆瓣代理则使用代理
 */
export function processDoubanUrl(originalUrl: string): string {
  if (!originalUrl) return originalUrl;

  const proxyUrl = getDoubanProxyUrl();
  if (!proxyUrl) return originalUrl;

  return `${proxyUrl}${encodeURIComponent(originalUrl)}`;
}

export function cleanHtmlTags(text: string): string {
  if (!text) return '';
  return text
    .replace(/<[^>]+>/g, '\n') // 将 HTML 标签替换为换行
    .replace(/\n+/g, '\n') // 将多个连续换行合并为一个
    .replace(/[ \t]+/g, ' ') // 将多个连续空格和制表符合并为一个空格，但保留换行符
    .replace(/^\n+|\n+$/g, '') // 去掉首尾换行
    .replace(/&nbsp;/g, ' ') // 将 &nbsp; 替换为空格
    .trim(); // 去掉首尾空格
}

export interface StreamInfo {
  status: 'ok' | 'invalid' | 'unknown';
  quality: string;
  loadSpeed: string;
  pingTime: number;
  bitrateMbps?: number;
  duration?: number;
  width?: number;
  speedMbps?: number;
}

function transferSample(info: StreamInfo, bytes: number, elapsedMs: number) {
  if (!(bytes > 0 && elapsedMs > 0 && Number.isFinite(elapsedMs))) return;
  info.speedMbps = bytes * 8 / elapsedMs / 1000;
  const kbps = bytes * 1000 / elapsedMs / 1024;
  info.loadSpeed = kbps >= 1024 ? `${(kbps / 1024).toFixed(1)} MB/s` : `${kbps.toFixed(1)} KB/s`;
}

// A short ranged GET supplies the *total* MP4 length via Content-Range.
// Servers may ignore Range. Never read an unbounded response into memory.
async function sampleFile(
  url: string, signal: AbortSignal, info: StreamInfo, missing: () => void
) {
  const start = performance.now();
  const response = await fetch(url, { headers: { Range: 'bytes=0-65535' }, credentials: 'omit', signal });
  if (signal.aborted) return;
  info.pingTime = Math.max(1, Math.round(performance.now() - start));
  if (response.status === 404 || response.status === 410) {
    missing();
    return;
  }
  const range = response.headers.get('content-range')?.match(/^bytes 0-(\d+)\/(\d+)$/i);
  const length = response.status === 206 ? Number(range?.[2])
    : response.status === 200 ? Number(response.headers.get('content-length')) : 0;
  if (response.status !== 206 || !range || Number(range[1]) > 65535 || !response.body) {
    void response.body?.cancel().catch(() => {});
  } else {
    const reader = response.body.getReader();
    let bytes = 0;
    try {
      while (bytes < 65536 && !signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
      }
      if (!signal.aborted && bytes === Number(range[1]) + 1) transferSample(info, bytes, performance.now() - start);
    } finally {
      void reader.cancel().catch(() => {});
    }
  }
  return Number.isSafeInteger(length) && length > 0 ? length : undefined;
}

// File size and segment duration estimate media bitrate. Transfer speed is
// independent. Metadata or a successful HTTP response alone is never a pass.
export async function probeStream(
  url: string, signal: AbortSignal, onDuration?: (seconds: number) => void
): Promise<StreamInfo> {
  signal.throwIfAborted();
  const info: StreamInfo = { status: 'unknown', quality: '未知', loadSpeed: '未知', pingTime: 0 };
  if (!/^https?:\/\//i.test(url)) return { ...info, status: 'invalid' };

  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    const controller = new AbortController();
    const start = performance.now();
    let hls: Hls | undefined;
    let fileLength: number | undefined;
    let finished = false;
    let fileStatus: StreamInfo['status'] | undefined;
    let sizeReady = false;
    let missing = false;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const timeout = setTimeout(() => finish(fileStatus ?? 'unknown'), 4000);
    const cancel = () => finish('unknown');

    function releaseVideo() {
      video.onerror = null;
      video.onloadeddata = null;
      hls?.destroy();
      video.removeAttribute?.('src');
      video.load?.();
      video.remove();
    }

    function finish(status: StreamInfo['status']) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearTimeout(grace);
      signal.removeEventListener('abort', cancel);
      controller.abort();
      if (!fileStatus) releaseVideo();
      if (fileLength && info.duration) info.bitrateMbps = fileLength * 8 / info.duration / 1e6;
      if (signal.aborted) reject(signal.reason);
      else resolve({ ...info, status });
    }

    // The media decoder and range request race. A decoded frame wins even
    // when a server rejects the extra range request. Stop buffering immediately.
    function settleFile(status?: StreamInfo['status']) {
      if (finished) return;
      if (status && !fileStatus) {
        fileStatus = status;
        releaseVideo();
      }
      const outcome = fileStatus === 'ok' ? 'ok' : missing ? 'invalid' : fileStatus;
      if (!outcome) return;
      if (fileStatus && sizeReady) finish(outcome);
      else grace ??= setTimeout(() => finish(outcome), 220);
    }

    signal.addEventListener('abort', cancel, { once: true });
    video.onerror = () => {
      const status = video.error?.code === 3 ? 'invalid' : 'unknown';
      if (hls) finish(status);
      else settleFile(status);
    };
    video.onloadeddata = () => {
      if (finished || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return;
      const width = video.videoWidth;
      info.width = width;
      info.quality = width >= 3840 ? '4K' : width >= 2560 ? '2K' :
        width >= 1920 ? '1080p' : width >= 1280 ? '720p' :
        width >= 854 ? '480p' : 'SD';
      if (!hls && Number.isFinite(video.duration) && video.duration > 0) {
        info.duration = video.duration;
      }
      if (hls) finish('ok');
      else settleFile('ok');
    };
    try {
      if (!/\.m3u8(?:[?#]|$)/i.test(url)) {
        void sampleFile(url, controller.signal, info, () => { missing = true; }).then(size => {
          fileLength = size;
        }).catch(() => { /* Servers may block Range and cross-origin reads. */ }).finally(() => {
          sizeReady = true;
          settleFile();
        });
        video.src = url;
        return;
      }
      const noRetry = { default: {
        maxTimeToFirstByteMs: 4000, maxLoadTimeMs: 4000, timeoutRetry: null, errorRetry: null,
      } };
      hls = new Hls({
        maxBufferLength: 1, maxMaxBufferLength: 1,
        manifestLoadPolicy: noRetry, playlistLoadPolicy: noRetry, fragLoadPolicy: noRetry, keyLoadPolicy: noRetry,
      });
      hls.on(Hls.Events.MANIFEST_LOADED, () => {
        info.pingTime = Math.max(1, Math.round(performance.now() - start));
      });
      hls.on(Hls.Events.LEVEL_LOADED, (_event, { details }) => {
        if (finished || details.live !== false) return;
        const seconds = Math.round(details.totalduration);
        if (Number.isFinite(seconds) && seconds > 0) {
          info.duration = seconds;
          onDuration?.(seconds);
        }
      });
      hls.on(Hls.Events.FRAG_LOADED, (_event, { frag, part, payload }) => {
        if (finished || info.bitrateMbps || frag.sn === 'initSegment' || frag.type !== 'main') return;
        const sample = part || frag;
        const { start, end } = sample.stats.loading;
        transferSample(info, payload.byteLength, end - start);
        if (payload.byteLength && Number.isFinite(sample.duration) && sample.duration > 0) {
          info.bitrateMbps = payload.byteLength * 8 / sample.duration / 1e6;
        }
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        const code = data.response?.code ?? data.networkDetails?.status;
        if (!data.fatal && !(data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR &&
          (code === 404 || code === 410))) return;
        const invalid = code === 404 || code === 410 ||
          [Hls.ErrorDetails.MANIFEST_PARSING_ERROR, Hls.ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR,
            Hls.ErrorDetails.LEVEL_EMPTY_ERROR, Hls.ErrorDetails.FRAG_PARSING_ERROR].includes(data.details);
        finish(invalid ? 'invalid' : 'unknown');
      });
      hls.loadSource(url);
      hls.attachMedia(video);
    } catch {
      finish('unknown');
    }
  });
}

export async function getVideoResolutionFromM3u8(
  m3u8Url: string, signal?: AbortSignal, onDuration?: (seconds: number) => void
) {
  const info = await probeStream(m3u8Url, signal || new AbortController().signal, onDuration);
  if (info.status !== 'ok') throw new Error(info.status === 'invalid' ? '视频地址失效' : '视频测速未完成');
  return info;
}
