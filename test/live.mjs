import assert from 'node:assert/strict';
import { followTencent } from '../src/lib/online-comments.ts';
const base = process.argv[2];
if (!/^http:\/\/localhost:\d+$/.test(base)) throw new Error('需要本机服务地址');
async function check([title, year, duration]) {
  const res = await fetch(base+'/api/danmaku/auto', {method:'POST',
    headers:{'content-type':'application/json'}, body:JSON.stringify({title,year,duration,episode:0})});
  const {result}=await res.json();
  assert.ok(result?.bili,title+' '+res.status);
  const xml = await (await fetch(base+'/api/danmaku/bilibili?ep_id='+result.bili,{signal:AbortSignal.timeout(25000)})).text();
  const count = (xml.match(/<d p="/g)||[]).length;
  console.log(title,result.bili, count, '条，包含中文', /[\u4e00-\u9fff]/.test(xml));
  assert.ok(count && /[\u4e00-\u9fff]/.test(xml));
  if(title==='星际穿越') {
    const ac = new AbortController();
    let total=0;
    await followTencent(result.qq, Object.assign(new EventTarget(),{currentTime:0}),ac.signal,async data=>{
      total=data.length;
      console.log('腾讯首段',total, '时间',data[0]?.time,data.at(-1)?.time);
    },console.log);
    ac.abort();
    assert.ok(total);
  }
}
const items = [['星际穿越','2014',10145],['盗梦空间','2010',8880],['肖申克的救赎','1994',8520],
  ['泰坦尼克号','1997',11640],['阿凡达','2009',9720]];
for(let i=0;i<items.length;i+=2) {
  const results=await Promise.allSettled(items.slice(i,i+2).map(check));
  for (const r of results) if(r.status==='rejected'){console.error(r.reason.message);process.exitCode=1}
}
