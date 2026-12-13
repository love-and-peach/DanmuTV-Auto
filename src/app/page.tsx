/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/exhaustive-deps, no-console */
'use client';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';

import {
  clearAllFavorites,
  getAllFavorites,
  getAllPlayRecords,
  subscribeToDataUpdates,
} from '@/lib/db.client';
import { getDoubanCategories } from '@/lib/douban.client';
import type { Category } from '@/lib/catalog';

import CapsuleSwitch from '@/components/CapsuleSwitch';
import ContinueWatching from '@/components/ContinueWatching';
import PageLayout from '@/components/PageLayout';
import ScrollableRow from '@/components/ScrollableRow';
import { useSite } from '@/components/SiteProvider';
import VideoCard from '@/components/VideoCard';

const charts: Record<string, Category> = {
  movie: { kind:'movie', category:'热门', type:'全部' },
  tv: { kind:'tv', category:'tv', type:'tv' },
  show: { kind:'tv', category:'show', type:'show' },
};

function HotRow({type, title}: {type: string; title: string}) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof getDoubanCategories>>>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFailed(false);
    getDoubanCategories(charts[type], data => {
      if (active) setResult(data);
    }).then(data => {
      if (active) {
        setResult(data);
        setFailed(!!data.stale);
      }
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [type, attempt]);

  return (
    <section className="mb-8" aria-label={title}>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-xl font-bold text-gray-800 dark:text-gray-200">{title}</h2>
        <Link href={'/douban?type=' + type} className="flex items-center text-sm text-gray-500 dark:text-gray-400">
          查看更多 <ChevronRight className="w-4 h-4 ml-1" />
        </Link>
      </div>
      {failed && (
        <p role="status" className="mb-3 text-sm text-gray-500 dark:text-gray-400">
          {result ? '暂时无法更新，正在显示上次的榜单。' : '暂时无法获取' + title + '。'}
          <button className="ml-3 text-green-700 dark:text-green-400" onClick={() => setAttempt(n=>n+1)}>重试</button>
        </p>
      )}
      {(!failed || result) && (
        <ScrollableRow>
          {result ? result.list.slice(0,20).map(item => (
            <div key={item.id} className="min-w-[96px] w-24 sm:min-w-[180px] sm:w-44">
              <VideoCard from="douban" title={item.title} poster={item.poster} douban_id={item.id}
                rate={item.rate} year={item.year} type={type === 'movie' ? 'movie' : ''} />
            </div>
          )) : Array.from({length:8}, (_,i) => (
            <div key={i} className="min-w-[96px] w-24 sm:min-w-[180px] sm:w-44">
              <div className="aspect-[2/3] rounded-lg animate-pulse bg-gray-200 dark:bg-gray-800" />
              <div className="mt-2 h-4 animate-pulse bg-gray-200 dark:bg-gray-800" />
            </div>
          ))}
        </ScrollableRow>
      )}
    </section>
  );
}

function HomeClient() {
  const [activeTab, setActiveTab] = useState<'home' | 'favorites'>('home');
  const { announcement } = useSite();
  const [showAnnouncement, setShowAnnouncement] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined' && announcement) {
      const hasSeenAnnouncement = localStorage.getItem('hasSeenAnnouncement');
      if (hasSeenAnnouncement !== announcement) {
        setShowAnnouncement(true);
      } else {
        setShowAnnouncement(Boolean(!hasSeenAnnouncement && announcement));
      }
    }
  }, [announcement]);

  type FavoriteItem = {
    id: string;
    source: string;
    title: string;
    poster: string;
    episodes: number;
    source_name: string;
    currentEpisode?: number;
    search_title?: string;
  };
  const [favoriteItems, setFavoriteItems] = useState<FavoriteItem[]>([]);

  const updateFavoriteItems = async (allFavorites: Record<string, any>) => {
    const allPlayRecords = await getAllPlayRecords();
    const sorted = Object.entries(allFavorites)
      .sort(([, a], [, b]) => b.save_time - a.save_time)
      .map(([key, fav]) => {
        const plusIndex = key.indexOf('+');
        const source = key.slice(0, plusIndex);
        const id = key.slice(plusIndex + 1);
        const playRecord = allPlayRecords[key];
        const currentEpisode = playRecord?.index;
        return {
          id,
          source,
          title: fav.title,
          year: fav.year,
          poster: fav.cover,
          episodes: fav.total_episodes,
          source_name: fav.source_name,
          currentEpisode,
          search_title: fav?.search_title,
        } as FavoriteItem;
      });
    setFavoriteItems(sorted);
  };

  useEffect(() => {
    if (activeTab !== 'favorites') return;
    const loadFavorites = async () => {
      const allFavorites = await getAllFavorites();
      await updateFavoriteItems(allFavorites);
    };
    loadFavorites();
    const unsubscribe = subscribeToDataUpdates(
      'favoritesUpdated',
      (newFavorites: Record<string, any>) => {
        updateFavoriteItems(newFavorites);
      }
    );
    return unsubscribe;
  }, [activeTab]);

  const handleCloseAnnouncement = (a: string) => {
    setShowAnnouncement(false);
    localStorage.setItem('hasSeenAnnouncement', a);
  };

  return (
    <PageLayout activePath='/'>
      <div className='px-2 sm:px-10 py-4 sm:py-8 overflow-visible'>
        <div className='mb-8 flex justify-center'>
          <CapsuleSwitch
            options={[
              { label: '首页', value: 'home' },
              { label: '收藏夹', value: 'favorites' },
            ]}
            active={activeTab}
            onChange={(v) => setActiveTab(v as 'home' | 'favorites')}
          />
        </div>
        <div className='max-w-[95%] mx-auto'>
          {activeTab === 'favorites' ? (
            <section className='mb-8'>
              <div className='mb-4 flex items-center justify-between'>
                <h2 className='text-xl font-bold text-gray-800 dark:text-gray-200'>
                  我的收藏
                </h2>
                {favoriteItems.length > 0 && (
                  <button
                    className='text-sm text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
                    onClick={async () => {
                      await clearAllFavorites();
                      setFavoriteItems([]);
                    }}
                  >
                    清空
                  </button>
                )}
              </div>
              <div className='justify-start grid grid-cols-3 gap-x-2 gap-y-14 sm:gap-y-20 px-0 sm:px-2 sm:grid-cols-[repeat(auto-fill,_minmax(11rem,_1fr))] sm:gap-x-8'>
                {favoriteItems.map((item) => (
                  <div key={item.id + item.source} className='w-full'>
                    <VideoCard
                      query={item.search_title}
                      {...item}
                      from='favorite'
                      type={item.episodes > 1 ? 'tv' : ''}
                    />
                  </div>
                ))}
                {favoriteItems.length === 0 && (
                  <div className='col-span-full text-center text-gray-500 py-8 dark:text-gray-400'>
                    暂无收藏内容
                  </div>
                )}
              </div>
            </section>
          ) : (
            <>
              <ContinueWatching />
              <HotRow type="movie" title="热门电影" />
              <HotRow type="tv" title="热门剧集" />
              <HotRow type="show" title="热门综艺" />
            </>
          )}
        </div>
      </div>
      {announcement && showAnnouncement && (
        <div
          className={`fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm dark:bg-black/70 p-4 transition-opacity duration-300 ${
            showAnnouncement ? '' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className='w-full max-w-md rounded-xl bg-white p-6 shadow-xl dark:bg-gray-900 transform transition-all duration-300 hover:shadow-2xl'>
            <div className='flex justify-between items-start mb-4'>
              <h3 className='text-2xl font-bold tracking-tight text-gray-800 dark:text-white border-b border-green-500 pb-1'>
                提示
              </h3>
              <button
                onClick={() => handleCloseAnnouncement(announcement)}
                className='text-gray-400 hover:text-gray-500 dark:text-gray-500 dark:hover:text-white transition-colors'
                aria-label='关闭'
              ></button>
            </div>
            <div className='mb-6'>
              <div className='relative overflow-hidden rounded-lg mb-4 bg-green-50 dark:bg-green-900/20'>
                <div className='absolute inset-y-0 left-0 w-1.5 bg-green-500 dark:bg-green-400'></div>
                <p className='ml-4 text-gray-600 dark:text-gray-300 leading-relaxed'>
                  {announcement}
                </p>
              </div>
            </div>
            <button
              onClick={() => handleCloseAnnouncement(announcement)}
              className='w-full rounded-lg bg-gradient-to-r from-green-600 to-green-700 px-4 py-3 text-white font-medium shadow-md hover:shadow-lg hover:from-green-700 hover:to-green-800 dark:from-green-600 dark:to-green-700 dark:hover:from-green-700 dark:hover:to-green-800 transition-all duration-300 transform hover:-translate-y-0.5'
            >
              我知道了
            </button>
          </div>
        </div>
      )}
    </PageLayout>
  );
}

export const dynamic = 'force-dynamic';

function Page() {
  return (
    <Suspense>
      <HomeClient />
    </Suspense>
  );
}
export default Page;
