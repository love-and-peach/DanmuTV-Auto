import test from 'node:test';
import assert from 'node:assert/strict';
import { firstCategory, cachedCategory, mergePage, parseCategory, doubanSubjectId } from '../src/lib/catalog.ts';

const result = (...ids) => ({ code:200, message:'ok', list:ids.map(id=>({id})) });
test('缺少编号、零值和非法路径不生成豆瓣链接，兼容数字或文本编号', () => {
  for (const value of [undefined, null, '', 0, '0', 'undefined', 'null', '1/2', '1?x']) {
    assert.equal(doubanSubjectId(value), '');
  }
  assert.equal(doubanSubjectId(123), '123');
  assert.equal(doubanSubjectId(' 123 '), '123');
});
test('慢线路不阻塞备用线路，成功后取消未完成的请求', async () => {
  let cancelled = false;
  const data = await firstCategory([
    signal => new Promise((_, reject) => signal.addEventListener('abort',()=>{
      cancelled = true;
      reject(new Error('cancel'));
    })),
    async () => result('2'),
  ], 5, 200);
  assert.equal(data.list[0].id,'2');
  assert.equal(cancelled,true);
});
test('单条线路报错后立即使用下一条，全部失败或超时后结束等待', async () => {
  const fail = async () => {throw new Error()};
  assert.deepEqual(await firstCategory([fail, async()=>result('3')], 5000, 150),result('3'));
  await assert.rejects(firstCategory([fail,fail]));
  await assert.rejects(firstCategory([()=>new Promise(()=>{})], 5, 20));
});
test('预取与滚动合并一次请求，成功才缓存，不同筛选互相隔离', async () => {
  let n = 0;
  const load = async () => result(String(++n));
  const a = cachedCategory('movie:25',load);
  assert.equal(a,cachedCategory('movie:25',load));
  await a;
  assert.deepEqual(await cachedCategory('movie:25',load),result('1'));
  assert.deepEqual(await cachedCategory('show:25',load),result('2'));
  await assert.rejects(cachedCategory('tv:25',async()=>{throw new Error()}));
  assert.deepEqual(await cachedCategory('tv:25',load),result('3'));
});
test('网络中断可读过期榜单，超过一天不再返回旧数据', async t => {
  const now = Date.now();
  t.mock.method(Date,'now',()=>now);
  const offline = async () => {throw new Error('Offline')};
  await cachedCategory('cached', async()=>result('1'));
  Date.now.mock.mockImplementation(()=>now+3600000);
  assert.equal((await cachedCategory('cached', offline)).stale,true);
  Date.now.mock.mockImplementation(()=>now+86400001);
  await assert.rejects(cachedCategory('cached',offline));
});
test('旧缓存先展示，预取中的刷新只运行一次，新的排序替换预览且不重复推进游标', async t => {
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const key = 'preview:25';
  await cachedCategory(key, async () => result('2','3'));
  Date.now.mock.mockImplementation(() => now + 900000);
  const update = Promise.withResolvers();
  let calls = 0;
  const load = () => { calls++; return update.promise; };
  const warming = cachedCategory(key, load);
  const previous = result('1','2').list;
  let preview;
  const pending = cachedCategory(key, load, data => {
    preview = mergePage(previous, data, 2, 2);
  });
  assert.equal(pending, warming);
  assert.deepEqual(preview.list.map(item => item.id), ['1','2','3']);
  assert.equal(previous.length, 2);
  update.resolve(result('4','5'));
  const confirmed = mergePage(previous, await pending, 2, 2);
  assert.deepEqual(confirmed.list.map(item => item.id), ['1','2','4','5']);
  assert.equal(confirmed.next, 4);
  assert.deepEqual(await cachedCategory(key, load, assert.fail), result('4','5'));
  assert.equal(calls, 1);
});
test('旧缓存预览失败后可以重试，失效满一天不再预览', async t => {
  const now = Date.now();
  t.mock.method(Date,'now',() => now);
  const key = 'preview:retry';
  const offline = async () => {throw new Error('offline')};
  await cachedCategory(key, async () => result('old'));
  Date.now.mock.mockImplementation(() => now + 3600000);
  const snapshots = [];
  const show = data => snapshots.push(data.list[0].id);
  const failed = cachedCategory(key, offline, show);
  assert.deepEqual(snapshots, ['old']);
  assert.equal((await failed).stale, true);
  assert.deepEqual(await cachedCategory(key, async () => result('new'), show), result('new'));
  assert.deepEqual(snapshots, ['old','old']);
  Date.now.mock.mockImplementation(() => now + 86400000 + 3600000);
  await assert.rejects(cachedCategory(key, offline, assert.fail), /offline/);
});
test('去重后仍按接口原始数量翻页，重复页和末页不再循环加载', () => {
  const a = mergePage([], {...result('1','2'),total:5},0,25);
  assert.equal(a.more,true);
  const b = mergePage(a.list,{...result('2','3'),total:5},a.next,25);
  assert.deepEqual(b.list.map(i=>i.id),['1','2','3']);
  assert.equal(b.next,4);
  assert.equal(mergePage(b.list,result('2','3'),b.next,2).more,false);
  assert.equal(mergePage(b.list,{...result('4'),total:5},b.next,25).more,false);
});
test('兼容字符串评分，拒绝异常响应而非缓存空白榜单', () => {
  assert.equal(parseCategory({items:[{id:1,title:'示例',rating:{value:'9'}}]}).list[0].rate,'9.0');
  assert.throws(()=>parseCategory({msg:'暂不可用'}));
  assert.throws(()=>parseCategory({items:[null]}));
});
