import test from 'node:test';
import assert from 'node:assert/strict';
import { playerShortcut, seekDestination, createSeekUndo, bindFullscreen } from '../src/lib/player-controls.ts';

test('快捷键尊重输入、菜单、快捷组合键和重复按键', () => {
  const key = (key, extra) => playerShortcut({ key, ...extra });
  for (const props of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { defaultPrevented: true },
    { isComposing: true }, { repeat: true }, { target: { isContentEditable: true } },
    { target: { closest: selector => selector.includes('select') } }]) {
    assert.equal(key('f', props), null);
  }
  assert.equal(key(' ', { target: { closest: selector => selector.includes('summary') } }), null);
  for (const action of [' ', 'k', 'm', '0']) assert.equal(key(action, { repeat: true }), null);
  assert.equal(key('ArrowUp', { repeat: true }), 'up');
  assert.equal(key('ArrowRight', { altKey: true }), 'next');
  assert.equal(key('ArrowLeft', { altKey: true }), 'previous');
  assert.equal(key('Backspace', { shiftKey: true }), 'undo');
  assert.equal(key('Escape'), 'escape');
  assert.equal(key('F'), 'fullscreen');
  assert.equal(key(' '), 'play');
  assert.equal(key('K'), 'play');
  assert.equal(key('M'), 'mute');
});

test('数字键与左右跳转有边界，未知时长不误跳', () => {
  const dest = (key, at = 50, duration = 100) => seekDestination(playerShortcut({ key }), at, duration);
  assert.equal(dest('j'), 40);
  assert.equal(dest('L'), 60);
  assert.equal(dest('ArrowLeft', 3), 0);
  assert.equal(dest('ArrowRight', 98), 100);
  assert.equal(dest('9'), 90);
  assert.equal(dest('0'), 0);
  assert.equal(dest('4', 10, Infinity), null);
  assert.equal(dest('4', 10, 0), null);
  assert.equal(dest('k'), null);
});

test('仅撤销本集最近一次大跳转，不记录轻微移动，切源清空', () => {
  const undo = createSeekUndo();
  undo.record(20, 44);
  undo.record(44, 46);
  assert.equal(undo.take(), 20);
  assert.equal(undo.take(), null);
  undo.record(0, 10);
  assert.equal(undo.take(), 0);
  undo.record(55, 34);
  undo.clear();
  assert.equal(undo.take(), null);
});

test('全屏按钮、双击与 F 使用同一 Electron 开关，Esc 也能退出网页全屏，销毁解除监听', () => {
  class Player {
    static DBCLICK_FULLSCREEN = true;
    fullscreenWeb = false;
    video = { paused: false };
    events = new Map();
    template = { $player: new EventTarget() };
    on(event, handler) { this.events.set(event, handler); }
    emit(event, data) { this.events.get(event)?.(data); }
    toggle() { this.video.paused = !this.video.paused; }
  }
  const art = new Player();
  const native = [];
  let changed;
  const screen = bindFullscreen(art, {
    setFullScreen: async flag => { native.push(flag); return flag; },
    onFullScreenChange: listener => { changed = listener; return () => { changed = null; }; },
  });
  screen.toggle();
  assert.ok(art.fullscreenWeb);
  screen.exit();
  assert.deepEqual(native, [true, false]);
  art.fullscreenWeb = true;
  screen.exit();
  assert.equal(art.fullscreenWeb, false);
  art.emit('click');
  art.toggle();
  art.emit('dblclick');
  assert.equal(art.video.paused, false);
  assert.equal(art.fullscreenWeb, true);
  changed(false);
  assert.equal(art.fullscreenWeb, false);
  const click = new Event('click', { cancelable: true });
  Object.defineProperty(click, 'target', { value: { closest: selector => selector === '.art-control-fullscreen' } });
  art.template.$player.dispatchEvent(click);
  assert.ok(click.defaultPrevented);
  assert.equal(art.fullscreenWeb, true);
  art.emit('destroy');
  assert.equal(native.at(-1), false);
  assert.equal(changed, null);
  assert.equal(Player.DBCLICK_FULLSCREEN, true);
});

test('普通浏览器原生全屏与网页全屏都能退出，不改变双击行为', () => {
  const browser = { template: {}, fullscreen: false, fullscreenWeb: false };
  const screen = bindFullscreen(browser);
  screen.toggle();
  assert.equal(browser.fullscreen, true);
  screen.exit();
  assert.equal(browser.fullscreen, false);
  browser.fullscreenWeb = true;
  screen.exit();
  assert.equal(browser.fullscreenWeb, false);
});
