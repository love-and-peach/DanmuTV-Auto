// Windows only. Run after a standalone build. Never modify or start the original app.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, readFileSync, writeFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

const [, , runtime, output, clip, hlsFixtures] = process.argv;
assert(runtime && output, 'Usage: node test/desktop-smoke.mjs <Electron.exe> <scratch-directory> [silent-test.mp4]');
const root = mkdtempSync(join(resolve(output), 'danmutv-check-'));
const dest = join(root, 'resources', 'app');
const exe = join(root, basename(runtime));
const copy = (a, b) => cpSync(a, b, { recursive: true, dereference: true });
for (const f of readdirSync(dirname(runtime))) {
  if (f === basename(runtime) || f === 'locales' || /\.(pak|dll|dat|bin)$/.test(f) || f === 'vk_swiftshader_icd.json') {
    copy(join(dirname(runtime), f), join(root, f));
  }
}
copy('.next/standalone', dest);
for (const f of ['.next/static', 'public', 'electron']) copy(f, join(dest, f));
if (clip) copy(clip, join(dest, 'public', 'silent.mp4'));
if (hlsFixtures) copy(hlsFixtures, join(dest, 'public', 'check-hls'));

// These functions run only inside the disposable build.
function offline(req, res) {
  const u = new URL(req.url, 'http://' + req.headers.host);
  const send = data => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(data));
  };
  if (u.pathname === '/retry-page') {
    global.canContinue = true;
    send({});
    return true;
  }
  if (u.pathname === '/api/douban/categories') {
    const category = u.searchParams.get('category');
    const start = Number(u.searchParams.get('start'));
    if (start === 25 && !global.canContinue) {
      res.writeHead(502).end();
    } else if (category === 'show' && !global.failedOnce) {
      global.failedOnce = true;
      res.writeHead(503).end();
    } else {
      const list = Array.from({ length: 25 }, (_, i) => ({
        id: String(i + start), title: category + (i + start), year: '2026',
        poster: i === 2 ? '' : i === 3 ? '/missing.png' : '/logo.png', rate: '9',
      }));
      setTimeout(() => send({ code: 200, total: 50, list }), category === '热门' && !start ? 1600 : 40);
    }
    return true;
  }
  if (u.pathname === '/api/danmaku/auto') {
    send({result: null, durationMismatch: true, expectedDuration: 7200});
    return true;
  }
  if (u.pathname.startsWith('/api/')) {
    res.writeHead(404).end();
    return true;
  }
  if (['/unavailable', '/lineA', '/lineB'].includes(u.pathname)) {
    const id = u.searchParams.get('ids');
    if (id === 'late' || u.searchParams.get('wd') === '迟到的正片') {
      if (u.pathname === '/lineB') { send({ list: [] }); return true; }
      const late = u.pathname === '/lineA';
      setTimeout(() => send({ list: [{
        vod_id: 'late', vod_name: '迟到的正片', vod_year: '2024', type_name: '剧情片',
        vod_pic: '/logo.png', vod_play_url: 'HD$' + u.origin + (late ? '/silent.mp4' : '/missing.mp4') + '?probe=late',
      }] }), late ? 1650 : 10);
      return true;
    }
    if (id === 'hls' || u.searchParams.get('wd') === '高清优先') {
      const name = u.pathname === '/unavailable' ? 'absent' : u.pathname === '/lineA' ? 'low' : 'high';
      send({ list: [{ vod_id: 'hls', vod_name: '高清优先', vod_year: '2025', type_name: '剧情片',
        vod_pic: '/logo.png', vod_play_url: 'HD$' + u.origin + '/check-hls/' + name + '.m3u8' }] });
      return true;
    }
    const empty = id === 'empty' || u.searchParams.get('wd') === '全部失效';
    const broken = empty || u.pathname === '/unavailable';
    const media = broken ? '/missing.mp4' : '/silent.mp4';
    const marker = (empty ? 'empty-' : 'check-') + u.pathname.slice(1);
    send({ list: [{
      vod_id: empty ? 'empty' : 'stream', vod_name: empty ? '全部失效' : '画质测试',
      vod_year: '2024', type_name: '剧情片', vod_pic: '/logo.png', vod_lang: '英语',
      vod_play_url: 'HD中字$' + u.origin + media + '?probe=' + marker,
    }] });
    return true;
  }
  if (u.searchParams.has('probe') && ['/silent.mp4', '/missing.mp4'].includes(u.pathname)) {
    const marker = u.searchParams.get('probe');
    global.counts ??= {};
    global.counts[marker] = (global.counts[marker] || 0) + 1;
    if (u.pathname === '/missing.mp4') {
      res.writeHead(404).end();
      return true;
    }
    // Leave the real MP4 to Next so Chromium exercises its normal range requests and decoder.
    return false;
  }
  if (['/source', '/delayed', '/same', '/edition'].includes(u.pathname)) {
    const term = u.searchParams.get('wd');
    if (u.pathname === '/delayed') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{"list":');
      return true;
    }
    global.counts ??= {};
    const key = term || 'detail';
    global.counts[key] = (global.counts[key] || 0) + 1;
    const movie = {
      vod_id: '123+hd&v=1', vod_name: term || '新影片', vod_year: '2026',
      type_name: '科幻片', vod_pic: '/logo.png',
      vod_play_url: '正片$' + u.origin + '/silent.mp4',
    };
    const id = u.searchParams.get('ids');
    if (term === '奇异博士' || id?.startsWith('film-')) {
      const list = [
        { ...movie, vod_id: 'film-0', vod_name: '爱的烙印', type_name: '泰国剧' },
        { ...movie, vod_id: 'film-1', vod_name: '奇异博士', vod_year: '2016',
          vod_lang: '英语', vod_douban_id: 3025375,
          vod_play_url: 'HD中字$' + u.origin + '/silent.mp4?en#HD国语$' + u.origin + '/silent.mp4?zh' },
        { ...movie, vod_id: 'film-2', vod_name: '奇异博士2：疯狂多元宇宙',
          vod_year: '2022', vod_lang: '英语', vod_remarks: 'HD中字', vod_douban_id: 30304994 },
        { ...movie, vod_id: 'film-3', vod_name: '奇异博士', vod_year: '2016', vod_lang: '英语' },
        { ...movie, vod_id: 'film-4', vod_name: '奇异博士', vod_year: '2007', type_name: '动画片' },
      ];
      send({ list: id ? list.filter(item => item.vod_id === id) : list });
      return true;
    }
    if (u.pathname === '/edition') {
      movie.vod_duration = '120';
      movie.vod_play_url += '?edition';
    }
    setTimeout(() => send({ list: [movie] }), term === '旧影片' ? 1200 : 35);
    return true;
  }
  if (u.pathname === '/counts') {
    send(global.counts || {});
    return true;
  }
  return false;
}
function prepare() {
  const report = text => fs.appendFileSync(path.join(userDataPath, 'smoke.txt'), text + '\n');
  mainWindow.webContents.setAudioMuted(true);
  if (mainWindow.isVisible() || !mainWindow.webContents.isAudioMuted()) return app.exit(4);
  session.webRequest.onBeforeRequest((req, reply) => reply({
    cancel: !req.url.startsWith(url + '/') && !/^(blob|data):/.test(req.url),
  }));
  app.on('second-instance', () => report('second-instance'));
  mainWindow.webContents.on('console-message', (_, level, text) => {
    if (text.startsWith('CHECK ')) report(text);
    if (text.startsWith('CHECK PASS')) app.exit(0);
    if (text.startsWith('CHECK FAIL')) app.exit(2);
  });
  setTimeout(() => { report('timeout'); app.exit(3); }, 50000);
  report('hidden and muted');
  mainWindow.loadURL(url);
}

async function journey(hasClip, hasHls) {
  const log = message => console.log('CHECK ' + message);
  const pause = ms => new Promise(done => setTimeout(done, ms));
  const wait = async (fn, what, limit = 4500) => {
    const begin = Date.now();
    while (!fn()) {
      if (Date.now() - begin > limit) throw Error(what + ' ' + document.body?.innerText.slice(-100));
      await pause(50);
    }
  };
  const check = (ok, what) => { if (!ok) throw Error(what); };
  const find = selector => document.querySelector(selector);
  const row = title => find('section[aria-label="' + title + '"]');
  const button = name => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === name);
  const counts = () => fetch('/counts').then(r => r.json());
  const query = async title => {
    const input = find('#searchInput');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, title);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await pause(50);
    input.form.requestSubmit();
    await wait(() => new URL(location.href).searchParams.get('q') === title, 'submit');
  };
  try {
    const sources = ['source', 'delayed'].map(key => ({ key, name: key, api: location.origin + '/' + key }));
    localStorage.setItem('danmutv_video_sources', JSON.stringify(sources));
    localStorage.setItem('source_speed_test_timestamp', String(Date.now()));
    localStorage.setItem('doubanDataSource', 'direct');
    localStorage.setItem('auto-danmaku', 'off');
    const key = 'direct:movie:' + new URLSearchParams({ start: 0, limit: 25, category: '热门', type: '全部' });
    const data = { code: 200, list: [{ title: '缓存影片', id: '123', poster: '/logo.png', year: '2026' }] };
    localStorage.setItem('danmutv:public-charts:v1', JSON.stringify([[key, { data, at: Date.now() - 3600000 }]]));
    await wait(() => row('热门剧集')?.querySelector('img') && row('热门综艺')?.querySelector('button'), 'independent charts');
    button('我知道了')?.click();
    await wait(() => row('热门电影').innerText.includes('缓存影片'), 'stale chart preview', 800);
    row('热门综艺').querySelector('button').click();
    await wait(() => row('热门综艺').querySelector('img') && row('热门电影').innerText.includes('热门0'), 'chart refresh');
    await wait(() => row('热门电影').innerText.split('暂无海报').length >= 3, 'missing and broken posters');
    log('stale preview, background refresh and retry');
    row('热门电影').querySelector('a').click();
    await wait(() => find('.grid img[alt="热门24"]'), 'catalog navigation');
    find('.grid img[alt="热门24"]').scrollIntoView();
    await wait(() => button('重试'), 'page two unavailable');
    check(find('.grid img[alt="热门0"]'), 'lost first page');
    await fetch('/retry-page');
    button('重试').click();
    await wait(() => find('.grid img[alt="热门49"]'), 'retry page two');
    check(find('.grid img[alt="热门25"]') && find('.grid img[alt="热门0"]'), 'skipped a page');
    log('scroll, failed page, retry without losing or skipping cards');
    find('a[href="/search"]').click();
    await wait(() => find('#searchInput'), 'search navigation');
    await query('旧影片');
    await pause(140);
    await query('新影片');
    await wait(() => find('.grid img[alt^="新影片"]'), 'fast result with stalled response body', 1800);
    await pause(1450);
    check(!find('.grid img[alt^="旧影片"]'), 'old results overwrote latest');
    check(find('.grid').innerText.includes('2026'), 'release year missing from search results');
    const requests = await counts();
    check(requests.旧影片 === 1 && requests.新影片 === 1, JSON.stringify(requests));
    log('one request per search, newest result preserved');
    find('section input[type="checkbox"]').click();
    await wait(() => find('.grid .lucide-heart'), 'non-aggregate view');
    find('.grid .lucide-heart').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const keyFor = source => source + '+123+hd&v=1';
    const favorite = () => JSON.parse(localStorage.getItem('danmutv_favorites') || '{}')[keyFor('source')];
    await wait(favorite, 'save favorite');
    check(favorite().title === '新影片', 'favorite contains category');
    for (const key of ['same', 'edition']) sources.push({ key, name: key, api: location.origin + '/' + key });
    localStorage.setItem('danmutv_video_sources', JSON.stringify(sources));
    localStorage.setItem('danmutv_skip_configs', JSON.stringify({
      [keyFor('source')]: { enable: false, intro_time: 4, outro_time: 12 },
    }));
    localStorage.setItem('enableOptimization', 'false');
    localStorage.setItem('danmutv_blocked_sources', JSON.stringify(['source', 'delayed']));
    find('a[href="/"]').click();
    await wait(() => button('收藏夹'), 'home');
    button('收藏夹').click();
    await wait(() => find('img[alt="新影片"]'), 'read favorite');
    find('img[alt="新影片"]').click();
    await wait(() => find('video') && location.pathname === '/play', 'favorite to player', 8000);
    check(new URL(location.href).searchParams.get('id') === '123+hd&v=1', 'truncated favorite id');
    check((await counts()).detail === 1, 'direct detail request');
    log('favorite and direct detail despite temporary speed ranking');
    if (hasClip) {
      await wait(() => find('video').currentTime > 0, 'start playback');
      const video = find('video');
      video.currentTime = 8;
      await wait(() => !video.seeking && video.currentTime > 8, 'seek');
      log('playback and seek');
      const select = async name => {
        const target = () => [...document.querySelectorAll('span')].find(el => el.innerText === name);
        await wait(target, 'source ' + name);
        target().click();
        await wait(() => new URL(location.href).searchParams.get('source') === name, 'switch to ' + name);
      };
      const saved = () => JSON.parse(localStorage.getItem('danmutv_play_records') || '{}');
      await select('same');
      await wait(() => video.currentTime > 8 && !video.paused && video.readyState >= 3 &&
        !document.body.innerText.includes('切换播放源...'), 'same URL playable');
      await wait(() => saved()[keyFor('source')]?.play_time >= 8, 'original progress');
      check(JSON.parse(localStorage.getItem('danmutv_skip_configs'))[keyFor('source')]?.intro_time === 4, 'lost skip settings');
      await select('source');
      await wait(() => video.readyState >= 3 && video.currentTime > 8 && !video.paused && !button('重新加载视频'), 'restore original');
      log('same URL, preserved history and skip settings, restored playback');
      if (Math.abs(video.duration - 7200) > 150) {
        button('自动弹幕 关').click();
        const alternative = () => [...document.querySelectorAll('button')]
          .find(el => el.innerText.startsWith('换到edition'));
        await wait(alternative, 'runtime mismatch recommendation');
        check(new URL(location.href).searchParams.get('source') === 'source', 'unexpected auto-switch');
        alternative().click();
        await wait(() => video.currentSrc.endsWith('?edition') && video.currentTime > 8,
          'choose matching version');
        log('runtime warning, opt-in switch and retained position');
      }
    }
    localStorage.setItem('danmutv_video_sources', JSON.stringify([sources[0]]));
    localStorage.setItem('danmutv_blocked_sources', '[]');
    localStorage.setItem('auto-danmaku', 'off');
    find('a[href="/search"]').click();
    await wait(() => find('#searchInput'), 'return to search');
    await query('奇异博士二');
    await wait(() => find('.grid img[alt^="奇异博士2"]'), 'Chinese sequel number');
    check(document.querySelectorAll('.grid img').length === 1, 'other movies mixed into sequel');
    await query('奇异博士');
    await wait(() => find('.grid img[alt^="奇异博士2"]'), 'sequel missing');
    const titles = [...document.querySelectorAll('.grid img')].map(el => el.alt);
    check(titles.join('|') === '奇异博士|奇异博士2：疯狂多元宇宙|奇异博士', 'ranking/grouping ' + titles);
    const cards = find('.grid').innerText;
    check(!cards.includes('爱的烙印') && cards.includes('国语') && cards.includes('英语') &&
      /中字|中文字幕|字幕.{0,3}中文/.test(cards), 'search language labels ' + cards);
    log('sequel ranked, unrelated results hidden, alternate audio grouped and labelled');
    find('.grid img[alt="奇异博士"]').click();
    await wait(() => find('video') && location.pathname === '/play', 'open original');
    if (hasClip) {
      await wait(() => find('video').currentSrc.endsWith('?en') && find('video').currentTime > 0, 'English playback');
      const audio = () => find('[aria-label="当前片源语言"]')?.textContent || '';
      await wait(() => /英语/.test(audio()) && /中文/.test(audio()), 'English with Chinese subtitles');
      const dub = () => [...document.querySelectorAll('button')].find(el => el.innerText.includes('国语'));
      await wait(dub, 'choose Mandarin version');
      const video = find('video');
      video.currentTime = 6;
      await wait(() => !video.seeking && video.currentTime >= 6, 'seek before dub switch');
      dub().click();
      await wait(() => video.currentSrc.endsWith('?zh') && video.currentTime >= 6 && audio().includes('国语'),
        'dub switch label and position');
      check(!document.body.innerText.includes('第 2 集'), 'dub appeared as episode 2');
      video.pause();
      const dubRecord = () => JSON.parse(localStorage.getItem('danmutv_play_records') || '{}')['source+film-1'];
      await wait(() => dubRecord()?.movie_version === 'HD国语', 'saved dub');
      check(dubRecord().index === 1 && dubRecord().total_episodes === 1, 'dub stored as episode 2');
      log('switched to Mandarin in place and preserved position');

      // The first directory entry advertises a film that returns 404. The other two
      // have unique URLs, so a failed player must choose a different, working stream.
      const lines = ['unavailable', 'lineA', 'lineB'].map(key => ({
        key, name: key, api: location.origin + '/' + key,
      }));
      localStorage.setItem('danmutv_video_sources', JSON.stringify(lines));
      localStorage.setItem('enableOptimization', 'true');
      find('a[href="/search"]').click();
      await wait(() => find('#searchInput'), 'search for stream checks');
      const hover = async (title, status) => {
        await query(title);
        const poster = () => find('.grid img[alt="' + title + '"]');
        await wait(() => poster() && !document.body.innerText.includes('正在查询其他片源'), 'aggregate ' + title);
        poster().dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        await wait(() => find('[data-stream-check]')?.textContent.includes(status), 'hover ' + status, 9000);
        return poster();
      };
      await hover('全部失效', '不可用');
      const card = await hover('画质测试', '已验证');
      const measured = await counts();
      check(measured['check-unavailable'] && (measured['check-lineA'] || measured['check-lineB']),
        'hover must request media before clicking ' + JSON.stringify(measured));
      log('hover identified all-invalid result and tested playable media before click');
      card.click();
      const line = () => new URL(location.href).searchParams.get('source');
      const playing = name => {
        const media = find('video');
        return line() === name && media?.currentSrc.endsWith('?probe=check-' + name) &&
          media.readyState >= 3 && !media.paused && media.currentTime > 0;
      };
      await wait(() => playing('lineA') || playing('lineB'), 'start verified line', 9000);
      const first = line();
      const backup = first === 'lineA' ? 'lineB' : 'lineA';
      await wait(() => document.body.innerText.includes(backup) && !document.body.innerText.includes('unavailable'),
        'hide 404, retain playable fallback');
      const active = find('video');
      active.currentTime = 6;
      await wait(() => !active.seeking && active.currentTime > 6.4, 'seek before outage');
      active.src = '/missing.mp4?probe=outage';
      await wait(() => playing(backup) && find('video').currentTime >= 6, 'automatic fallback and progress', 9000);
      const records = JSON.parse(localStorage.getItem('danmutv_play_records') || '{}');
      check(!records['unavailable+stream'], '404 wrote history');
      check(records[keyFor('source')]?.play_time >= 8, 'lost previous film history after fallback');
      check(JSON.parse(localStorage.getItem('danmutv_skip_configs'))[keyFor('source')]?.intro_time === 4, 'lost skip settings after fallback');
      log('404 filtered, automatic recovery ' + first + ' -> ' + backup + ' kept playback position');
      find('video').src = '/missing.mp4?probe=outage2';
      await wait(() => button('重新加载视频'), 'retry after exhausting sources', 9000);
      await pause(500);
      check(line() === backup && button('重新加载视频'), 'automatic retry loop after exhaustion');
      log('all fallback URLs exhausted, manual retry available');
      find('a[href="/search"]').click();
      await wait(() => find('#searchInput'), 'search late movie');
      await query('迟到的正片');
      await wait(() => find('.grid img[alt="迟到的正片"]'), 'early dead address');
      find('.grid img[alt="迟到的正片"]').click();
      await wait(() => line() === 'lineA' && find('video')?.currentTime > 0.1, 'late source after first 404', 6500);
      log('late healthy source rescued a failed first batch');
      if (hasHls) {
        find('a[href="/search"]').click();
        await wait(() => find('#searchInput'), 'search HLS');
        const chosen = await hover('高清优先', '1080p');
        const summary = find('[data-stream-check]').textContent;
        check(summary.includes('Mbps'), 'HLS bitrate estimate ' + summary);
        chosen.click();
        await wait(() => line() === 'lineB' && find('video')?.videoWidth === 1920 &&
          find('video').currentTime > 0.2, 'higher bitrate HLS should start', 9000);
        await wait(() => document.body.innerText.includes('lineA') && !document.body.innerText.includes('unavailable'),
          'HLS 404 filtered');
        check(document.body.innerText.indexOf('lineB') < document.body.innerText.indexOf('lineA'), 'HLS sorting');
        log('HLS selected 1080p over 360p, ' + summary);
      }
    }
    log('PASS');
  } catch (e) { log('FAIL ' + e.message); }
}

const main = join(dest, 'electron', 'main.js');
let code = readFileSync(main, 'utf8');
function inject(marker, replacement) {
  assert(code.includes(marker), 'Missing marker ' + marker);
  code = code.replace(marker, () => replacement);
}
inject('app.setName(', "app.disableHardwareAcceleration(); app.commandLine.appendSwitch('mute-audio'); app.setName(");
inject('width: 1280,', 'show: false, focusable: false, skipTaskbar: true, width: 1280,');
inject('nodeIntegration: false,', 'backgroundThrottling: false, nodeIntegration: false,');
inject('const FIXED_PORT = 39527;', 'const FIXED_PORT = 0;');
inject('mainWindow.focus();', '/* Keep test in the background. */');
inject('return handle(req, res);', 'if ((' + offline + ')(req, res)) return; return handle(req, res);');
inject('mainWindow.loadURL(url);', '(' + prepare + ')();');
writeFileSync(main, code);
writeFileSync(join(dest, 'electron', 'preload.js'), '\n(' + journey + ')(' + !!clip + ',' + !!hlsFixtures + ');', { flag: 'a' });
const log = join(root, 'UserData', 'smoke.txt');
const read = () => existsSync(log) ? readFileSync(log, 'utf8') : '';
const run = () => new Promise((done, fail) => {
  const child = spawn(exe, [], { windowsHide: true, stdio: 'ignore', env: { ...process.env, PORTABLE_EXECUTABLE_DIR: root } });
  child.on('error', fail).on('exit', done);
});
console.log(root);
const first = run();
for (let i = 0; i < 120 && !read(); i++) await sleep(100);
assert(read(), 'No test window');
const [status, second] = await Promise.all([first, run()]);
console.log(read());
assert.equal(status, 0);
assert.equal(second, 0);
assert.match(read(), /second-instance/);
assert.match(read(), /CHECK PASS/);
