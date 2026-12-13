import test from 'node:test';
import assert from 'node:assert/strict';
import { timedComments, sampleComments, replaceComments, episodeForMatch } from '../src/lib/danmaku-queue.ts';

test('单集更新的电视剧和多版本电影不能互换', () => {
  assert.equal(episodeForMatch('欧美剧',1,0),1);
  assert.equal(episodeForMatch('剧情片',2,1),0);
  assert.equal(episodeForMatch('动漫',8,3),4);
  assert.equal(episodeForMatch('',1,0),0);
});

test('反复对轴保留原始时间，首帧不会在拖动时重新发送', () => {
  const data = [{time:3,text:'后'}, {time:0,text:'首'}, {time:NaN,text:'无效'}];
  assert.deepEqual(timedComments(data,-1).map(c=>c.time),[2]);
  assert.deepEqual(timedComments(data,1).map(c=>c.time),[1,4]);
  const first = timedComments(data,0)[0];
  assert.ok(first.time>0 && first.time<0.01);
  first.text='渲染修改';
  assert.equal(data[1].text,'首');
});

test('采样不突破总数，0 表示不限，片尾仍有弹幕', () => {
  const data = Array.from({length:20001},(_,i)=>i);
  assert.deepEqual(sampleComments(data,3),[0,10000,20000]);
  assert.equal(sampleComments(data,0),data);
});

test('换集或取消时，较慢的旧加载不会继续写入新队列', async () => {
  const writes=[];
  let release;
  const gate=new Promise(resolve=>{release=resolve});
  let slow=true;
  const plugin={config(){},async load(items){
    if(items) writes.push(items[0].text);
    else if(slow) { slow=false; await gate; }
  }};
  const old=replaceComments(plugin,[{text:'上集',time:1}]);
  await replaceComments(plugin,[{text:'下集',time:1}]);
  release();
  assert.equal(await old,false);
  const stop=new AbortController();
  const pending=replaceComments(plugin,[{text:'切换前',time:1}],stop.signal);
  stop.abort();
  assert.equal(await pending,false);
  assert.deepEqual(writes,['下集']);
});
