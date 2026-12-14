import { makeImageSaveable, openImageViewer } from '../media/image-viewer.js';
import { createCopyRow } from '../media/copy-text.js';
import { icon } from '../icons.js';
import { fallbackAdvice } from '../pages/error-dialog/error-dialog.js';
import { STAGE_STEPS, brokenStage, stageHint } from '../state/stages.js';

const ACTIVE_STATUSES = new Set(['queued', 'generating', 'downloading', 'saving']);

const STATUS_TEXT = {
  queued: '排队中',
  generating: '正在生成…',
  downloading: '正在下载图片…',
  saving: '正在保存到酒馆…',
  interrupted: '生成被中断',
  cancelled: '已取消',
};

/* 正在画的卡片上那行大字。图拿到之后记录的状态一直是 downloading，实际在做什么看走到哪一步：
   线路给的是链接、真在下载才写「正在下载图片…」；已经在往酒馆传了就写「正在存进酒馆…」。 */
function activeTitle(attempt) {
  if (attempt?.stage === 'save') return '正在存进酒馆…';
  return STATUS_TEXT[attempt?.status] || '处理中';
}

/* 生成计时：整页只开一个每秒一次的定时器，只改计时那几个字，不重画卡片；
   页面上没有在计时的卡片就停，卡片再渲染时重新开。 */
const ELAPSED_SELECTOR = '.stia-card__elapsed[data-since]';
let elapsedTimer = null;

export function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(Number(milliseconds) / 1000) || 0);
  if (seconds < 60) return `${seconds} 秒`;
  return `${Math.floor(seconds / 60)} 分 ${String(seconds % 60).padStart(2, '0')} 秒`;
}

export function formatElapsed(milliseconds) {
  return `已用 ${formatDuration(milliseconds)}`;
}

/* 出图后的用时：画出这张图的那一次从开始到存好一共多久。生成记录被清掉以后用图片记录里
   记的开始时间和存好时间；记录不全或时间对不上就不显示。 */
export function generationDuration(attempt, result = null) {
  let started = Date.parse(attempt?.createdAt || '');
  let finished = Date.parse(attempt?.completedAt || '');
  if (!Number.isFinite(started) || !Number.isFinite(finished)) {
    started = Date.parse(result?.startedAt || '');
    finished = Date.parse(result?.createdAt || '');
  }
  if (!Number.isFinite(started) || !Number.isFinite(finished) || finished < started) return '';
  return `用时 ${formatDuration(finished - started)}`;
}

function updateElapsed(node, current = Date.now()) {
  node.textContent = formatElapsed(current - Number(node.dataset.since));
}

function tickElapsed() {
  const nodes = globalThis.document?.querySelectorAll?.(ELAPSED_SELECTOR) || [];
  if (!nodes.length) {
    clearInterval(elapsedTimer);
    elapsedTimer = null;
    return;
  }
  const current = Date.now();
  for (const node of nodes) updateElapsed(node, current);
}

function ensureElapsedTicker() {
  if (elapsedTimer) return;
  elapsedTimer = setInterval(tickElapsed, 1000);
  elapsedTimer.unref?.();
}

function elapsedLabel(since) {
  const node = document.createElement('span');
  node.className = 'stia-card__elapsed';
  node.setAttribute('role', 'timer');
  node.dataset.since = String(since);
  updateElapsed(node);
  return node;
}

/* 服务端时钟比浏览器快时按现在算，不显示负数。 */
function startedAt(attempt, current = Date.now()) {
  const created = Date.parse(attempt?.createdAt || '');
  return Number.isFinite(created) ? Math.min(created, current) : current;
}

/* 按钮：图标（src/ui/icons.js 里的名字，可以不给）+ 文字。 */
function button(label, className, handler, iconName = '') {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `stia-button ${className || ''}`.trim();
  if (iconName) element.append(icon(iconName));
  const text = document.createElement('span');
  text.textContent = label;
  element.append(text);
  element.addEventListener('click', handler);
  return element;
}

/* 只有图标的圆按钮（翻页的左右箭头）：字写在 aria-label 里。 */
function iconButton(label, className, handler, iconName) {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `stia-icon-button ${className || ''}`.trim();
  element.setAttribute('aria-label', label);
  element.title = label;
  element.append(icon(iconName));
  element.addEventListener('click', handler);
  return element;
}

function promptDetails(prompt, label = '查看提示词') {
  const details = document.createElement('details');
  details.className = 'stia-prompt';
  const summary = document.createElement('summary');
  const summaryText = document.createElement('span');
  summaryText.textContent = label;
  summary.append(icon('chevron-right'), summaryText);
  const text = document.createElement('pre');
  text.textContent = prompt;
  /* 「一键复制」放在 details 里：展开前看不到，展开后在提示词下面。 */
  details.append(summary, text, createCopyRow(prompt));
  return details;
}

function displaySize(value) {
  return String(value || '').replace(/(\d)x(\d)/gi, '$1×$2');
}

/* 卡片下方这张图的信息：用的哪个预设、模型、画质、尺寸。以画出这张图的那一次为准，
   图片记录里有的先用图片记录；生成记录被清掉以后画质和尺寸也从图片记录拿（1.7.0 起记）；
   旧记录里没有的项不显示。智能重试去掉过的参数显示「默认」。 */
export function imageInfo(result, producer) {
  const novelai = (result?.provider || producer?.provider) === 'novelai';
  const dropped = new Set([
    ...(producer?.compatibilityRetry?.adjustedParameters || []),
    ...(result?.compatibilityRetry?.adjustedParameters || []),
  ]);
  const qualitySnapshot = typeof producer?.qualitySnapshot === 'string'
    ? producer.qualitySnapshot
    : (typeof result?.qualitySnapshot === 'string' ? result.qualitySnapshot : undefined);
  const requested = qualitySnapshot ?? producer?.parameters?.quality ?? '';
  let quality = '';
  if (!novelai) {
    if (dropped.has('quality')) quality = requested ? `默认（${requested} 被拒）` : '默认';
    else if (typeof qualitySnapshot === 'string') quality = qualitySnapshot || '默认';
    else quality = String(producer?.parameters?.quality || '');
  }
  const references = Array.isArray(result?.references)
    ? result.references.length
    : (Array.isArray(producer?.references) ? producer.references.length : 0);
  return {
    presetLabel: novelai ? '画师串' : '预设',
    preset: novelai
      ? (result?.artistPresetNameSnapshot || producer?.artistPresetNameSnapshot || '')
      : (result?.presetNameSnapshot || producer?.presetNameSnapshot || ''),
    model: result?.apiModel || producer?.model || '',
    quality,
    size: dropped.has('size') ? '默认尺寸' : displaySize(producer?.parameters?.size || result?.requestedSize || ''),
    references,
    /* 参考图组开着「高保真参考」，但这条线路不认 input_fidelity，这张是去掉它画的。 */
    fidelityRejected: references > 0 && dropped.has('input_fidelity'),
  };
}

function infoList(info) {
  /* GPT 的图总给一个画质栏：1.6.18 之前画的图没记实际发出去的画质，写「未记录」，
     不让这一栏时有时无。什么记录都没有的老图片整块不显示。 */
  const known = Boolean(info.preset || info.model);
  const qualityUnknown = !info.quality && known && info.presetLabel === '预设';
  return infoRows([
    [info.presetLabel, info.preset, 'is-start'],
    ['画质', qualityUnknown ? '未记录' : info.quality, 'is-end'],
    ['模型', info.model, 'is-wide'],
  ].filter(([, value]) => value), qualityUnknown);
}

function infoRows(items, qualityUnknown = false) {
  if (!items.length) return null;
  const list = document.createElement('dl');
  list.className = 'stia-card__info';
  for (const [label, value, modifier] of items) {
    const item = document.createElement('div');
    item.className = `stia-card__info-item ${modifier}`;
    const term = document.createElement('dt');
    term.textContent = label;
    const detail = document.createElement('dd');
    detail.textContent = value;
    if (label === '画质' && qualityUnknown) detail.className = 'is-unknown';
    item.append(term, detail);
    list.append(item);
  }
  return list;
}

/* 正在画时的四步条：发请求 → 等线路 → 收图 → 存酒馆。走完的打勾，正在走的亮着，下面一句说明。
   没有步骤记录的（增强模式、刚点下去那一瞬间）返回 null。 */
function stageSteps(attempt) {
  const current = STAGE_STEPS.findIndex(step => step.stages.includes(attempt?.stage));
  if (current < 0) return null;
  const wrap = document.createElement('div');
  wrap.className = 'stia-card__progress';
  const list = document.createElement('ol');
  list.className = 'stia-card__steps';
  list.setAttribute('aria-label', '生成步骤');
  STAGE_STEPS.forEach((step, index) => {
    const item = document.createElement('li');
    item.className = `stia-card__step${index < current ? ' is-done' : index === current ? ' is-current' : ''}`;
    if (index === current) item.setAttribute('aria-current', 'step');
    const mark = document.createElement('span');
    mark.className = 'stia-card__step-mark';
    mark.setAttribute('aria-hidden', 'true');
    if (index < current) mark.append(icon('check'));
    const label = document.createElement('span');
    label.textContent = step.label;
    item.append(mark, label);
    list.append(item);
  });
  const hint = document.createElement('p');
  hint.className = 'stia-card__step-hint';
  hint.textContent = stageHint(attempt);
  wrap.append(list, hint);
  return wrap;
}

/* 失败的卡片上那一行：断在第几步、这一步等了多久。没有步骤记录的老失败不写。 */
function brokenLine(attempt) {
  const broken = brokenStage(attempt);
  if (!broken) return null;
  const line = document.createElement('p');
  line.className = 'stia-card__broken';
  line.textContent = `断在第 ${broken.step} 步「${broken.label}」${broken.ms === null ? '' : `，这一步等了 ${formatDuration(broken.ms)}`}`;
  return line;
}

function statusHeading(iconName, title, subtitle, tone = '') {
  const heading = document.createElement('div');
  heading.className = `stia-card__status ${tone}`.trim();
  const badge = document.createElement('span');
  badge.className = 'stia-card__status-icon';
  badge.append(icon(iconName, { spin: iconName === 'spinner' }));
  const copy = document.createElement('span');
  copy.className = 'stia-card__status-text';
  const strong = document.createElement('strong');
  strong.textContent = title;
  copy.append(strong);
  if (subtitle) {
    const small = document.createElement('small');
    small.textContent = subtitle;
    copy.append(small);
  }
  heading.append(badge, copy);
  return heading;
}

export function createCard({
  tag,
  api,
  getState,
  getSettings = () => ({}),
  studio,
  onGenerate,
  onAdjustRegenerate,
  onOpenGallery,
  onCancel,
  onRemove,
  onReroll,
  onFallback,
  onReferenceRegenerate,
  listPresets,
  /* 「换预设」：getPresetChoices() 当拍给出 { kind: 'api' | 'artist', activeId, busy, items: [{ id, name }] }，
     onSwitchPreset(id) 把当前预设切过去。两个都给了、可选的不止一个才显示。 */
  getPresetChoices,
  onSwitchPreset,
  /* 「备用」：getBackupChoices() 给出 { available, activeId, busy, items: [{ id, name }] }（items 第一个是「不用」），
     onSwitchBackup(id) 把备用线路换过去。用得了备用线路、可挑的预设不止一个才显示。 */
  getBackupChoices,
  onSwitchBackup,
  /* 「再下载一次」：onRedownload(tag, attemptId) 用记下的链接重新下载这次生成的图，不重画。
     下成了由外面把这张卡片的记录刷新成成功；没成就 reject，原因写在卡片上。 */
  onRedownload,
}) {
  const root = document.createElement('section');
  root.className = 'stia-card';
  root.dataset.tagId = tag.tagId;
  root.setAttribute('aria-label', '画笺生图卡片');

  /* 一键删除：卡片、消息里的 <draw> 注入词、标签元数据一起清掉，不留痕迹。
     只在失败和待生成两种状态提供；已出图的走画廊删除，生成中的先取消。 */
  function removeButton() {
    return button('删除', 'stia-button--ghost stia-card__remove', () => onRemove(tag), 'trash');
  }

  /* 渲染器在任何一张卡有动静时都会把所有卡片重画一遍。画面没变就不重建 DOM；要重建时，
     同一张图沿用原来那个已经加载、解码好的 <img>。不然每次都换新元素，图片重新加载，
     看起来就是在闪，展开的「查看提示词」也会被收起。 */
  let lastSignature = null;
  let drawer = null;
  let resultPrompt = null;
  let drawerOpen = false;
  let promptOpen = false;
  /* 按地址缓存这张卡的 <img>：同一张图沿用已经加载、解码好的元素，左右翻看来回切也不重新加载。 */
  const imageCache = new Map();
  let openCurrentImage = null;
  /* 在卡片上翻看这张卡的其他图：viewingId 是正在看的那张；只是看，不改记录里显示哪张，
     有新图画好时回到新图。翻过一次以后只预取相邻两张。 */
  let viewingId = null;
  let lastLatestId = null;
  let preloadOthers = false;
  let navigation = null;
  let timerNodes = [];
  let timing = null;
  /* 选用哪个 API 预设：生成中的「再画一张」（mode 'reroll'，正在画的留在后台）和出图后的
     「重新生成」（mode 'regenerate'）共用。presets 为 null 时正在读取；originalId 是画出这张图的预设。 */
  let chooser = null;
  /* 「换预设」正在切换中。 */
  let switching = false;
  /* 「备用」正在切换中。 */
  let switchingBackup = false;
  /* 「再下载一次」：正在下载的是哪次生成；上一次没下成的原因（按生成记，换了一次生成就不显示）。 */
  let redownloadingId = null;
  let redownloadError = null;
  /* 没存进酒馆、直接从线路给的链接显示的图：按链接留着 <img>（重画卡片不重新加载），打不开的记一笔不再试。 */
  const remoteCache = new Map();
  /* 留在这台设备上的图（收到了却没存进酒馆的）：地址（blob:）要问 api 现取，取到之前先写一句「正在读取」。
     按生成记着，重画卡片不重新取。status：loading 正在取 / ready 取到了 / missing 这台设备上没有。 */
  let heldView = null;

  /* 从这次生成开始时算起；同一次生成里状态怎么变都不重新计时。 */
  function elapsedSince(attempt) {
    if (!timing || timing.attemptId !== attempt.attemptId) {
      timing = { attemptId: attempt.attemptId, since: startedAt(attempt) };
    }
    return timing.since;
  }

  function imageFor(source, { eager = false } = {}) {
    let image = imageCache.get(source);
    if (!image) {
      image = document.createElement('img');
      image.className = 'stia-card__image';
      image.loading = eager ? 'eager' : 'lazy';
      /* 异步解码：几 MB 的 PNG 不在主线程上解，滑动时不卡。 */
      image.decoding = 'async';
      image.src = source;
      /* 载好之前透明、载好了淡进来（样式在 .is-arriving）：等了好几分钟的图不是「啪」一下跳出来。
         已经载好的不用；测试用的极简假页面没有这些就跳过。 */
      if (image.complete !== true && typeof image.classList?.remove === 'function') {
        image.classList.add('is-arriving');
        const arrived = () => image.classList.remove('is-arriving');
        image.addEventListener('load', arrived, { once: true });
        image.addEventListener('error', arrived, { once: true });
      }
      makeImageSaveable(image, () => openCurrentImage?.());
      imageCache.set(source, image);
    }
    return image;
  }

  /* 一张图的提示词、是哪次生成画的、下面那几项信息、尺寸。卡片上显示的那张和看图器里翻到的那张都用它。 */
  function describeResult(state, result) {
    const attempt = state.attempts?.[0];
    const producer = result
      ? (state.attempts || []).find(item => item.attemptId === result.attemptId)
      : null;
    const info = result ? imageInfo(result, producer) : null;
    const size = displaySize(attempt?.parameters?.size || '');
    return {
      prompt: result?.prompt
        || result?.promptSnapshot
        || attempt?.promptSnapshot
        || attempt?.resolvedPrompt
        || tag.prompt,
      producer,
      info,
      /* 「历史 N 张」旁边的尺寸跟着这张图；没有生成记录的老图片退回用最近那次的。 */
      imageSize: info ? (info.size === '默认尺寸' ? '' : info.size || size) : '',
    };
  }

  /* 原图查看器里这张图的内容。同一张卡有好几张图时可以在查看器里左右翻（按卡片上翻看的顺序）；
     关掉时卡片停在最后看的那张上。每次都按当时的记录现算。 */
  function originalOptions(resultId) {
    const state = getState(tag.tagId) || {};
    const available = (state.results || []).filter(result => result.status === 'available');
    const result = available.find(item => item.resultId === resultId);
    if (!result) return null;
    const { prompt, info, imageSize } = describeResult(state, result);
    const lookup = () => {
      const list = ((getState(tag.tagId) || {}).results || []).filter(item => item.status === 'available');
      return { list, index: list.findIndex(item => item.resultId === resultId) };
    };
    return {
      src: api.fileUrl(result.resultId),
      alt: String(prompt || '').slice(0, 120),
      filename: result.resultId,
      prompt,
      meta: [info.model, imageSize].filter(Boolean).join(' · '),
      position: () => {
        const { list, index } = lookup();
        return index < 0 ? null : { index, total: list.length };
      },
      neighbor: delta => {
        const { list, index } = lookup();
        const target = index < 0 ? null : list[index + delta];
        return target ? originalOptions(target.resultId) : null;
      },
      onClose: () => {
        if (!navigation || navigation.ids[navigation.index] === resultId || !navigation.ids.includes(resultId)) return;
        viewingId = resultId;
        preloadOthers = true;
        render();
      },
    };
  }

  /* 这次生成留在这台设备上的图：没有就是 null。第一次问到时去取，取完重画卡片。 */
  function heldOf(attempt) {
    if (attempt?.status !== 'failed' || !(Number(attempt.heldImages) > 0)) {
      heldView = null;
      return null;
    }
    if (heldView?.attemptId === attempt.attemptId) return heldView;
    const view = { attemptId: attempt.attemptId, status: 'loading', urls: [] };
    heldView = view;
    const settle = urls => {
      if (heldView !== view) return;
      view.urls = (Array.isArray(urls) ? urls : []).filter(value => typeof value === 'string' && value);
      view.status = view.urls.length ? 'ready' : 'missing';
      render();
    };
    if (typeof api?.heldImageUrls !== 'function') {
      view.status = 'missing';
      return view;
    }
    let pending;
    try {
      pending = Promise.resolve(api.heldImageUrls(attempt.attemptId));
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending.then(settle, () => settle([]));
    return view;
  }

  /* 这次生成里线路给的图片链接（图画好了却没存进酒馆时记下的）。只认 http / https，最多 4 个。 */
  function remoteImagesOf(attempt) {
    if (attempt?.status !== 'failed' || !Array.isArray(attempt.remoteImages)) return [];
    return attempt.remoteImages
      .filter(value => typeof value === 'string' && /^https?:\/\//i.test(value))
      .slice(0, 4);
  }

  /* 从链接直接显示的那几张：<img> 不受浏览器「不许脚本跨站下载」的限制，下载不了的图照样显示得出来，
     长按就能存到相册。不带来源页地址（有的图床看到别的网站来要图会拒绝）。打不开就换成一句话。 */
  /* held：这些地址是留在这台设备上的图（blob:），不是线路的链接——查看器里可以「分享、保存」。 */
  function remoteMedia(links, prompt, onBroken, { held = false, filename = '' } = {}) {
    const media = document.createElement('div');
    media.className = 'stia-card__media stia-card__media--remote';
    for (const key of remoteCache.keys()) {
      if (!links.includes(key)) remoteCache.delete(key);
    }
    for (const link of links) {
      let entry = remoteCache.get(link);
      if (!entry) {
        const image = document.createElement('img');
        image.className = 'stia-card__image';
        image.referrerPolicy = 'no-referrer';
        image.setAttribute('referrerpolicy', 'no-referrer');
        image.decoding = 'async';
        image.alt = String(prompt || '').slice(0, 120);
        image.src = link;
        makeImageSaveable(image, () => openImageViewer(held
          ? {
            src: link,
            alt: image.alt,
            filename,
            prompt,
            meta: '还没存进酒馆，留在这台设备上 · 长按图片存到相册',
          }
          : {
            src: link,
            alt: image.alt,
            prompt,
            meta: '线路给的临时链接，没存进酒馆 · 长按图片存到相册',
            remote: true,
          }));
        entry = { image, broken: false };
        const current = entry;
        image.addEventListener('error', () => {
          current.broken = true;
          if (image.isConnected) image.replaceWith(brokenNote(held));
          current.onBroken?.();
        }, { once: true });
        remoteCache.set(link, entry);
      }
      /* 图片元素是留着重用的，卡片重画后说明那行字是新的：每次都换成这一次的回调。 */
      entry.onBroken = onBroken;
      media.append(entry.broken ? brokenNote(held) : entry.image);
    }
    return media;
  }

  function brokenNote(held = false) {
    const note = document.createElement('p');
    note.className = 'stia-card__remote-broken';
    note.textContent = held
      ? '留在这台设备上的这张图现在显示不出来。图没有丢：直接点「再存一次」，或者刷新页面再看。'
      : '这个链接现在打不开：可能已经过期，或者这台设备连不上放图的那台主机。可以点下面的键在新标签页里再试一次。';
    return note;
  }

  /* 到头了就停，不绕回去：那边的按钮是灰的。 */
  function step(delta) {
    const target = navigation ? navigation.index + delta : -1;
    if (target < 0 || target >= navigation.ids.length) return;
    viewingId = navigation.ids[target];
    preloadOthers = true;
    render();
  }

  /* 同一张卡有好几张图时，分隔线下面的「‹上一张　2 / 4　›下一张」。图片上什么都不压。 */
  function pager(index, total) {
    const row = document.createElement('div');
    row.className = 'stia-card__pager';
    const previous = iconButton('上一张', 'stia-card__nav is-prev', () => step(-1), 'chevron-left');
    previous.disabled = index <= 0;
    const count = document.createElement('span');
    count.className = 'stia-card__pager-count';
    count.textContent = `${index + 1} / ${total}`;
    const next = iconButton('下一张', 'stia-card__nav is-next', () => step(1), 'chevron-right');
    next.disabled = index >= total - 1;
    row.append(previous, count, next);
    return row;
  }

  function timer(since) {
    const node = elapsedLabel(since);
    timerNodes.push(node);
    ensureElapsedTicker();
    return node;
  }

  /* GPT 有好几个 API 预设时先选用哪个（换 key、换分组）：
     - 「再画一张」：只有一个或用 NovelAI 时确认一下就画，正在画的那张留在后台接着画；
     - 「重新生成」：画出这张图的「原渠道」排第一；只有一个预设、NovelAI 或增强模式时和以前一样点了就画。 */
  /* mode 'reference'：「参考重画」，先选用哪张图当参考（默认卡片上这张，可从相册另选），再选预设。 */
  function openChooser(mode, { attemptId = null, originalId = '', reference = null } = {}) {
    chooser = { mode, attemptId, originalId, presets: null, reference, uploading: false, error: '' };
    render();
    const wantsPresets = getSettings()?.generationProvider !== 'novelai' && typeof listPresets === 'function';
    Promise.resolve(wantsPresets ? listPresets() : [])
      .catch(() => [])
      .then(presets => {
        if (chooser?.mode !== mode || chooser.attemptId !== attemptId) return;
        const list = Array.isArray(presets) ? presets : [];
        if (mode === 'regenerate' && list.length < 2) {
          chooser = null;
          render();
          void Promise.resolve(onGenerate(tag, 'manual')).catch(() => {});
          return;
        }
        const rank = item => {
          if ((mode === 'regenerate' || mode === 'reference') && item.id === originalId) return 0;
          return item.active ? 1 : item.backup ? 2 : 3;
        };
        chooser = { ...chooser, presets: [...list].sort((left, right) => rank(left) - rank(right)) };
        render();
      });
  }

  function startReferenceRegenerate(preset) {
    const reference = chooser?.reference;
    chooser = null;
    render();
    if (!reference) return;
    void Promise.resolve(onReferenceRegenerate(tag, { references: [reference], preset })).catch(() => {});
  }

  /* 从相册另选一张当参考：先存进酒馆拿到路径，用完由直连那边删掉。 */
  function pickReferenceFile() {
    if (!chooser || typeof api?.uploadReferenceImage !== 'function') return;
    const picker = document.createElement('input');
    picker.type = 'file';
    picker.accept = 'image/png,image/jpeg,image/webp';
    picker.hidden = true;
    picker.addEventListener('change', async () => {
      const file = picker.files?.[0];
      picker.remove?.();
      if (!file || !chooser) return;
      chooser = { ...chooser, uploading: true, error: '' };
      render();
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const uploaded = await api.uploadReferenceImage({ bytes, filename: file.name });
        if (!chooser) return;
        chooser = { ...chooser, uploading: false, reference: { path: uploaded.path, temporary: true, name: file.name } };
      } catch (error) {
        if (!chooser) return;
        chooser = { ...chooser, uploading: false, error: error?.message || '参考图上传失败' };
      }
      render();
    });
    document.body?.append?.(picker);
    picker.click?.();
  }

  function referenceChooser() {
    const box = document.createElement('div');
    box.className = 'stia-card__reroll';
    const note = document.createElement('p');
    note.className = 'stia-muted';
    const reference = chooser.reference;
    note.textContent = reference?.temporary
      ? `用相册里选的「${reference.name || '这张图'}」当参考重画，人脸、服装跟着它。`
      : '用卡片上这张图当参考重画，人脸、服装跟着它。';
    box.append(note);
    const source = document.createElement('div');
    source.className = 'stia-actions stia-actions--fill';
    source.append(button(chooser.uploading ? '正在上传…' : '从相册另选一张', 'stia-button--ghost stia-card__reference-pick', pickReferenceFile, 'image'));
    box.append(source);
    if (chooser.error) {
      const error = document.createElement('p');
      error.className = 'stia-status stia-error';
      error.textContent = chooser.error;
      box.append(error);
    }
    const actions = document.createElement('div');
    actions.className = 'stia-actions stia-actions--fill';
    const presets = chooser.presets;
    if (presets === null) {
      const loading = document.createElement('p');
      loading.className = 'stia-muted';
      loading.textContent = '正在读取 API 预设…';
      box.append(loading);
    } else if (presets.length > 1) {
      for (const preset of presets) {
        actions.append(button(presetLabel(preset), 'stia-card__reroll-preset', () => startReferenceRegenerate(preset)));
      }
    } else {
      actions.append(button('确定参考重画', 'stia-button--primary', () => startReferenceRegenerate(presets[0]), 'portrait'));
    }
    actions.append(button('算了', 'stia-button--ghost stia-card__reroll-close', closeChooser));
    box.append(actions);
    return box;
  }

  function closeChooser() {
    chooser = null;
    render();
  }

  function startReroll(attempt, preset) {
    chooser = null;
    render();
    void Promise.resolve(onReroll(tag, attempt.attemptId, preset)).catch(() => {});
  }

  function startRegenerate(preset) {
    chooser = null;
    render();
    void Promise.resolve(onGenerate(tag, 'manual', { preset })).catch(() => {});
  }

  function presetLabel(preset) {
    const original = (chooser.mode === 'regenerate' || chooser.mode === 'reference') && preset.id === chooser.originalId;
    return `${preset.name}${original ? '（原渠道）' : ''}${preset.active && !original ? '（当前）' : ''}`
      + `${preset.backup ? '（备用）' : ''}${preset.hasApiKey === false ? '（没填 Key）' : ''}`;
  }

  function rerollChooser(attempt) {
    const box = document.createElement('div');
    box.className = 'stia-card__reroll';
    const note = document.createElement('p');
    note.className = 'stia-muted';
    const actions = document.createElement('div');
    actions.className = 'stia-actions stia-actions--fill';
    const presets = chooser.presets;
    const regenerate = chooser.mode === 'regenerate';
    if (presets === null) {
      note.textContent = '正在读取 API 预设…';
    } else if (presets.length > 1) {
      note.textContent = regenerate ? '用哪个预设重新生成？' : '这张会在后台接着画。用哪个预设再画一张？';
      for (const preset of presets) {
        actions.append(button(
          presetLabel(preset),
          'stia-card__reroll-preset',
          () => (regenerate ? startRegenerate(preset) : startReroll(attempt, preset)),
        ));
      }
    } else {
      note.textContent = '这张会在后台接着画，确定再画一张？';
      actions.append(button('确定再画一张', 'stia-button--primary', () => startReroll(attempt, presets[0]), 'refresh'));
    }
    actions.append(button('算了', 'stia-button--ghost stia-card__reroll-close', closeChooser));
    box.append(note, actions);
    return box;
  }

  /* 出图后、失败后那排按钮里的「换预设」：当前的生图预设（NovelAI 时是当前画师串），不用进设置页就能换。
     画成按钮的样子，上面盖一个透明的系统选择框：点哪儿都是打开系统自己的选择器，手机上最顺手。
     换的是全局的当前预设，之后新出的图都用它；这张图是哪个预设画的看上面的信息栏。
     只换预设，不替人点「重试」：重试要花钱，得自己点。 */
  /* 画成按钮样子的选择框：上面写着现在选的是哪个，整块盖着一个透明的系统选择框，点哪儿都是打开系统的选择器。
     「预设」和「备用」共用。onPick(id) 在选了别的那个时调用。 */
  function selectButton({ className = '', iconName, text, ariaLabel, items, activeId, busy, onPick }) {
    const control = document.createElement('label');
    control.className = `stia-button stia-card__preset${className ? ` ${className}` : ''}${busy ? ' is-busy' : ''}`;
    const name = document.createElement('span');
    name.className = 'stia-card__preset-name';
    name.textContent = text;
    const select = document.createElement('select');
    select.className = 'stia-card__preset-select';
    select.setAttribute('aria-label', ariaLabel);
    select.disabled = busy;
    for (const item of items) {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.name;
      select.append(option);
    }
    select.value = activeId;
    select.addEventListener('change', () => {
      if (select.value === activeId) return;
      onPick(select.value);
    });
    control.append(icon(iconName), name, select);
    return control;
  }

  function presetSwitch(choices) {
    const artist = choices.kind === 'artist';
    const current = choices.items.find(item => item.id === choices.activeId);
    return selectButton({
      /* 和设置页「API 配置」一个图标；「换备用线路」用的是来回箭头，两个挨着不能长一样。 */
      iconName: 'sliders',
      text: switching ? '正在切换…' : `${artist ? '画师串' : '预设'}：${current?.name || '未选择'}`,
      ariaLabel: artist ? '切换当前画师串预设' : '切换当前生图预设',
      items: choices.items,
      activeId: choices.activeId,
      busy: switching || choices.busy === true,
      onPick: nextId => {
        if (!nextId) return;
        switching = true;
        render();
        /* 切成没切成都重画一遍：没切成时选择框回到原来那个。 */
        Promise.resolve()
          .then(() => onSwitchPreset(nextId))
          .catch(() => false)
          .then(() => {
            switching = false;
            render();
          });
      },
    });
  }

  /* 「备用」：换设置里的备用线路（主线路失败时换它重画的那条），紧跟在「预设」后面。第一项是「不用」。 */
  function backupSwitch(backup) {
    const current = backup.items.find(item => item.id === backup.activeId);
    return selectButton({
      className: 'stia-card__backup',
      iconName: 'shield',
      text: switchingBackup ? '正在切换…' : `备用：${current?.name || '不用'}`,
      ariaLabel: '选择备用线路',
      items: backup.items,
      activeId: backup.activeId,
      busy: switchingBackup || backup.busy === true,
      onPick: nextId => {
        switchingBackup = true;
        render();
        Promise.resolve()
          .then(() => onSwitchBackup(nextId))
          .catch(() => false)
          .then(() => {
            switchingBackup = false;
            render();
          });
      },
    });
  }

  /* 之后又 roll 过、还在后台画的那几张：说一声有几张、最早那张画了多久。 */
  function backgroundNote(running) {
    const note = document.createElement('div');
    note.className = 'stia-card__background';
    const text = document.createElement('span');
    text.textContent = `后台还有 ${running.length} 张在画 · `;
    const oldest = Math.min(...running.map(item => startedAt(item)));
    note.append(text, timer(oldest));
    return note;
  }

  function render() {
    const state = getState(tag.tagId) || {};
    const attempt = state.attempts?.[0];
    const available = (state.results || []).filter(result => result.status === 'available');
    const latest = available.find(result => result.resultId === state.tag?.latestResultId)
      || available.at(-1);
    if ((latest?.resultId || null) !== lastLatestId) {
      lastLatestId = latest?.resultId || null;
      viewingId = null;
    }
    /* 卡片上显示、下面信息跟着的那张：在翻看就是正在看的，不然是最新那张。 */
    const pinned = studio?.cover(tag.tagId);
    const shown = (viewingId && available.find(result => result.resultId === viewingId))
      || (pinned && available.find(result => result.resultId === pinned)) || latest;
    const shownIndex = shown ? available.indexOf(shown) : -1;
    const described = describeResult(state, shown);
    const actualPrompt = described.prompt;
    const actualNegativePrompt = shown?.negativePrompt
      || shown?.negativePromptSnapshot
      || attempt?.negativePromptSnapshot
      || '';
    const canAdjust = getSettings()?.enablePromptOverrideRegenerate === true
      && typeof onAdjustRegenerate === 'function';
    const size = displaySize(attempt?.parameters?.size || '');
    const ratioLabel = {
      square: '方形',
      portrait: '竖图',
      landscape: '横图',
    }[tag.ratio] || '';
    const src = shown ? api.fileUrl(shown.resultId) : '';
    const { producer, info, imageSize } = described;
    const duration = shown ? generationDuration(producer, shown) : '';
    const running = (state.attempts || []).slice(1).filter(item => ACTIVE_STATUSES.has(item.status));
    /* 失败的卡片上给「换备用线路」：设了备用线路、这次用的不是它、不是 NovelAI 也不在增强模式，
       而且不是审核拦截（换了也照样被拦）或用户自己取消的。 */
    const settings = getSettings() || {};
    const canUseBackup = typeof onFallback === 'function'
      && Boolean(settings.backupPresetId)
      && settings.executionMode !== 'server'
      && settings.generationProvider !== 'novelai'
      && ['failed', 'interrupted'].includes(attempt?.status)
      && attempt?.provider !== 'novelai'
      && attempt?.presetId !== settings.backupPresetId
      && fallbackAdvice({ attempt }).manual;
    /* 参考重画只有免服务端直连的 GPT 有：拿这张图当参考走图生图接口。 */
    const canReference = typeof onReferenceRegenerate === 'function'
      && Boolean(shown)
      && settings.executionMode !== 'server'
      && settings.generationProvider !== 'novelai'
      && (shown?.provider || attempt?.provider || 'openai') !== 'novelai';
    const isAutoQueue = attempt?.status === 'queued' && attempt.requestMode === 'auto';
    const generating = ACTIVE_STATUSES.has(attempt?.status) && !isAutoQueue;
    const panelPrompt = generating ? (attempt.promptSnapshot || attempt.resolvedPrompt || tag.prompt) : actualPrompt;
    const failed = !shown && ['failed', 'interrupted', 'cancelled'].includes(attempt?.status);
    const showPresets = generating || shown || failed;
    const choices = showPresets && typeof getPresetChoices === 'function' && typeof onSwitchPreset === 'function'
      ? getPresetChoices()
      : null;
    const canSwitch = Array.isArray(choices?.items) && choices.items.length > 1;
    /* 「备用」：这会儿用得了备用线路、除了「不用」还有不止一个预设可挑才有意义。 */
    const backup = showPresets && typeof getBackupChoices === 'function' && typeof onSwitchBackup === 'function'
      ? getBackupChoices()
      : null;
    const canBackup = backup?.available === true
      && Array.isArray(backup.items)
      && backup.items.filter(item => item.id).length > 1;
    /* 卡片换了状态（开始画了、画完了），对应的选择就收起。 */
    const chooserStale = chooser?.mode === 'regenerate' || chooser?.mode === 'reference'
      ? (!shown || ACTIVE_STATUSES.has(attempt?.status))
      : chooser && (chooser.attemptId !== attempt?.attemptId || !ACTIVE_STATUSES.has(attempt?.status));
    if (chooserStale) chooser = null;
    const held = heldOf(attempt);
    const signature = JSON.stringify([
      attempt?.attemptId, attempt?.status, attempt?.requestMode, attempt?.statusMessage,
      attempt?.model, attempt?.provider, attempt?.errorMessage, attempt?.remoteImages, attempt?.stage, attempt?.upload?.bytes, size,
      pinned, studio?.options.compact, shown?.favorite, shown?.resultId, shown?.provider, src, available.map(result => result.resultId), shownIndex,
      Boolean(state.tag?.resultIds?.length), actualPrompt, generating && panelPrompt, actualNegativePrompt, canAdjust, ratioLabel,
      running.map(item => item.attemptId),
      chooser && [chooser.mode, chooser.attemptId, chooser.presets, chooser.reference?.path || chooser.reference?.resultId, chooser.uploading, chooser.error],
      duration, info, imageSize, canUseBackup, canReference,
      canSwitch && [choices.kind, choices.activeId, choices.busy === true, choices.items, switching],
      canBackup && [backup.activeId, backup.busy === true, backup.items, switchingBackup],
      redownloadingId, redownloadError,
      held && [held.attemptId, held.status, held.urls],
    ]);
    if (signature === lastSignature) {
      /* 卡片被摘下又放回（酒馆重建这一层）时计时可能停了，顺手续上。 */
      if (timerNodes.length) {
        timerNodes.forEach(node => updateElapsed(node));
        ensureElapsedTicker();
      }
      return;
    }
    lastSignature = signature;
    timerNodes = [];
    // 预设切换、收藏和翻图都会重新绘制。同一张卡的两个开合状态单独记住。
    if (drawer) drawerOpen = drawer.open;
    if (resultPrompt) promptOpen = resultPrompt.open;
    drawer = resultPrompt = null;
    root.replaceChildren();
    root.className = 'stia-card';

    if (shown) navigation = { ids: available.map(result => result.resultId), index: shownIndex };
    function openOriginal() {
      const options = originalOptions(shown.resultId);
      if (options) openImageViewer(options);
    }

    function resultMedia() {
      const media = document.createElement('div');
      media.className = 'stia-card__media';
      const sources = available.map(result => api.fileUrl(result.resultId));
      const nearby = sources.slice(Math.max(0, shownIndex - 1), shownIndex + 2);
      for (const key of imageCache.keys()) {
        if (sources.length <= 3 ? !sources.includes(key) : !nearby.includes(key)) imageCache.delete(key);
      }
      const image = imageFor(src);
      if (preloadOthers) nearby.forEach(source => imageFor(source, { eager: true }));
      image.alt = actualPrompt.slice(0, 120);
      openCurrentImage = openOriginal;
      /* 图片上不压任何东西：用时在「已完成」旁边，尺寸在「历史 N 张」旁边，翻看在分隔线下面。 */
      media.append(image);
      return media;
    }

    function askReroll() {
      openChooser('reroll', { attemptId: attempt.attemptId });
    }

    function redrawButton(...args) {
      const control = button(...args);
      if (generating) {
        control.disabled = true;
        control.title = '等当前图片生成完再使用';
      }
      return control;
    }

    function appendPanel(body) {
      const actions = document.createElement('div');
      const choosing = chooser?.mode === 'regenerate' || chooser?.mode === 'reference';
      resultPrompt = promptDetails(panelPrompt, generating && shown ? '查看提示词（生成中）' : undefined);
      resultPrompt.open = promptOpen;
      if (choosing) {
        body.append(chooser.mode === 'reference' ? referenceChooser() : rerollChooser(attempt), resultPrompt);
      } else {
        if (available.length > 1) body.append(pager(shownIndex, available.length));
        actions.className = 'stia-actions stia-actions--result stia-actions--pairs';
        // 前台还在画时，两个入口共用并行确认，不能走会忽略重复请求的普通生成。
        const regenerate = button('重新生成', 'stia-card__action-main', generating
          ? askReroll
          : () => openChooser('regenerate', { originalId: shown.presetId || producer?.presetId || '' }), 'refresh');
        regenerate.disabled = generating && typeof onReroll !== 'function';
        actions.append(
          regenerate,
          button('画廊', 'stia-card__action-side', () => onOpenGallery(tag.tagId), 'grid'),
        );
        if (canSwitch) actions.append(presetSwitch(choices));
        if (canBackup) actions.append(backupSwitch(backup));
        if (actions.children.length === 3) actions.children[2].classList.add('is-wide');

        const footer = document.createElement('div');
        footer.className = 'stia-card__folds';
        drawer = document.createElement('details');
        drawer.className = 'stia-card__drawer';
        drawer.open = drawerOpen;
        const summary = document.createElement('summary');
        const label = document.createElement('span');
        label.textContent = '更多操作';
        summary.append(icon('chevron-right'), label);
        const inside = document.createElement('div');
        inside.className = 'stia-card__drawer-body';
        if (info?.references) {
          const note = info.fidelityRejected ? '（这条线路不认高保真）' : '';
          inside.append(infoRows([['参考图', `带了 ${info.references} 张${note}`, 'is-wide']]));
        }
        const extra = document.createElement('div');
        extra.className = 'stia-tools';
        if (shown) {
          const original = button('原图', '', openOriginal, 'expand');
          original.setAttribute('aria-label', '查看原图、保存');
          original.title = '查看原图、保存';
          extra.append(original);
        }
        if (canReference) {
          extra.append(redrawButton('参考重画', '', () => openChooser('reference', {
            originalId: shown.presetId || producer?.presetId || '',
            reference: { resultId: shown.resultId },
          }), 'portrait'));
        }
        if (canAdjust) {
          extra.append(redrawButton('调整后重绘', '', () => onAdjustRegenerate(tag, {
            prompt: actualPrompt,
            negativePrompt: actualNegativePrompt,
            provider: shown?.provider || attempt?.provider || 'openai',
            result: shown,
            attempt,
          }), 'pencil'));
        }
        if (extra.children.length) inside.append(extra);
        const tools = studio?.tools(tag, available, shown, render, { generating });
        if (tools?.children.length) inside.append(tools);
        footer.append(resultPrompt);
        if (inside.children.length) {
          drawer.append(summary, inside);
          footer.append(drawer);
        }
        body.append(actions, footer);
        if (studio?.options.compact) body.classList.add('stia-card__body--compact');
      }
    }

    if (attempt && ACTIVE_STATUSES.has(attempt.status)) {
      const body = document.createElement('div');
      body.className = 'stia-card__body';
      const isRegenerating = Boolean(latest) && !isAutoQueue;
      root.classList.add(isAutoQueue ? 'stia-card--queued' : 'stia-card--generating');
      const heading = statusHeading(
        isAutoQueue ? 'clock' : 'spinner',
        isAutoQueue
          ? '自动排队中'
          : (isRegenerating ? '正在重新生成…' : activeTitle(attempt)),
        isAutoQueue
          ? '等待当前生成任务完成'
          : (attempt.statusMessage || `${attempt.model || '当前模型'} · ${size || '默认尺寸'}`),
        isAutoQueue ? 'is-warning' : 'is-accent',
      );
      body.append(heading);
      if (!isAutoQueue) {
        heading.append(timer(elapsedSince(attempt)));
        const progress = stageSteps(attempt);
        if (progress) body.append(progress);
        // 仅在主动翻看时加载历史图，首次等待仍用原来的占位。
        if (shown && viewingId === shown.resultId) {
          body.append(resultMedia());
        } else {
          const shimmer = document.createElement('div');
          shimmer.className = 'stia-card__shimmer';
          body.append(shimmer);
        }
      }
      const canReroll = !isAutoQueue && typeof onReroll === 'function';
      if (canReroll && chooser?.mode === 'reroll') {
        body.append(rerollChooser(attempt));
      } else if (canReroll) {
        const actions = document.createElement('div');
        actions.className = 'stia-actions stia-actions--fill';
        actions.append(
          button('再画一张', '', askReroll, 'refresh'),
          button('取消', 'stia-button--ghost', () => onCancel(attempt.attemptId), 'close'),
        );
        body.append(actions);
      } else {
        body.append(button(
          isAutoQueue ? '取消排队' : '取消',
          'stia-button--ghost stia-button--full',
          () => onCancel(attempt.attemptId),
          'close',
        ));
      }
      if (generating) appendPanel(body);
      if (running.length) body.append(backgroundNote(running));
      root.append(body);
      return;
    }

    if (shown) {
      root.classList.add('stia-card--succeeded');
      const media = resultMedia();
      const body = document.createElement('div');
      body.className = 'stia-card__body';
      const completion = document.createElement('div');
      completion.className = 'stia-card__completion';
      const status = document.createElement('span');
      status.className = 'stia-card__completion-status';
      const done = document.createElement('span');
      done.className = 'stia-success stia-card__done';
      const doneText = document.createElement('span');
      doneText.textContent = '已完成';
      done.append(icon('check'), doneText);
      status.append(done);
      if (duration) {
        const spent = document.createElement('span');
        spent.className = 'stia-card__duration';
        spent.textContent = duration;
        status.append(spent);
      }
      const meta = document.createElement('span');
      meta.className = 'stia-card__completion-meta';
      const history = document.createElement('span');
      history.className = 'stia-muted';
      history.textContent = `历史 ${available.length} 张`;
      meta.append(history);
      const sizeText = info.size || imageSize;
      if (sizeText) {
        const sizeNote = document.createElement('span');
        sizeNote.className = 'stia-card__completion-size';
        sizeNote.textContent = sizeText;
        meta.append(sizeNote);
      }
      completion.append(status, meta);
      body.append(completion);
      const details = infoList(info);
      if (details) body.append(details);

      appendPanel(body);
      if (running.length) body.append(backgroundNote(running));
      root.append(media, body);
      return;
    }

    const body = document.createElement('div');
    body.className = 'stia-card__body';
    if (attempt && ['failed', 'interrupted', 'cancelled'].includes(attempt.status)) {
      root.classList.add('stia-card--failed');
      /* 图画好了却没存进酒馆：钱已经花了，图不能丢。两种来路——
         - 留在这台设备上的（收到了、没传进酒馆）：直接显示，「再存一次」把它传进酒馆；
         - 线路给的链接（下载不了）：从链接显示，「再下载一次」。设备上那份取不到时也退回这个。 */
      const links = remoteImagesOf(attempt);
      const keptHere = held?.status === 'ready';
      const remote = keptHere ? held.urls : (held?.status === 'loading' ? [] : links);
      const actions = document.createElement('div');
      actions.className = 'stia-actions stia-actions--fill';
      const canRedownload = typeof onRedownload === 'function';
      /* 先试不花钱的：把这次生成的图再存（再下载）一次。成了由外面把这张卡片的记录刷新成成功。 */
      const againButton = (idle, busyText, failure) => {
        const busy = redownloadingId === attempt.attemptId;
        const again = button(busy ? busyText : idle, 'stia-button--primary', () => {
          if (redownloadingId) return;
          const attemptId = attempt.attemptId;
          redownloadingId = attemptId;
          redownloadError = null;
          let run;
          try {
            run = Promise.resolve(onRedownload(tag, attemptId));
          } catch (error) {
            run = Promise.reject(error);
          }
          render();
          run
            .catch(error => {
              redownloadError = { attemptId, message: error?.message || failure };
            })
            .then(() => {
              redownloadingId = null;
              render();
            });
        }, 'download');
        again.disabled = busy;
        return again;
      };
      const reasonDetails = () => {
        const why = document.createElement('details');
        why.className = 'stia-card__salvage-reason';
        const summary = document.createElement('summary');
        summary.textContent = '为什么没存进酒馆';
        const text = document.createElement('p');
        text.textContent = attempt.errorMessage || '下载不了线路给的图片';
        why.append(summary, text);
        return why;
      };
      const failedAgainNote = lead => {
        if (redownloadError?.attemptId !== attempt.attemptId) return null;
        const failedAgain = document.createElement('p');
        failedAgain.className = 'stia-card__redownload-error';
        failedAgain.textContent = `${lead}：${redownloadError.message}`;
        return failedAgain;
      };
      if (held && (keptHere || held.status === 'loading' || !links.length)) {
        root.classList.add('stia-card--salvaged');
        const free = canRedownload ? '网好一点点「再存一次」，不重画、不扣钱；' : '';
        const subtitle = keptHere
          ? `图已经画好、也收到了，只是没传进酒馆，现在留在这台设备上。${free}长按图片也能直接存到相册。再画一张会再扣一次钱。`
          : held.status === 'loading'
            ? '正在读取留在这台设备上的图…'
            : '图画好了，但它留在出图的那台设备上，这台设备上没有（换了设备、清过网站数据，或者放了超过一周）。回到那台设备可以「再存一次」；在这里只能再画一张，会再扣一次钱。';
        if (keptHere) root.append(remoteMedia(remote, actualPrompt, () => {}, { held: true, filename: attempt.attemptId }));
        body.append(statusHeading('alert', '图画好了，没能存进酒馆', subtitle, 'is-warning'));
        body.append(reasonDetails());
        const note = failedAgainNote('还是没存进去');
        if (note) body.append(note);
        if (keptHere && canRedownload) actions.append(againButton('再存一次', '正在存进酒馆…', '没存进去'));
      } else if (remote.length) {
        root.classList.add('stia-card--salvaged');
        const heading = statusHeading('alert', '图画好了，没能存进酒馆', ' ', 'is-warning');
        const subtitle = heading.querySelector('small');
        const free = canRedownload ? '「再下载一次」不重画、不扣钱；' : '';
        /* 图加载不出来是过后才知道的（链接过期了、这台设备连不上那台主机）：说明跟着改，别还写着「上面这张」。 */
        const describe = () => {
          subtitle.textContent = remote.every(link => remoteCache.get(link)?.broken)
            ? `线路给了图片链接，但现在打不开，图显示不出来。可以点下面的键在新标签页里再试一次。${free}再画一张会再扣一次钱。`
            : `上面这张是直接从线路给的链接显示的。长按图片可以存到相册；链接过一阵会失效，想留就现在存。${free}再画一张会再扣一次钱。`;
        };
        root.append(remoteMedia(remote, actualPrompt, describe));
        describe();
        body.append(heading);
        body.append(reasonDetails());
        const note = failedAgainNote('还是没下载下来');
        if (note) body.append(note);
        if (canRedownload) actions.append(againButton('再下载一次', '正在下载…', '下载失败'));
        remote.forEach((link, index) => {
          const open = document.createElement('a');
          open.className = 'stia-button';
          open.href = link;
          open.target = '_blank';
          open.rel = 'noopener noreferrer';
          open.referrerPolicy = 'no-referrer';
          const label = document.createElement('span');
          label.textContent = remote.length > 1 ? `打开第 ${index + 1} 张` : '打开图片链接';
          open.append(icon('expand'), label);
          actions.append(open);
        });
      } else {
        body.append(statusHeading(
          attempt.status === 'cancelled' ? 'close' : 'alert',
          attempt.status === 'failed' ? '生成失败' : STATUS_TEXT[attempt.status],
          attempt.errorMessage || '请稍后重试',
          'is-danger',
        ));
      }
      const broken = brokenLine(attempt);
      if (broken) body.append(broken);
      const salvaged = Boolean(held) || remote.length > 0;
      actions.append(button(salvaged ? '重新画一张' : '重试', salvaged ? '' : 'stia-button--danger-soft', () => {
        void Promise.resolve(onGenerate(tag, 'manual')).catch(() => {});
      }, 'refresh'));
      if (canUseBackup) {
        actions.append(button('换备用线路', '', () => {
          void Promise.resolve(onFallback(tag)).catch(() => {});
        }, 'swap'));
      }
      /* 这条线路不行就在这儿换一个，再点「重试」：重试用的是当前预设。 */
      if (canSwitch) actions.append(presetSwitch(choices));
      if (canBackup) actions.append(backupSwitch(backup));
      if (canAdjust) actions.append(button('调整后重绘', '', () => onAdjustRegenerate(tag, {
        prompt: actualPrompt,
        negativePrompt: actualNegativePrompt,
        provider: attempt.provider || 'openai',
        attempt,
      }), 'pencil'));
      if (onRemove && !running.length) actions.append(removeButton());
      /* 四个按钮挤一行在手机上每个都要折成两行字，改成两个一行。 */
      if (actions.children.length >= 4) actions.classList.add('stia-actions--pairs');
      body.append(actions);
      if (running.length) body.append(backgroundNote(running));
      body.append(promptDetails(actualPrompt));
      root.append(body);
      return;
    }

    root.classList.add('stia-card--idle');
    body.append(statusHeading(
      'image',
      '等待生成',
      `${attempt?.model || '使用当前预设模型'} · ${size || ratioLabel || '默认尺寸'}`,
      'is-accent',
    ));
    if (state.tag?.resultIds?.length) {
      const deleted = document.createElement('p');
      deleted.className = 'stia-muted';
      deleted.textContent = '上一张图片已删除，可以重新生成。';
      body.append(deleted);
    }
    const actions = document.createElement('div');
    actions.className = 'stia-actions stia-actions--fill';
    actions.append(button(attempt ? '重新生成' : '生成图片', 'stia-button--primary', () => {
      /* 失败由报错弹窗和卡片状态说明，这里接住 reject，不留未处理的异常。 */
      void Promise.resolve(onGenerate(tag, 'manual')).catch(() => {});
    }, 'sparkles'));
    if (onRemove && !running.length) actions.append(removeButton());
    if (canAdjust && attempt) actions.append(button('调整后重绘', '', () => onAdjustRegenerate(tag, {
      prompt: actualPrompt,
      negativePrompt: actualNegativePrompt,
      provider: attempt.provider || 'openai',
      attempt,
    }), 'pencil'));
    body.append(promptDetails(actualPrompt), actions);
    if (studio) body.append(studio.tools(tag, available, null, render));
    if (running.length) body.append(backgroundNote(running));
    root.append(body);
  }

  return { root, render };
}
