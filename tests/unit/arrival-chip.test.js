/* 2.14.0 出图浮标（src/ui/pages/arrival-chip/arrival-chip.js）：图画好时卡片不在屏幕上，角落里冒出一个小浮标，
   点一下看图，点叉收起。卡片就在眼前时不出现；自己滑到那张卡片了，浮标自己走。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createArrivalChip } from '../../src/ui/pages/arrival-chip/arrival-chip.js';
import { blankIcons, iconOf } from '../helpers/icons.js';

function setup(t, options = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="form_sheld"></div></body></html>');
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const opened = [];
  const watchers = [];
  const cards = new Map();
  const state = { enabled: true, onScreen: false };
  const chip = createArrivalChip({
    document,
    view: { innerHeight: 664 },
    enabled: () => state.enabled,
    cardElement: tagId => cards.get(tagId) || null,
    isOnScreen: () => state.onScreen,
    watchSeen: (element, onSeen) => {
      const watcher = { element, onSeen, stopped: false };
      watchers.push(watcher);
      return () => { watcher.stopped = true; };
    },
    thumbnail: item => `/files/${item.resultId}`,
    open: item => opened.push(item),
    ...options,
  });
  const card = tagId => {
    const element = document.createElement('div');
    cards.set(tagId, element);
    return element;
  };
  const root = () => document.querySelector('.stia-arrival-chip');
  const shown = () => Boolean(root()) && root().hidden === false;
  return { dom, document, chip, opened, watchers, card, state, root, shown };
}

function arrival(tagId = 'tag-1', resultIds = ['r-1'], extra = {}) {
  return {
    attempt: { attemptId: `a-${tagId}`, tagId, status: 'succeeded', resultIds, model: 'gpt-image-2', promptSnapshot: '海边夕阳' },
    tag: { tagId, prompt: '海边夕阳' },
    placement: 'active',
    background: false,
    replay: false,
    ...extra,
  };
}

test('图画好、卡片不在屏幕上：冒出浮标，上面是这张图的小图；没出图之前页面上什么都不放', t => {
  const { document, chip, root, shown, card } = setup(t);
  assert.equal(root(), null, '用不上的时候不往页面里放东西');
  card('tag-1');
  assert.equal(chip.arrived(arrival()), true);
  assert.equal(shown(), true);
  assert.equal(root().parentElement, document.body);
  assert.equal(root().getAttribute('role'), 'status');
  const thumb = root().querySelector('.stia-arrival-chip__thumb');
  assert.equal(thumb.getAttribute('src'), '/files/r-1');
  assert.equal(thumb.alt, '');
  assert.equal(root().querySelector('.stia-arrival-chip__title').textContent, '图画好了');
  assert.equal(root().querySelector('.stia-arrival-chip__hint').textContent, '点开看');
  const [open, close] = root().querySelectorAll('button');
  assert.equal(open.className, 'stia-arrival-chip__open');
  assert.equal(open.type, 'button');
  assert.equal(close.getAttribute('aria-label'), '收起');
  assert.equal(iconOf(close), 'close');
  assert.deepEqual(blankIcons(root()), []);
  assert.equal(chip.pending(), 1);
});

test('卡片就在眼前：不出现', t => {
  const { chip, state, root, card } = setup(t);
  card('tag-1');
  state.onScreen = true;
  assert.equal(chip.arrived(arrival()), false);
  assert.equal(root(), null);
  assert.equal(chip.pending(), 0);
});

test('不该冒出来的几种：开关关了、没画成、是之前就有的结果、卡片不在这一楼了、是后台那张、没有图', t => {
  const { chip, state, root } = setup(t);
  state.enabled = false;
  assert.equal(chip.arrived(arrival()), false, '设置里关掉了');
  state.enabled = true;
  assert.equal(chip.arrived(arrival('tag-1', ['r-1'], { replay: true })), false, '刷新后原样返回的旧结果');
  assert.equal(chip.arrived(arrival('tag-1', ['r-1'], { placement: 'swipe' })), false, '滑走了的由提醒弹窗说');
  assert.equal(chip.arrived(arrival('tag-1', ['r-1'], { placement: 'gone' })), false);
  assert.equal(chip.arrived(arrival('tag-1', ['r-1'], { placement: 'elsewhere' })), false);
  assert.equal(chip.arrived(arrival('tag-1', ['r-1'], { background: true })), false, '后台那张也由提醒弹窗说');
  assert.equal(chip.arrived(arrival('tag-1', [])), false, '没有图');
  const failed = arrival();
  failed.attempt.status = 'failed';
  assert.equal(chip.arrived(failed), false);
  assert.equal(chip.arrived(), false);
  assert.equal(root(), null);
});

test('点浮标：打开这张图，浮标收起', t => {
  const { chip, opened, root, shown, watchers, card } = setup(t);
  card('tag-1');
  chip.arrived(arrival());
  root().querySelector('.stia-arrival-chip__open').click();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].tagId, 'tag-1');
  assert.equal(opened[0].resultId, 'r-1');
  assert.equal(opened[0].attempt.model, 'gpt-image-2');
  assert.equal(shown(), false);
  assert.equal(chip.pending(), 0);
  assert.equal(watchers[0].stopped, true, '不再盯着那张卡片');
});

test('点叉：不打开图，全部收起', t => {
  const { chip, opened, root, shown, watchers, card } = setup(t);
  card('tag-1');
  card('tag-2');
  chip.arrived(arrival('tag-1'));
  chip.arrived(arrival('tag-2', ['r-2']));
  root().querySelector('.stia-arrival-chip__close').click();
  assert.equal(opened.length, 0);
  assert.equal(shown(), false);
  assert.equal(chip.pending(), 0);
  assert.ok(watchers.every(watcher => watcher.stopped));
});

test('接连画好几张：浮标上写一共几张、显示最新那张；点一下看最新的，剩下的还在', t => {
  const { chip, opened, root, shown } = setup(t);
  chip.arrived(arrival('tag-1', ['r-1']));
  chip.arrived(arrival('tag-2', ['r-2', 'r-3']));
  assert.equal(chip.pending(), 2);
  assert.equal(root().querySelector('.stia-arrival-chip__title').textContent, '3 张图画好了', '一次出两张的也算进去');
  assert.equal(root().querySelector('.stia-arrival-chip__hint').textContent, '点开看最新的');
  assert.equal(root().querySelector('.stia-arrival-chip__thumb').getAttribute('src'), '/files/r-3');
  root().querySelector('.stia-arrival-chip__open').click();
  assert.equal(opened[0].resultId, 'r-3');
  assert.equal(opened[0].tagId, 'tag-2');
  assert.equal(shown(), true, '还有一张没看');
  assert.equal(root().querySelector('.stia-arrival-chip__title').textContent, '图画好了');
  assert.equal(root().querySelector('.stia-arrival-chip__thumb').getAttribute('src'), '/files/r-1');
  root().querySelector('.stia-arrival-chip__open').click();
  assert.equal(opened[1].resultId, 'r-1');
  assert.equal(shown(), false);
});

test('同一张卡又画好一张：换成新的那张，不重复算', t => {
  const { chip, root, watchers, card } = setup(t);
  card('tag-1');
  chip.arrived(arrival('tag-1', ['r-1']));
  chip.arrived(arrival('tag-1', ['r-9']));
  assert.equal(chip.pending(), 1);
  assert.equal(root().querySelector('.stia-arrival-chip__thumb').getAttribute('src'), '/files/r-9');
  assert.equal(root().querySelector('.stia-arrival-chip__title').textContent, '图画好了');
  assert.equal(watchers[0].stopped, true);
  assert.equal(watchers[1].stopped, false);
});

test('自己滑到那张卡片了：那一张从浮标里拿掉，都看到了浮标就走', t => {
  const { chip, root, shown, watchers, card } = setup(t);
  const first = card('tag-1');
  card('tag-2');
  chip.arrived(arrival('tag-1', ['r-1']));
  chip.arrived(arrival('tag-2', ['r-2']));
  assert.equal(watchers[0].element, first, '盯的是这张卡片');
  watchers[1].onSeen();
  assert.equal(chip.pending(), 1);
  assert.equal(shown(), true);
  assert.equal(root().querySelector('.stia-arrival-chip__thumb').getAttribute('src'), '/files/r-1');
  watchers[0].onSeen();
  assert.equal(shown(), false);
  watchers[0].onSeen();
  assert.equal(chip.pending(), 0, '多喊一次也没事');
});

test('找不到卡片（刚被酒馆重画）：照样冒出来，只是没法盯着它', t => {
  const { chip, shown, watchers } = setup(t);
  assert.equal(chip.arrived(arrival('没有这张卡')), true);
  assert.equal(shown(), true);
  assert.equal(watchers.length, 0);
});

test('换了聊天、删了这张卡：对应的浮标拿掉', t => {
  const { chip, shown } = setup(t);
  chip.arrived(arrival('tag-1'));
  chip.arrived(arrival('tag-2', ['r-2']));
  chip.forget('tag-2');
  assert.equal(chip.pending(), 1);
  assert.equal(shown(), true);
  chip.forget('不认识的');
  assert.equal(chip.pending(), 1);
  chip.clear();
  assert.equal(chip.pending(), 0);
  assert.equal(shown(), false);
  chip.clear();
});

test('位置：停在输入框上面一点；量不到输入框、输入框被键盘顶到半屏以上时用样式里的默认位置', t => {
  const rect = { top: 590, height: 74 };
  const { chip, root, shown } = setup(t, {
    anchor: () => (rect ? { getBoundingClientRect: () => rect } : null),
  });
  chip.arrived(arrival('tag-1'));
  assert.equal(root().style.getPropertyValue('--stia-chip-bottom'), '86px', '664 - 590 + 12');
  rect.top = 200;
  chip.arrived(arrival('tag-2', ['r-2']));
  assert.equal(root().style.getPropertyValue('--stia-chip-bottom'), '', '离底边超过半屏：不跟');
  rect.top = 0;
  rect.height = 0;
  chip.arrived(arrival('tag-3', ['r-3']));
  assert.equal(root().style.getPropertyValue('--stia-chip-bottom'), '');
  assert.equal(shown(), true);
});

test('打开图的时候出了错：浮标照样收起，不把错抛给出图那边', t => {
  const { dom, chip, root, shown } = setup(t, { open: () => { throw new Error('看图器坏了'); } });
  /* 点击处理里没接住的错，页面会当成「未捕获的异常」报到 window 上。 */
  const uncaught = [];
  dom.window.addEventListener('error', event => {
    uncaught.push(event.message);
    event.preventDefault();
  });
  const warn = t.mock.method(console, 'warn', () => {});
  chip.arrived(arrival());
  root().querySelector('.stia-arrival-chip__open').click();
  assert.deepEqual(uncaught, []);
  assert.equal(warn.mock.callCount(), 1, '控制台里记一笔');
  assert.equal(shown(), false);
});

test('小图加载不出来：换成一个图标，浮标还能点', t => {
  const { dom, chip, root, opened } = setup(t);
  chip.arrived(arrival());
  const thumb = root().querySelector('.stia-arrival-chip__thumb');
  thumb.dispatchEvent(new dom.window.Event('error'));
  assert.equal(root().querySelector('.stia-arrival-chip__thumb'), null);
  assert.equal(iconOf(root().querySelector('.stia-arrival-chip__blank')), 'image');
  root().querySelector('.stia-arrival-chip__open').click();
  assert.equal(opened.length, 1);
});
