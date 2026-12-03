/* 出图浮标：图画好的那一刻，卡片不在屏幕上（还在上面看正文、图在很长一楼的最底下），角落里冒出一个小浮标，
   点一下直接看图，点叉收起。卡片本身一点没变，往下拉照样看得到。

   不拖慢酒馆：平时页面上没有它，也没有定时器、没有滚动监听。图画好时量一次卡片在不在屏幕上；
   浮标挂着的时候用浏览器自带的 IntersectionObserver 盯着那一张卡片（不是每次滚动都算），自己滑到了它就走。

   不出现的情况：
   - 卡片就在眼前：图在卡片上淡进来了，再冒一个是多余的；
   - 卡片已经不在这一楼（滑走、重 roll、换了聊天）或是后台那张：那几种由提醒弹窗说清楚图去了哪；
   - 刷新页面后原样返回的旧结果；设置里关掉了。

   只记在这次打开页面期间：它是「刚画好」的提醒，页面重新载入后没有意义。 */
import { icon } from '../../icons.js';

/* 卡片露出来多少算「在眼前」：露出一半，或者卡片比屏幕还高时占了半个屏幕。 */
const SEEN_SHARE = 0.5;
/* 浮标底边离输入框顶上多远。 */
const GAP_ABOVE_INPUT = 12;

function defaultOnScreen(element, view = globalThis) {
  if (!element?.isConnected || typeof element.getBoundingClientRect !== 'function') return false;
  /* 页面在后台（切去别的 App 等图）：人没在看。 */
  if (element.ownerDocument?.visibilityState === 'hidden') return false;
  const rect = element.getBoundingClientRect();
  const height = Number(view.innerHeight) || 0;
  if (!(rect.height > 0) || !(height > 0)) return false;
  const visible = Math.min(rect.bottom, height) - Math.max(rect.top, 0);
  return visible >= Math.min(rect.height, height) * SEEN_SHARE;
}

/* 盯着一张卡片，露出来够多了就喊一声（只喊一次）。返回停止盯着的函数；浏览器不支持就不盯。 */
function defaultWatchSeen(element, onSeen, view = globalThis) {
  const Observer = view.IntersectionObserver || globalThis.IntersectionObserver;
  if (typeof Observer !== 'function' || !element) return () => {};
  let observer = null;
  const stop = () => {
    observer?.disconnect();
    observer = null;
  };
  observer = new Observer(entries => {
    const seen = entries.some(entry => {
      if (!entry.isIntersecting) return false;
      const full = Math.min(entry.boundingClientRect?.height || 0, entry.rootBounds?.height || Infinity);
      return full > 0 && (entry.intersectionRect?.height || 0) >= full * SEEN_SHARE;
    });
    if (!seen) return;
    stop();
    onSeen();
  }, { threshold: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1] });
  observer.observe(element);
  return stop;
}

export function createArrivalChip({
  document: documentRef = globalThis.document,
  view = globalThis,
  /* 设置里的「出图浮标」开着吗。 */
  enabled = () => true,
  /* tagId → 这张卡片在页面上的元素；找不到给 null。 */
  cardElement = () => null,
  isOnScreen = element => defaultOnScreen(element, view),
  watchSeen = (element, onSeen) => defaultWatchSeen(element, onSeen, view),
  /* 浮标上那张小图的地址。和卡片上是同一个文件，浏览器已经有了，不会再下载一遍。 */
  thumbnail = () => '',
  /* 点了浮标：打开这张图。 */
  open = () => {},
  /* 浮标停在它上面一点：酒馆的输入框那一条。 */
  anchor = () => documentRef.getElementById('form_sheld'),
} = {}) {
  /* 还没看的，最早的在前。每项：{ tagId, resultId, attempt, count, stop }。 */
  let items = [];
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
    closeButton.addEventListener('click', clear);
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
    if (!items.length) {
      if (root) {
        root.hidden = true;
        /* 小图不留着：收起以后不占内存。 */
        media.replaceChildren();
        shownSource = null;
      }
      return;
    }
    if (!root) build();
    const newest = items.at(-1);
    const total = items.reduce((sum, item) => sum + item.count, 0);
    title.textContent = total > 1 ? `${total} 张图画好了` : '图画好了';
    hint.textContent = items.length > 1 ? '点开看最新的' : '点开看';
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

  function drop(item) {
    if (!items.includes(item)) return;
    item.stop?.();
    items = items.filter(entry => entry !== item);
    render();
  }

  function openNewest() {
    const newest = items.at(-1);
    if (!newest) return;
    drop(newest);
    try {
      open(newest);
    } catch (error) {
      console.warn('[画笺] 从出图浮标打开图片失败', error);
    }
  }

  function clear() {
    for (const item of items) item.stop?.();
    items = [];
    render();
  }

  return {
    /* 一次生成出了结果。该冒浮标就冒，返回冒没冒。 */
    arrived({ attempt, tag, placement = 'active', background = false, replay = false } = {}) {
      const tagId = tag?.tagId || attempt?.tagId;
      const resultIds = Array.isArray(attempt?.resultIds) ? attempt.resultIds.filter(Boolean) : [];
      if (!tagId || attempt?.status !== 'succeeded' || !resultIds.length) return false;
      if (replay || background || placement !== 'active' || !enabled()) return false;
      let element = null;
      try {
        element = cardElement(tagId) || null;
        if (element && isOnScreen(element)) return false;
      } catch {
        element = null;
      }
      const earlier = items.find(item => item.tagId === tagId);
      if (earlier) {
        earlier.stop?.();
        items = items.filter(item => item !== earlier);
      }
      const item = { tagId, resultId: resultIds.at(-1), attempt, count: resultIds.length, stop: null };
      items.push(item);
      if (element) {
        try {
          item.stop = watchSeen(element, () => drop(item));
        } catch {
          item.stop = null;
        }
      }
      render();
      return true;
    },
    /* 这张卡删掉了。 */
    forget(tagId) {
      const item = items.find(entry => entry.tagId === tagId);
      if (item) drop(item);
    },
    /* 全部收起（点叉、换了聊天）。 */
    clear,
    pending: () => items.length,
  };
}
