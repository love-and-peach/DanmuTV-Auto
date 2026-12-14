/* eslint-disable @typescript-eslint/ban-ts-comment, @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console, @next/next/no-img-element */

'use client';

// 添加全局错误处理,捕获模块加载时的错误
if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    console.error('[Global Error]', event.error);
  });
  window.addEventListener('unhandledrejection', (event) => {
    console.error('[Unhandled Rejection]', event.reason);
  });
}

// 动态导入客户端依赖,避免服务器端编译错误
// import Artplayer from 'artplayer';
// import artplayerPluginDanmuku from 'artplayer-plugin-danmuku';
// import Hls from 'hls.js';

import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Heart,
  X,
} from 'lucide-react';
import { followTencent } from '@/lib/online-comments';
import { episodeForMatch, replaceComments, sampleComments, timedComments } from '@/lib/danmaku-queue';
import { useRouter, useSearchParams } from 'next/navigation';
import React, {
  type PointerEvent as ReactPointerEvent,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  deleteFavorite,
  deleteSkipConfig,
  generateStorageKey,
  getAllPlayRecords,
  getSkipConfig,
  isFavorited,
  saveFavorite,
  savePlayRecord,
  saveSkipConfig,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { searchFromAllSources, getVideoDetail, toSearchResult } from '@/lib/client-search';
import { matchesWork, sameCatalogTitle } from '@/lib/search-ranking';
import { episodeLabel, formatMedia, mergeMedia, summarizeMedia } from '@/lib/media-language';
import { createPlaySession, createSkipGuard, speedOptions, shouldUseSavedComments } from '@/lib/play-session';
import { useWatchTools } from '@/components/WatchTools';
import { pickResumeStream, readLanguage, resolveResume, withLanguage } from '@/lib/continue-watching';
import { alternateEdition, collectPlaySources } from '@/lib/play-sources';
import { rankStreams } from '@/lib/stream-ranking';
import { checks, measurements, urlsFor } from '@/lib/stream-checks';
import { watchProgress } from '@/lib/stream-cache';
import { bindFullscreen, createSeekUndo, playerShortcut, seekDestination } from '@/lib/player-controls';
import { SearchResult } from '@/lib/types';
import { type StreamInfo, processImageUrl } from '@/lib/utils';

import EpisodeSelector from '@/components/EpisodeSelector';
import { triggerGlobalError } from '@/components/GlobalErrorIndicator';
import PageLayout from '@/components/PageLayout';

// 扩展 HTMLVideoElement 类型以支持 hls 属性
declare global {
  interface HTMLVideoElement {
    hls?: any;
  }
}

function PlayPageClient() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // -----------------------------------------------------------------------------
  // 动态导入客户端库
  // -----------------------------------------------------------------------------
  const [Artplayer, setArtplayer] = useState<any>(null);
  const [Hls, setHls] = useState<any>(null);
  const [artplayerPluginDanmuku, setArtplayerPluginDanmuku] = useState<any>(null);

  useEffect(() => {
    // 动态导入客户端依赖,避免服务器端编译错误
    Promise.all([
      import('artplayer'),
      import('hls.js'),
      import('artplayer-plugin-danmuku'),
    ]).then(([artplayerModule, hlsModule, danmukuModule]) => {
      setArtplayer(() => artplayerModule.default);
      setHls(() => hlsModule.default);
      setArtplayerPluginDanmuku(() => danmukuModule.default);
      console.log('[DynamicImport] 客户端库加载完成');
    }).catch((err) => {
      console.error('[DynamicImport] 加载失败:', err);
      setError('播放器库加载失败,请刷新页面重试');
    });
  }, []);

  // -----------------------------------------------------------------------------
  // 状态变量（State）
  // -----------------------------------------------------------------------------
  const [loading, setLoading] = useState(true);
  const [loadingStage, setLoadingStage] = useState<
    'searching' | 'preferring' | 'fetching' | 'ready'
  >('searching');
  const [loadingMessage, setLoadingMessage] = useState('正在搜索播放源...');
  const [error, setError] = useState<string | null>(null);
  const [playing, setDetail] = useState<SearchResult | null>(null);
  const [availableSources, setAvailableSources] = useState<SearchResult[]>([]);
  // Late search results may fill in language labels but must never change a running URL.
  const detail = useMemo(() => {
    if (!playing) return null;
    const row = availableSources.find(item => item.source === playing.source && item.id === playing.id);
    return row && row !== playing ? mergeMedia(playing, row) : playing;
  }, [playing, availableSources]);

  // 收藏状态
  const [favorited, setFavorited] = useState(false);

  // 跳过片头片尾配置
  const skipConfigRef = useRef({ enable: false, intro_time: 0, outro_time: 0 });
  const skipRevision = useRef(0);

  const skipGuard = useRef(createSkipGuard());

  // 去广告开关（从 localStorage 继承，默认 true）
  const [blockAdEnabled, setBlockAdEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const v = localStorage.getItem('enable_blockad');
      if (v !== null) return v === 'true';
    }
    return true;
  });
  const blockAdEnabledRef = useRef(blockAdEnabled);
  useEffect(() => {
    blockAdEnabledRef.current = blockAdEnabled;
  }, [blockAdEnabled]);

  // 视频基本信息
  const [videoTitle, setVideoTitle] = useState(searchParams.get('title') || '');
  const [videoYear, setVideoYear] = useState(searchParams.get('year') || '');
  const [videoCover, setVideoCover] = useState('');
  // 当前源和ID
  const [currentSource, setCurrentSource] = useState(
    searchParams.get('source') || ''
  );
  const [currentId, setCurrentId] = useState(searchParams.get('id') || '');

  // 搜索所需信息
  const [searchTitle] = useState(searchParams.get('stitle') || '');
  const [searchType] = useState(searchParams.get('stype') || '');

  // 是否需要优选
  const needPrefer = searchParams.get('prefer') === 'true';
  // 集数相关
  const [currentEpisodeIndex, setCurrentEpisodeIndex] = useState(0);

  const currentSourceRef = useRef(currentSource);
  const currentIdRef = useRef(currentId);
  const videoTitleRef = useRef(videoTitle);
  const videoYearRef = useRef(videoYear);
  const detailRef = useRef<SearchResult | null>(detail);
  const currentEpisodeIndexRef = useRef(currentEpisodeIndex);

  // 同步最新值到 refs
  useEffect(() => {
    currentSourceRef.current = currentSource;
    currentIdRef.current = currentId;
    detailRef.current = detail;
    currentEpisodeIndexRef.current = currentEpisodeIndex;
    videoTitleRef.current = videoTitle;
    videoYearRef.current = videoYear;
  }, [
    currentSource,
    currentId,
    detail,
    currentEpisodeIndex,
    videoTitle,
    videoYear,
  ]);

  // Keep the URL and the identity used for progress writes in the same render.
  const videoUrl = detail?.episodes[currentEpisodeIndex] || '';

  // 弹幕相关状态
  const offsetRef = useRef(0);
  const danmakuPluginRef = useRef<any>(null);
  const danmakuFileRef = useRef<File | null>(null); // 存储本地弹幕文件
  const danmakuFilesRef = useRef<File[]>([]); // 存储批量上传的弹幕文件
  const [danmakuFilesList, setDanmakuFilesList] = useState<File[]>([]); // 用于UI显示
  // 弹幕高级加载面板
  const [danmakuPanelOpen, setDanmakuPanelOpen] = useState(false);
  type DanmakuSourceType =
    | 'bv'
    | 'link'
    | 'season_id'
    | 'media_id'
    | 'ep_id'
    | 'cid'
    | 'local';
  const [danmakuSourceType, setDanmakuSourceType] =
    useState<DanmakuSourceType>('link');
  const [danmakuInput, setDanmakuInput] = useState('');
  const [danmakuEp, setDanmakuEp] = useState<number>(1); // season/media 专用（1基）
  const [danmakuP, setDanmakuP] = useState<number>(1); // BV 分P（1基）
  const [danmakuLoading, setDanmakuLoading] = useState(false);
  const [danmakuMsg, setDanmakuMsg] = useState<string | null>(null);
  
  // 弹幕多源管理
  interface LoadedDanmakuSource {
    id: string;
    type: DanmakuSourceType;
    label: string; // 显示名称（链接/文件名）
    count: number; // 弹幕数量
    data: any[]; // 弹幕数据
  }
  
  // 从 localStorage 恢复弹幕源
  const [loadedDanmakuSources, setLoadedDanmakuSources] = useState<LoadedDanmakuSource[]>([]);
  
  const [danmakuApplied, setDanmakuApplied] = useState(false); // 标记弹幕是否已应用到播放器
  
  // 获取当前视频的弹幕源存储key
  const getDanmakuSourcesKey = () => {
    const source = currentSource || searchParams.get('source');
    const id = currentId || searchParams.get('id');
    if (!source || !id) {
      return 'loaded_danmaku_sources_default';
    }
    const base = `loaded_danmaku_sources_${source}_${id}`;
    return currentEpisodeIndex ? `${base}_ep${currentEpisodeIndex+1}` : base;
  };
  const sourceKey = getDanmakuSourcesKey();
  const [autoOverride, setAutoOverride] = useState('');
  const [batchCount, setBatchCount] = useState(0);
  const [batchEnabled, setBatchEnabled] = useState(true);
  const [restoredKey, setRestoredKey] = useState('');
  const uploadRef = useRef<AbortController | null>(null);
  const sourcesRef = useRef<LoadedDanmakuSource[]>([]);

  // 保存弹幕源到 localStorage
  const saveLoadedDanmakuSources = (sources: LoadedDanmakuSource[]) => {
    try {
      if (typeof window !== 'undefined') {
        const key = getDanmakuSourcesKey();
        localStorage.setItem(key, JSON.stringify(sources));
        console.log(`[danmaku] 已保存弹幕源到 localStorage (${key}):`, sources.length);
      }
    } catch (e) {
      console.warn('[danmaku] 保存弹幕源失败:', e);
    }
  };
  
  // 删除已加载的弹幕源
  const removeDanmakuSource = (sourceId: string) => {
    const newSources = loadedDanmakuSources.filter(s => s.id !== sourceId);
    sourcesRef.current = newSources;
    setLoadedDanmakuSources(newSources);
    setDanmakuApplied(false);
    saveLoadedDanmakuSources(newSources);
  };
  
  // Do not apply the previous episode's saved list while the new key is loading.
  useEffect(() => {
    const controller = new AbortController();
    uploadRef.current = controller;
    let sources: LoadedDanmakuSource[] = [];
    try {
      const saved = JSON.parse(localStorage.getItem(sourceKey) || '[]');
      if (Array.isArray(saved)) {
        sources = saved.filter(s => s && typeof s.label === 'string' && Array.isArray(s.data))
          .map(s => ({ ...s, count: s.data.length }));
      }
    } catch (err) {
      console.warn('[danmaku] 无法恢复本集弹幕源', err);
    }
    setAutoOverride('');
    setBatchCount(loadBatchDanmakuConfig()?.files.length || 0);
    try {
      setBatchEnabled(localStorage.getItem(`danmaku_batch_disabled_${getSeriesKey()}`) !== 'true');
    } catch { setBatchEnabled(true); }
    sourcesRef.current = sources;
    setLoadedDanmakuSources(sources);
    setRestoredKey(sourceKey);
    setDanmakuApplied(false);
    setDanmakuLoading(false);
    setDanmakuMsg(null);
    danmakuFilesRef.current = [];
    danmakuFileRef.current = null;
    setDanmakuFilesList([]);
    return () => controller.abort();
  }, [sourceKey]);

  const appendSource = (source: LoadedDanmakuSource, signal?: AbortSignal) => {
    if (!signal || signal.aborted) return;
    setAutoOverride('');
    const sources = [...sourcesRef.current, source];
    sourcesRef.current = sources;
    setLoadedDanmakuSources(sources);
    setDanmakuApplied(false);
    saveLoadedDanmakuSources(sources);
  };
  
  // 拖放弹幕文件加载功能
  useEffect(() => {
    const handleDragOver = (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const handleDrop = async (e: DragEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const files = e.dataTransfer?.files;
      if (!files || files.length === 0) return;

      const file = files[0];
      const fileName = file.name.toLowerCase();
      
      // 检查文件格式
      const supportedFormats = ['.xml', '.ass', '.json'];
      const isSupported = supportedFormats.some(ext => fileName.endsWith(ext));
      
      if (!isSupported) {
        showPlayerNotice(`不支持的文件格式，仅支持 ${supportedFormats.join(', ')} 格式`, 3000);
        return;
      }

      const signal = uploadRef.current?.signal;
      try {
        showPlayerNotice(`正在加载弹幕文件: ${file.name}`, 2000);
        
        // 读取文件内容
        const text = await file.text();
        const data = await fetchDanmakuFromText(text);
        if (signal?.aborted) return;
        // 添加到弹幕源列表
        const newSource: LoadedDanmakuSource = {
          id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
          type: 'local',
          label: file.name,
          count: data.length,
          data: data,
        };
        
        appendSource(newSource, signal);
        
        showPlayerNotice(`已添加弹幕文件: ${file.name} (${data.length}条)`, 2500);
        console.log('[danmaku] 通过拖放添加弹幕文件:', file.name, data.length);
      } catch (e: any) {
        console.error('[danmaku] 拖放加载弹幕失败:', e);
        showPlayerNotice(`加载失败: ${e.message || '未知错误'}`, 3000);
      }
    };

    // 添加到 document 以捕获整个页面的拖放
    document.addEventListener('dragover', handleDragOver);
    document.addEventListener('drop', handleDrop);

    return () => {
      document.removeEventListener('dragover', handleDragOver);
      document.removeEventListener('drop', handleDrop);
    };
  }, [sourceKey]);
  
  // 弹幕优化：密度限制与关键词屏蔽
  const [danmakuLimitPerSec, setDanmakuLimitPerSec] = useState<number>(() => {
    try {
      const v =
        typeof window !== 'undefined'
          ? localStorage.getItem('danmaku_limit_per_sec')
          : null;
      const n = v ? Number(v) : 50; // 默认 50 条/秒
      return Number.isFinite(n) && n >= 0 ? n : 50;
    } catch {
      return 50;
    }
  });
  const [danmakuKeywords, setDanmakuKeywords] = useState<string>(() => {
    try {
      return typeof window !== 'undefined'
        ? localStorage.getItem('danmaku_keywords') || ''
        : '';
    } catch {
      return '';
    }
  });
  
  // 弹幕性能优化：最大数量限制
  const [danmakuMaxTotal, setDanmakuMaxTotal] = useState<number>(() => {
    try {
      const v = typeof window !== 'undefined'
        ? localStorage.getItem('danmaku_max_total')
        : null;
      const n = v ? Number(v) : 20000; // 默认最多2万条
      return Number.isSafeInteger(n) && n >= 0 ? n : 20000;
    } catch {
      return 20000;
    }
  });
  
  // 弹幕合并开关
  const [danmakuMergeEnabled, setDanmakuMergeEnabled] = useState<boolean>(() => {
    try {
      const v = typeof window !== 'undefined'
        ? localStorage.getItem('danmaku_merge_enabled')
        : null;
      return v === 'true';
    } catch {
      return false;
    }
  });
  const [danmakuMergeWindow, setDanmakuMergeWindow] = useState<number>(() => {
    try {
      const v = typeof window !== 'undefined'
        ? localStorage.getItem('danmaku_merge_window')
        : null;
      const n = v ? Number(v) : 5; // 默认5秒窗口
      return Number.isFinite(n) && n > 0 ? n : 5;
    } catch {
      return 5;
    }
  });
  // Menu callbacks persist across renders. Always read the latest preferences.
  const preferences = useRef({ keywords: danmakuKeywords, limit: danmakuLimitPerSec,
    maximum: danmakuMaxTotal, merge: danmakuMergeEnabled, window: danmakuMergeWindow });
  const lastDanmakuDataRef = useRef<any[] | null>(null);

  // 弹幕加载历史记录
  type DanmakuHistory = {
    type: DanmakuSourceType;
    value: string; // cid/bv/season_id/media_id 或 url
    ep?: number; // season/media 的集数
    p?: number; // BV 的分P
    timestamp: number;
  };

  // 剧集弹幕配置（按剧保存 season_id/media_id）
  type SeriesDanmakuConfig = {
    type: 'season_id' | 'media_id';
    value: string;
    timestamp: number;
  };

  // 获取当前剧集的唯一标识（用于剧集弹幕配置）
  const getSeriesKey = (): string | null => {
    // 优先使用 site_id + detail_id（来自详情页的播放）
    const siteId = searchParams.get('site_id');
    const detailId = searchParams.get('detail_id');
    if (siteId && detailId) {
      return `series_${siteId}_${detailId}`;
    }

    // 其次使用 source + id（直接播放页面）
    const source = currentSource || searchParams.get('source');
    const id = currentId || searchParams.get('id');
    if (source && id) {
      return `series_${source}_${id}`;
    }

    // 无法确定剧集标识
    return null;
  };

  // 获取当前播放的集数（从 URL 或 state）
  const getCurrentEpisode = (): number => {
    // 从当前播放的集数索引获取（1-based）
    return currentEpisodeIndex + 1;
  };

  // 获取当前视频的唯一标识（用于保存弹幕历史）
  const getVideoKey = (): string => {
    // 优先使用 source_id（如果有的话）
    const sourceId = searchParams.get('source_id');
    if (sourceId) return `source_${sourceId}`;

    // 其次使用 site_id + detail_id（来自详情页）
    const siteId = searchParams.get('site_id');
    const detailId = searchParams.get('detail_id');
    if (siteId && detailId) {
      const episode = getCurrentEpisode();
      return `site_${siteId}_${detailId}_ep${episode}`;
    }

    // 再次使用 source + id（直接播放页面）
    const source = currentSource || searchParams.get('source');
    const id = currentId || searchParams.get('id');
    if (source && id) {
      const episode = getCurrentEpisode();
      return `video_${source}_${id}_ep${episode}`;
    }

    // 兜底使用视频标题（如果有的话）
    if (videoTitle) {
      return `title_${videoTitle.replace(/[^a-zA-Z0-9\u4e00-\u9fa5]/g, '_')}`;
    }

    // 最后兜底
    return `video_${Date.now()}`;
  };

  // 保存剧集弹幕配置（season_id/media_id）
  const saveSeriesDanmakuConfig = (
    type: 'season_id' | 'media_id',
    value: string
  ) => {
    try {
      const seriesKey = getSeriesKey();
      if (!seriesKey) {
        console.log('[danmaku] 无法确定剧集标识，不保存剧集配置');
        return;
      }
      const config: SeriesDanmakuConfig = {
        type,
        value,
        timestamp: Date.now(),
      };
      localStorage.setItem(
        `danmaku_series_${seriesKey}`,
        JSON.stringify(config)
      );
      console.log('[danmaku] 已保存剧集弹幕配置', { seriesKey, config });
    } catch (e) {
      console.warn('[danmaku] 保存剧集弹幕配置失败', e);
    }
  };

  // 读取剧集弹幕配置
  const loadSeriesDanmakuConfig = (): SeriesDanmakuConfig | null => {
    try {
      const seriesKey = getSeriesKey();
      if (!seriesKey) return null;
      const stored = localStorage.getItem(`danmaku_series_${seriesKey}`);
      if (!stored) return null;
      const config = JSON.parse(stored) as SeriesDanmakuConfig;
      console.log('[danmaku] 读取到剧集弹幕配置', { seriesKey, config });
      return config;
    } catch (e) {
      console.warn('[danmaku] 读取剧集弹幕配置失败', e);
      return null;
    }
  };

  // 保存弹幕加载历史
  const saveDanmakuHistory = (
    type: DanmakuSourceType,
    value: string,
    ep?: number,
    p?: number
  ) => {
    try {
      const key = getVideoKey();
      const history: DanmakuHistory = {
        type,
        value,
        ep,
        p,
        timestamp: Date.now(),
      };
      localStorage.setItem(`danmaku_history_${key}`, JSON.stringify(history));
      console.log('[danmaku] 已保存加载历史', { key, history });

      // 如果是剧集类型，同时保存剧集配置
      if (type === 'season_id' || type === 'media_id') {
        saveSeriesDanmakuConfig(type, value);
      } else if (type === 'link') {
        // 尝试从 link 中提取 season_id 或 media_id
        const ssMatch = value.match(/\/ss(\d+)/);
        const mdMatch = value.match(/\/md(\d+)/);
        if (ssMatch) {
          saveSeriesDanmakuConfig('season_id', ssMatch[1]);
        } else if (mdMatch) {
          saveSeriesDanmakuConfig('media_id', mdMatch[1]);
        }
      }
    } catch (e) {
      console.warn('[danmaku] 保存加载历史失败', e);
    }
  };

  // 读取弹幕加载历史
  const loadDanmakuHistory = (): DanmakuHistory | null => {
    try {
      const key = getVideoKey();
      const stored = localStorage.getItem(`danmaku_history_${key}`);
      if (!stored) return null;
      const history = JSON.parse(stored) as DanmakuHistory;
      console.log('[danmaku] 读取到加载历史', { key, history });
      return history;
    } catch (e) {
      console.warn('[danmaku] 读取加载历史失败', e);
      return null;
    }
  };

  // 保存批量弹幕配置(用于多文件上传)
  interface BatchDanmakuConfig {
    files: { name: string; content: string }[];
    timestamp: number;
  }
  
  const saveBatchDanmakuConfig = async (files: File[], signal: AbortSignal) => {
    try {
      const seriesKey = getSeriesKey();
      if (!seriesKey) {
        throw new Error('无法确定剧集标识');
      }
      
      // 读取所有文件内容
      const fileContents = await Promise.all(
        files.map(async (file) => ({
          name: file.name,
          content: await file.text(),
        }))
      );
      
      signal.throwIfAborted();
      for (const file of fileContents) {
        if (!timedComments(parseDanmakuText(file.content), 0).length) {
          throw new Error('未找到有效弹幕：' + file.name);
        }
      }
      const config: BatchDanmakuConfig = {
        files: fileContents,
        timestamp: Date.now(),
      };
      
      localStorage.setItem(
        `danmaku_batch_${seriesKey}`,
        JSON.stringify(config)
      );
      localStorage.removeItem(`danmaku_batch_disabled_${seriesKey}`);
      setBatchCount(files.length);
      setBatchEnabled(true);
      setAutoOverride('');
    } catch (e) {
      console.warn('[danmaku] 保存批量弹幕配置失败', e);
      throw e;
    }
  };
  
  // 读取批量弹幕配置
  const loadBatchDanmakuConfig = (): BatchDanmakuConfig | null => {
    try {
      const seriesKey = getSeriesKey();
      if (!seriesKey) return null;
      const stored = localStorage.getItem(`danmaku_batch_${seriesKey}`);
      if (!stored) return null;
      const config = JSON.parse(stored) as BatchDanmakuConfig;
      // 验证配置结构
      if (!config || !Array.isArray(config.files)) {
        console.warn('[danmaku] 批量弹幕配置格式无效');
        return null;
      }
      console.log('[danmaku] 读取到批量弹幕配置', { seriesKey, count: config.files.length });
      return config;
    } catch (e) {
      console.warn('[danmaku] 读取批量弹幕配置失败', e);
      return null;
    }
  };

  // 构造弹幕过滤器：关键词屏蔽 + 每秒密度限制
  const buildDanmakuFilter = (keywords?: string, limitPerSec?: number) => {
    const kw = (keywords ?? danmakuKeywords ?? '')
      .split(/[,\n;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const kwSet = new Set(kw);
    const limit = Number(limitPerSec ?? danmakuLimitPerSec) || 0; // 0 表示不限
    const perSecondCounter = new Map<number, number>();

    return (item: any) => {
      if (!item || !item.text) return false;
      // 关键词过滤
      if (kwSet.size > 0) {
        const textLower = String(item.text).toLowerCase();
        let blocked = false;
        kwSet.forEach((k) => {
          if (!blocked && k && textLower.includes(k)) blocked = true;
        });
        if (blocked) return false;
      }
      // 密度限制（按弹幕出现时间的秒粒度）
      if (limit > 0) {
        const sec = Math.max(0, Math.floor(Number(item.time) || 0));
        const c = (perSecondCounter.get(sec) || 0) + 1;
        perSecondCounter.set(sec, c);
        if (c > limit) return false;
      }
      return true;
    };
  };

  // 获取弹幕插件实例（兼容不同安装方式）
  const getDanmakuPlugin = (): any | null => {
    const direct = danmakuPluginRef.current;
    if (direct && typeof direct.load === 'function') return direct;
    const art: any = artPlayerRef.current as any;
    if (art && art.plugins) {
      const plugins = art.plugins;

      // 优先检查常见路径: plugins.artplayerPluginDanmuku
      if (
        plugins.artplayerPluginDanmuku &&
        typeof plugins.artplayerPluginDanmuku.load === 'function'
      ) {
        return plugins.artplayerPluginDanmuku;
      }

      // 递归查找 plugins 下所有对象，防止循环引用
      const findDanmaku = (obj: any, visited = new Set()): any | null => {
        if (!obj || typeof obj !== 'object') return null;
        if (visited.has(obj)) return null;
        visited.add(obj);
        // 只要求 load 方法存在
        if (typeof obj.load === 'function') {
          return obj;
        }
        for (const key of Object.keys(obj)) {
          const val = obj[key];
          if (val && typeof val === 'object') {
            const found = findDanmaku(val, visited);
            if (found) return found;
          }
        }
        return null;
      };
      // 先查 plugins 自身
      const found = findDanmaku(plugins);
      if (found) return found;

      // 再查 plugins 的每个 key
      if (Array.isArray(plugins)) {
        for (const cand of plugins) {
          const found = findDanmaku(cand);
          if (found) return found;
        }
      } else if (typeof plugins === 'object') {
        for (const key of Object.keys(plugins)) {
          const cand = plugins[key];
          const found = findDanmaku(cand);
          if (found) return found;
        }
      }
    }
    return null;
  };

  const showPlayerNotice = (text: string, duration = 2400) => {
    try {
      const art: any = artPlayerRef.current as any;
      if (!art) return;
      // 方式一：函数形式
      const fn = art.notice?.show;
      if (typeof fn === 'function') {
        try {
          fn.call(art.notice, text, duration);
          return;
        } catch {
          // ignore
        }
      }
      // 方式二：属性赋值（某些版本是 setter）
      try {
        if (art.notice && 'show' in art.notice) {
          (art.notice as any).show = text;
          return;
        }
      } catch {
        // ignore
      }
      // 方式三：DOM 兜底层
      const host: HTMLElement | null = (artRef.current as any) || null;
      if (!host) return;
      let el = host.querySelector('.danmaku-toast') as HTMLElement | null;
      if (!el) {
        el = document.createElement('div');
        el.className = 'danmaku-toast';
        Object.assign(el.style, {
          position: 'absolute',
          left: '12px',
          top: '12px',
          zIndex: '100000',
          background: 'rgba(0,0,0,0.65)',
          color: '#fff',
          padding: '6px 10px',
          borderRadius: '8px',
          fontSize: '12px',
          pointerEvents: 'none',
          transition: 'opacity .2s ease',
          opacity: '0',
          maxWidth: '70%',
        } as CSSStyleDeclaration);
        const computed = window.getComputedStyle(host);
        if (computed.position === 'static') {
          host.style.position = 'relative';
        }
        host.appendChild(el);
      }
      el.textContent = text;
      el.style.opacity = '1';
      // @ts-ignore 临时属性存放计时器
      window.clearTimeout(el._hideTimer);
      // @ts-ignore
      el._hideTimer = window.setTimeout(() => {
        if (el) el.style.opacity = '0';
      }, duration);
    } catch {
      // ignore
    }
  };

  // 自定义输入对话框(替代 prompt,因为 Electron 不支持 prompt)
  const showInputDialog = (message: string, defaultValue: string = ''): Promise<string | null> => {
    fullscreenControl.current?.exit();
    return new Promise((resolve) => {
      // 创建对话框遮罩
      const overlay = document.createElement('div');
      overlay.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: rgba(0, 0, 0, 0.7);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 999999;
      `;

      // 创建对话框
      const dialog = document.createElement('div');
      dialog.style.cssText = `
        background: #2a2a2a;
        border-radius: 8px;
        padding: 24px;
        min-width: 400px;
        max-width: 600px;
        box-shadow: 0 4px 20px rgba(0, 0, 0, 0.5);
      `;

      // 创建消息文本
      const messageEl = document.createElement('div');
      messageEl.style.cssText = `
        color: #fff;
        font-size: 14px;
        margin-bottom: 16px;
        white-space: pre-wrap;
        line-height: 1.5;
      `;
      messageEl.textContent = message;

      // 创建输入框
      const input = document.createElement('textarea');
      input.value = defaultValue;
      input.style.cssText = `
        width: 100%;
        padding: 8px 12px;
        background: #1a1a1a;
        border: 1px solid #444;
        border-radius: 4px;
        color: #fff;
        font-size: 14px;
        font-family: inherit;
        resize: vertical;
        min-height: 60px;
        box-sizing: border-box;
        outline: none;
      `;
      input.addEventListener('focus', () => {
        input.style.borderColor = '#3b82f6';
      });
      input.addEventListener('blur', () => {
        input.style.borderColor = '#444';
      });

      // 创建按钮容器
      const buttons = document.createElement('div');
      buttons.style.cssText = `
        display: flex;
        justify-content: flex-end;
        gap: 12px;
        margin-top: 16px;
      `;

      // 取消按钮
      const cancelBtn = document.createElement('button');
      cancelBtn.textContent = '取消';
      cancelBtn.style.cssText = `
        padding: 8px 16px;
        background: #444;
        border: none;
        border-radius: 4px;
        color: #fff;
        font-size: 14px;
        cursor: pointer;
        transition: background 0.2s;
      `;
      cancelBtn.addEventListener('mouseenter', () => {
        cancelBtn.style.background = '#555';
      });
      cancelBtn.addEventListener('mouseleave', () => {
        cancelBtn.style.background = '#444';
      });
      cancelBtn.addEventListener('click', () => {
        document.body.removeChild(overlay);
        resolve(null);
      });

      // 确定按钮
      const confirmBtn = document.createElement('button');
      confirmBtn.textContent = '确定';
      confirmBtn.style.cssText = `
        padding: 8px 16px;
        background: #3b82f6;
        border: none;
        border-radius: 4px;
        color: #fff;
        font-size: 14px;
        cursor: pointer;
        transition: background 0.2s;
      `;
      confirmBtn.addEventListener('mouseenter', () => {
        confirmBtn.style.background = '#2563eb';
      });
      confirmBtn.addEventListener('mouseleave', () => {
        confirmBtn.style.background = '#3b82f6';
      });
      confirmBtn.addEventListener('click', () => {
        document.body.removeChild(overlay);
        resolve(input.value);
      });

      // 组装对话框
      buttons.appendChild(cancelBtn);
      buttons.appendChild(confirmBtn);
      dialog.appendChild(messageEl);
      dialog.appendChild(input);
      dialog.appendChild(buttons);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      // 自动聚焦并选中文本
      setTimeout(() => {
        input.focus();
        input.select();
      }, 100);

      // 支持回车确认
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.ctrlKey) {
          e.preventDefault();
          confirmBtn.click();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelBtn.click();
        }
      });

      // 点击遮罩关闭
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          cancelBtn.click();
        }
      });
    });
  };

  // 解析工具：B站 XML
  const parseBilibiliXml = (xmlText: string): any[] => {
    if (!xmlText || typeof xmlText !== 'string') {
      console.warn('[danmaku] parseBilibiliXml 接收到无效输入', xmlText);
      return [];
    }
    try {
      const list: any[] = [];
      const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
      const nodes = Array.from(doc.getElementsByTagName('d'));
      nodes.forEach((node) => {
        const p = node.getAttribute('p') || '';
        const parts = p.split(',');
        const time = Number.parseFloat(parts[0] || '0') || 0;
        const colorDec = Number.parseInt(parts[3] || '16777215', 10);
        const color = `#${(colorDec >>> 0).toString(16).padStart(6, '0')}`;
        const text = node.textContent || '';
        if (text) list.push({ text, time, color, mode: 0 });
      });
      return list.sort((a, b) => a.time - b.time);
    } catch {
      return [];
    }
  };

  // 将数字转换为下标格式
  const toSubscript = (num: number): string => {
    const subscriptMap: { [key: string]: string } = {
      '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄',
      '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉'
    };
    return num.toString().split('').map(digit => subscriptMap[digit] || digit).join('');
  };

  // 弹幕合并：合并一段时间窗口内完全相同的弹幕
  const mergeSimilarDanmaku = (danmakuList: any[], windowSeconds: number = 5): any[] => {
    if (!danmakuList || danmakuList.length === 0) return [];
    
    const merged: any[] = [];
    const sorted = [...danmakuList].sort((a, b) => a.time - b.time);
    
    for (let i = 0; i < sorted.length; i++) {
      const current = sorted[i];
      const currentText = (current.text || '').trim();
      
      if (!currentText) continue;
      
      // 查找是否可以合并到已有的弹幕
      let foundMergeTarget = false;
      
      for (let j = merged.length - 1; j >= 0; j--) {
        const target = merged[j];
        // 提取原始文本（去除可能已有的角标）
        const targetText = (target.originalText || target.text || '').trim();
        
        // 时间超出窗口，后续不可能合并
        if (current.time - target.time > windowSeconds) break;
        
        // 文本完全相同且在时间窗口内
        if (targetText === currentText && current.time - target.time <= windowSeconds) {
          // 合并：增加计数
          const newCount = (target.mergeCount || 1) + 1;
          target.mergeCount = newCount;
          
          // 更新显示文本（添加下标角标）
          target.text = `${currentText} ${toSubscript(newCount)}`;
          
          // 根据合并数量设置字号,但保持原始颜色不变
          let mergedFontSize = 25;
          if (newCount <= 3) {
            mergedFontSize = 25;
          } else if (newCount <= 10) {
            mergedFontSize = 35;
          } else if (newCount <= 20) {
            mergedFontSize = 45;
          } else {
            mergedFontSize = 55;
          }
          
          // 添加自定义样式对象,只设置字号
          target.style = {
            fontSize: `${mergedFontSize}px`,
            fontWeight: newCount > 3 ? 'bold' : 'normal',
          };
          
          console.log(`[danmaku] 合并弹幕: "${currentText}" 计数=${newCount}, 字号=${mergedFontSize}px`);
          
          foundMergeTarget = true;
          break;
        }
      }
      
      if (!foundMergeTarget) {
        // 创建新弹幕条目
        merged.push({
          ...current,
          mergeCount: 1, // 初始计数为1
          originalText: currentText, // 保存原始文本
        });
      }
    }
    
    console.log(`[danmaku] 弹幕合并完成: ${danmakuList.length} → ${merged.length} (减少 ${danmakuList.length - merged.length} 条)`);
    return merged;
  };

  // 解析工具：ASS（极简实现，仅取起始时间和文本）
  const parseASSToDanmaku = (assText: string): any[] => {
    if (!assText || typeof assText !== 'string') {
      console.warn('[danmaku] parseASSToDanmaku 接收到无效输入', assText);
      return [];
    }
    const lines = assText.split(/\r?\n/);
    const res: any[] = [];
    const timeToSec = (t: string) => {
      const m = t.trim().match(/(?:(\d+):)?(\d+):(\d+)[.,](\d+)/);
      if (!m) return 0;
      const h = Number(m[1] || 0);
      const mi = Number(m[2] || 0);
      const s = Number(m[3] || 0);
      const cs = Number(m[4] || 0);
      return h * 3600 + mi * 60 + s + cs / 100;
    };
    for (const line of lines) {
      if (!line.startsWith('Dialogue:')) continue;
      const m = line.match(
        /^Dialogue:[^,]*,([^,]*),([^,]*),[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,[^,]*,(.*)$/
      );
      if (!m) continue;
      const start = timeToSec(m[1]);
      let text = m[3] || '';
      text = text.replace(/{[^}]*}/g, '').replace(/\\N/g, '\n');
      if (text) res.push({ text, time: start, color: '#ffffff', mode: 0 });
    }
    return res.sort((a, b) => a.time - b.time);
  };

  // 解析入口：根据内容识别 XML/ASS/JSON
  const parseDanmakuText = (text: string): any[] => {
    if (!text || typeof text !== 'string') {
      console.warn('[danmaku] parseDanmakuText 接收到无效输入', text);
      return [];
    }
    const t = text.trim();
    if (!t) return [];
    if (t.startsWith('<')) {
      // B站 XML
      return parseBilibiliXml(t);
    }
    if (t.startsWith('{') || t.startsWith('[')) {
      try {
        const data = JSON.parse(t);
        if (Array.isArray(data)) return data;
      } catch {
        /* ignore */
      }
    }
    // 兜底按 ASS 解析
    return parseASSToDanmaku(t);
  };

  // 从 URL 加载并解析为数组
  // 从URL获取弹幕数据（仅获取数据，不加载到播放器）
  const fetchDanmakuFromUrl = async (url: string, signal?: AbortSignal): Promise<any[]> => {
    if (!url) throw new Error('URL为空');
    const timeout = AbortSignal.timeout(15000);
    const r = await fetch(url, { cache: 'no-store', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!r.ok) {
      const msg = await r.text().catch(() => '');
      throw new Error(`请求失败 ${r.status}: ${msg.slice(0, 120)}`);
    }
    const text = await r.text();
    return fetchDanmakuFromText(text);
  };

  const fetchDanmakuFromText = async (text: string): Promise<any[]> => {
    const data = timedComments(parseDanmakuText(text), 0);
    if (!data.length) throw new Error('弹幕解析为空');
    return sampleComments(data, preferences.current.maximum);
  };

  // Keep unfiltered data for reversible filtering and cumulative timeline adjustments.
  const renderComments = async (data: any[], signal?: AbortSignal) => {
    const plugin = getDanmakuPlugin();
    if (!plugin || signal?.aborted) return false;
    lastDanmakuDataRef.current = data;
    const { keywords, limit, maximum, merge, window } = preferences.current;
    const ordered = timedComments(data, offsetRef.current);
    const filtered = sampleComments(ordered, maximum).filter(buildDanmakuFilter(keywords, limit));
    const items = merge ? mergeSimilarDanmaku(filtered, window) : filtered;
    return replaceComments(plugin, items, signal);
  };

  const reloadDanmakuWithFilter = async () => {
    const data = lastDanmakuDataRef.current;
    if (!data) return;
    try {
      if (await renderComments(data)) showPlayerNotice('弹幕设置已应用', 1500);
    } catch {
      showPlayerNotice('弹幕更新失败，请重新加载', 2000);
    }
  };

  const applyAllDanmakuSources = async (signal?: AbortSignal) => {
    if (!loadedDanmakuSources.length) return;
    const data = loadedDanmakuSources.flatMap(source => source.data);
    if (await renderComments(data, signal)) {
      setDanmakuApplied(true);
      getDanmakuPlugin()?.show();
    }
  };

  // 总集数
  const totalEpisodes = detail?.episodes?.length || 0;
  const episodeList = detail?.episodes ?? [];

  const [sourceSearchLoading, setSourceSearchLoading] = useState(false);

  // 优选和测速开关
  const [optimizationEnabled] = useState<boolean>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('enableOptimization');
      if (saved !== null) {
        try {
          return JSON.parse(saved);
        } catch {
          /* ignore */
        }
      }
    }
    return true;
  });

  const [precomputedVideoInfo, setPrecomputedVideoInfo] = useState(new Map<string, StreamInfo>());
  const [failedUrls, setFailedUrls] = useState(new Set<string>());
  const lastPosition = useRef(0);
  const [autoNotice, setAutoNotice] = useState('');

  // 折叠状态（仅在 lg 及以上屏幕有效）
  const [isEpisodeSelectorCollapsed, setIsEpisodeSelectorCollapsed] =
    useState(false);

  // 换源加载状态
  const [isVideoLoading, setIsVideoLoading] = useState(true);
  const [videoLoadingStage, setVideoLoadingStage] = useState<
    'initing' | 'sourceChanging'
  >('initing');

  // 播放进度保存相关
  const sessionRef = useRef<ReturnType<typeof createPlaySession> | null>(null);
  const [playbackError, setPlaybackError] = useState('');
  const resumePlayRef = useRef(false);
  const [retry, setRetry] = useState(0);
  const [showAlternatives, setShowAlternatives] = useState(false);
  const lastSaveTimeRef = useRef<number>(0);

  const artPlayerRef = useRef<any>(null);
  const artRef = useRef<HTMLDivElement | null>(null);
  // 播放恢复与个性化设置引用
  const resumeTimeRef = useRef<number | null>(null);
  const watch = useWatchTools(() => artPlayerRef.current?.video, showPlayerNotice);

  const resolveM3u8PlaylistUrl = async (
    originalUrl: string,
    depth = 0
  ): Promise<string> => {
    if (!originalUrl || depth > 3) return originalUrl;

    try {
      const response = await fetch(originalUrl, {
        cache: 'no-store',
        headers: {
          'Cache-Control': 'no-cache',
        },
      });

      if (!response.ok) {
        throw new Error(`请求失败: ${response.status}`);
      }

      const manifestText = await response.text();

      if (/#EXTINF/i.test(manifestText)) {
        return originalUrl;
      }

      const lines = manifestText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      const variantCandidates: Array<{ url: string; bandwidth?: number }> = [];

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (!line) continue;

        if (line.startsWith('#EXT-X-STREAM-INF')) {
          let bandwidth: number | undefined;
          const attrPart = line.includes(':') ? line.split(':')[1] : '';
          if (attrPart) {
            attrPart.split(',').forEach((attr) => {
              const [rawKey, rawValue] = attr.split('=');
              if (!rawKey || !rawValue) return;
              const key = rawKey.trim().toUpperCase();
              const value = rawValue.trim().replace(/^"|"$/g, '');
              if (key === 'BANDWIDTH') {
                const parsed = Number.parseInt(value, 10);
                if (!Number.isNaN(parsed)) {
                  bandwidth = parsed;
                }
              }
            });
          }

          let playlistLine: string | null = null;
          let j = i + 1;
          while (j < lines.length) {
            const candidate = lines[j];
            if (!candidate) {
              j += 1;
              continue;
            }
            if (candidate.startsWith('#')) {
              j += 1;
              continue;
            }
            playlistLine = candidate;
            break;
          }

          if (playlistLine) {
            try {
              const resolved = new URL(playlistLine, originalUrl).toString();
              variantCandidates.push({ url: resolved, bandwidth });
            } catch (err) {
              console.warn('无法解析子清单地址:', playlistLine, err);
            }
          }
        } else if (!line.startsWith('#')) {
          try {
            const resolved = new URL(line, originalUrl).toString();
            variantCandidates.push({ url: resolved });
          } catch (err) {
            console.warn('无法解析播放地址行:', line, err);
          }
        }
      }

      if (variantCandidates.length === 0) {
        return originalUrl;
      }

      variantCandidates.sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0));
      const bestCandidate = variantCandidates[0];

      if (!bestCandidate?.url || bestCandidate.url === originalUrl) {
        return originalUrl;
      }

      return resolveM3u8PlaylistUrl(bestCandidate.url, depth + 1);
    } catch (err) {
      console.error('解析下载链接失败:', err);
      return originalUrl;
    }
  };

  const resolveDownloadUrls = async (urls: string[]): Promise<string[]> => {
    const resolved: string[] = [];
    for (const url of urls) {
      const finalUrl = await resolveM3u8PlaylistUrl(url);
      if (finalUrl) {
        resolved.push(finalUrl);
      }
    }
    return resolved;
  };

  // -----------------------------------------------------------------------------
  // 工具函数（Utils）
  // -----------------------------------------------------------------------------

  // Cache hits from hovering are usable immediately. Limit the startup budget,
  // then finish testing alternatives independently of video playback.
  const preferBestSource = async (
    plan: ReturnType<typeof resolveResume>, signal: AbortSignal,
    latest: () => ReturnType<typeof resolveResume>
  ) => {
    const urls = urlsFor(plan.items, plan.index);
    if (plan.audio || plan.subtitles || plan.version) {
      const preferred = pickResumeStream(rankStreams(plan.items, new Map(), plan.index), plan);
      if (preferred) urls.unshift(...urls.splice(urls.indexOf(preferred.url), 1));
    }
    const budget = AbortSignal.any([signal, AbortSignal.timeout(2400)]);
    const warm = urls.some(url => checks.read(url)?.status === 'ok');
    if (!warm || urls.slice(0, 3).some(url => !checks.read(url))) {
      await checks.scan(urls.slice(0, warm ? 3 : 6), warm ? AbortSignal.any([signal, AbortSignal.timeout(650)]) : budget);
    }
    signal.throwIfAborted();
    const current = latest();
    const info = measurements(urlsFor(current.items, current.index));
    setPrecomputedVideoInfo(info);
    const ranked = rankStreams(current.items, info, current.index);
    const verified = ranked.filter(row => info.get(row.url)?.status === 'ok');
    const smooth = verified.filter(row => {
      const probe = info.get(row.url);
      return !probe?.bitrateMbps || !probe.speedMbps || probe.speedMbps >= probe.bitrateMbps;
    });
    return { plan: current, best: pickResumeStream(smooth.length ? smooth : verified.length ? verified : ranked, current) };
  };


  const ensureVideoSource = (video: HTMLVideoElement | null, url: string) => {
    if (!video || !url) return;
    const sources = Array.from(video.getElementsByTagName('source'));
    const existed = sources.some((s) => s.src === url);
    if (!existed) {
      // 移除旧的 source，保持唯一
      sources.forEach((s) => s.remove());
      const sourceEl = document.createElement('source');
      sourceEl.src = url;
      video.appendChild(sourceEl);
    }

    // 始终允许远程播放（AirPlay / Cast）
    video.disableRemotePlayback = false;
    // 如果曾经有禁用属性，移除之
    if (video.hasAttribute('disableRemotePlayback')) {
      video.removeAttribute('disableRemotePlayback');
    }
  };

  // 去广告相关函数
  function filterAdsFromM3U8(m3u8Content: string): string {
    if (!m3u8Content) return '';

    // 按行分割M3U8内容
    const lines = m3u8Content.split('\n');
    const filteredLines = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // 只过滤#EXT-X-DISCONTINUITY标识
      if (!line.includes('#EXT-X-DISCONTINUITY')) {
        filteredLines.push(line);
      }
    }

    return filteredLines.join('\n');
  }

  const applySkipConfig = (config: typeof skipConfigRef.current) => {
    skipConfigRef.current = config;
    const settings = artPlayerRef.current?.setting;
    if (!settings) return;
    const toggle = settings.find('跳过片头片尾');
    const intro = settings.find('设置片头');
    const outro = settings.find('设置片尾');
    if (toggle) toggle.switch = config.enable;
    if (intro) intro.tooltip = config.intro_time > 0 ? formatTime(config.intro_time) : '设置片头时间';
    if (outro) outro.tooltip = config.outro_time < 0 ? '-' + formatTime(-config.outro_time) : '设置片尾时间';
  };

  const handleSkipConfigChange = async (config: typeof skipConfigRef.current) => {
    const source = currentSourceRef.current;
    const id = currentIdRef.current;
    if (!source || !id) return;
    skipRevision.current++;
    skipConfigRef.current = config;
    try {
      if (!config.enable && !config.intro_time && !config.outro_time) {
        applySkipConfig(config);
        await deleteSkipConfig(source, id);
      } else {
        await saveSkipConfig(source, id, config);
      }
    } catch {
      showPlayerNotice('跳过设置未能保存');
    }
  };

  const formatTime = (seconds: number): string => {
    if (seconds === 0) return '00:00';

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = Math.round(seconds % 60);

    if (hours === 0) {
      // 不到一小时，格式为 00:00
      return `${minutes.toString().padStart(2, '0')}:${remainingSeconds
        .toString()
        .padStart(2, '0')}`;
    } else {
      // 超过一小时，格式为 00:00:00
      return `${hours.toString().padStart(2, '0')}:${minutes
        .toString()
        .padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
    }
  };

  // 创建自定义HLS加载器的工厂函数（需要Hls已加载）
  const createCustomHlsLoader = (HlsClass: any) => {
    if (!HlsClass || !HlsClass.DefaultConfig) {
      return null;
    }
    
    class CustomHlsJsLoader extends HlsClass.DefaultConfig.loader {
      constructor(config: any) {
        super(config);
        const load = this.load.bind(this);
        this.load = function (context: any, config: any, callbacks: any) {
          // 拦截manifest和level请求
          if (
            (context as any).type === 'manifest' ||
            (context as any).type === 'level'
          ) {
            const onSuccess = callbacks.onSuccess;
            callbacks.onSuccess = function (
              response: any,
              stats: any,
              context: any
            ) {
              // 如果是m3u8文件，处理内容以移除广告分段
              if (response.data && typeof response.data === 'string') {
                // 过滤掉广告段 - 实现更精确的广告过滤逻辑
                response.data = filterAdsFromM3U8(response.data);
              }
              return onSuccess(response, stats, context, null);
            };
          }
          // 执行原始load方法
          load(context, config, callbacks);
        };
      }
    }
    
    return CustomHlsJsLoader;
  };

  const selectSource = (source: SearchResult, index: number, time: number, initialSkip?: typeof skipConfigRef.current | null) => {
    sessionRef.current?.stop();
    if (initialSkip !== undefined || currentSourceRef.current !== source.source || currentIdRef.current !== source.id) {
      const revision = ++skipRevision.current;
      const empty = { enable: false, intro_time: 0, outro_time: 0 };
      applySkipConfig(initialSkip || empty);
      if (initialSkip === undefined) {
        void getSkipConfig(source.source, source.id).then(config => {
          if (config && revision === skipRevision.current) applySkipConfig(config);
        }).catch(() => { /* 不沿用其他片源的片头片尾时间 */ });
      }
    }
    lastPosition.current = time;
    resumeTimeRef.current = time;
    setError(null);
    setShowAlternatives(false);
    setPlaybackError('');
    setIsVideoLoading(true);
    setCurrentSource(source.source);
    setCurrentId(source.id);
    setVideoYear(source.year);
    setVideoTitle(source.title || videoTitleRef.current);
    setVideoCover(source.poster);
    setDetail(source);
    setCurrentEpisodeIndex(index);
    const url = new URL(window.location.href);
    url.searchParams.set('source', source.source);
    url.searchParams.set('id', source.id);
    url.searchParams.set('year', source.year);
    url.searchParams.set('title', source.title);
    url.searchParams.delete('prefer');
    window.history.replaceState({}, '', url.toString());
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const explicit = Boolean(currentSource && currentId);
    const optimize = optimizationEnabled && (!explicit || needPrefer);
    const query = (searchTitle || videoTitle).trim();
    const requested = (item: SearchResult) => item.source === currentSource && item.id === currentId;

    const init = async () => {
      if (!explicit && !query) throw new Error('缺少必要参数');
      setLoadingStage(explicit ? 'fetching' : 'searching');
      setLoadingMessage(explicit ? '正在获取视频详情...' : '正在搜索播放源...');
      setSourceSearchLoading(true);
      const matches = (items: SearchResult[]) => items.filter(item =>
        matchesWork(item, videoTitle || query, videoYear, searchType, searchParams.get('subject') || undefined)
      );
      const loadDetail = async () => {
        const item = await getVideoDetail(currentSource, currentId, { signal });
        if (!item || String(item.vod_id) !== currentId) return null;
        return toSearchResult(item, { key: currentSource, name: item.source_name || currentSource });
      };

      let latest: SearchResult[] = [];
      let finishLookup!: () => void;
      const complete = new Promise<void>(resolve => { finishLookup = resolve; });
      const sources = await collectPlaySources({
        signal, optimize,
        onComplete: finishLookup,
        mergeDetail: mergeMedia,
        exact: explicit && !optimize ? requested : undefined,
        direct: explicit ? loadDetail() : Promise.resolve(null),
        search: report => searchFromAllSources(query, {
          signal, onResults: items => report(matches(items)),
        }).then(matches),
        onSources: items => {
          latest = items;
          setAvailableSources(items);
          setSourceSearchLoading(false);
        },
      });
      if (signal.aborted) return;
      if (!sources.length) throw new Error('未找到可用的播放源');
      const records = await getAllPlayRecords();
      if (signal.aborted) return;
      if ((!explicit || needPrefer) && Object.values(records).some(r =>
        sameCatalogTitle(r?.title, r?.year, videoTitle, videoYear) &&
        !latest.some(item => records[generateStorageKey(item.source, item.id)] === r)
      )) {
        await complete;
        if (signal.aborted) return;
      }
      const language = needPrefer || !explicit ? readLanguage() : 'auto';
      const resolve = () => withLanguage(resolveResume(latest, records, {
        title: videoTitle || query, year: videoYear, kind: searchType,
        source: currentSource, id: currentId, aggregate: !explicit || needPrefer,
        matches: (row, title, year, kind) => (!title && requested(row)) ||
          matchesWork(row, title, year, kind, searchParams.get('subject') || undefined),
        key: generateStorageKey,
      }), language);
      let plan = resolve();
      // A saved episode may only exist on a later provider.
      if (!plan.items.length) {
        await complete;
        if (signal.aborted) return;
        plan = resolve();
      }
      let best: ReturnType<typeof pickResumeStream>;
      if (optimize) {
        setLoadingStage('preferring');
        setLoadingMessage('正在验证片源和画质…');
        ({ best, plan } = await preferBestSource(plan, signal, resolve));
        // A fast 404 may have won the race against slower catalogue responses.
        if (!best && !signal.aborted) {
          await complete;
          if (signal.aborted) return;
          ({ best, plan } = await preferBestSource(resolve(), signal, resolve));
        }
        if (signal.aborted) return;
      } else {
        // An explicit favourite/history entry takes precedence when it exists.
        const direct = plan.items.filter(requested);
        best = pickResumeStream(rankStreams(direct.length ? direct : plan.items, new Map(), plan.index), plan);
        if (best && explicit && !direct.length) setAutoNotice('原片源已失效，已换至 ' + best.source.source_name);
      }
      if (!best) {
        if ((!plan.items.length || plan.items.every(item => !item.episodes[plan.index])) && latest.length) {
          setShowAlternatives(true);
          throw new Error('没有找到对应集数，请选择片源和起始集');
        }
        throw new Error('已检测的播放地址均不可用，请重新检测或返回搜索');
      }
      const selected = best.source;
      const skip = await getSkipConfig(selected.source, selected.id);
      if (signal.aborted) return;
      selectSource(selected, best.index, plan.time, skip);
    };

    void init().catch(err => {
      if (!signal.aborted) setError(err instanceof Error ? err.message : '加载播放源失败');
    }).finally(() => {
      if (!signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, []);

  const streamIndex = detail?.isMovieVersionList ? 0 : currentEpisodeIndex;
  useEffect(() => {
    if (!optimizationEnabled || loading || !videoUrl || playbackError) return;
    const controller = new AbortController();
    const urls = urlsFor(availableSources, streamIndex);
    setPrecomputedVideoInfo(measurements(urls));
    const pending = urls.filter(url => !failedUrls.has(url) && !checks.read(url));
    void checks.scan(pending.slice(0, 12), controller.signal, (url, info) => {
      if (url === videoUrl && info.status === 'invalid' && sessionRef.current?.canSave()) {
        checks.drop(url);
        return;
      }
      setPrecomputedVideoInfo(prev => new Map(prev).set(url, info));
    }, 2);
    return () => controller.abort();
  }, [availableSources, videoUrl, streamIndex, loading, optimizationEnabled, playbackError, failedUrls, retry]);

  // A late response can still rescue a failed first choice. Never retry the
  // failed URL through another provider or carry a failure into a different episode.
  useEffect(() => {
    if (!playbackError || !detail || !failedUrls.has(videoUrl)) return;
    const info = optimizationEnabled ? measurements(urlsFor(availableSources, streamIndex)) : new Map();
    const next = rankStreams(availableSources, info, currentEpisodeIndex, detail, failedUrls)[0];
    if (!next) return;
    setAutoNotice('已自动换至 ' + next.source.source_name);
    setVideoLoadingStage('sourceChanging');
    resumePlayRef.current = true;
    selectSource(next.source, next.index, resumeTimeRef.current || lastPosition.current);
  }, [playbackError, detail, availableSources, failedUrls, videoUrl, currentEpisodeIndex, streamIndex, optimizationEnabled]);

  const handleSourceChange = (source: string, id: string, versionIndex?: number) => {
    const target = availableSources.find(item => item.source === source && item.id === id);
    if (!target?.episodes.length) {
      triggerGlobalError('该播放源没有可用的视频地址');
      return;
    }
    const switchingVersion = target.isMovieVersionList || detail?.isMovieVersionList;
    const index = switchingVersion ? versionIndex ?? 0 : currentEpisodeIndex;
    if (!target.episodes[index]) {
      triggerGlobalError('此片源缺少当前集，请选择其他线路');
      return;
    }
    const currentTime = sessionRef.current?.canSave()
      ? artPlayerRef.current?.currentTime : resumeTimeRef.current;
    const time = (switchingVersion || index === currentEpisodeIndex) && Number.isFinite(currentTime) && currentTime > 0
      ? currentTime : 0;
    // Never delete the old provider's record or skip settings during a switch.
    void saveCurrentPlayProgress();
    setAutoNotice('');
    setVideoLoadingStage('sourceChanging');
    selectSource(target, index, time);
  };

  const fullscreenControl = useRef<ReturnType<typeof bindFullscreen> | null>(null);
  const seekUndo = useRef(createSeekUndo());
  useEffect(() => {
    if (danmakuPanelOpen) fullscreenControl.current?.exit();
    // A failed line may be replaced immediately. Leave fullscreen only for a persistent error.
    if (!playbackError) return;
    const timer = setTimeout(() => fullscreenControl.current?.exit(), 150);
    return () => clearTimeout(timer);
  }, [danmakuPanelOpen, playbackError]);

  useEffect(() => {
    seekUndo.current.clear();
    let origin: number | null = null;
    let frame = 0;
    const down = (event: PointerEvent) => {
      const progress = (event.target as Element | null)?.closest?.('.art-progress');
      if (event.button !== 0 || !progress || !artRef.current?.contains(progress) ||
          !sessionRef.current?.canSave()) return;
      origin = artPlayerRef.current.currentTime;
    };
    const up = () => {
      if (origin === null) return;
      const from = origin;
      origin = null;
      cancelAnimationFrame(frame);
      // Artplayer applies a drag on mouseup, after pointerup.
      frame = requestAnimationFrame(() => {
        if (sessionRef.current?.canSave()) seekUndo.current.record(from, artPlayerRef.current.currentTime);
      });
    };
    const cancel = () => { origin = null; };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', cancel, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', down, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', cancel, true);
    };
  }, [sourceKey, videoUrl]);

  const handleEpisodeChange = (index: number) => {
    if (detailRef.current?.isMovieVersionList) return;
    if (!detailRef.current?.episodes[index] || index === currentEpisodeIndexRef.current) return;
    void saveCurrentPlayProgress();
    sessionRef.current?.stop();
    setAutoNotice('');
    setFailedUrls(new Set());
    setPlaybackError('');
    lastPosition.current = 0;
    resumeTimeRef.current = null;
    lastDanmakuDataRef.current = null;
    setVideoLoadingStage('initing');
    setCurrentEpisodeIndex(index);
  };

  const handlePreviousEpisode = () => handleEpisodeChange(currentEpisodeIndexRef.current - 1);
  const handleNextEpisode = () => handleEpisodeChange(currentEpisodeIndexRef.current + 1);

  // ---------------------------------------------------------------------------
  // 键盘快捷键
  // ---------------------------------------------------------------------------
  // 处理全局快捷键
  useEffect(() => {
    const handleKeyboardShortcuts = (event: KeyboardEvent) => {
      const action = playerShortcut(event);
      if (action === null) return;
      if (danmakuPanelOpen) {
        if (action === 'escape') setDanmakuPanelOpen(false);
        return;
      }
      if (action === 'escape') {
        fullscreenControl.current?.exit();
        return;
      }
      const player = artPlayerRef.current;
      if (!player || playbackError || document.querySelector('[aria-modal="true"], dialog[open]')) return;
      if (action === 'previous' || action === 'next') {
        const delta = action === 'previous' ? -1 : 1;
        if (detailRef.current?.isMovieVersionList ||
            !detailRef.current?.episodes[currentEpisodeIndexRef.current + delta]) return;
        event.preventDefault();
        if (delta < 0) handlePreviousEpisode();
        else handleNextEpisode();
        return;
      }
      if (action === 'fullscreen') {
        event.preventDefault();
        fullscreenControl.current?.toggle();
        return;
      }
      if (!sessionRef.current?.canSave()) return;
      event.preventDefault();
      if (action === 'play') {
        player.toggle();
      } else if (action === 'mute') {
        player.muted = !player.muted;
        showPlayerNotice(player.muted ? '已静音' : '已取消静音', 1200);
      } else if (action === 'up' || action === 'down') {
        const step = action === 'up' ? 1 : -1;
        player.volume = Math.min(1, Math.max(0, (Math.round(player.volume * 10) + step) / 10));
        showPlayerNotice(`音量 ${Math.round(player.volume * 100)}%`, 1200);
      } else if (action === 'undo') {
        const at = seekUndo.current.take();
        if (at !== null) player.currentTime = at;
        showPlayerNotice(at === null ? '本集没有可撤销的跳转' : '已撤销跳转', 1200);
      } else {
        const at = seekDestination(action, player.currentTime, player.duration);
        if (at === null) return;
        seekUndo.current.record(player.currentTime, at);
        player.currentTime = at;
      }
    };
    document.addEventListener('keydown', handleKeyboardShortcuts);
    return () => document.removeEventListener('keydown', handleKeyboardShortcuts);
  }, [danmakuPanelOpen, playbackError]);


  // ---------------------------------------------------------------------------
  // 播放记录相关
  // ---------------------------------------------------------------------------
  // 保存播放进度
  const saveCurrentPlayProgress = async () => {
    if (
      !sessionRef.current?.canSave() ||
      !artPlayerRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current ||
      !videoTitleRef.current ||
      !detailRef.current?.source_name
    ) {
      return;
    }

    const player = artPlayerRef.current;
    const currentTime = player.currentTime || 0;
    const duration = player.duration || 0;

    if (!Number.isFinite(currentTime) || !Number.isFinite(duration) || currentTime < 1 || duration <= 0) {
      return;
    }

    try {
      await savePlayRecord(currentSourceRef.current, currentIdRef.current, {
        title: videoTitleRef.current,
        source_name: detailRef.current?.source_name || '',
        year: detailRef.current?.year,
        cover: detailRef.current?.poster || '',
        index: detailRef.current.isMovieVersionList ? 1 : currentEpisodeIndexRef.current + 1,
        movie_version: detailRef.current.isMovieVersionList
          ? episodeLabel(detailRef.current, currentEpisodeIndexRef.current) : undefined,
        total_episodes: detailRef.current?.isMovieVersionList ? 1 : detailRef.current?.episodes.length || 1,
        play_time: Math.floor(currentTime),
        total_time: Math.floor(duration),
        save_time: Date.now(),
        search_title: searchTitle,
      });

      lastSaveTimeRef.current = Date.now();
      console.log('播放进度已保存:', {
        title: videoTitleRef.current,
        episode: currentEpisodeIndexRef.current + 1,
        year: detailRef.current?.year,
        progress: `${Math.floor(currentTime)}/${Math.floor(duration)}`,
      });
    } catch (err) {
      console.error('保存播放进度失败:', err);
    }
  };

  useEffect(() => {
    // 页面即将卸载时保存播放进度
    const handleBeforeUnload = () => {
      saveCurrentPlayProgress();
    };

    // 页面可见性变化时保存播放进度
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        saveCurrentPlayProgress();
      }
    };

    // 添加事件监听器
    window.addEventListener('beforeunload', handleBeforeUnload);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      // 清理事件监听器
      window.removeEventListener('beforeunload', handleBeforeUnload);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentEpisodeIndex, detail, artPlayerRef.current]);


  // ---------------------------------------------------------------------------
  // 收藏相关
  // ---------------------------------------------------------------------------
  // 每当 source 或 id 变化时检查收藏状态
  useEffect(() => {
    if (!currentSource || !currentId) return;
    (async () => {
      try {
        const fav = await isFavorited(currentSource, currentId);
        setFavorited(fav);
      } catch (err) {
        console.error('检查收藏状态失败:', err);
      }
    })();
  }, [currentSource, currentId]);

  // 监听收藏数据更新事件
  useEffect(() => {
    if (!currentSource || !currentId) return;

    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (favorites: Record<string, any>) => {
        const key = generateStorageKey(currentSource, currentId);
        const isFav = !!favorites[key];
        setFavorited(isFav);
      }
    );

    return unsubscribe;
  }, [currentSource, currentId]);

  // 切换收藏
  const handleToggleFavorite = async () => {
    if (
      !videoTitleRef.current ||
      !detailRef.current ||
      !currentSourceRef.current ||
      !currentIdRef.current
    )
      return;

    try {
      if (favorited) {
        // 如果已收藏，删除收藏
        await deleteFavorite(currentSourceRef.current, currentIdRef.current);
        setFavorited(false);
      } else {
        // 如果未收藏，添加收藏
        await saveFavorite(currentSourceRef.current, currentIdRef.current, {
          title: videoTitleRef.current,
          source_name: detailRef.current?.source_name || '',
          year: detailRef.current?.year,
          cover: detailRef.current?.poster || '',
          total_episodes: detailRef.current?.isMovieVersionList ? 1 : detailRef.current?.episodes.length || 1,
          save_time: Date.now(),
          search_title: searchTitle,
        });
        setFavorited(true);
      }
    } catch (err) {
      console.error('切换收藏失败:', err);
    }
  };

  useEffect(() => {
    if (
      !Artplayer ||
      !Hls ||
      !artplayerPluginDanmuku ||
      !videoUrl ||
      loading ||
      currentEpisodeIndex === null ||
      !artRef.current
    ) {
      return;
    }

    // 确保选集索引有效
    if (
      !detail ||
      !detail.episodes ||
      currentEpisodeIndex >= detail.episodes.length ||
      currentEpisodeIndex < 0
    ) {
      setError(`选集索引无效，当前共 ${totalEpisodes} 集`);
      return;
    }

    if (!videoUrl) {
      setError('视频地址无效');
      return;
    }
    setPlaybackError('');
    setIsVideoLoading(true);
    lastSaveTimeRef.current = 0;
    skipGuard.current = createSkipGuard();
    const session = createPlaySession(videoUrl, reason => {
      const player = artPlayerRef.current;
      if (player?.currentTime > 0 && Number.isFinite(player.currentTime)) {
        resumeTimeRef.current = player.currentTime;
      }
      if (!resumeTimeRef.current) resumeTimeRef.current = lastPosition.current;
      watch.cancel();
      checks.drop(videoUrl);
      setFailedUrls(prev => new Set(prev).add(videoUrl));
      setIsVideoLoading(false);
      setPlaybackError(reason);
      setIsEpisodeSelectorCollapsed(false);
      player?.pause();
      player?.video?.hls?.destroy();
      if (player?.video) player.video.hls = undefined;
    });
    sessionRef.current = session;
    const progress = watchProgress();
    const watchdog = window.setInterval(() => {
      const video = artPlayerRef.current?.video as HTMLVideoElement | undefined;
      if (!video || !session.canSave()) return;
      if (progress.sample(performance.now(), video.currentTime, !video.paused && !video.ended, video.seeking)) {
        session.fail('播放长时间中断');
      }
    }, 1000);
    const stopSession = () => {
      window.clearInterval(watchdog);
      if (session === sessionRef.current) {
        watch.cancel();
        if (session.canSave()) void saveCurrentPlayProgress();
      }
      session.stop();
    };

    // 检测是否为WebKit浏览器
    const isWebkit =
      typeof window !== 'undefined' &&
      typeof (window as any).webkitConvertPointFromNodeToPage === 'function';

    // Artplayer.switch leaves a pending promise for equal URLs and stale
    // one-shot callbacks on failed loads. Use a single guarded canplay handler.
    if (!isWebkit && artPlayerRef.current) {
      const player = artPlayerRef.current;
      resumePlayRef.current = resumePlayRef.current || player.video.ended || !player.paused || player.video.readyState < 2;
      try {
        player.pause();
        player.video.hls?.destroy();
        player.video.hls = undefined;
        player.title = detail.isMovieVersionList ? videoTitle : `${videoTitle} - 第${currentEpisodeIndex + 1}集`;
        player.poster = videoCover;
        player.url = videoUrl;
        player.template?.$player?.classList.remove('art-error');
        if (!/\.m3u8(?:[?#]|$)/i.test(videoUrl)) ensureVideoSource(player.video, videoUrl);
      } catch {
        session.fail('切换播放源失败');
      }
      return stopSession;
    }

    // WebKit浏览器或首次创建：销毁之前的播放器实例并创建新的
    if (artPlayerRef.current) {
      if (artPlayerRef.current.video && artPlayerRef.current.video.hls) {
        artPlayerRef.current.video.hls.destroy();
      }
      // 销毁播放器实例
      artPlayerRef.current.destroy();
      artPlayerRef.current = null;
    }

    try {
      // 创建新的播放器实例
      danmakuPluginRef.current = null;
      Artplayer.PLAYBACK_RATE = speedOptions;
      Artplayer.USE_RAF = true;
      // Automatic URL reloads can race a manual switch. HLS already retries
      // internally, and terminal failures have an explicit retry action.
      Artplayer.RECONNECT_TIME_MAX = 0;

      artPlayerRef.current = new Artplayer({
        container: artRef.current,
        url: videoUrl,
        poster: videoCover,
        volume: watch.get().volume,
        isLive: false,
        muted: watch.get().muted,
        autoplay: true,
        pip: true,
        autoSize: false,
        autoMini: false,
        screenshot: false,
        setting: true,
        loop: false,
        flip: false,
        playbackRate: true,
        aspectRatio: false,
        fullscreen: true,
        fullscreenWeb: true,
        subtitleOffset: false,
        miniProgressBar: false,
        mutex: true,
        playsInline: true,
        autoPlayback: false,
        airplay: true,
        theme: '#22c55e',
        lang: 'zh-cn',
        hotkey: false,
        fastForward: true,
        autoOrientation: true,
        lock: true,
        moreVideoAttr: {
          crossOrigin: 'anonymous',
        },
        // 直接在构造时安装弹幕插件，避免实例上无 use 方法
        plugins: [
          artplayerPluginDanmuku({
            danmuku: [],
            speed: 5,
            opacity: 1,
            fontSize: 25,
            synchronousPlayback: true,
            visible: true,
            useWorker: true, // 启用 Web Worker 提高性能
          } as any),
        ],
        // HLS 支持配置
        customType: {
          m3u8: function (video: HTMLVideoElement, url: string) {
            const active = sessionRef.current;
            if (!active?.active() || active.url !== url || video !== artPlayerRef.current?.video) return;

            if (video.hls) {
              video.hls.destroy();
            }
            
            // 创建自定义加载器
            const CustomLoader = blockAdEnabledRef.current 
              ? createCustomHlsLoader(Hls) 
              : null;
            
            const hls = new Hls({
              debug: false, // 关闭日志
              enableWorker: true, // WebWorker 解码，降低主线程压力
              lowLatencyMode: true, // 开启低延迟 LL-HLS

              /* 缓冲/内存相关 */
              maxBufferLength: 30, // 前向缓冲最大 30s，过大容易导致高延迟
              backBufferLength: 30, // 仅保留 30s 已播放内容，避免内存占用
              maxBufferSize: 60 * 1000 * 1000, // 约 60MB，超出后触发清理

              /* 自定义loader */
              loader: CustomLoader || Hls.DefaultConfig.loader,
            });

            video.hls = hls;
            hls.on(Hls.Events.ERROR, (_event: any, data: any) => {
              if (!data.fatal || !active.active() || video.hls !== hls) return;
              // A fatal detach can silently pause a ready player forever.
              // HLS already retries nonfatal segment failures internally.
              active.fail('当前片源无法播放');
            });
            try {
              hls.loadSource(url);
              hls.attachMedia(video);
              ensureVideoSource(video, url);
            } catch {
              active.fail('无法加载视频地址');
            }
          },
        },
        icons: {
          loading:
            '<img src="data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MCIgaGVpZ2h0PSI1MCIgdmlld0JveD0iMCAwIDUwIDUwIj48cGF0aCBkPSJNMjUuMjUxIDYuNDYxYy0xMC4zMTggMC0xOC42ODMgOC4zNjUtMTguNjgzIDE4LjY4M2g0LjA2OGMwLTguMDcgNi41NDUtMTQuNjE1IDE0LjYxNS0xNC42MTVWNi40NjF6IiBmaWxsPSIjMDA5Njg4Ij48YW5pbWF0ZVRyYW5zZm9ybSBhdHRyaWJ1dGVOYW1lPSJ0cmFuc2Zvcm0iIGF0dHJpYnV0ZVR5cGU9IlhNTCIgZHVyPSIxcyIgZnJvbT0iMCAyNSAyNSIgcmVwZWF0Q291bnQ9ImluZGVmaW5pdGUiIHRvPSIzNjAgMjUgMjUiIHR5cGU9InJvdGF0ZSIvPjwvcGF0aD48L3N2Zz4=">',
        },
        settings: [
          {
            html: '去广告',
            icon: '<text x="50%" y="50%" font-size="20" font-weight="bold" text-anchor="middle" dominant-baseline="middle" fill="#ffffff">AD</text>',
            tooltip: blockAdEnabled ? '已开启' : '已关闭',
            onClick() {
              const newVal = !blockAdEnabled;
              try {
                localStorage.setItem('enable_blockad', String(newVal));
                if (artPlayerRef.current) {
                  resumeTimeRef.current = artPlayerRef.current.currentTime;
                  if (
                    artPlayerRef.current.video &&
                    artPlayerRef.current.video.hls
                  ) {
                    artPlayerRef.current.video.hls.destroy();
                  }
                  artPlayerRef.current.destroy();
                  artPlayerRef.current = null;
                }
                setBlockAdEnabled(newVal);
              } catch (_) {
                // ignore
              }
              return newVal ? '当前开启' : '当前关闭';
            },
          },
          {
            name: '跳过片头片尾',
            html: '跳过片头片尾',
            switch: skipConfigRef.current.enable,
            onSwitch: function (item: any) {
              const newConfig = {
                ...skipConfigRef.current,
                enable: !item.switch,
              };
              handleSkipConfigChange(newConfig);
              return !item.switch;
            },
          },
          {
            html: '删除跳过配置',
            onClick: function () {
              handleSkipConfigChange({
                enable: false,
                intro_time: 0,
                outro_time: 0,
              });
              return '';
            },
          },
          {
            name: '设置片头',
            html: '设置片头',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="12" r="2" fill="#ffffff"/><path d="M9 12L17 12" stroke="#ffffff" stroke-width="2"/><path d="M17 6L17 18" stroke="#ffffff" stroke-width="2"/></svg>',
            tooltip:
              skipConfigRef.current.intro_time === 0
                ? '设置片头时间'
                : `${formatTime(skipConfigRef.current.intro_time)}`,
            onClick: function () {
              const currentTime = artPlayerRef.current?.currentTime || 0;
              if (currentTime > 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  intro_time: currentTime,
                };
                handleSkipConfigChange(newConfig);
                return `${formatTime(currentTime)}`;
              }
            },
          },
          {
            name: '设置片尾',
            html: '设置片尾',
            icon: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M7 6L7 18" stroke="#ffffff" stroke-width="2"/><path d="M7 12L15 12" stroke="#ffffff" stroke-width="2"/><circle cx="19" cy="12" r="2" fill="#ffffff"/></svg>',
            tooltip:
              skipConfigRef.current.outro_time >= 0
                ? '设置片尾时间'
                : `-${formatTime(-skipConfigRef.current.outro_time)}`,
            onClick: function () {
              const outroTime =
                -(
                  artPlayerRef.current?.duration -
                  artPlayerRef.current?.currentTime
                ) || 0;
              if (outroTime < 0) {
                const newConfig = {
                  ...skipConfigRef.current,
                  outro_time: outroTime,
                };
                handleSkipConfigChange(newConfig);
                return `-${formatTime(-outroTime)}`;
              }
            },
          },
        ],
        // 控制栏配置
        controls: [
          {
            position: 'left',
            index: 13,
            html: '<i class="art-icon flex"><svg width="22" height="22" viewBox="0 0 22 22" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" fill="currentColor"/></svg></i>',
            tooltip: '播放下一集',
            click: function () {
              handleNextEpisode();
            },
          },
          {
            name: 'danmaku-settings',
            position: 'right',
            index: 20,
            html: `
              <div class="art-danmaku-settings-wrapper" style="position: relative;">
                <span style="font-size: 16px; font-weight: bold;">弹</span>
                <div class="art-danmaku-menu" style="
                  display: none;
                  position: absolute;
                  bottom: 100%;
                  right: 0;
                  margin-bottom: 10px;
                  background: rgba(0, 0, 0, 0.9);
                  border-radius: 4px;
                  padding: 5px 0;
                  min-width: 200px;
                  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
                  z-index: 100;
                ">
                  <div class="art-danmaku-menu-item" data-action="load" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">加载弹幕</div>
                  <div class="art-danmaku-menu-item" data-action="offset-left-1" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">对轴 - 左1秒</div>
                  <div class="art-danmaku-menu-item" data-action="offset-left-5" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">对轴 - 左5秒</div>
                  <div class="art-danmaku-menu-item" data-action="offset-right-1" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">对轴 - 右1秒</div>
                  <div class="art-danmaku-menu-item" data-action="offset-right-5" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">对轴 - 右5秒</div>
                  <div class="art-danmaku-menu-item" data-action="keywords" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">关键词屏蔽</div>
                  <div class="art-danmaku-menu-item" data-action="density" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">密度限制(条/秒)</div>
                  <div class="art-danmaku-menu-item" data-action="max-total" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">最大数量限制</div>
                  <div class="art-danmaku-menu-item" data-action="toggle-merge" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">弹幕合并: ${danmakuMergeEnabled ? '已开启' : '已关闭'}</div>
                  <div class="art-danmaku-menu-item" data-action="merge-window" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">合并窗口(秒)</div>
                  <div class="art-danmaku-menu-item" data-action="apply-filter" style="padding: 8px 16px; cursor: pointer; white-space: nowrap; font-size: 14px; color: #fff;">应用当前过滤规则</div>
                </div>
              </div>
            `,
            tooltip: '弹幕设置',
            // @ts-ignore: style is supported by Artplayer controls
            style: {
              color: '#fff',
            },
            mounted: function (element: HTMLElement) {
              const wrapper = element.querySelector(
                '.art-danmaku-settings-wrapper'
              );
              const menu = element.querySelector(
                '.art-danmaku-menu'
              ) as HTMLElement;

              if (!wrapper || !menu) return;

              let hideTimeout: any = null;

              // 显示菜单
              const showMenu = () => {
                if (hideTimeout) {
                  clearTimeout(hideTimeout);
                  hideTimeout = null;
                }
                
                // 更新菜单文本以反映当前状态（从localStorage读取最新值）
                const mergeItem = menu.querySelector('[data-action="toggle-merge"]');
                if (mergeItem) {
                  try {
                    const currentMergeState = localStorage.getItem('danmaku_merge_enabled') === 'true';
                    mergeItem.textContent = `弹幕合并: ${currentMergeState ? '已开启' : '已关闭'}`;
                  } catch (e) {
                    console.warn('[DanmuTV] 读取合并状态失败', e);
                  }
                }
                
                menu.style.display = 'block';
              };

              // 隐藏菜单（延迟执行）
              const hideMenu = () => {
                hideTimeout = setTimeout(() => {
                  menu.style.display = 'none';
                }, 200);
              };

              // 按钮悬停事件
              wrapper.addEventListener('mouseenter', showMenu);
              wrapper.addEventListener('mouseleave', hideMenu);

              // 菜单悬停事件 - 保持显示
              menu.addEventListener('mouseenter', showMenu);
              menu.addEventListener('mouseleave', hideMenu);

              // 菜单项悬停高亮
              const items = menu.querySelectorAll('.art-danmaku-menu-item');
              items.forEach((item) => {
                item.addEventListener('mouseenter', () => {
                  (item as HTMLElement).style.backgroundColor =
                    'rgba(255, 255, 255, 0.1)';
                });
                item.addEventListener('mouseleave', () => {
                  (item as HTMLElement).style.backgroundColor = 'transparent';
                });
              });

              // 点击事件处理
              menu.addEventListener('click', async (e) => {
                const target = e.target as HTMLElement;
                if (!target.classList.contains('art-danmaku-menu-item')) return;

                const action = target.getAttribute('data-action');
                if (hideTimeout) {
                  clearTimeout(hideTimeout);
                }
                menu.style.display = 'none';

                switch (action) {
                  case 'load':
                    setDanmakuPanelOpen(true);
                    break;

                  case 'offset-left-1':
                  case 'offset-left-5':
                  case 'offset-right-1':
                  case 'offset-right-5': {
                    const step = action.endsWith('-5') ? 5 : 1;
                    offsetRef.current += action.includes('left') ? -step : step;
                    await reloadDanmakuWithFilter();
                    artPlayerRef.current?.video.dispatchEvent(new Event('danmakuoffset'));
                    showPlayerNotice(`弹幕对轴：${offsetRef.current}秒`, 1500);
                    break;
                  }

                  case 'keywords': {
                    const currentKeywords = preferences.current.keywords
                      .split(/[,\n;\s]+/)
                      .filter(Boolean)
                      .join(', ');
                    const promptText = currentKeywords
                      ? `当前屏蔽关键词：\n${currentKeywords}\n\n请修改关键词（用逗号/空格/分号/换行分隔）：`
                      : '请输入要屏蔽的关键词（用逗号/空格/分号/换行分隔）：';

                    const keywords = await showInputDialog(promptText, preferences.current.keywords);
                    if (keywords === null) break; // 用户取消
                    
                    // 立即更新状态
                    setDanmakuKeywords(keywords);
                    try {
                      localStorage.setItem('danmaku_keywords', keywords);
                    } catch (e) {
                      console.error('[DanmuTV] 保存关键词失败:', e);
                    }

                    // 直接使用新值重新加载弹幕(不依赖状态更新)
                    preferences.current.keywords = keywords;
                    await reloadDanmakuWithFilter();
                    
                    if (!keywords.trim()) {
                      showPlayerNotice('已清空关键词屏蔽', 1500);
                    }
                    break;
                  }

                  case 'density': {
                    const val = await showInputDialog(
                      '每秒最大弹幕数(0 表示不限)',
                      String(preferences.current.limit)
                    );
                    if (val === null) break; // 用户取消
                    
                    const n = Math.max(0, Number(val) || 0);
                    setDanmakuLimitPerSec(n);
                    try {
                      localStorage.setItem('danmaku_limit_per_sec', String(n));
                    } catch (e) {
                      console.error('[DanmuTV] 保存密度限制失败:', e);
                    }
                    
                    // 直接使用新值重新加载弹幕(不依赖状态更新)
                    preferences.current.limit = n;
                    await reloadDanmakuWithFilter();
                    break;
                  }

                  case 'max-total': {
                    const val = await showInputDialog(
                      '最大弹幕总数限制\n超过此数量将智能采样\n(建议: 5000-50000, 0表示不限)',
                      String(preferences.current.maximum)
                    );
                    if (val === null) break; // 用户取消
                    
                    const n = Math.max(0, Math.floor(Number(val)));
                    if (!Number.isSafeInteger(n)) break;
                    preferences.current.maximum = n;
                    setDanmakuMaxTotal(n);
                    try {
                      localStorage.setItem('danmaku_max_total', String(n));
                    } catch (e) {
                      console.error('[DanmuTV] 保存最大数量限制失败:', e);
                    }
                    
                    showPlayerNotice(
                      n === 0 
                        ? '已取消最大数量限制（可能导致卡顿）' 
                        : `最大弹幕数已设为 ${n.toLocaleString()} 条\n重新加载弹幕后生效`,
                      3000
                    );
                    break;
                  }

                  case 'apply-filter':
                    await reloadDanmakuWithFilter();
                    break;

                  case 'toggle-merge': {
                    // 从localStorage读取当前状态
                    let currentState = false;
                    try {
                      currentState = localStorage.getItem('danmaku_merge_enabled') === 'true';
                    } catch (e) {
                      console.warn('[DanmuTV] 读取合并状态失败', e);
                    }
                    
                    const newState = !currentState;
                    
                    try {
                      // 保存新状态到localStorage
                      localStorage.setItem('danmaku_merge_enabled', String(newState));
                      console.log('[danmaku] 弹幕合并状态已切换:', currentState, '->', newState);
                      
                      preferences.current.merge = newState;
                      setDanmakuMergeEnabled(newState);
                      target.textContent = '弹幕合并: ' + (newState ? '已开启' : '已关闭');
                      await reloadDanmakuWithFilter();
                    } catch (e) {
                      console.error('[DanmuTV] 保存弹幕合并开关失败:', e);
                      showPlayerNotice('切换失败', 1500);
                    }
                    break;
                  }

                  case 'merge-window': {
                    const val = await showInputDialog(
                      '合并窗口时长（秒）\n在此时间内的相同弹幕将被合并',
                      String(preferences.current.window)
                    );
                    if (val === null) break;
                    
                    const n = Math.max(1, Number(val) || 5);
                    try {
                      localStorage.setItem('danmaku_merge_window', String(n));
                      console.log('[danmaku] 合并窗口已设置为:', n, '秒');
                      
                      preferences.current.window = n;
                      setDanmakuMergeWindow(n);
                      target.textContent = `合并窗口时长（${n}秒）`;
                      if (preferences.current.merge) await reloadDanmakuWithFilter();
                      showPlayerNotice(`合并窗口已设置为 ${n} 秒`, 1500);
                    } catch (e) {
                      console.error('[DanmuTV] 保存合并窗口失败:', e);
                      showPlayerNotice('设置失败', 1500);
                    }
                    break;
                  }
                }
              });
            },
          },
        ],
      });

      // 监听播放器事件
      artPlayerRef.current.on('ready', () => {
        setError(null);
        
        console.log('[danmaku] 播放器已准备就绪,弹幕合并功能已启用');
        
        // 挂到 window.art 方便调试
        try {
          // @ts-ignore
          window.art = artPlayerRef.current;
        } catch (e) {
          // 忽略 window.art 挂载失败
        }
        
        fullscreenControl.current = bindFullscreen(artPlayerRef.current, (window as any).electronAPI);
        artPlayerRef.current.on('destroy', () => { fullscreenControl.current = null; });
      });


      const instance = artPlayerRef.current;
      instance.on('video:volumechange', () => {
        if (instance === artPlayerRef.current && sessionRef.current?.canSave()) {
          watch.save({ volume: instance.video.volume, muted: instance.video.muted });
        }
      });
      instance.on('video:ratechange', () => {
        if (instance === artPlayerRef.current && sessionRef.current?.canSave()) {
          if (speedOptions.includes(instance.video.playbackRate)) watch.save({ rate: instance.video.playbackRate });
        }
      });

      instance.on('video:canplay', () => {
        const active = sessionRef.current;
        if (instance !== artPlayerRef.current || instance.video.readyState < 3 || !active?.ready()) return;
        if (resumeTimeRef.current && resumeTimeRef.current > 0) {
          try {
            const duration = artPlayerRef.current.duration || 0;
            let target = resumeTimeRef.current;
            if (duration && target >= duration - 2) {
              target = Math.max(0, duration - 5);
            }
            artPlayerRef.current.currentTime = target;
            console.log('成功恢复播放进度到:', resumeTimeRef.current);
          } catch (err) {
            console.warn('恢复播放进度失败:', err);
          }
        }
        resumeTimeRef.current = null;

        setIsVideoLoading(false);
        if (watch.pauseOnReady.current) {
          resumePlayRef.current = false;
          watch.pauseOnReady.current = false;
          instance.video.pause();
        } else if (resumePlayRef.current) {
          resumePlayRef.current = false;
          void instance.video.play().catch(() => {});
        }
        const { volume, muted, rate } = watch.get();
        if (instance.video.volume !== volume) instance.video.volume = volume;
        if (instance.video.muted !== muted) instance.video.muted = muted;
        if (instance.video.playbackRate !== rate) instance.video.playbackRate = rate;
      });

      const finishEpisode = (skipping: boolean) => {
        const active = sessionRef.current;
        if (instance !== artPlayerRef.current || !active?.canSave()) return;
        const current = detailRef.current;
        const hasNext = current && !current.isMovieVersionList &&
          current.episodes[currentEpisodeIndexRef.current + 1];
        watch.finish(active, instance.template.$player, hasNext ? () => {
          resumePlayRef.current = true;
          handleNextEpisode();
        } : null, skipping);
      };
      instance.on('video:play', () => { if (instance === artPlayerRef.current) watch.cancel(); });
      instance.on('video:seeking', () => { if (instance === artPlayerRef.current) watch.cancel(); });
      instance.on('video:timeupdate', () => {
        if (instance !== artPlayerRef.current || !sessionRef.current?.canSave() ||
            instance.video.paused || instance.video.seeking || instance.video.ended) return;
        const config = skipConfigRef.current;
        const action = skipGuard.current.check(config, instance.currentTime, instance.duration);
        if (action === 'intro') {
          instance.currentTime = config.intro_time;
          showPlayerNotice('已跳过片头 · ' + formatTime(config.intro_time), 1800);
        } else if (action === 'outro') {
          finishEpisode(true);
        }
      });

      instance.on('video:error', () => {
        if (instance === artPlayerRef.current && instance.video.error) {
          sessionRef.current?.fail('当前片源播放失败');
        }
      });

      instance.on('video:ended', () => {
        if (instance !== artPlayerRef.current || !instance.video.ended) return;
        void saveCurrentPlayProgress();
        finishEpisode(false);
      });

      artPlayerRef.current.on('video:timeupdate', () => {
        if (instance !== artPlayerRef.current || !sessionRef.current?.canSave()) return;
        if (instance.currentTime > 0 && Number.isFinite(instance.currentTime)) lastPosition.current = instance.currentTime;
        const now = Date.now();
        let interval = 5000;
        if (process.env.NEXT_PUBLIC_STORAGE_TYPE === 'd1') {
          interval = 10000;
        }
        if (process.env.NEXT_PUBLIC_STORAGE_TYPE === 'upstash') {
          interval = 20000;
        }
        if (now - lastSaveTimeRef.current > interval) {
          saveCurrentPlayProgress();
          lastSaveTimeRef.current = now;
        }
      });

      instance.on('video:pause', () => {
        if (instance === artPlayerRef.current) void saveCurrentPlayProgress();
      });

      if (artPlayerRef.current?.video && !/\.m3u8(?:[?#]|$)/i.test(videoUrl)) {
        ensureVideoSource(
          artPlayerRef.current.video as HTMLVideoElement,
          videoUrl
        );
      }

      danmakuPluginRef.current = getDanmakuPlugin();
    } catch (err) {
      console.error('创建播放器失败:', err);
      session.fail('播放器初始化失败');
    }
    return stopSession;
  }, [Artplayer, Hls, artplayerPluginDanmuku, sourceKey, videoUrl, loading, blockAdEnabled, retry]);

  // Release HLS and the danmaku worker when leaving the play page.
  useEffect(() => {
    return () => {
      skipRevision.current++;
      const player = artPlayerRef.current;
      player?.video?.hls?.destroy();
      player?.destroy();
      artPlayerRef.current = null;
      danmakuPluginRef.current = null;
    };
  }, []);

  useEffect(() => {
    offsetRef.current = 0;
  }, [sourceKey]);

  // Resolve legacy manual settings in priority order. Never let a delayed
  // response from an old episode write into the current player.
  const restoreManual = async (signal: AbortSignal) => {
    const file = batchEnabled ? loadBatchDanmakuConfig()?.files?.[currentEpisodeIndex] : undefined;
    if (file?.content) {
      try {
        return await fetchDanmakuFromText(file.content);
      } catch {
        // Try a saved series or single episode when the local entry is broken.
      }
    }
    const series = loadSeriesDanmakuConfig();
    const history = loadDanmakuHistory();
    const choices: (DanmakuHistory | null)[] = [
      series ? { ...series, ep: getCurrentEpisode() } : null, history,
    ];
    for (const saved of choices) {
      if (signal.aborted || !saved?.value ||
          !['season_id','media_id','cid','bv','link','ep_id'].includes(saved.type)) continue;
      const params = new URLSearchParams({ [saved.type]: saved.value });
      if (saved.ep) params.set('ep', String(saved.ep));
      if (saved.p) params.set('p', String(saved.p));
      try {
        return await fetchDanmakuFromUrl('/api/danmaku/bilibili?' + params, signal);
      } catch {
        if (signal.aborted) return null;
      }
    }
    return null;
  };

  const [autoOn, setAutoOn] = useState(true);
  const [autoStatus, setAutoStatus] = useState('等待播放');
  const [mismatch, setMismatch] = useState<{ key: string; actual: number; expected: number }>();
  const alternative = autoOn && detail && mismatch?.key === sourceKey && !playbackError
    ? alternateEdition(detail, availableSources, mismatch.actual, mismatch.expected)
    : undefined;
  const [refreshAuto, setRefreshAuto] = useState(0);
  useEffect(() => {
    try { setAutoOn(localStorage.getItem('auto-danmaku') !== 'off'); } catch {}
  }, []);

  useEffect(() => {
    setMismatch(undefined);
    const player = artPlayerRef.current;
    const video = player?.video as HTMLVideoElement | undefined;
    if (playbackError || !video || loading || !videoUrl || !videoTitle || !totalEpisodes ||
        sourceKey !== restoredKey || detail?.episodes[currentEpisodeIndex] !== videoUrl) return;
    const plugin = getDanmakuPlugin();
    if (!plugin) return;
    const controller = new AbortController();
    const { signal } = controller;
    const current = () => !signal.aborted && player === artPlayerRef.current;
    const status = (s: string) => { if (current()) setAutoStatus(s); };
    const render = async (data: any[]) => {
      if (current()) await renderComments(data, signal);
    };
    async function start() {
      if (!current() || !video) return;
      status('正在匹配…');
      try {
        const duration = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
        const response = await fetch('/api/danmaku/auto', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(15500)]),
          body: JSON.stringify({ title: videoTitle, year: String(videoYear || '').match(/\d{4}/)?.[0] || '',
            episode: detail?.isMovieVersionList ? 0 : episodeForMatch(detail?.type_name || '', totalEpisodes, currentEpisodeIndex), duration })
        });
        if (!response.ok) throw new Error('查询失败');
        const { result, durationMismatch, expectedDuration } = await response.json();
        if (!current()) return;
        if (!result && durationMismatch) {
          if (expectedDuration) setMismatch({ key: sourceKey, actual: duration, expected: expectedDuration });
          status('片长与弹幕版本不符，可尝试换源');
          return;
        }
        if (!result) { status('无确定匹配，可手动选择'); return; }
        if (result.bili) {
          try {
            status('正在获取 B 站弹幕…');
            const data = await fetchDanmakuFromUrl('/api/danmaku/bilibili?ep_id=' + result.bili,
              AbortSignal.any([signal, AbortSignal.timeout(14000)]));
            if (!current()) return;
            await render(data);
            status('B 站 · ' + data.length + ' 条');
            return;
          } catch {
            if (!current()) return;
            if (!result.qq) throw new Error('弹幕加载失败');
          }
        }
        status('正在获取腾讯视频弹幕…');
        await followTencent(result.qq, video, signal, render, status, () => offsetRef.current);
      } catch { status('暂未获取，可重试'); }
    }
    let started = false;
    const begin = () => {
      if (started || !current() || video.readyState < 1 || !Number.isFinite(video.duration) || video.duration <= 0) return;
      started = true;
      void start();
    };
    let timer: number | undefined;
    const prepare = async () => {
      status('正在恢复弹幕…');
      const useManual = shouldUseSavedComments(autoOn, autoOverride, sourceKey);
      if (useManual && loadedDanmakuSources.length) {
        await applyAllDanmakuSources(signal);
        status('优先使用手动弹幕');
        return;
      }
      const saved = useManual ? await restoreManual(signal) : null;
      if (!current()) return;
      if (saved) {
        await render(saved);
        status('已恢复历史弹幕');
        return;
      }
      if (!autoOn) { status('已关闭'); return; }
      status('等待视频信息');
      timer = window.setTimeout(begin, 350);
      video!.addEventListener('loadedmetadata', begin, { signal });
      video!.addEventListener('durationchange', begin, { signal });
    };
    void prepare().catch(() => status('弹幕加载失败，可重试'));
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      lastDanmakuDataRef.current = null;
      if (player === artPlayerRef.current) void replaceComments(plugin, []).catch(() => {});
    };
  }, [autoOn, refreshAuto, videoTitle, videoYear, totalEpisodes, currentEpisodeIndex,
      sourceKey, restoredKey, videoUrl, loading, Artplayer, Hls, artplayerPluginDanmuku,
      loadedDanmakuSources, blockAdEnabled, detail?.type_name, autoOverride, batchEnabled, playbackError, retry]);

  if (loading) {
    return (
      <PageLayout activePath='/play'>
        <div className='flex items-center justify-center min-h-screen bg-transparent'>
          <div className='text-center max-w-md mx-auto px-6'>
            {/* 动画影院图标 */}
            <div className='relative mb-8'>
              <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                <div className='text-white text-4xl'>
                  {loadingStage === 'searching' && '🔍'}
                  {loadingStage === 'preferring' && '⚡'}
                  {loadingStage === 'fetching' && '🎬'}
                  {loadingStage === 'ready' && '✨'}
                </div>
                {/* 旋转光环 */}
                <div className='absolute -inset-2 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl opacity-20 animate-spin'></div>
              </div>

              {/* 浮动粒子效果 */}
              <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                <div className='absolute top-2 left-2 w-2 h-2 bg-green-400 rounded-full animate-bounce'></div>
                <div
                  className='absolute top-4 right-4 w-1.5 h-1.5 bg-emerald-400 rounded-full animate-bounce'
                  style={{ animationDelay: '0.5s' }}
                ></div>
                <div
                  className='absolute bottom-3 left-6 w-1 h-1 bg-lime-400 rounded-full animate-bounce'
                  style={{ animationDelay: '1s' }}
                ></div>
              </div>
            </div>

            {/* 进度指示器 */}
            <div className='mb-6 w-80 mx-auto'>
              <div className='flex justify-center space-x-2 mb-4'>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${
                    loadingStage === 'searching' || loadingStage === 'fetching'
                      ? 'bg-green-500 scale-125'
                      : loadingStage === 'preferring' ||
                        loadingStage === 'ready'
                      ? 'bg-green-500'
                      : 'bg-gray-300'
                  }`}
                ></div>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${
                    loadingStage === 'preferring'
                      ? 'bg-green-500 scale-125'
                      : loadingStage === 'ready'
                      ? 'bg-green-500'
                      : 'bg-gray-300'
                  }`}
                ></div>
                <div
                  className={`w-3 h-3 rounded-full transition-all duration-500 ${
                    loadingStage === 'ready'
                      ? 'bg-green-500 scale-125'
                      : 'bg-gray-300'
                  }`}
                ></div>
              </div>

              {/* 进度条 */}
              <div className='w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2 overflow-hidden'>
                <div
                  className='h-full bg-gradient-to-r from-green-500 to-emerald-600 rounded-full transition-all duration-1000 ease-out'
                  style={{
                    width:
                      loadingStage === 'searching' ||
                      loadingStage === 'fetching'
                        ? '33%'
                        : loadingStage === 'preferring'
                        ? '66%'
                        : '100%',
                  }}
                ></div>
              </div>
            </div>

            {/* 加载消息 */}
            <div className='space-y-2'>
              <p className='text-xl font-semibold text-gray-800 dark:text-gray-200 animate-pulse'>
                {loadingMessage}
              </p>
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  if (error) {
    return (
      <PageLayout activePath='/play'>
        <div className='flex items-center justify-center min-h-screen bg-transparent'>
          <div className='text-center max-w-md mx-auto px-6'>
            {/* 错误图标 */}
            <div className='relative mb-8'>
              <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-red-500 to-orange-500 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                <div className='text-white text-4xl'>😵</div>
                {/* 脉冲效果 */}
                <div className='absolute -inset-2 bg-gradient-to-r from-red-500 to-orange-500 rounded-2xl opacity-20 animate-pulse'></div>
              </div>

              {/* 浮动错误粒子 */}
              <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                <div className='absolute top-2 left-2 w-2 h-2 bg-red-400 rounded-full animate-bounce'></div>
                <div
                  className='absolute top-4 right-4 w-1.5 h-1.5 bg-orange-400 rounded-full animate-bounce'
                  style={{ animationDelay: '0.5s' }}
                ></div>
                <div
                  className='absolute bottom-3 left-6 w-1 h-1 bg-yellow-400 rounded-full animate-bounce'
                  style={{ animationDelay: '1s' }}
                ></div>
              </div>
            </div>

            {/* 错误信息 */}
            <div className='space-y-4 mb-8'>
              <h2 className='text-2xl font-bold text-gray-800 dark:text-gray-200'>
                哎呀，出现了一些问题
              </h2>
              <div className='bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4'>
                <p className='text-red-600 dark:text-red-400 font-medium'>
                  {error}
                </p>
              </div>
              {showAlternatives ? (
                <div className="flex max-h-56 flex-col gap-2 overflow-auto">
                  {availableSources.map(item => (
                    <button key={`${item.source}:${item.id}`} type="button"
                      className="rounded-lg border border-green-600 px-3 py-2 text-sm hover:bg-green-600/10"
                      onClick={() => selectSource(item, item.episodes.findIndex(Boolean), 0)}>
                      {item.source_name} · {item.title} {item.year} · {summarizeMedia([item])}
                      {!item.isMovieVersionList && item.episodes.length > 1 && ' · 从第 ' + (item.episodes.findIndex(Boolean) + 1) + ' 集开始'}
                    </button>
                  ))}
                </div>
              ) : (
                <p className='text-sm text-gray-500 dark:text-gray-400'>请检查网络连接或尝试刷新页面</p>
              )}
            </div>

            {/* 操作按钮 */}
            <div className='space-y-3'>
              <button
                onClick={() =>
                  videoTitle
                    ? router.push(`/search?q=${encodeURIComponent(videoTitle)}`)
                    : router.back()
                }
                className='w-full px-6 py-3 bg-gradient-to-r from-green-500 to-emerald-600 text-white rounded-xl font-medium hover:from-green-600 hover:to-emerald-700 transform hover:scale-105 transition-all duration-200 shadow-lg hover:shadow-xl'
              >
                {videoTitle ? '🔍 返回搜索' : '← 返回上页'}
              </button>

              <button
                onClick={() => window.location.reload()}
                className='w-full px-6 py-3 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-xl font-medium hover:bg-gray-200 dark:hover:bg-gray-600 transition-colors duration-200'
              >
                🔄 重新尝试
              </button>
            </div>
          </div>
        </div>
      </PageLayout>
    );
  }

  return (
    <>
      <PageLayout activePath='/play'>
        <div className='flex flex-col gap-3 py-4 px-5 lg:px-[3rem] 2xl:px-20'>
          {/* 第一行：影片标题 */}
          <div className='py-1'>
            <h1 className='text-xl font-semibold text-gray-900 dark:text-gray-100'>
              {videoTitle || '影片标题'}
              {totalEpisodes > 1 && !detail?.isMovieVersionList && (
                <span className='text-gray-500 dark:text-gray-400'>
                  {` > 第 ${currentEpisodeIndex + 1} 集`}
                </span>
              )}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
              {detail && (
                <span aria-label="当前片源语言" title="根据当前片源标注，实际以播放为准"
                  className="text-teal-700 dark:text-teal-300">
                  {formatMedia(detail, currentEpisodeIndex)}
                </span>
              )}
              <button type="button" aria-pressed={autoOn} className="rounded-full border px-3 py-1 text-green-700 dark:text-green-400"
                title="开启后会向 360 影视查询片名，并获取 B 站或腾讯视频弹幕"
                onClick={() => {
                  try { localStorage.setItem('auto-danmaku', autoOn ? 'off' : 'on'); } catch {}
                  setAutoOverride('');
                  setAutoOn(!autoOn);
                }}>
                自动弹幕 {autoOn ? '开' : '关'}
              </button>
              <span role="status" className="text-gray-600 dark:text-gray-300">{autoStatus}</span>
              {autoNotice && <span role="status" className="text-green-600 dark:text-green-400">{autoNotice}</span>}
              {alternative && <button type="button" className="text-green-700 dark:text-green-400 hover:underline"
                onClick={() => handleSourceChange(alternative.source, alternative.id)}>
                换到{alternative.source_name}（约 {Math.round((alternative.durationSeconds || 0) / 60)} 分钟）
              </button>}
              {autoOn && <button type="button" className="hover:underline"
                title="本集临时使用自动弹幕，保留已保存的手动来源"
                onClick={() => {
                  if (loadedDanmakuSources.length || autoStatus === '已恢复历史弹幕' || (batchEnabled && batchCount)) {
                    setAutoOverride(sourceKey);
                  }
                  setRefreshAuto(n => n + 1);
                }}>重新匹配</button>}
              {autoOverride === sourceKey && <button type="button" className="hover:underline"
                onClick={() => setAutoOverride('')}>恢复手动弹幕</button>}
              <button type="button" className="hover:underline" onClick={() => setDanmakuPanelOpen(true)}>手动弹幕</button>
              {watch.controls}
            </div>
          </div>
          {/* 第二行：播放器和选集 */}
          <div className='space-y-2'>
            {/* 折叠控制 - 仅在 lg 及以上屏幕显示 */}
            <div className='hidden lg:flex justify-end'>
              <button
                onClick={() =>
                  setIsEpisodeSelectorCollapsed(!isEpisodeSelectorCollapsed)
                }
                className='group relative flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-white/80 hover:bg-white dark:bg-gray-800/80 dark:hover:bg-gray-800 backdrop-blur-sm border border-gray-200/50 dark:border-gray-700/50 shadow-sm hover:shadow-md transition-all duration-200'
                title={
                  isEpisodeSelectorCollapsed ? '显示选集面板' : '隐藏选集面板'
                }
              >
                <svg
                  className={`w-3.5 h-3.5 text-gray-500 dark:text-gray-400 transition-transform duration-200 ${
                    isEpisodeSelectorCollapsed ? 'rotate-180' : 'rotate-0'
                  }`}
                  fill='none'
                  stroke='currentColor'
                  viewBox='0 0 24 24'
                >
                  <path
                    strokeLinecap='round'
                    strokeLinejoin='round'
                    strokeWidth='2'
                    d='M9 5l7 7-7 7'
                  />
                </svg>
                <span className='text-xs font-medium text-gray-600 dark:text-gray-300'>
                  {isEpisodeSelectorCollapsed ? '显示' : '隐藏'}
                </span>

                {/* 精致的状态指示点 */}
                <div
                  className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full transition-all duration-200 ${
                    isEpisodeSelectorCollapsed
                      ? 'bg-orange-400 animate-pulse'
                      : 'bg-green-400'
                  }`}
                ></div>
              </button>
            </div>

            <div
              className={`grid gap-4 lg:h-[500px] xl:h-[650px] 2xl:h-[750px] transition-all duration-300 ease-in-out ${
                isEpisodeSelectorCollapsed
                  ? 'grid-cols-1'
                  : 'grid-cols-1 md:grid-cols-4'
              }`}
            >
              {/* 播放器 */}
              <div
                className={`h-full transition-all duration-300 ease-in-out rounded-xl border border-white/0 dark:border-white/30 ${
                  isEpisodeSelectorCollapsed ? 'col-span-1' : 'md:col-span-3'
                }`}
              >
                <div className='relative w-full h-[300px] lg:h-full'>
                  <div
                    ref={artRef}
                    className='bg-black w-full h-full rounded-xl overflow-hidden shadow-lg'
                  ></div>

                  {playbackError && (
                    <div role="alert" className="absolute inset-0 z-[500] flex flex-col items-center justify-center gap-4 rounded-xl bg-black/85 px-6 text-center text-white">
                      <p>{playbackError}，可重试或在换源列表中选择其他片源。</p>
                      <button type="button" className="rounded-lg bg-green-700 px-5 py-2 hover:bg-green-600"
                        onClick={() => {
                          setFailedUrls(new Set());
                          setPlaybackError('');
                          setAutoNotice('');
                          setRetry(n => n + 1);
                        }}>重新加载视频</button>
                    </div>
                  )}
                  {isVideoLoading && (
                    <div className='absolute inset-0 bg-black/85 backdrop-blur-sm rounded-xl flex items-center justify-center z-[500] transition-all duration-300'>
                      <div className='text-center max-w-md mx-auto px-6'>
                        {/* 动画影院图标 */}
                        <div className='relative mb-8'>
                          <div className='relative mx-auto w-24 h-24 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl shadow-2xl flex items-center justify-center transform hover:scale-105 transition-transform duration-300'>
                            <div className='text-white text-4xl'>🎬</div>
                            {/* 旋转光环 */}
                            <div className='absolute -inset-2 bg-gradient-to-r from-green-500 to-emerald-600 rounded-2xl opacity-20 animate-spin'></div>
                          </div>

                          {/* 浮动粒子效果 */}
                          <div className='absolute top-0 left-0 w-full h-full pointer-events-none'>
                            <div className='absolute top-2 left-2 w-2 h-2 bg-green-400 rounded-full animate-bounce'></div>
                            <div
                              className='absolute top-4 right-4 w-1.5 h-1.5 bg-emerald-400 rounded-full animate-bounce'
                              style={{ animationDelay: '0.5s' }}
                            ></div>
                            <div
                              className='absolute bottom-3 left-6 w-1 h-1 bg-lime-400 rounded-full animate-bounce'
                              style={{ animationDelay: '1s' }}
                            ></div>
                          </div>
                        </div>

                        {/* 换源消息 */}
                        <div className='space-y-2'>
                          <p className='text-xl font-semibold text-white animate-pulse'>
                            {videoLoadingStage === 'sourceChanging'
                              ? '🔄 切换播放源...'
                              : '🔄 视频加载中...'}
                          </p>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* 选集和换源 - 在移动端始终显示，在 lg 及以上可折叠 */}
              <div
                className={`h-[300px] lg:h-full md:overflow-hidden transition-all duration-300 ease-in-out ${
                  isEpisodeSelectorCollapsed
                    ? 'md:col-span-1 lg:hidden lg:opacity-0 lg:scale-95'
                    : 'md:col-span-1 lg:opacity-100 lg:scale-100'
                }`}
              >
                <EpisodeSelector
                  key={detail?.isMovieVersionList ? 'versions' : totalEpisodes > 1 ? 'series' : 'single'}
                  totalEpisodes={detail?.isMovieVersionList ? 1 : totalEpisodes}
                  value={currentEpisodeIndex + 1}
                  onChange={handleEpisodeChange}
                  onSourceChange={handleSourceChange}
                  currentSource={currentSource}
                  currentId={currentId}
                  playingUrl={videoUrl}
                  videoTitle={searchTitle || videoTitle}
                  availableSources={availableSources}
                  sourceSearchLoading={sourceSearchLoading}
                  precomputedVideoInfo={optimizationEnabled ? precomputedVideoInfo : undefined}
                  failedUrls={failedUrls}
                />
              </div>
            </div>
          </div>

          {/* 详情展示 */}
          <div className='grid grid-cols-1 md:grid-cols-4 gap-4'>
            {/* 文字区 */}
            <div className='md:col-span-3'>
              <div className='p-6 flex flex-col min-h-0'>
                {/* 标题 */}
                <h1 className='text-3xl font-bold mb-2 tracking-wide flex items-center flex-shrink-0 text-center md:text-left w-full'>
                  {videoTitle || '影片标题'}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleToggleFavorite();
                    }}
                    className='ml-3 flex-shrink-0 hover:opacity-80 transition-opacity'
                  >
                    <FavoriteIcon filled={favorited} />
                  </button>
                </h1>

                {/* 关键信息行 */}
                <div className='flex flex-wrap items-center gap-3 text-base mb-4 opacity-80 flex-shrink-0'>
                  {detail?.class && (
                    <span className='text-green-600 font-semibold'>
                      {detail.class}
                    </span>
                  )}
                  {(detail?.year || videoYear) && (
                    <span>{detail?.year || videoYear}</span>
                  )}
                  {detail?.source_name && (
                    <span className='border border-gray-500/60 px-2 py-[1px] rounded'>
                      {detail.source_name}
                    </span>
                  )}
                  {detail?.type_name && <span>{detail.type_name}</span>}
                </div>
                {/* 剧情简介 */}
                {detail?.desc && (
                  <div
                    className='mt-0 text-base leading-relaxed opacity-90 overflow-y-auto pr-2 flex-1 min-h-0 scrollbar-hide'
                    style={{ whiteSpace: 'pre-line' }}
                  >
                    {detail.desc}
                  </div>
                )}
              </div>
            </div>

            {/* 封面展示 */}
            <div className='hidden md:block md:col-span-1 md:order-first'>
              <div className='pl-0 py-4 pr-6'>
                <div className='bg-gray-300 dark:bg-gray-700 aspect-[2/3] flex items-center justify-center rounded-xl overflow-hidden'>
                  {videoCover ? (
                    <img
                      src={processImageUrl(videoCover)}
                      alt={videoTitle}
                      className='w-full h-full object-cover'
                    />
                  ) : (
                    <span className='text-gray-600 dark:text-gray-400'>
                      封面图片
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </PageLayout>


      {danmakuPanelOpen && (
        <div className='fixed inset-0 z-[710] flex items-center justify-center bg-black/60 px-4 py-8 backdrop-blur-sm'>
          <div className='relative w-full max-w-xl rounded-2xl bg-white p-6 shadow-2xl dark:bg-gray-900 dark:text-gray-100'>
            <button
              onClick={() => setDanmakuPanelOpen(false)}
              className='absolute right-3 top-3 rounded-full p-1 text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-700 dark:text-gray-400 dark:hover:bg-gray-800 dark:hover:text-gray-200'
              aria-label='关闭弹幕面板'
            >
              <X className='h-4 w-4' />
            </button>

            <h2 className='text-xl font-semibold text-gray-900 dark:text-gray-100'>
              在线弹幕
            </h2>

            <div className='mt-2 rounded-lg bg-blue-50 p-3 text-sm text-blue-700 dark:bg-blue-900/20 dark:text-blue-300'>
              <p className='font-medium'>💡 推荐使用剧集弹幕</p>
              <p className='mt-1 text-xs'>
                对于连续剧，建议使用含"ss"或"md"的番剧链接、season_id 或
                media_id 加载弹幕。
                系统会自动记住该剧的弹幕配置，切换集数时自动加载对应弹幕。
              </p>
            </div>

            <div className='mt-4 space-y-3'>
              {(() => {
                // 添加弹幕源（不应用，仅添加到列表）
                const handleAddDanmakuSource = async () => {
                  const signal = uploadRef.current?.signal;
                  try {
                    setDanmakuLoading(true);
                    setDanmakuMsg(null);

                    let url = '';
                    let sourceLabel = '';
                    let data: any[] = [];
                    
                    // 处理本地文件
                    if (danmakuSourceType === 'local') {
                      const files = danmakuFilesRef.current;
                      if (files.length && signal) {
                        await saveBatchDanmakuConfig(files, signal);
                        if (signal.aborted) return;
                        setDanmakuMsg(`已按集保存 ${files.length} 个文件，本集单独添加的来源优先`);
                        setRefreshAuto(n => n + 1);
                        return;
                      }
                      const file = danmakuFileRef.current;
                      if (!file) throw new Error('请选择文件');
                      const text = await file.text();
                      data = await fetchDanmakuFromText(text);
                      sourceLabel = file.name;
                    } else {
                      // 处理在线弹幕
                      if (danmakuSourceType === 'cid') {
                        const cid = danmakuInput.trim();
                        if (!cid) throw new Error('请输入 cid');
                        url = `/api/danmaku/bilibili?cid=${encodeURIComponent(cid)}`;
                        sourceLabel = `CID: ${cid}`;
                      } else if (danmakuSourceType === 'bv') {
                        const v = danmakuInput.trim();
                        if (!v) throw new Error('请输入 BV 或含 BV 的链接');
                        url = `/api/danmaku/bilibili?bv=${encodeURIComponent(v)}&p=${encodeURIComponent(String(danmakuP))}`;
                        sourceLabel = `BV: ${v} P${danmakuP}`;
                      } else if (danmakuSourceType === 'season_id') {
                        const id = danmakuInput.trim();
                        if (!id) throw new Error('请输入 season_id');
                        url = `/api/danmaku/bilibili?season_id=${encodeURIComponent(id)}&ep=${encodeURIComponent(String(danmakuEp))}`;
                        sourceLabel = `Season: ${id} EP${danmakuEp}`;
                      } else if (danmakuSourceType === 'media_id') {
                        const id = danmakuInput.trim();
                        if (!id) throw new Error('请输入 media_id');
                        url = `/api/danmaku/bilibili?media_id=${encodeURIComponent(id)}&ep=${encodeURIComponent(String(danmakuEp))}`;
                        sourceLabel = `Media: ${id} EP${danmakuEp}`;
                      } else if (danmakuSourceType === 'ep_id') {
                        let id = danmakuInput.trim();
                        if (!id) throw new Error('请输入 ep_id');
                        // 支持 "ep733316" 或 "733316" 两种格式
                        if (/^ep\d+$/i.test(id)) {
                          id = id.substring(2);
                        }
                        url = `/api/danmaku/bilibili?ep_id=${encodeURIComponent(id)}`;
                        sourceLabel = `EP: ${id}`;
                      } else {
                        const link = danmakuInput.trim();
                        if (!link) throw new Error('请输入链接');
                        sourceLabel = link.length > 50 ? link.substring(0, 47) + '...' : link;
                        
                        const isBilibiliLink = link.includes('bilibili.com') || 
                                              link.includes('b23.tv') ||
                                              /BV[0-9A-Za-z]+/i.test(link);
                        
                        url = isBilibiliLink
                          ? `/api/danmaku/bilibili?link=${encodeURIComponent(link)}`
                          : `https://fc.lyz05.cn/?url=${encodeURIComponent(link)}`;
                      }
                      
                      data = await fetchDanmakuFromUrl(url, signal);
                    }

                    // 添加到源列表
                    const newSource: LoadedDanmakuSource = {
                      id: Date.now().toString() + Math.random().toString(36).substr(2, 9),
                      type: danmakuSourceType,
                      label: sourceLabel,
                      count: data.length,
                      data: data,
                    };
                    
                    if (signal?.aborted) return;
                    appendSource(newSource, signal);
                    
                    setDanmakuMsg(`已添加弹幕源：${sourceLabel} (${data.length}条)`);
                    showPlayerNotice(`已添加：${sourceLabel}`, 2000);
                    
                    // 清空输入
                    setDanmakuInput('');
                  } catch (e: any) {
                    if (signal?.aborted) return;
                    console.error('添加弹幕源失败', e);
                    const msg = e?.message || '添加失败';
                    setDanmakuMsg(msg);
                    triggerGlobalError(msg);
                  } finally {
                    if (!signal?.aborted) setDanmakuLoading(false);
                  }
                };

                // 定义加载处理函数（应用所有弹幕源）
                const handleLoadDanmaku = async () => {
                  try {
                    if (loadedDanmakuSources.length === 0) {
                      setDanmakuMsg('请先添加弹幕源');
                      return;
                    }

                    setDanmakuLoading(true);
                    if (autoOverride === sourceKey) setAutoOverride('');
                    else await applyAllDanmakuSources(uploadRef.current?.signal);
                    
                    setDanmakuMsg('弹幕已应用');
                    setTimeout(() => setDanmakuPanelOpen(false), 500);
                  } catch (e: any) {
                    console.error('加载弹幕失败', e);
                    const msg = e?.message || '加载失败';
                    setDanmakuMsg(msg);
                    triggerGlobalError(msg);
                  } finally {
                    setDanmakuLoading(false);
                  }
                };

                return (
                  <>
              <div className='flex items-center gap-3'>
                <label className='w-24 text-sm text-gray-600 dark:text-gray-400'>
                  类型
                </label>
                <select
                  value={danmakuSourceType}
                  onChange={(e) => setDanmakuSourceType(e.target.value as any)}
                  className='flex-1 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-800'
                >
                  <option value='link'>链接</option>
                  <option value='bv'>BV</option>
                  <option value='season_id'>season_id</option>
                  <option value='media_id'>media_id</option>
                  <option value='ep_id'>ep_id</option>
                  <option value='cid'>cid</option>
                  <option value='local'>本地</option>
                </select>
              </div>
              {danmakuSourceType !== 'local' ? (
                <div className='flex items-center gap-3'>
                  <label className='w-24 text-sm text-gray-600 dark:text-gray-400'>
                    输入
                  </label>
                  <input
                    value={danmakuInput}
                    onChange={(e) => setDanmakuInput(e.target.value)}
                    placeholder={
                      danmakuSourceType === 'bv'
                        ? '例如 BV1xx411c7mD 或含 BV 的链接'
                        : danmakuSourceType === 'season_id'
                        ? '例如 33802'
                        : danmakuSourceType === 'media_id'
                        ? '例如 28237168'
                        : danmakuSourceType === 'ep_id'
                        ? '例如 733316 或 ep733316'
                        : danmakuSourceType === 'cid'
                        ? '例如 210288241'
                        : '粘贴链接（B站/芒果TV/腾讯/优酷/爱奇艺/巴哈姆特等）'
                    }
                    className='flex-1 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-800'
                  />
                  <button
                    disabled={danmakuLoading}
                    onClick={handleAddDanmakuSource}
                    className='rounded-md border border-blue-500 bg-blue-500 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:border-blue-600 hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-70'
                  >
                    添加
                  </button>
                </div>
              ) : (
                <div className='flex flex-col gap-2'>
                  <div className='flex items-center gap-3'>
                    <label className='w-24 text-sm text-gray-600 dark:text-gray-400'>
                      文件
                    </label>
                    <input
                      type='file'
                      accept='.xml,.XML,.ass,.ASS,.json,.JSON'
                      multiple
                      onChange={(e) => {
                        const files = e.target.files;
                        if (files && files.length > 0) {
                          const fileArray = Array.from(files);
                          if (fileArray.length === 1) {
                            // 单文件：保持原逻辑
                            danmakuFileRef.current = fileArray[0];
                            danmakuFilesRef.current = [];
                            setDanmakuFilesList([]);
                            setDanmakuInput(fileArray[0].name);
                          } else {
                            // 多文件：批量模式 - 智能排序
                            const extractEpisodeNumber = (filename: string): number => {
                              // 尝试多种模式提取集数
                              // 模式1: 第X集、第X话、第X期
                              let match = filename.match(/第(\d+)[集话期]/);
                              if (match) return parseInt(match[1]);
                              
                              // 模式2: 正片_数字 (如：正片_01)
                              match = filename.match(/正片[_\s](\d+)/);
                              if (match) return parseInt(match[1]);
                              
                              // 模式3: EP数字、ep数字、E数字 (如：EP01, E01)
                              match = filename.match(/[Ee][Pp]?(\d+)/);
                              if (match) return parseInt(match[1]);
                              
                              // 模式4: 纯数字开头 (如：01、001)
                              match = filename.match(/^(\d+)/);
                              if (match) return parseInt(match[1]);
                              
                              // 模式5: 文件名中的任意连续数字 (如：包含"12"的文件)
                              match = filename.match(/(\d+)/);
                              if (match) return parseInt(match[1]);
                              
                              // 无法提取，返回一个大数使其排在最后
                              return 999999;
                            };
                            
                            const sortedFiles = fileArray.sort((a, b) => {
                              const numA = extractEpisodeNumber(a.name);
                              const numB = extractEpisodeNumber(b.name);
                              
                              // 如果集数不同，按集数排序
                              if (numA !== numB) {
                                return numA - numB;
                              }
                              
                              // 集数相同，按文件名字母顺序排序
                              return a.name.localeCompare(b.name, 'zh-CN');
                            });
                            
                            danmakuFileRef.current = null;
                            danmakuFilesRef.current = sortedFiles;
                            setDanmakuFilesList(sortedFiles);
                            setDanmakuInput(`已选择 ${fileArray.length} 个文件`);
                          }
                        }
                      }}
                      className='flex-1 text-sm text-gray-600 dark:text-gray-400'
                    />
                    <button type="button" disabled={danmakuLoading} onClick={handleAddDanmakuSource}
                      className="rounded-md bg-blue-500 px-3 py-1.5 text-sm text-white disabled:opacity-70">
                      {danmakuFilesList.length ? '按集导入' : '添加文件'}
                    </button>
                  </div>
                  {danmakuFilesList.length > 0 && (
                    <div className='ml-24 pl-2 border-l-2 border-blue-400 dark:border-blue-600'>
                      <div className='text-xs font-medium text-blue-600 dark:text-blue-400 mb-1'>
                        将从第1集开始匹配 ({danmakuFilesList.length} 个文件):
                      </div>
                      <div className='text-xs text-gray-500 dark:text-gray-400 space-y-0.5 max-h-32 overflow-y-auto'>
                        {danmakuFilesList.map((f, idx) => (
                          <div key={idx} className='flex items-center gap-2'>
                            <span className='text-blue-500 dark:text-blue-400 font-mono'>第{idx + 1}集</span>
                            <span className='text-gray-600 dark:text-gray-300'>→</span>
                            <span className='truncate'>{f.name}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {(danmakuSourceType === 'season_id' ||
                danmakuSourceType === 'media_id') && (
                <div className='flex items-center gap-3'>
                  <label className='w-24 text-sm text-gray-600 dark:text-gray-400'>
                    集数(ep)
                  </label>
                  <input
                    type='number'
                    min={1}
                    value={danmakuEp}
                    onChange={(e) =>
                      setDanmakuEp(Math.max(1, Number(e.target.value) || 1))
                    }
                    className='w-28 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-800'
                  />
                </div>
              )}
              {danmakuSourceType === 'bv' && (
                <div className='flex items-center gap-3'>
                  <label className='w-24 text-sm text-gray-600 dark:text-gray-400'>
                    分P(p)
                  </label>
                  <input
                    type='number'
                    min={1}
                    value={danmakuP}
                    onChange={(e) =>
                      setDanmakuP(Math.max(1, Number(e.target.value) || 1))
                    }
                    className='w-28 rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm dark:border-gray-600 dark:bg-gray-800'
                  />
                </div>
              )}

              {danmakuMsg ? (
                <div className='text-sm text-amber-700 dark:text-amber-300'>
                  {danmakuMsg}
                </div>
              ) : null}

              {batchCount > 0 && (
                <div className="flex items-center justify-between gap-3 rounded-lg border p-3 text-sm">
                  <span>本剧批量弹幕 · {batchCount} 个文件 · {batchEnabled ? '已启用' : '已停用'}</span>
                  <button type="button" disabled={danmakuLoading} className="text-green-700 hover:underline dark:text-green-400"
                    onClick={() => {
                      try {
                        localStorage.setItem(`danmaku_batch_disabled_${getSeriesKey()}`, String(batchEnabled));
                        setBatchEnabled(!batchEnabled);
                        setAutoOverride('');
                        setDanmakuMsg(batchEnabled ? '已停用本剧批量弹幕，原文件仍保留' : '已恢复本剧批量弹幕');
                      } catch { setDanmakuMsg('未能保存批量弹幕设置，请重试'); }
                    }}>{batchEnabled ? '停用批量弹幕' : '启用批量弹幕'}</button>
                </div>
              )}
              {loadedDanmakuSources.length > 0 && (
                <div className='mt-4 space-y-2'>
                  <div className='flex items-center justify-between'>
                    <h3 className='text-sm font-medium text-gray-700 dark:text-gray-300'>
                      已加载弹幕源 ({loadedDanmakuSources.length})
                    </h3>
                    <button
                      onClick={() => {
                        sourcesRef.current = [];
                        setLoadedDanmakuSources([]);
                        setDanmakuApplied(false);
                        saveLoadedDanmakuSources([]);
                        showPlayerNotice('已清空所有弹幕源', 1500);
                      }}
                      className='text-xs text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300'
                    >
                      清空全部
                    </button>
                  </div>
                  <div className='max-h-32 overflow-y-auto space-y-1 rounded-md border border-gray-200 dark:border-gray-700 p-2'>
                    {loadedDanmakuSources.map((source) => (
                      <div
                        key={source.id}
                        className='flex items-center justify-between gap-2 rounded bg-gray-50 dark:bg-gray-800 px-2 py-1.5 text-xs'
                      >
                        <div className='flex-1 min-w-0'>
                          <div className='font-medium text-gray-900 dark:text-gray-100 truncate'>
                            {source.label}
                          </div>
                          <div className='text-gray-500 dark:text-gray-400'>
                            {source.count.toLocaleString()} 条弹幕
                          </div>
                        </div>
                        <button
                          onClick={() => removeDanmakuSource(source.id)}
                          className='flex-shrink-0 rounded p-1 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20'
                          title='删除此源'
                        >
                          <X className='h-3 w-3' />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className='mt-2 flex justify-end gap-2'>
                <button
                  onClick={() => setDanmakuPanelOpen(false)}
                  className='rounded-md border border-gray-300 px-3 py-1.5 text-sm transition-colors hover:bg-gray-100 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-700'
                >
                  取消
                </button>
                <button
                  disabled={danmakuLoading || loadedDanmakuSources.length === 0}
                  onClick={handleLoadDanmaku}
                  className='rounded-md border border-green-500 bg-green-500 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:border-green-600 hover:bg-green-600 disabled:cursor-not-allowed disabled:opacity-70'
                >
                  {danmakuLoading ? '加载中...' : danmakuApplied ? '重新加载' : '加载弹幕'}
                </button>
              </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}

      {/* 剧集弹幕配置提示 */}
    </>
  );
}

// FavoriteIcon 组件
const FavoriteIcon = ({ filled }: { filled: boolean }) => {
  if (filled) {
    return (
      <svg
        className='h-7 w-7'
        viewBox='0 0 24 24'
        xmlns='http://www.w3.org/2000/svg'
      >
        <path
          d='M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z'
          fill='#ef4444' /* Tailwind red-500 */
          stroke='#ef4444'
          strokeWidth='2'
          strokeLinecap='round'
          strokeLinejoin='round'
        />
      </svg>
    );
  }
  return (
    <Heart className='h-7 w-7 stroke-[1] text-gray-600 dark:text-gray-300' />
  );
};

// 错误边界组件
class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; error: any }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: any) {
    return { hasError: true, error };
  }

  componentDidCatch(error: any, errorInfo: any) {
    console.error('[ErrorBoundary] Caught error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-gray-900">
          <div className="rounded-lg bg-red-900/20 p-8 text-center">
            <h2 className="mb-4 text-2xl font-bold text-red-500">页面加载失败</h2>
            <p className="mb-4 text-gray-300">
              {this.state.error?.message || '未知错误'}
            </p>
            <button
              onClick={() => window.location.reload()}
              className="rounded bg-blue-600 px-4 py-2 text-white hover:bg-blue-700"
            >
              刷新页面
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

export default function PlayPage() {
  return (
    <ErrorBoundary>
      <Suspense fallback={<div>Loading...</div>}>
        <PlayPageClient />
      </Suspense>
    </ErrorBoundary>
  );
}
