/* eslint-disable @typescript-eslint/no-explicit-any */

import { CheckCircle, Heart, ImageOff, Link, PlayCircleIcon } from 'lucide-react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { doubanSubjectId } from '@/lib/catalog';
import { mediaKind } from '@/lib/search-ranking';
import { checks, measurements, qualityLabel, urlsFor } from '@/lib/stream-checks';
import { rankStreams } from '@/lib/stream-ranking';
import { settlePoster, startPoster, watchPoster } from '@/lib/catalog-poster';
import {
  deleteFavorite,
  deletePlayRecord,
  generateStorageKey,
  isFavorited,
  saveFavorite,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { SearchResult } from '@/lib/types';
import { processImageUrl } from '@/lib/utils';

import { ImagePlaceholder } from '@/components/ImagePlaceholder';

function CardPoster({ src, title }: { src: string; title: string }) {
  const [poster, setPoster] = useState(() => startPoster(src));
  const image = useRef<HTMLImageElement>(null);
  const finish = useCallback((loaded: boolean) => {
    setPoster(current => settlePoster(current, poster.src, loaded));
  }, [poster.src]);

  useEffect(() => {
    if (poster.status !== 'loading' || !image.current) return;
    return watchPoster(image.current, () => finish(false));
  }, [poster.status, finish]);

  if (poster.status === 'failed') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-gray-100 text-sm text-gray-500 dark:bg-gray-800 dark:text-gray-400">
        <ImageOff size={28} aria-hidden="true" />
        暂无海报
      </div>
    );
  }
  return (
    <>
      {poster.status === 'loading' && <ImagePlaceholder aspectRatio="aspect-[2/3]" />}
      <Image key={poster.src} ref={image} src={poster.src} alt={title}
        fill className="object-cover" referrerPolicy="no-referrer"
        onLoad={() => finish(true)} onError={() => finish(false)} />
    </>
  );
}

interface VideoCardProps {
  id?: string;
  source?: string;
  title?: string;
  query?: string;
  poster?: string;
  episodes?: number;
  source_name?: string;
  progress?: number;
  year?: string;
  from: 'playrecord' | 'favorite' | 'search' | 'douban';
  currentEpisode?: number;
  douban_id?: string;
  onDelete?: () => void;
  rate?: string;
  items?: SearchResult[];
  searchItem?: SearchResult;
  mediaSummary?: string;
  type?: string;
}

export default function VideoCard({
  id,
  title = '',
  query = '',
  poster = '',
  episodes,
  source,
  source_name,
  progress = 0,
  year,
  from,
  currentEpisode,
  douban_id,
  onDelete,
  rate,
  items,
  searchItem,
  mediaSummary,
  type = '',
}: VideoCardProps) {
  const router = useRouter();
  const [favorited, setFavorited] = useState(false);

  const isAggregate = from === 'search' && !!items?.length;
  const [hover, setHover] = useState(false);
  const [checkText, setCheckText] = useState('');
  useEffect(() => {
    if (!hover || from !== 'search' || localStorage.getItem('enableOptimization') === 'false') return;
    const candidates = items || (searchItem ? [searchItem] : []);
    const urls = urlsFor(candidates, 0);
    if (!urls.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = setTimeout(async () => {
      setCheckText('正在验证片源…');
      const show = (finished: boolean) => {
        if (signal.aborted) return;
        const info = measurements(urls);
        const best = rankStreams(candidates, info, 0)[0];
        const match = best && info.get(best.url);
        if (match?.status === 'ok') {
          setCheckText('已验证 · ' + qualityLabel(match));
        } else if (finished) {
          setCheckText(!best ? '当前片源不可用' : '暂未确认可播线路');
        }
      };
      await checks.scan(urls.slice(0, 3), signal, () => show(false));
      show(true);
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [hover, from, items, searchItem]);

  const aggregateData = useMemo(() => {
    if (!isAggregate || !items) return null;
    const countMap = new Map<string, number>();
    const episodeCountMap = new Map<number, number>();
    const sources = new Set<string>();
    items.forEach((item) => {
      const subject = doubanSubjectId(item.douban_id);
      if (subject) countMap.set(subject, (countMap.get(subject) || 0) + 1);
      const len = item.episodes?.length || 0;
      if (len > 0) {
        sources.add(item.source);
        episodeCountMap.set(len, (episodeCountMap.get(len) || 0) + 1);
      }
    });

    const getMostFrequent = <T extends string | number>(
      map: Map<T, number>
    ) => {
      let maxCount = 0;
      let result: T | undefined;
      map.forEach((cnt, key) => {
        if (cnt > maxCount) {
          maxCount = cnt;
          result = key;
        }
      });
      return result;
    };

    return {
      first: items[0],
      sourceCount: sources.size,
      mostFrequentDoubanId: getMostFrequent(countMap),
      mostFrequentEpisodes: getMostFrequent(episodeCountMap) || 0,
    };
  }, [isAggregate, items]);

  const actualTitle = aggregateData?.first.title ?? title;
  const actualPoster = aggregateData?.first.poster ?? poster;
  const primaryPoster = processImageUrl(actualPoster);
  const actualSource = aggregateData?.first.source ?? source;
  const actualId = aggregateData?.first.id ?? id;
  const actualDoubanId = aggregateData?.mostFrequentDoubanId ?? doubanSubjectId(douban_id);
  const actualSearchType = aggregateData ? mediaKind(aggregateData.first) : type;
  const actualEpisodes = from === 'search' && actualSearchType === 'movie'
    ? 1 : aggregateData?.mostFrequentEpisodes ?? episodes;
  const actualYear = aggregateData?.first.year ?? year;
  const searchYear = from === 'search' ? String(actualYear ?? '').match(/\d{4}/)?.[0] || '年份未知' : '';
  const actualQuery = query || '';

  // 获取收藏状态
  useEffect(() => {
    if (from === 'douban' || !actualSource || !actualId) return;

    const fetchFavoriteStatus = async () => {
      try {
        const fav = await isFavorited(actualSource, actualId);
        setFavorited(fav);
      } catch (err) {
        throw new Error('检查收藏状态失败');
      }
    };

    fetchFavoriteStatus();

    // 监听收藏状态更新事件
    const storageKey = generateStorageKey(actualSource, actualId);
    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (newFavorites: Record<string, any>) => {
        // 检查当前项目是否在新的收藏列表中
        const isNowFavorited = !!newFavorites[storageKey];
        setFavorited(isNowFavorited);
      }
    );

    return unsubscribe;
  }, [from, actualSource, actualId]);

  const handleToggleFavorite = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (from === 'douban' || !actualSource || !actualId) return;
      try {
        if (favorited) {
          // 如果已收藏，删除收藏
          await deleteFavorite(actualSource, actualId);
          setFavorited(false);
        } else {
          // 如果未收藏，添加收藏
          await saveFavorite(actualSource, actualId, {
            title: actualTitle,
            source_name: source_name || '',
            year: actualYear || '',
            cover: actualPoster,
            total_episodes: actualEpisodes ?? 1,
            save_time: Date.now(),
          });
          setFavorited(true);
        }
      } catch (err) {
        throw new Error('切换收藏状态失败');
      }
    },
    [
      from,
      actualSource,
      actualId,
      actualTitle,
      source_name,
      actualYear,
      actualPoster,
      actualEpisodes,
      favorited,
    ]
  );

  const handleDeleteRecord = useCallback(
    async (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (from !== 'playrecord' || !actualSource || !actualId) return;
      try {
        await deletePlayRecord(actualSource, actualId);
        onDelete?.();
      } catch (err) {
        throw new Error('删除播放记录失败');
      }
    },
    [from, actualSource, actualId, onDelete]
  );

  const handleClick = useCallback(() => {
    const params = new URLSearchParams();
    if (from !== 'douban') {
      if (!actualSource || !actualId) return;
      params.set('source', actualSource);
      params.set('id', actualId);
      if (isAggregate) params.set('prefer', 'true');
      if (actualQuery.trim()) params.set('stitle', actualQuery.trim());
    }
    params.set('title', actualTitle.trim());
    if (actualDoubanId && from === 'search') params.set('subject', actualDoubanId);
    if (actualYear) params.set('year', actualYear);
    if (actualSearchType) params.set('stype', actualSearchType);
    router.push('/play?' + params.toString());
  }, [
    from,
    actualSource,
    actualId,
    router,
    actualTitle,
    actualYear,
    isAggregate,
    actualQuery,
    actualDoubanId,
    actualSearchType,
  ]);

  const config = useMemo(() => {
    const configs = {
      playrecord: {
        showSourceName: true,
        showProgress: true,
        showPlayButton: true,
        showHeart: true,
        showCheckCircle: true,
        showDoubanLink: false,
        showRating: false,
      },
      favorite: {
        showSourceName: true,
        showProgress: false,
        showPlayButton: true,
        showHeart: true,
        showCheckCircle: false,
        showDoubanLink: false,
        showRating: false,
      },
      search: {
        showSourceName: true,
        showProgress: false,
        showPlayButton: true,
        showHeart: !isAggregate,
        showCheckCircle: false,
        showDoubanLink: !!actualDoubanId,
        showRating: false,
      },
      douban: {
        showSourceName: false,
        showProgress: false,
        showPlayButton: true,
        showHeart: false,
        showCheckCircle: false,
        showDoubanLink: true,
        showRating: !!rate,
      },
    };
    return configs[from] || configs.search;
  }, [from, isAggregate, actualDoubanId, rate]);

  return (
    <div
      className='group relative w-full rounded-lg bg-transparent cursor-pointer transition-all duration-300 ease-in-out hover:scale-[1.05] hover:z-[500]'
      onClick={handleClick}
      onMouseEnter={() => { if (from === 'search') setHover(true); }}
      onMouseLeave={() => { setHover(false); setCheckText(''); }}
    >
      {/* 海报容器 */}
      <div className='relative aspect-[2/3] overflow-hidden rounded-lg'>
        <CardPoster key={primaryPoster} src={primaryPoster} title={actualTitle} />
        {checkText && (
          <span data-stream-check role="status"
            className="absolute inset-x-0 bottom-0 z-10 bg-black/85 px-2 py-2 text-center text-xs font-medium text-white pointer-events-none">
            {checkText}
          </span>
        )}

        {/* 悬浮遮罩 */}
        <div className='absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent opacity-0 transition-opacity duration-300 ease-in-out group-hover:opacity-100' />

        {/* 播放按钮 */}
        {config.showPlayButton && (
          <div className='absolute inset-0 flex items-center justify-center opacity-0 transition-all duration-300 ease-in-out delay-75 group-hover:opacity-100 group-hover:scale-100'>
            <PlayCircleIcon
              size={50}
              strokeWidth={0.8}
              className='text-white fill-transparent transition-all duration-300 ease-out hover:fill-green-500 hover:scale-[1.1]'
            />
          </div>
        )}

        {/* 操作按钮 */}
        {(config.showHeart || config.showCheckCircle) && (
          <div className='absolute bottom-3 right-3 flex gap-3 opacity-0 translate-y-2 transition-all duration-300 ease-in-out group-hover:opacity-100 group-hover:translate-y-0'>
            {config.showCheckCircle && (
              <CheckCircle
                onClick={handleDeleteRecord}
                size={20}
                className='text-white transition-all duration-300 ease-out hover:stroke-green-500 hover:scale-[1.1]'
              />
            )}
            {config.showHeart && (
              <Heart
                onClick={handleToggleFavorite}
                size={20}
                className={`transition-all duration-300 ease-out ${
                  favorited
                    ? 'fill-red-600 stroke-red-600'
                    : 'fill-transparent stroke-white hover:stroke-red-400'
                } hover:scale-[1.1]`}
              />
            )}
          </div>
        )}

        {/* 徽章 */}
        {config.showRating && rate && (
          <div className='absolute top-2 right-2 bg-pink-500 text-white text-xs font-bold w-7 h-7 rounded-full flex items-center justify-center shadow-md transition-all duration-300 ease-out group-hover:scale-110'>
            {rate}
          </div>
        )}

        {actualEpisodes && actualEpisodes > 1 && (
          <div className='absolute top-2 right-2 bg-green-500 text-white text-xs font-semibold px-2 py-1 rounded-md shadow-md transition-all duration-300 ease-out group-hover:scale-110'>
            {currentEpisode
              ? `${currentEpisode}/${actualEpisodes}`
              : actualEpisodes}
          </div>
        )}

        {/* 豆瓣链接 */}
        {config.showDoubanLink && actualDoubanId && (
          <a
            href={`https://movie.douban.com/subject/${actualDoubanId}`}
            target='_blank'
            rel='noopener noreferrer'
            onClick={(e) => e.stopPropagation()}
            className='absolute top-2 left-2 opacity-0 -translate-x-2 transition-all duration-300 ease-in-out delay-100 group-hover:opacity-100 group-hover:translate-x-0'
          >
            <div className='bg-green-500 text-white text-xs font-bold w-7 h-7 rounded-full flex items-center justify-center shadow-md hover:bg-green-600 hover:scale-[1.1] transition-all duration-300 ease-out'>
              <Link size={16} />
            </div>
          </a>
        )}
      </div>

      {/* 进度条 */}
      {config.showProgress && progress !== undefined && (
        <div className='mt-1 h-1 w-full bg-gray-200 rounded-full overflow-hidden'>
          <div
            className='h-full bg-green-500 transition-all duration-500 ease-out'
            style={{ width: `${progress}%` }}
          />
        </div>
      )}

      {/* 标题与来源 */}
      <div className='mt-2 text-center'>
        <div className='relative'>
          <span className='block text-sm font-semibold truncate text-gray-900 dark:text-gray-100 transition-colors duration-300 ease-in-out group-hover:text-green-600 dark:group-hover:text-green-400 peer'>
            {actualTitle}
          </span>
          {/* 自定义 tooltip */}
          <div className='absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 px-3 py-1 bg-gray-800 text-white text-xs rounded-md shadow-lg opacity-0 invisible peer-hover:opacity-100 peer-hover:visible transition-all duration-200 ease-out delay-100 whitespace-nowrap pointer-events-none'>
            {actualTitle}
            <div className='absolute top-full left-1/2 transform -translate-x-1/2 w-0 h-0 border-l-4 border-r-4 border-t-4 border-transparent border-t-gray-800'></div>
          </div>
        </div>
        {config.showSourceName && (searchYear || source_name) && (
          <span className='flex items-center justify-center gap-2 text-xs text-gray-500 dark:text-gray-400 mt-1'>
            {searchYear && <span className='shrink-0'>{searchYear}</span>}
            {aggregateData ? (
              <span>· {aggregateData.sourceCount} 个候选源</span>
            ) : source_name && (
              <span className='truncate border rounded px-2 py-0.5 border-gray-500/60 dark:border-gray-400/60 transition-all duration-300 ease-in-out group-hover:border-green-500/60 group-hover:text-green-600 dark:group-hover:text-green-400'>
                {source_name}
              </span>
            )}
          </span>
        )}
        {mediaSummary && (
          <span className="mt-1 block text-xs leading-5 text-teal-700 dark:text-teal-300"
            title={`片源标注，实际以播放为准 · ${mediaSummary}`}>
            {mediaSummary}
          </span>
        )}
      </div>
    </div>
  );
}
