/* 出图浮标：图画好的那一刻，那张图不在屏幕上（还在上面看正文、图在很长一楼的最底下，或者人就停在卡片上、
   图从卡片下面长出来大半截在屏幕外），角落里冒出一个小浮标，点一下直接看图，点叉收起。
   卡片本身一点没变，往下拉照样看得到。

   看的是图本身露出来多少，不是卡片（2.14.1）。等图的时候卡片本来就在眼前，图是画好以后才从它下面长出来的；
   2.14.0 量的是卡片、还是在图载好之前量的，于是最常见的用法下浮标永远不冒。现在的顺序：
   图整个在屏幕外就马上冒；否则等卡片上这张图载好（它才有高度）→ 让浏览器量一次它露出来几成 →
   几乎整张都在眼前就不冒，否则冒；
   之后人自己滑过去看了大半，浮标自己走。

   不拖慢酒馆：平时页面上没有它，也没有定时器、没有滚动监听。量和盯都交给浏览器自带的 IntersectionObserver
   （只盯这一张图，不是每次滚动都算；它算的是真正露出来的部分，被输入框、顶栏挡住的不算）。

   不出现的情况：
   - 图大半露在眼前；
   - 卡片已经不在这一楼（滑走、重 roll、换了聊天）或是后台那张：那几种由提醒弹窗说清楚图去了哪；
   - 刷新页面后原样返回的旧结果；设置里关掉了。

   只记在这次打开页面期间：它是「刚画好」的提醒，页面重新载入后没有意义。 */
import { icon } from '../../icons.js';

/* 刚画好时图露出来多少算「就在眼前、不用冒」：八成半。看得严：人停在卡片上等图时，图从卡片下面长出来，
   常常露出一大半、底下还有一截在屏幕外，这种要冒。 */
const IN_FRONT_SHARE = 0.85;
/* 冒出来以后图露出来多少算「已经滑过去看了、可以走了」：六成。看得松：图下面还有按钮，拉到底也未必露得全。 */
const REACHED_SHARE = 0.6;
/* 等卡片上的图载好最多等多久。图和酒馆在同一台服务器上，一般一两秒；等太久就不等了，直接冒。 */
const LOAD_TIMEOUT_MS = 8000;
/* 记最近几次的经过（诊断信息里用）。 */
const HISTORY_LIMIT = 5;
/* 浮标底边离输入框顶上多远。 */
const GAP_ABOVE_INPUT = 12;

/* 图露出来几成（0 到 1）。target：图的高度；root：屏幕（可视区）的高度；visible：图真正露出来的高度。
   图比屏幕还高时按屏幕的高度算，不然永远到不了十成。 */
export function visibleShare({ target = 0, root = 0, visible = 0 } = {}) {
  if (!(target > 0)) return 0;
  const full = root > 0 ? Math.min(target, root) : target;
  return Math.max(0, Math.min(1, visible / full));
}

/* 这张图是不是整个在屏幕外：上边在屏幕底边以下，或下边在屏幕顶边以上。还没载好（没有高度）的按它所在的位置算。
   卡片上的图是懒加载的，离屏幕远时浏览器不去载它；整个在屏幕外就不用等它载好，直接冒。 */
export function imageOffScreen(element, view = globalThis) {
  if (typeof element?.getBoundingClientRect !== 'function') return false;
  const height = Number(view.innerHeight) || 0;
  if (!(height > 0)) return false;
  const rect = element.getBoundingClientRect();
  return rect.top >= height || rect.bottom <= 0;
}

/* 等一张 <img> 载好（或载失败、或等太久）再往下走，只走一次。返回「不等了」的函数。 */
export function whenImageLoaded(element, done, { view = globalThis, timeoutMs = LOAD_TIMEOUT_MS } = {}) {
  if (!element || element.complete === true || typeof element.addEventListener !== 'function') {
    done();
    return () => {};
  }
  let finished = false;
  let timer = null;
  const cleanup = () => {
    finished = true;
    element.removeEventListener('load', finish);
    element.removeEventListener('error', finish);
    view.clearTimeout?.(timer);
  };
  function finish() {
    if (finished) return;
    cleanup();
    done();
  }
  element.addEventListener('load', finish);
  element.addEventListener('error', finish);
  timer = view.setTimeout?.(finish, timeoutMs);
  return () => {
    if (!finished) cleanup();
  };
}

/* 让浏览器盯着这张图：先报一次现在露出来几成，之后每次有变化再报。返回停止盯着的函数。
   浏览器不支持就当成一点没露（浮标照冒，只是不会自己走）。 */
function defaultObserve(element, report, view = globalThis) {
  const Observer = view.IntersectionObserver || globalThis.IntersectionObserver;
  if (typeof Observer !== 'function') {
    report(0);
    return () => {};
  }
  const threshold = Array.from({ length: 21 }, (_, index) => index / 20);
  const observer = new Observer(entries => {
    const entry = entries.at(-1);
    if (!entry) return;
    report(entry.isIntersecting ? visibleShare({
      target: entry.boundingClientRect?.height || 0,
      root: entry.rootBounds?.height || 0,
      visible: entry.intersectionRect?.height || 0,
    }) : 0);
  }, { threshold });
  observer.observe(element);
  return () => observer.disconnect();
}

export function createArrivalChip({
  document: documentRef = globalThis.document,
  view = globalThis,
  now = () => Date.now(),
  /* 设置里的「出图浮标」开着吗。 */
  enabled = () => true,
  /* 这一项（{ tagId, resultId, … }）在卡片上显示的那个 <img>；卡片上没在显示它就给 null。 */
  imageElement = () => null,
  isOffScreen = element => imageOffScreen(element, view),
  whenLoaded = (element, done) => whenImageLoaded(element, done, { view }),
  /* 盯着这张图，报它露出来几成（0 到 1）。 */
  observe = (element, report) => defaultObserve(element, report, view),
  /* 浮标上那张小图的地址。和卡片上是同一个文件，浏览器已经有了，不会再下载一遍。 */
  thumbnail = () => '',
  /* 点了浮标：打开这张图。 */
  open = () => {},
  /* 浮标停在它上面一点：酒馆的输入框那一条。 */
  anchor = () => documentRef.getElementById('form_sheld'),
} = {}) {
  /* 画好了还没看的，最早的在前。每项：{ tagId, resultId, attempt, count, shown, stop }。
     shown 为 false 的还在等图载好、等量出来，浮标上不算它。 */
  let items = [];
  const shownItems = () => items.filter(item => item.shown);
  /* 最近几次出图时浮标的经过，最新的在前：{ at, steps: ['等卡片上的图载好', '冒出来了（图露出 57%）', '点开看了'] }。
     手机上看不到控制台，浮标没冒的时候靠它查原因。 */
  let records = [];
  function record(firstStep) {
    const entry = { at: now(), steps: [firstStep] };
    records = [entry, ...records].slice(0, HISTORY_LIMIT);
    return entry;
  }
  const percent = share => `${Math.round((Number(share) || 0) * 100)}%`;
  let root = null;
  let media = null;
  let title = null;
  let hint = null;
  let shownSource = null;

  function build() {
    root = documentRef.createElement('div');
    root.className = 'stia-arrival-chip';
    root.hidden = true;
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    const openButton = documentRef.createElement('button');
    openButton.type = 'button';
    openButton.className = 'stia-arrival-chip__open';
    media = documentRef.createElement('span');
    media.className = 'stia-arrival-chip__media';
    const text = documentRef.createElement('span');
    text.className = 'stia-arrival-chip__text';
    title = documentRef.createElement('strong');
    title.className = 'stia-arrival-chip__title';
    hint = documentRef.createElement('span');
    hint.className = 'stia-arrival-chip__hint';
    text.append(title, hint);
    openButton.append(media, text);
    openButton.addEventListener('click', openNewest);
    const closeButton = documentRef.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'stia-arrival-chip__close';
    closeButton.setAttribute('aria-label', '收起');
    closeButton.append(icon('close', { document: documentRef }));
    closeButton.addEventListener('click', () => clear('点叉收起'));
    root.append(openButton, closeButton);
    documentRef.body.append(root);
  }

  function blank() {
    const holder = documentRef.createElement('span');
    holder.className = 'stia-arrival-chip__blank';
    holder.append(icon('image', { document: documentRef }));
    return holder;
  }

  function showThumbnail(source) {
    if (source === shownSource) return;
    shownSource = source;
    if (!source) {
      media.replaceChildren(blank());
      return;
    }
    const image = documentRef.createElement('img');
    image.className = 'stia-arrival-chip__thumb';
    image.alt = '';
    image.decoding = 'async';
    image.draggable = false;
    image.addEventListener('error', () => {
      if (image.parentElement === media) media.replaceChildren(blank());
    }, { once: true });
    image.src = source;
    media.replaceChildren(image);
  }

  /* 输入框那一条的高度会变（多行、快捷回复栏），浮标上的内容每变一次就量一次。量不到、或它被键盘顶到半屏以上，就用样式里的默认位置。 */
  function place() {
    const rect = anchor()?.getBoundingClientRect?.();
    const height = Number(view.innerHeight) || 0;
    const above = rect && rect.height > 0 && height > 0 ? height - rect.top : 0;
    if (above > 0 && above <= height / 2) root.style.setProperty('--stia-chip-bottom', `${Math.round(above + GAP_ABOVE_INPUT)}px`);
    else root.style.removeProperty('--stia-chip-bottom');
  }

  function render() {
    const visible = shownItems();
    if (!visible.length) {
      if (root) {
        root.hidden = true;
        /* 小图不留着：收起以后不占内存。 */
        media.replaceChildren();
        shownSource = null;
      }
      return;
    }
    if (!root) build();
    const newest = visible.at(-1);
    const total = visible.reduce((sum, item) => sum + item.count, 0);
    title.textContent = total > 1 ? `${total} 张图画好了` : '图画好了';
    hint.textContent = visible.length > 1 ? '点开看最新的' : '点开看';
    root.querySelector('.stia-arrival-chip__open')
      .setAttribute('aria-label', `${title.textContent}，${hint.textContent}`);
    let source = '';
    try {
      source = String(thumbnail(newest) || '');
    } catch {
      source = '';
    }
    showThumbnail(source);
    place();
    root.hidden = false;
  }

  function drop(item, why) {
    if (!items.includes(item)) return;
    item.stop?.();
    items = items.filter(entry => entry !== item);
    if (why) item.record.steps.push(why);
    render();
  }

  /* 量出来了：没看到，冒出来。 */
  function reveal(item, why) {
    if (!items.includes(item) || item.shown) return;
    item.shown = true;
    item.record.steps.push(`冒出来了（${why}）`);
    render();
  }

  /* 图整个在屏幕外：马上冒。否则等图载好 → 让浏览器量它露出来几成 → 几乎整张在眼前就算了，不然就冒。
     哪一步出了错都当成没看到。 */
  function settle(item) {
    let element = null;
    try {
      element = imageElement(item) || null;
    } catch {
      element = null;
    }
    if (!element) {
      reveal(item, '卡片上没在显示这张图');
      return;
    }
    /* 等图、盯图各有一个「停下」，可能当场就回话、也可能过一阵才回，谁先谁后不一定：都收着，要停一起停；
       这一项已经不在了才交回来的，当场停掉。 */
    const stops = [];
    item.stop = () => {
      while (stops.length) stops.pop()();
    };
    const adopt = stop => {
      if (typeof stop !== 'function') return;
      if (items.includes(item)) stops.push(stop);
      else stop();
    };
    /* 盯着它：没冒的时候量出来几乎整张在眼前就算了，否则冒；冒出来以后滑过去看了大半就走。 */
    const watch = () => {
      if (!items.includes(item)) return;
      try {
        adopt(observe(element, share => {
          const amount = Number(share) || 0;
          if (item.shown) {
            if (amount >= REACHED_SHARE) drop(item, '滑过去看到了，自己走了');
          } else if (amount >= IN_FRONT_SHARE) {
            drop(item, `没冒：图就在眼前（露出 ${percent(amount)}）`);
          } else {
            reveal(item, `图露出 ${percent(amount)}`);
          }
        }));
      } catch {
        reveal(item, '量的时候出了错');
      }
    };
    try {
      /* 整个在屏幕外：不等它载好（懒加载的图可能根本不去载），马上冒，只盯着等人滑过去。 */
      if (isOffScreen(element)) {
        reveal(item, '图整个在屏幕外');
        watch();
        return;
      }
      item.record.steps.push('等卡片上的图载好');
      adopt(whenLoaded(element, watch));
    } catch {
      reveal(item, '量的时候出了错');
    }
  }

  function openNewest() {
    const newest = shownItems().at(-1);
    if (!newest) return;
    drop(newest, '点开看了');
    try {
      open(newest);
    } catch (error) {
      console.warn('[画笺] 从出图浮标打开图片失败', error);
    }
  }

  function clear(why = '换了聊天，收起') {
    for (const item of items) {
      item.stop?.();
      item.record.steps.push(why);
    }
    items = [];
    render();
  }

  return {
    /* 一次生成出了结果。返回接没接下（接下了也可能量出来图就在眼前，不冒）。 */
    arrived({ attempt, tag, placement = 'active', background = false, replay = false } = {}) {
      const tagId = tag?.tagId || attempt?.tagId;
      const resultIds = Array.isArray(attempt?.resultIds) ? attempt.resultIds.filter(Boolean) : [];
      if (!tagId || attempt?.status !== 'succeeded' || !resultIds.length) return false;
      const refusal = (!enabled() && '设置里关着')
        || (replay && '是之前就有的图（原样返回）')
        || (background && '是后台那张，由提醒弹窗说')
        || (placement !== 'active' && `卡片不在这一楼了（${placement}），由提醒弹窗说`);
      if (refusal) {
        record(`没冒：${refusal}`);
        return false;
      }
      const earlier = items.find(item => item.tagId === tagId);
      if (earlier) drop(earlier, '同一张卡又画好一张，换成新的');
      const item = {
        tagId, resultId: resultIds.at(-1), attempt, count: resultIds.length, shown: false, stop: null, record: null,
      };
      /* 第一步由 settle 写（等图载好 / 冒出来了）；先占个位置，保证这一条排在最前面。 */
      item.record = record('');
      item.record.steps = [];
      items.push(item);
      settle(item);
      render();
      return true;
    },
    /* 这张卡删掉了。 */
    forget(tagId) {
      const item = items.find(entry => entry.tagId === tagId);
      if (item) drop(item, '卡片删掉了，收起');
    },
    /* 全部收起（换了聊天）。 */
    clear: () => clear(),
    /* 最近几次的经过，最新的在前；给出去的是抄的一份。 */
    history: () => records.map(entry => ({ at: entry.at, steps: [...entry.steps] })),
    /* 浮标上挂着几项；还有几项在等图载好、等量出来。 */
    pending: () => shownItems().length,
    waiting: () => items.length - shownItems().length,
  };
}
