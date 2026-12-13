import { parseDrawTags, shouldProcessMessage } from '../parser/draw-parser.js';
import { reconcileMessage as reconcileLocally } from '../state/tag-identity.js';
import { warnIfHeavy } from '../state/tag-footprint.js';

const DOM_SETTLE_MS = 140;
const SOURCE_SCAN_INTERVAL_MS = 1_500;
/* 生成期间撤掉 DOM 监听：酒馆吐字时每帧重画正文，监听器每帧都得收一堆变动记录逐条判断，而这段时间卡片不需要补。
   生成开始就断开，结束 / 中止 / 收到新楼 / 换聊天再接上并补查最后一楼；酒馆没发结束事件（报错、人点停止）时
   最多撤这么久自动接回。 */
const OBSERVER_PAUSE_MAX_MS = 5 * 60 * 1000;
const OBSERVE_OPTIONS = Object.freeze({ childList: true, characterData: true, subtree: true });

export function hasChangedDrawSource(message, previousSource) {
  return shouldProcessMessage(message)
    && message.mes !== previousSource
    && /<draw\b/i.test(message.mes);
}

export function createMessageEvents({
  compat,
  api,
  store,
  renderer,
  autoQueue,
  onError = () => {},
  onHydrated = () => {},
  observerPauseMaxMs = OBSERVER_PAUSE_MAX_MS,
}) {
  const sourceCache = new Map();
  const scheduled = new Map();
  let observer = null;
  let observedChat = null;
  let observerPaused = false;
  let observerPauseTimer = null;
  let pollTimer = null;
  let hydrated = false;
  let cachedChatId = '';
  /* 自动生图只给「这次打开页面之后才出现」的标签：酒馆刚收到的新回复那一楼的标签，和之后才拿到新 ID 的标签
     （IPE 事后贴进来的生图段、改过提示词的）。打开页面时聊天里已经有的标签一律不自动画，不管它的标记还在不在：
     刷新网页、翻旧楼、酒馆和别的扩展重画楼层，都不该让旧楼自己再花一次钱。 */
  const freshTagIds = new Set();

  function reportFailure(title) {
    return error => {
      console.error(`[画笺] ${title}`, error);
      onError(error, title);
    };
  }

  /* 认标签走 api（侧文件在那边）；没有 api.reconcileMessage 的环境（单元测试）用内存里的一份记录。 */
  const localRecords = new Map();
  async function reconcile(messageId, message, parsed) {
    if (typeof api?.reconcileMessage === 'function') return api.reconcileMessage(messageId);
    const result = reconcileLocally(message, parsed, { records: tagId => localRecords.get(tagId) || null });
    for (const [tagId, record] of Object.entries(result.records)) localRecords.set(tagId, record);
    let changed = false;
    if (result.refChanged && (!result.legacy || result.identityChanged)) {
      message.extra ??= {};
      message.extra.stImageAtelier = result.ref;
      changed = true;
    }
    return { tags: result.tags, messageUuid: result.ref.messageUuid, changed, created: result.created };
  }

  /* received：酒馆刚收到这一楼（MESSAGE_RECEIVED）。 */
  async function processMessage(messageId, { live = false, generationType = '', received = false } = {}) {
    const message = compat.chat()[Number(messageId)];
    if (!shouldProcessMessage(message)) return;
    sourceCache.set(String(messageId), message.mes);
    const parsed = parseDrawTags(message.mes);
    if (!parsed.length) return;

    const { tags: identified, changed, messageUuid, created = [] } = await reconcile(messageId, message, parsed);
    /* 只在「它出现的那一刻自动生图开着」才算：之后才打开开关，不会回头把这段时间收到的楼补画。开场白不算。 */
    const autoOn = Boolean(store.state.settings.enabled && store.state.settings.autoGenerate);
    if (autoOn && generationType !== 'first_message') {
      if (received) for (const tag of identified) freshTagIds.add(tag.tagId);
      else if (live) for (const tagId of created) freshTagIds.add(tagId);
    }
    if (changed) {
      /* 写入前检查：这一楼的标签数据超过 20 KB 就在控制台警告并列出各字段大小。 */
      warnIfHeavy(message, messageId);
      try {
        /* 延后合并保存：正文写完那一瞬间酒馆自己紧跟着就会整份保存（新标签的 ID 已经写进内存里的
           message.extra，会一起带上），这里再当场存一次就是同一秒两份几十 MB 的序列化。 */
        await (typeof compat.saveSoon === 'function' ? compat.saveSoon() : compat.save());
      } catch (error) {
        console.error('[画笺] 无法保存标签元数据', error);
        onError(error, '保存生图标签数据失败');
      }
    }

    const tags = identified.map((tag, index) => ({
      ...parsed[index],
      ...tag,
      messageUuid,
      chatId: compat.currentChatId(),
    }));
    renderer.mount(messageId, tags);
    try {
      /* 加载聊天时（不是新消息）顺手把挂在旧 ID 上的图认领回来。 */
      const resolved = await api.resolveTags(tags.map(tag => tag.tagId), { adoptOrphans: !live, messageIdHint: messageId });
      for (const value of resolved) store.applyResolvedTag(value.tagId, value);
    } catch (error) {
      store.set({ serviceError: error });
    }
    renderer.mount(messageId, tags);

    /* 还在流式输出时只挂卡片、不排队：写完后标签可能变（被停、被重 roll、正则改写），
       早排的队会变成失效标签或白花一张图。等 MESSAGE_RECEIVED 拿到定稿再排。 */
    const eligibleLiveMessage = store.state.settings.enabled
      && live
      && generationType !== 'first_message'
      && store.state.settings.autoGenerate
      && !compat.isStreaming?.(messageId);
    if (eligibleLiveMessage) {
      for (const tag of tags.slice(0, 3)) {
        if (!freshTagIds.has(tag.tagId)) continue;
        const current = store.state.tagStates.get(tag.tagId);
        /* 状态没读到就不画；已经有图、有过任何一次生成（手动的也算）的不画。 */
        if (!current || current.results?.length || current.attempts?.length) continue;
        if (!current.tag?.autoAttempted && !current.tag?.autoSuppressed && !tag.autoSuppressed) {
          autoQueue.enqueue(tag);
        }
      }
    }
  }

  async function hydrate() {
    hydrated = false;
    cachedChatId = compat.currentChatId();
    sourceCache.clear();
    const chat = compat.chat();
    const ids = chat.map((_, index) => index);
    for (const messageId of ids) {
      await processMessage(messageId, { live: false });
    }
    renderer.releaseDetached?.();
    hydrated = true;
    try {
      onHydrated();
    } catch (error) {
      console.warn('[画笺] 加载聊天后的检查失败', error);
    }
  }

  function scheduleMessage(messageId, options = {}) {
    const id = String(messageId ?? '');
    if (!/^\d+$/.test(id)) return;
    const previous = scheduled.get(id);
    clearTimeout(previous?.timer);
    const mergedOptions = {
      ...previous?.options,
      ...options,
      live: Boolean(previous?.options?.live || options.live),
    };
    const timer = setTimeout(() => {
      scheduled.delete(id);
      void processMessage(id, mergedOptions).catch(reportFailure('识别生图标签失败'));
    }, DOM_SETTLE_MS);
    scheduled.set(id, { timer, options: mergedOptions });
  }

  function messageIdFromNode(node) {
    const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
    return element?.closest?.('#chat .mes[mesid]')?.getAttribute('mesid') ?? null;
  }

  function observeChat() {
    const chatElement = document.querySelector('#chat');
    if (!chatElement || chatElement === observedChat) return;
    observer?.disconnect();
    observedChat = chatElement;
    observer = new MutationObserver(records => {
      const ids = new Set();
      for (const record of records) {
        const targetElement = record.target?.nodeType === Node.ELEMENT_NODE
          ? record.target
          : record.target?.parentElement;
        if (targetElement?.closest?.('.stia-card')) continue;
        /* 变动落在某一楼里面时，这条记录里新增的节点都在同一楼，不用再逐个往上找。 */
        const id = messageIdFromNode(record.target);
        if (id != null) {
          ids.add(id);
          continue;
        }
        for (const node of record.addedNodes || []) {
          if (node.nodeType === Node.ELEMENT_NODE && node.matches?.('.stia-card, .stia-card-list')) {
            continue;
          }
          const addedId = messageIdFromNode(node);
          if (addedId != null) ids.add(addedId);
        }
      }
      for (const id of ids) scheduleMessage(id, { live: hydrated });
    });
    if (!observerPaused) observer.observe(chatElement, OBSERVE_OPTIONS);
  }

  function pauseObserver() {
    if (observerPaused) return;
    observerPaused = true;
    observer?.disconnect();
    clearTimeout(observerPauseTimer);
    observerPauseTimer = setTimeout(() => resumeObserver({ catchUp: true }), observerPauseMaxMs);
    observerPauseTimer.unref?.();
  }

  /* catchUp：撤哨期间漏掉的变动补一次：生成写的是最后一楼；往上翻、展开更多时酒馆渲染出来的旧楼里
     <draw> 还露着，也一并补。收到新楼的事件自己会处理那一楼，不用补。 */
  function resumeObserver({ catchUp = false } = {}) {
    clearTimeout(observerPauseTimer);
    observerPauseTimer = null;
    if (!observerPaused) return;
    observerPaused = false;
    if (observer && observedChat && observedChat.isConnected !== false) {
      observer.observe(observedChat, OBSERVE_OPTIONS);
    }
    if (!catchUp) return;
    const ids = new Set();
    const last = compat.chat().length - 1;
    if (last >= 0) ids.add(String(last));
    for (const node of document.querySelectorAll?.('#chat .mes[mesid] draw') || []) {
      const id = messageIdFromNode(node);
      if (id != null) ids.add(id);
    }
    for (const id of ids) scheduleMessage(id, { live: false });
  }

  function scanChangedSources() {
    if (!hydrated || globalThis.document?.hidden) return;
    const chatId = compat.currentChatId();
    if (chatId !== cachedChatId) {
      cachedChatId = chatId;
      void hydrate().catch(reportFailure('加载聊天里的生图卡片失败'));
      return;
    }
    compat.chat().forEach((message, messageId) => {
      if (!shouldProcessMessage(message)) return;
      const id = String(messageId);
      const previousSource = sourceCache.get(id);
      if (previousSource === message.mes) return;
      sourceCache.set(id, message.mes);
      if (hasChangedDrawSource(message, previousSource)) {
        scheduleMessage(id, { live: true });
      }
    });
  }

  function bind() {
    globalThis.document?.addEventListener?.('visibilitychange', () => {
      if (!document.hidden) scanChangedSources();
    });
    compat.on(['GENERATION_STARTED'], (_type, _params, dryRun) => {
      if (dryRun) return;
      pauseObserver();
    });
    compat.on(['GENERATION_ENDED', 'GENERATION_STOPPED'], () => resumeObserver({ catchUp: true }));
    compat.on(['MESSAGE_RECEIVED'], (messageId, generationType) => {
      resumeObserver();
      return processMessage(messageId, { live: true, generationType, received: true })
        .catch(reportFailure('识别生图标签失败'));
    });
    /* 画完一楼的事件紧跟在 MESSAGE_RECEIVED 后面，同一楼刚处理过；走防抖和 DOM 监听合成一次，
       别在流式结束那一瞬间连做三遍。 */
    compat.on(['CHARACTER_MESSAGE_RENDERED', 'MESSAGE_RENDERED'], messageId =>
      scheduleMessage(messageId, { live: false }));
    /* 改写事件会赶在酒馆用 mes 重建这一层 DOM 之前到达。直接 processMessage 等于对着
       旧 DOM 干活：卡片还在、提示词还没回来，mount 判定无事可做直接退出；等重建真的发生，
       事件已经消耗掉了。改走 scheduleMessage，等 DOM_SETTLE_MS 落定后再处理，
       与 MutationObserver 走同一条路，并合并成一次。 */
    compat.on(['MESSAGE_UPDATED', 'MESSAGE_EDITED'], messageId =>
      scheduleMessage(messageId, { live: false }));
    compat.on(['CHAT_CHANGED'], () => {
      queueMicrotask(() => {
        resumeObserver();
        observeChat();
        void hydrate().catch(reportFailure('加载聊天里的生图卡片失败'));
      });
    });
    observeChat();
    if (!pollTimer) {
      pollTimer = setInterval(scanChangedSources, SOURCE_SCAN_INTERVAL_MS);
      pollTimer.unref?.();
    }
  }

  return { processMessage, hydrate, bind };
}
