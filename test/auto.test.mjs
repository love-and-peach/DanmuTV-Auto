import test from 'node:test';
import assert from 'node:assert/strict';
import { match, lookup } from '../src/lib/auto-danmaku.ts';
import { followTencent } from '../src/lib/online-comments.ts';
const query = {title:'星际穿越（原声版）', year:'2014', episode:0, duration:10145};
const film = { titleTxt:'星际穿越', year:'2020', cat_id:'1', coverInfo:{duration:'2:49:00'},
  playlinks:{b:'https://www.bilibili.com/bangumi/play/ep285026?theme=movie',
  qq:'https://v.qq.com/x/cover/xyz/f0029vensxx.html'} };
test('重映片名和片长一致，提取两个平台编号', () => {
  assert.deepEqual(match([film],query),{bili:'285026',qq:'f0029vensxx',title:'星际穿越',year:'2020'});
});
test('同名不同片长会提示换源，不自动加载错误弹幕，缺失片长时不猜测', async t => {
  let rows = [film];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ code:0, data:{ longData:{ rows } } }));
  const search = duration => lookup({ ...query, duration }, new AbortController().signal);
  assert.deepEqual(await search(8267), { result: null, durationMismatch: true, expectedDuration: 10140 });
  assert.equal((await search(10261)).result.bili, '285026');
  rows = [{ ...film, coverInfo: {} }];
  assert.deepEqual(await search(8267), { result: null, durationMismatch: false });
  rows = [{ ...film, titleTxt:'其他影片' }];
  assert.deepEqual(await search(8267), { result: null, durationMismatch: false });
});
test('有原名条目时优先于同年普通话配音版', () => {
  const original={...film,year:'1997',titleTxt:'泰坦尼克号'};
  const dub={...original,titleTxt:'泰坦尼克号（普通话）',playlinks:{}};
  assert.equal(match([dub,original],{...query,title:'泰坦尼克号',year:'1997'}).bili,'285026');
});
test('同名优先年份，不猜测有歧义的版本', () => {
  assert.equal(match([film,{...film,year:'2014'}],query).year,'2014');
  assert.equal(match([film,film],query),null);
  assert.equal(match([film],{...query,duration:0}),null);
  assert.equal(match([film],{...query,duration:8500}),null);
  assert.equal(match([{...film,titleTxt:'星际穿越2'}],query),null);
});
test('不跟随外站链接，不将电影匹配到电视剧', () => {
  assert.equal(match([{...film,playlinks:{b:'https://example.org/bangumi/play/ep42'}}],query),null);
  assert.equal(match([film],{...query,episode:1}),null);
});
test('中文季数、分集号与越界', () => {
  const r={...film,cat_id:'2',titleTxt:'测试第1季',seriesPlaylinks:[{url:film.playlinks.b},{url:film.playlinks.qq}]};
  const q={...query,title:'测试 第一季',year:'2020',episode:2};
  assert.equal(match([r],q).qq,'f0029vensxx');
  assert.equal(match([r],{...q,episode:3}),null);
});
test('拖动后过期响应不能覆盖新弹幕，关闭后不再请求', async t => {
  const video = Object.assign(new EventTarget(),{currentTime:0});
  const controller = new AbortController();
  let finish;
  const gate = new Promise(resolve => {finish=resolve});
  const frames = [];
  let count=0;
  t.mock.method(globalThis,'fetch',async url=>{
    count++;
    if(url.includes('/base/')) return Response.json({segment_index:{
      0:{segment_name:'t/v1/0/30000'},30000:{segment_name:'t/v1/30000/60000'},
      60000:{segment_name:'t/v1/60000/90000'}}});
    if(url.endsWith('/30000')) await gate;
    return Response.json({barrage_list:[{content:'新',time_offset:'61000'}]});
  });
  const run=followTencent('f0029vensxx',video,controller.signal,async a=>frames.push(a),()=>{});
  await new Promise(r=>setImmediate(r));
  video.currentTime=61;
  video.dispatchEvent(new Event('seeked'));
  await new Promise(r=>setImmediate(r));
  finish(); await run;
  assert.equal(frames.length,1);
  assert.equal(frames[0][0].time,61);
  controller.abort();
  video.currentTime=0;
  video.dispatchEvent(new Event('timeupdate'));
  assert.equal(count,4);
});

test('下一段请求失败不丢失当前段，进入下一段重新请求', async t => {
  const video = Object.assign(new EventTarget(), {currentTime:1});
  const controller = new AbortController();
  let attempts = 0;
  const frames = [];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.includes('/base/')) return Response.json({segment_index:{
      0:{segment_name:'t/v1/0/30000'}, 30000:{segment_name:'t/v1/30000/60000'}}});
    const next = url.endsWith('/60000');
    if (next && !attempts++) return new Response('', {status:503});
    return Response.json({barrage_list:[{content:next?'后':'前',time_offset:next?32000:2000}]});
  });
  await followTencent('f0029vensxx',video,controller.signal,async a=>frames.push(a),()=>{});
  assert.equal(frames[0]?.[0].text, '前');
  video.currentTime=31;
  video.dispatchEvent(new Event('timeupdate'));
  await new Promise(r=>setImmediate(r));
  assert.equal(frames.at(-1)?.[0].text,'后');
  controller.abort();
});

test('目录中多个发行版本有不同播放编号时不随意取第一个', () => {
  const row = {...film,playlinks:{...film.playlinks,other:'https://www.bilibili.com/bangumi/play/ep45'}};
  assert.equal(match([row],query)?.bili,'');
  assert.equal(match([row],query)?.qq,film.playlinks.qq.split('/').at(-1).slice(0,11));
});

test('重复的清晰度和语言标签不干扰匹配，格式异常的片长不作为重映证据', () => {
  assert.equal(match([film],{...query,title:'星际穿越（原声版）[4K]'})?.bili,'285026');
  assert.equal(match([{...film,coverInfo:{duration:'1:99:60'}}],{...query,duration:9600}),null);
});

test('优先选择满足片长的候选，排除只有片名精确但时长不符的条目', () => {
  const wrong = {...film,coverInfo:{duration:'01:00:00'}};
  assert.equal(match([wrong,{...film,titleTxt:'星际穿越（原声版）'}],query)?.bili,'285026');
});
