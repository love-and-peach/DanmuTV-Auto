import { NextRequest, NextResponse } from 'next/server';
import { lookup } from '@/lib/auto-danmaku';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const data = await req.json().catch(() => null);
  const { title, year, episode, duration } = data || {};
  if (typeof title !== 'string' || !title.trim() || title.length > 120 ||
      typeof year !== 'string' || !/^(\d{4})?$/.test(year) ||
      !Number.isInteger(episode) || episode < 0 || episode > 9999 ||
      !Number.isFinite(duration) || duration < 0 || duration > 86400) {
    return NextResponse.json({ error: '参数无效' }, { status: 400 });
  }
  try {
    const signal = AbortSignal.any([req.signal, AbortSignal.timeout(12000)]);
    const result = await lookup({ title, year, episode, duration }, signal);
    return NextResponse.json({ result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return NextResponse.json({ error: '目录暂不可用' }, { status: 502 });
  }
}
