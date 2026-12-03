/* 出图浮标（src/ui/pages/arrival-chip/arrival-chip.js）：图画好时那张图不在屏幕上，角落里冒出一个小浮标，
   点一下看图，点叉收起。图大半露在眼前时不出现；自己滑到那张图了，浮标自己走。
   2.14.1：看的是图本身露出来多少，不是卡片。等图的时候卡片本来就在眼前，图是画好以后从卡片下面长出来的。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createArrivalChip, imageOffScreen, visibleShare, whenImageLoaded } from '../../src/ui/pages/arrival-chip/arrival-chip.js';
import { blankIcons, iconOf } from '../helpers/icons.js';

/* images：resultId → 卡片上显示这张图的 <img>。没登记的就是「卡片上找不到这张图」，浮标直接冒。
   登记了的要走完两步才知道冒不冒：loaders 里那一项 done()（图载好了），再由 watchers 里那一项 report(露出来几成，0 到 1)。 */
function setup(t, options = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="form_sheld"></div></body></html>');
  t.after(() => dom.window.close());
  const { document } = dom.window;
  const opened = [];
  const loaders = [];
  const watchers = [];
  const images = new Map();
  const state = { enabled: true, offScreen: false, now: 1_000 };
  const chip = createArrivalChip({
    document,
    view: { innerHeight: 664 },
    now: () => state.now,
    enabled: () => state.enabled,
    imageElement: item => images.get(item.resultId) || null,
    isOffScreen: () => state.offScreen,
    whenLoaded: (element, done) => {
      const loader = { element, done, cancelled: false };
      loaders.push(loader);
      return () => { loader.cancelled = true; };
    },
    observe: (element, report) => {
      const watcher = { element, report, stopped: false };
      watchers.push(watcher);
      return () => { watcher.stopped = true; };
    },
    thumbnail: item => `/files/${item.resultId}`,
    open: item => opened.push(item),
    ...options,
  });
  const image = resultId => {
    const element = document.createElement('img');
    images.set(resultId, element);
    return element;
  };
  const root = () => document.querySelector('.stia-arrival-chip');
  const shown = () => Boolean(root()) && root().hidden === false;
  return { dom, document, chip, opened, loaders, watchers, image, state, root, shown };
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

test('图画好、图不在屏幕上：冒出浮标，上面是这张图的小图；没出图之前页面上什么都不放', t => {
  const { document, chip, root, shown } = setup(t);
  assert.equal(root(), null, '用不上的时候不往页面里放东西');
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

/* 2.14.1 修的就是这一条。等图的时候人停在聊天最底下，卡片在眼前；图画好以后从卡片下面长出来，大半截在屏幕外。
   2.14.0 量的是卡片（露出一半就算看到了），而且是在图载好之前量的，于是最常见的用法下浮标永远不冒。 */
test('量的是图本身，而且等图载好了再量：卡片在眼前、图大半在屏幕外时照样冒', t => {
  const { chip, loaders, watchers, image, shown } = setup(t);
  const picture = image('r-1');
  assert.equal(chip.arrived(arrival()), true);
  assert.equal(loaders.length, 1);
  assert.equal(loaders[0].element, picture, '等的是卡片上这张图');
  assert.equal(watchers.length, 0, '图还没载好：先不量（这时候它还没有高度）');
  assert.equal(shown(), false);
  assert.equal(chip.waiting(), 1);
  loaders[0].done();
  assert.equal(watchers.length, 1);
  assert.equal(watchers[0].element, picture, '盯的是图，不是卡片');
  assert.equal(shown(), false, '量出来之前不冒，免得冒一下又缩回去');
  watchers[0].report(0);
  assert.equal(shown(), true);
  assert.equal(chip.pending(), 1);
  assert.equal(chip.waiting(), 0);
});

/* 卡片上的图是懒加载的：离屏幕很远时浏览器根本不去载它，等它载好要白等到超时。整张都在屏幕外就不用等，直接冒。 */
test('图整个在屏幕外（人在很上面看正文）：不等它载好，马上冒；之后滑过去看了照样自己走', t => {
  const { chip, loaders, watchers, image, state, shown } = setup(t);
  const picture = image('r-1');
  state.offScreen = true;
  chip.arrived(arrival());
  assert.equal(shown(), true);
  assert.equal(loaders.length, 0, '不等');
  assert.equal(watchers.length, 1);
  assert.equal(watchers[0].element, picture);
  watchers[0].report(0);
  assert.equal(shown(), true);
  watchers[0].report(0.7);
  assert.equal(shown(), false);
});

test('整个在屏幕外：图的上边在屏幕底边以下，或下边在屏幕顶边以上；还没载好（没有高度）的按它所在的位置算', () => {
  const view = { innerHeight: 664 };
  const at = (top, bottom) => ({ getBoundingClientRect: () => ({ top, bottom }) });
  assert.equal(imageOffScreen(at(700, 1185), view), true, '在下面');
  assert.equal(imageOffScreen(at(664, 1149), view), true);
  assert.equal(imageOffScreen(at(-600, -115), view), true, '在上面');
  assert.equal(imageOffScreen(at(331, 816), view), false, '露出一截');
  assert.equal(imageOffScreen(at(331, 331), view), false, '还没载好，位置在屏幕里：要等它载好再量');
  assert.equal(imageOffScreen(at(900, 900), view), true, '还没载好，位置在屏幕下面');
  assert.equal(imageOffScreen(at(331, 816), { innerHeight: 0 }), false, '量不到屏幕高度：不下结论');
  assert.equal(imageOffScreen({}, view), false);
});

test('图早就载好了（不用等）：照样量、照样盯，收起时不再盯', t => {
  const { chip, watchers, image, root, shown } = setup(t, {
    whenLoaded: (element, done) => {
      done();
      return () => {};
    },
  });
  image('r-1');
  chip.arrived(arrival());
  assert.equal(watchers.length, 1);
  watchers[0].report(0);
  assert.equal(shown(), true);
  root().querySelector('.stia-arrival-chip__close').click();
  assert.equal(watchers[0].stopped, true);
});

test('一量就是「看到了」（盯的那一下当场回话）：不冒，也不留着盯', t => {
  const stops = [];
  const { chip, image, root } = setup(t, {
    whenLoaded: (element, done) => {
      done();
      return () => {};
    },
    observe: (element, report) => {
      report(1);
      const stop = { stopped: false };
      stops.push(stop);
      return () => { stop.stopped = true; };
    },
  });
  image('r-1');
  assert.equal(chip.arrived(arrival()), true);
  assert.equal(root(), null);
  assert.equal(chip.waiting(), 0);
  assert.equal(stops[0].stopped, true);
});

test('图大半露在眼前：不出现', t => {
  const { chip, loaders, watchers, image, root } = setup(t);
  image('r-1');
  chip.arrived(arrival());
  loaders[0].done();
  watchers[0].report(1);
  assert.equal(root(), null);
  assert.equal(chip.pending(), 0);
  assert.equal(chip.waiting(), 0);
  assert.equal(watchers[0].stopped, true, '不用再盯了');
});

test('图露出来几成：按整张图算；图比屏幕还高时按屏幕的高度算', () => {
  /* 复现时量到的：图高 485，聊天区里只露出 275。 */
  assert.equal(visibleShare({ target: 485, root: 664, visible: 275 }).toFixed(2), '0.57');
  assert.equal(visibleShare({ target: 485, root: 664, visible: 485 }), 1);
  assert.equal(visibleShare({ target: 900, root: 600, visible: 540 }), 0.9, '图比屏幕高：按屏幕算');
  assert.equal(visibleShare({ target: 0, root: 664, visible: 0 }), 0, '还没有高度（没载好）');
  assert.equal(visibleShare({ target: 400, root: 0, visible: 200 }), 0.5, '量不到屏幕高度时只看图');
  assert.equal(visibleShare({ target: 400, root: 664, visible: 999 }), 1);
  assert.equal(visibleShare({}), 0);
});

test('冒不冒看得严，走不走看得松：刚画好时露出不到八成半就冒；冒出来以后滑到露出六成就走', t => {
  const { chip, loaders, watchers, image, shown } = setup(t);
  image('r-1');
  image('r-2');
  chip.arrived(arrival('tag-1', ['r-1']));
  loaders[0].done();
  watchers[0].report(0.84);
  assert.equal(shown(), true, '停在卡片上等图，图露出一大半、底下还有一截：要冒');
  watchers[0].report(0.59);
  assert.equal(shown(), true);
  watchers[0].report(0.6);
  assert.equal(shown(), false, '已经滑过去看了大半：走');
  chip.arrived(arrival('tag-2', ['r-2']));
  loaders[1].done();
  watchers[1].report(0.85);
  assert.equal(shown(), false, '刚画好时几乎整张都在眼前：不冒');
  assert.equal(chip.waiting(), 0);
});

test('等图载好：已经载好的马上算；没载好的等它载完或载失败；等太久就不等了；不等了能取消', () => {
  const timers = [];
  const view = {
    setTimeout: (run, ms) => { timers.push({ run, ms, cleared: false }); return timers.length; },
    clearTimeout: id => { if (timers[id - 1]) timers[id - 1].cleared = true; },
  };
  const fake = complete => {
    const listeners = new Map();
    return {
      complete,
      listeners,
      addEventListener: (name, run) => listeners.set(name, run),
      removeEventListener: name => listeners.delete(name),
    };
  };
  let calls = 0;
  whenImageLoaded(fake(true), () => { calls += 1; }, { view });
  assert.equal(calls, 1);
  assert.equal(timers.length, 0);

  const loading = fake(false);
  whenImageLoaded(loading, () => { calls += 1; }, { view, timeoutMs: 8000 });
  assert.equal(calls, 1);
  assert.equal(timers[0].ms, 8000);
  loading.listeners.get('load')();
  assert.equal(calls, 2);
  assert.equal(timers[0].cleared, true);
  assert.equal(loading.listeners.size, 0, '监听都摘掉');
  timers[0].run();
  assert.equal(calls, 2, '只算一次');

  const broken = fake(false);
  whenImageLoaded(broken, () => { calls += 1; }, { view });
  broken.listeners.get('error')();
  assert.equal(calls, 3, '载失败也往下走：图没显示出来，更该冒浮标');

  const slow = fake(false);
  whenImageLoaded(slow, () => { calls += 1; }, { view });
  timers.at(-1).run();
  assert.equal(calls, 4, '等太久：不等了');

  const dropped = fake(false);
  const cancel = whenImageLoaded(dropped, () => { calls += 1; }, { view });
  cancel();
  assert.equal(dropped.listeners.size, 0);
  assert.equal(timers.at(-1).cleared, true);
  timers.at(-1).run();
  assert.equal(calls, 4);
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
  const { chip, opened, root, shown, loaders, watchers, image } = setup(t);
  image('r-1');
  chip.arrived(arrival());
  loaders[0].done();
  watchers[0].report(0);
  root().querySelector('.stia-arrival-chip__open').click();
  assert.equal(opened.length, 1);
  assert.equal(opened[0].tagId, 'tag-1');
  assert.equal(opened[0].resultId, 'r-1');
  assert.equal(opened[0].attempt.model, 'gpt-image-2');
  assert.equal(shown(), false);
  assert.equal(chip.pending(), 0);
  assert.equal(watchers[0].stopped, true, '不再盯着那张图');
});

test('点叉：不打开图，全部收起', t => {
  const { chip, opened, root, shown, loaders, watchers, image } = setup(t);
  image('r-1');
  image('r-2');
  image('r-3');
  chip.arrived(arrival('tag-1'));
  chip.arrived(arrival('tag-2', ['r-2']));
  chip.arrived(arrival('tag-3', ['r-3']));
  loaders[0].done();
  watchers[0].report(0);
  loaders[1].done();
  root().querySelector('.stia-arrival-chip__close').click();
  assert.equal(opened.length, 0);
  assert.equal(shown(), false);
  assert.equal(chip.pending(), 0);
  assert.equal(chip.waiting(), 0, '还在等图载好、还没量出来的也一起算了');
  assert.ok(watchers.every(watcher => watcher.stopped));
  assert.equal(loaders[2].cancelled, true);
  watchers[1].report(0);
  loaders[2].done();
  assert.equal(shown(), false, '收起以后迟到的消息不会让它再冒出来');
  assert.equal(watchers.length, 2);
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
  const { chip, root, loaders, watchers, image } = setup(t);
  image('r-1');
  image('r-9');
  chip.arrived(arrival('tag-1', ['r-1']));
  loaders[0].done();
  watchers[0].report(0);
  chip.arrived(arrival('tag-1', ['r-9']));
  loaders[1].done();
  watchers[1].report(0);
  assert.equal(chip.pending(), 1);
  assert.equal(root().querySelector('.stia-arrival-chip__thumb').getAttribute('src'), '/files/r-9');
  assert.equal(root().querySelector('.stia-arrival-chip__title').textContent, '图画好了');
  assert.equal(watchers[0].stopped, true);
  assert.equal(watchers[1].stopped, false);
});

test('自己滑到那张图了：那一张从浮标里拿掉，都看到了浮标就走', t => {
  const { chip, root, shown, loaders, watchers, image } = setup(t);
  const first = image('r-1');
  image('r-2');
  chip.arrived(arrival('tag-1', ['r-1']));
  chip.arrived(arrival('tag-2', ['r-2']));
  loaders.forEach(loader => loader.done());
  watchers.forEach(watcher => watcher.report(0));
  assert.equal(watchers[0].element, first);
  assert.equal(chip.pending(), 2);
  watchers[1].report(0);
  assert.equal(chip.pending(), 2, '还是没看到：不变');
  watchers[1].report(1);
  assert.equal(chip.pending(), 1);
  assert.equal(shown(), true);
  assert.equal(root().querySelector('.stia-arrival-chip__thumb').getAttribute('src'), '/files/r-1');
  watchers[0].report(1);
  assert.equal(shown(), false);
  watchers[0].report(1);
  watchers[0].report(0);
  assert.equal(chip.pending(), 0, '多喊几次也没事，走了就不回来');
  assert.equal(shown(), false);
});

test('卡片上找不到这张图（卡片刚被酒馆重画、正翻着这张卡以前的图）：直接冒出来，只是没法盯着它', t => {
  const { chip, shown, loaders, watchers } = setup(t);
  assert.equal(chip.arrived(arrival('没有这张卡')), true);
  assert.equal(shown(), true);
  assert.equal(loaders.length, 0);
  assert.equal(watchers.length, 0);
});

test('找图、等图、盯图哪一步出了错：当成没看到，照样冒', t => {
  const boom = () => { throw new Error('坏了'); };
  for (const options of [{ imageElement: boom }, { isOffScreen: boom }, { whenLoaded: boom }, { observe: boom }]) {
    const { chip, shown, loaders, image } = setup(t, options);
    image('r-1');
    assert.equal(chip.arrived(arrival()), true);
    loaders[0]?.done();
    assert.equal(shown(), true);
  }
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

/* 手机上看不到控制台：浮标冒没冒、为什么，记最近几次，诊断信息里带出去。 */
test('记下最近几次的经过：冒没冒、为什么、后来怎么收起的；最多留 5 次，最新的在前', t => {
  const { chip, loaders, watchers, image, state, root } = setup(t);
  const steps = () => chip.history().map(entry => entry.steps.join(' → '));
  assert.deepEqual(chip.history(), []);

  image('r-1');
  chip.arrived(arrival('tag-1', ['r-1']));
  assert.deepEqual(steps(), ['等卡片上的图载好']);
  assert.equal(chip.history()[0].at, 1_000);
  loaders[0].done();
  watchers[0].report(0.57);
  assert.deepEqual(steps(), ['等卡片上的图载好 → 冒出来了（图露出 57%）']);
  root().querySelector('.stia-arrival-chip__open').click();
  assert.deepEqual(steps(), ['等卡片上的图载好 → 冒出来了（图露出 57%） → 点开看了']);

  state.now = 2_000;
  image('r-2');
  chip.arrived(arrival('tag-2', ['r-2']));
  loaders[1].done();
  watchers[1].report(0.92);
  assert.equal(steps()[0], '等卡片上的图载好 → 没冒：图就在眼前（露出 92%）', '最新的在前');
  assert.equal(chip.history()[0].at, 2_000);

  state.offScreen = true;
  image('r-3');
  chip.arrived(arrival('tag-3', ['r-3']));
  assert.equal(steps()[0], '冒出来了（图整个在屏幕外）');
  watchers[2].report(0.7);
  assert.equal(steps()[0], '冒出来了（图整个在屏幕外） → 滑过去看到了，自己走了');
  state.offScreen = false;

  chip.arrived(arrival('tag-4', ['r-4']));
  assert.equal(steps()[0], '冒出来了（卡片上没在显示这张图）');
  root().querySelector('.stia-arrival-chip__close').click();
  assert.equal(steps()[0], '冒出来了（卡片上没在显示这张图） → 点叉收起');

  chip.arrived(arrival('tag-5', ['r-5']));
  chip.clear();
  assert.equal(steps()[0], '冒出来了（卡片上没在显示这张图） → 换了聊天，收起');
  chip.arrived(arrival('tag-6', ['r-6']));
  chip.forget('tag-6');
  assert.equal(steps()[0], '冒出来了（卡片上没在显示这张图） → 卡片删掉了，收起');
  chip.arrived(arrival('tag-7', ['r-7']));
  chip.arrived(arrival('tag-7', ['r-8']));
  assert.equal(steps()[1], '冒出来了（卡片上没在显示这张图） → 同一张卡又画好一张，换成新的');

  state.enabled = false;
  chip.arrived(arrival('tag-9', ['r-9']));
  assert.equal(steps()[0], '没冒：设置里关着');
  state.enabled = true;
  chip.arrived(arrival('tag-9', ['r-9'], { replay: true }));
  assert.equal(steps()[0], '没冒：是之前就有的图（原样返回）');
  chip.arrived(arrival('tag-9', ['r-9'], { background: true }));
  assert.equal(steps()[0], '没冒：是后台那张，由提醒弹窗说');
  chip.arrived(arrival('tag-9', ['r-9'], { placement: 'swipe' }));
  assert.equal(steps()[0], '没冒：卡片不在这一楼了（swipe），由提醒弹窗说');
  assert.equal(chip.history().length, 5, '只留 5 次');
  const failed = arrival('tag-9');
  failed.attempt.status = 'failed';
  chip.arrived(failed);
  assert.equal(steps()[0], '没冒：卡片不在这一楼了（swipe），由提醒弹窗说', '没画成的不记');
  /* 给出去的是抄的一份，改它不影响里面记的。 */
  chip.history()[0].steps.push('乱写');
  assert.equal(steps()[0], '没冒：卡片不在这一楼了（swipe），由提醒弹窗说');
});

test('量的时候出了错也记一笔', t => {
  const { chip, loaders, image } = setup(t, { observe: () => { throw new Error('坏了'); } });
  image('r-1');
  chip.arrived(arrival());
  loaders[0].done();
  assert.deepEqual(chip.history()[0].steps, ['等卡片上的图载好', '冒出来了（量的时候出了错）']);
});
