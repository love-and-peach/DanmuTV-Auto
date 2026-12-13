import { NextResponse } from 'next/server';
import { parseCategory } from '@/lib/catalog';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const kind = params.get('kind') || 'movie';
  const category = params.get('category');
  const type = params.get('type');
  const limit = Number(params.get('limit') ?? '25');
  const start = Number(params.get('start') ?? '0');
  if (!['movie','tv'].includes(kind) || !category || !type ||
      category.length > 80 || type.length > 80 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(start) || start < 0) {
    return NextResponse.json({error: '无效分类参数'}, {status: 400});
  }
  const query = new URLSearchParams({start: String(start), limit: String(limit), category, type});
  const url = 'https://m.douban.com/rexxar/api/v2/subject/recent_hot/' + kind + '?' + query;
  try {
    const response = await fetch(url, {
      cache: 'no-store', redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(6000)]),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
        Referer: 'https://movie.douban.com/',
        Accept: 'application/json',
      },
    });
    if (!response.ok) throw new Error();
    return NextResponse.json(parseCategory(await response.json()), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    return NextResponse.json({error:'分类暂不可用'}, {status:502});
  }
}
