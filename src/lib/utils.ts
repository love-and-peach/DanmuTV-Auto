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

/**
 * 从m3u8地址获取视频质量等级和网络信息
 * @param m3u8Url m3u8播放列表的URL
 * @returns Promise<{quality: string, loadSpeed: string, pingTime: number}> 视频质量等级和网络信息
 */
export async function getVideoResolutionFromM3u8(
  m3u8Url: string, signal?: AbortSignal, onDuration?: (seconds: number) => void
): Promise<{
  quality: string;
  loadSpeed: string;
  pingTime: number;
}> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'metadata';
    const hls = new Hls({ maxBufferLength: 1, maxMaxBufferLength: 1 });
    const start = performance.now();
    let pingTime = 0;
    let speed = '';
    let metadata = false;
    let finished = false;
    const timeout = setTimeout(() => finish(new Error('视频测速超时')), 4000);
    const cancel = () => finish(signal?.reason || new Error('测速取消'));

    function finish(error?: unknown) {
      if (finished || (!error && (!metadata || !speed))) return;
      finished = true;
      const width = video.videoWidth;
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
      video.onerror = null;
      video.onloadedmetadata = null;
      hls.destroy();
      video.remove();
      if (error) {
        reject(error);
        return;
      }
      const quality = width >= 3840 ? '4K' : width >= 2560 ? '2K' :
        width >= 1920 ? '1080p' : width >= 1280 ? '720p' :
        width >= 854 ? '480p' : width ? 'SD' : '未知';
      resolve({ quality, loadSpeed: speed, pingTime });
    }

    signal?.addEventListener('abort', cancel, { once: true });
    video.onerror = () => finish(new Error('无法读取视频信息'));
    video.onloadedmetadata = () => {
      metadata = true;
      finish();
    };
    // Measure the manifest request already made by HLS. A separate HEAD may
    // hang, be rejected, or outlive the view that initiated the probe.
    hls.on(Hls.Events.MANIFEST_LOADED, () => {
      pingTime = Math.max(1, Math.round(performance.now() - start));
    });
    // A VOD playlist may arrive even when the first fragment misses the
    // speed-test deadline. Live playlist lengths are only a sliding window.
    hls.on(Hls.Events.LEVEL_LOADED, (_event, { details }) => {
      if (finished || details.live !== false) return;
      const seconds = Math.round(details.totalduration);
      if (Number.isFinite(seconds) && seconds > 0) onDuration?.(seconds);
    });
    hls.on(Hls.Events.FRAG_LOADED, (_event, data) => {
      if (speed) return;
      const { start, end } = data.frag.stats.loading;
      const kb = data.payload.byteLength / 1024;
      const kbps = kb * 1000 / Math.max(1, end - start);
      speed = kbps >= 1024 ? `${(kbps / 1024).toFixed(1)} MB/s` : `${kbps.toFixed(1)} KB/s`;
      finish();
    });
    hls.on(Hls.Events.ERROR, (_event, data) => {
      if (data.fatal) finish(new Error(`HLS 加载失败 ${data.type}`));
    });
    try {
      hls.loadSource(m3u8Url);
      hls.attachMedia(video);
    } catch (error) {
      finish(error);
    }
  });
}
