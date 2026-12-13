/* eslint-disable no-console,react-hooks/exhaustive-deps,@typescript-eslint/no-explicit-any */

'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { canPrefetchCategory, getDoubanCategories, getDoubanList } from '@/lib/douban.client';
import { mergePage, type CategoryPreview } from '@/lib/catalog';
import type { DoubanItem } from '@/lib/types';

import DoubanCardSkeleton from '@/components/DoubanCardSkeleton';
import DoubanCustomSelector from '@/components/DoubanCustomSelector';
import DoubanSelector from '@/components/DoubanSelector';
import PageLayout from '@/components/PageLayout';
import VideoCard from '@/components/VideoCard';

function CatalogGrid({type, primary, secondary}: {type: string; primary: string; secondary: string}) {
  const [doubanData, setDoubanData] = useState<DoubanItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [stale, setStale] = useState(false);
  const [preview, setPreview] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [hasMore, setHasMore] = useState(true);
  const loadingRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<() => void>(() => {});
  const loadNext = useCallback(() => trigger.current(), []);
  const skeletonData = Array.from({length: 25}, (_, index) => index);

  useEffect(() => {
    let active = true;
    let busy = false;
    let exhausted = false;
    let start = 0;
    let rows: DoubanItem[] = [];
    let timer: ReturnType<typeof setTimeout>;
    const limit = 25;
    const request = (pageStart: number, onPreview?: CategoryPreview) => type === 'custom'
      ? getDoubanList({type: primary, tag: secondary, pageLimit: limit, pageStart})
      : getDoubanCategories({
          kind: type === 'movie' ? 'movie' : 'tv',
          category: type === 'movie' ? primary : type,
          type: secondary, pageLimit: limit, pageStart,
        }, onPreview);

    async function load() {
      if (!active || busy || exhausted) return;
      clearTimeout(timer);
      busy = true;
      setLoading(true);
      setError(false);
      try {
        const data = await request(start, cached => {
          if (!active) return;
          // Render a provisional page without mutating the last confirmed rows.
          // A different live ordering can then replace only this page.
          setDoubanData(mergePage(rows, cached, start, limit).list);
          setPreview(true);
        });
        if (!active) return;
        if (data.code !== 200 || !Array.isArray(data.list)) throw new Error('无效的分类数据');
        const page = mergePage(rows, data, start, limit);
        rows = page.list;
        start = page.next;
        exhausted = !page.more;
        setDoubanData(rows);
        setHasMore(page.more);
        if ('stale' in data && data.stale) setStale(true);
        // Warm one page only. Scrolling reuses the same promise or cached response.
        if (page.more && type !== 'custom' && canPrefetchCategory() && !('stale' in data && data.stale)) {
          timer = setTimeout(() => {
            if (active && !document.hidden) void request(start).catch(() => {});
          }, 250);
        }
      } catch {
        if (active) {
          setDoubanData(rows);
          setError(true);
        }
      } finally {
        busy = false;
        if (active) {
          setPreview(false);
          setLoading(false);
        }
      }
    }
    trigger.current = load;
    setStale(false);
    setDoubanData([]);
    setHasMore(true);
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [type, primary, secondary, refresh]);

  useEffect(() => {
    const target = loadingRef.current;
    if (loading || error || !hasMore || !target) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        observer.disconnect();
        loadNext();
      }
    }, {rootMargin:'0px 0px 900px 0px'});
    observer.observe(target);
    return () => observer.disconnect();
  }, [loading, error, hasMore, doubanData.length, loadNext]);

  return (
    <div className='max-w-[95%] mx-auto mt-8 overflow-visible'>
      {/* 内容网格 */}
      <div className='justify-start grid grid-cols-3 gap-x-2 gap-y-12 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,minmax(160px,1fr))] sm:gap-x-8 sm:gap-y-20'>
        {loading && !doubanData.length
          ? // 显示骨架屏
            skeletonData.map((index) => <DoubanCardSkeleton key={index} />)
          : // 显示实际数据
            doubanData.map(item => (
              <div key={item.id} className='w-full'>
                <VideoCard
                  from='douban'
                  title={item.title}
                  poster={item.poster}
                  douban_id={item.id}
                  rate={item.rate}
                  year={item.year}
                  type={type === 'movie' ? 'movie' : ''} // 电影类型严格控制，tv 不控
                />
              </div>
            ))}
      </div>

      {preview && <div role="status" className="mt-10 text-center text-gray-500">已显示本地缓存，正在更新榜单…</div>}
      {stale && !preview && (
        <div role="status" className="mt-10 text-center text-gray-500">
          部分内容来自本地缓存
          <button disabled={loading} className="ml-3 text-green-700 dark:text-green-400" onClick={() => setRefresh(n => n + 1)}>从头刷新</button>
        </div>
      )}
      {error && (
        <div role="status" className="mt-12 text-center text-gray-500 dark:text-gray-400">
          {doubanData.length ? '下一页加载失败，已保留当前内容。' : '分类暂时无法加载。'}
          <button className="ml-3 text-green-700 dark:text-green-400" onClick={loadNext}>重试</button>
        </div>
      )}
      {hasMore && !error && doubanData.length > 0 && (
        <div
          ref={loadingRef}
          className='flex justify-center mt-12 py-8'
        >
          {loading && !preview && (
            <div className='flex items-center gap-2'>
              <div className='animate-spin rounded-full h-6 w-6 border-b-2 border-green-500'></div>
              <span className='text-gray-600'>加载中...</span>
            </div>
          )}
        </div>
      )}

      {/* 没有更多数据提示 */}
      {!hasMore && doubanData.length > 0 && (
        <div className='text-center text-gray-500 py-8'>已加载全部内容</div>
      )}

      {/* 空状态 */}
      {!loading && !error && doubanData.length === 0 && (
        <div className='text-center text-gray-500 py-8'>暂无相关内容</div>
      )}
    </div>
  );
}

function DoubanPageClient() {
  const type = useSearchParams().get('type') || 'movie';
  return <CatalogPage key={type} type={type} />;
}

function CatalogPage({type}: {type: string}) {

  // 获取 runtimeConfig 中的自定义分类数据
  const [customCategories, setCustomCategories] = useState<
    Array<{ name: string; type: 'movie' | 'tv'; query: string }>
  >([]);

  // 选择器状态 - 完全独立，不依赖URL参数
  const [primarySelection, setPrimarySelection] = useState<string>(() => {
    return type === 'movie' ? '热门' : '';
  });
  const [secondarySelection, setSecondarySelection] = useState<string>(() => {
    if (type === 'movie') return '全部';
    if (type === 'tv') return 'tv';
    if (type === 'show') return 'show';
    return '全部';
  });

  // 获取自定义分类数据
  useEffect(() => {
    const runtimeConfig = (window as any).RUNTIME_CONFIG;
    if (runtimeConfig?.CUSTOM_CATEGORIES?.length > 0) {
      setCustomCategories(runtimeConfig.CUSTOM_CATEGORIES);
    }
  }, []);

  // 当type变化时重置选择器状态
  useEffect(() => {
    if (type === 'custom' && customCategories.length > 0) {
      // 自定义分类模式：优先选择 movie，如果没有 movie 则选择 tv
      const types = Array.from(
        new Set(customCategories.map((cat) => cat.type))
      );
      if (types.length > 0) {
        // 优先选择 movie，如果没有 movie 则选择 tv
        let selectedType = types[0]; // 默认选择第一个
        if (types.includes('movie')) {
          selectedType = 'movie';
        } else {
          selectedType = 'tv';
        }
        setPrimarySelection(selectedType);

        // 设置选中类型的第一个分类的 query 作为二级选择
        const firstCategory = customCategories.find(
          (cat) => cat.type === selectedType
        );
        if (firstCategory) {
          setSecondarySelection(firstCategory.query);
        }
      }
    } else {
      // 原有逻辑
      if (type === 'movie') {
        setPrimarySelection('热门');
        setSecondarySelection('全部');
      } else if (type === 'tv') {
        setPrimarySelection('');
        setSecondarySelection('tv');
      } else if (type === 'show') {
        setPrimarySelection('');
        setSecondarySelection('show');
      } else {
        setPrimarySelection('');
        setSecondarySelection('全部');
      }
    }

  }, [type, customCategories]);

  // 处理选择器变化
  const handlePrimaryChange = useCallback(
    (value: string) => {
      // 只有当值真正改变时才设置loading状态
      if (value !== primarySelection) {

        // 如果是自定义分类模式，同时更新一级和二级选择器
        if (type === 'custom' && customCategories.length > 0) {
          const firstCategory = customCategories.find(
            (cat) => cat.type === value
          );
          if (firstCategory) {
            // 批量更新状态，避免多次触发数据加载
            setPrimarySelection(value);
            setSecondarySelection(firstCategory.query);
          } else {
            setPrimarySelection(value);
          }
        } else {
          setPrimarySelection(value);
        }
      }
    },
    [primarySelection, type, customCategories]
  );

  const handleSecondaryChange = useCallback(
    (value: string) => {
      // 只有当值真正改变时才设置loading状态
      if (value !== secondarySelection) {
        setSecondarySelection(value);
      }
    },
    [secondarySelection]
  );

  const getPageTitle = () => {
    // 根据 type 生成标题
    return type === 'movie'
      ? '电影'
      : type === 'tv'
      ? '电视剧'
      : type === 'show'
      ? '综艺'
      : '自定义';
  };

  const getActivePath = () => {
    const params = new URLSearchParams();
    if (type) params.set('type', type);

    const queryString = params.toString();
    const activePath = `/douban${queryString ? `?${queryString}` : ''}`;
    return activePath;
  };

  return (
    <PageLayout activePath={getActivePath()}>
      <div className='px-4 sm:px-10 py-4 sm:py-8 overflow-visible'>
        {/* 页面标题和选择器 */}
        <div className='mb-6 sm:mb-8 space-y-4 sm:space-y-6'>
          {/* 页面标题 */}
          <div>
            <h1 className='text-2xl sm:text-3xl font-bold text-gray-800 mb-1 sm:mb-2 dark:text-gray-200'>
              {getPageTitle()}
            </h1>
            <p className='text-sm sm:text-base text-gray-600 dark:text-gray-400'>
              来自豆瓣的精选内容
            </p>
          </div>

          {/* 选择器组件 */}
          {type !== 'custom' ? (
            <div className='bg-white/60 dark:bg-gray-800/40 rounded-2xl p-4 sm:p-6 border border-gray-200/30 dark:border-gray-700/30 backdrop-blur-sm'>
              <DoubanSelector
                type={type as 'movie' | 'tv' | 'show'}
                primarySelection={primarySelection}
                secondarySelection={secondarySelection}
                onPrimaryChange={handlePrimaryChange}
                onSecondaryChange={handleSecondaryChange}
              />
            </div>
          ) : (
            <div className='bg-white/60 dark:bg-gray-800/40 rounded-2xl p-4 sm:p-6 border border-gray-200/30 dark:border-gray-700/30 backdrop-blur-sm'>
              <DoubanCustomSelector
                customCategories={customCategories}
                primarySelection={primarySelection}
                secondarySelection={secondarySelection}
                onPrimaryChange={handlePrimaryChange}
                onSecondaryChange={handleSecondaryChange}
              />
            </div>
          )}
        </div>

        {type !== 'custom' || (primarySelection && secondarySelection) ? (
          <CatalogGrid key={JSON.stringify([type, primarySelection, secondarySelection])}
            type={type} primary={primarySelection} secondary={secondarySelection} />
        ) : <div className="py-8 text-center text-gray-500">暂无自定义分类</div>}
      </div>
    </PageLayout>
  );
}

export default function DoubanPage() {
  return (
    <Suspense>
      <DoubanPageClient />
    </Suspense>
  );
}
