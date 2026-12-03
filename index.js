import {
  eventSource,
  event_types,
  getRequestHeaders,
  saveChatConditional,
  saveSettingsDebounced,
} from '../../../../script.js';
import * as tavern from '../../../../script.js';
import { extension_settings, getContext } from '../../../extensions.js';
import { accountStorage } from '../../../util/AccountStorage.js';
import { createStCompat } from './src/ui/compat/st-api.js';
import { createApiClient } from './src/ui/api/client.js';
import { createStore } from './src/ui/state/store.js';
import { createAutoQueue } from './src/ui/state/auto-queue.js';
import { createMessageRenderer } from './src/ui/renderer/message-renderer.js';
import { createMessageEvents } from './src/ui/events/message-events.js';
import { createToolPanel } from './src/ui/pages/settings/settings.js';
import { installToolMenuEntry } from './src/ui/menu/tool-menu.js';
import { applyThemeMode } from './src/ui/theme/theme.js';
import { removeDrawTagFromMessage } from './src/ui/state/tag-removal.js';
import { metadataTagIds } from './src/ui/state/tag-identity.js';
import { describeBytes } from './src/ui/state/tag-footprint.js';
import { createPromptOverrideDialog } from './src/ui/pages/prompt-override/prompt-override.js';
import { createErrorDialog, createProblemReporter } from './src/ui/pages/error-dialog/error-dialog.js';
import { createGenerationController } from './src/ui/state/generation-controller.js';
import { createArrivalChip } from './src/ui/pages/arrival-chip/arrival-chip.js';
import { openImageViewer } from './src/ui/media/image-viewer.js';
import { MODULE_NAME, VERSION } from './src/shared/constants.js';
import { createVersionMemory, planUpdateNotice } from './src/shared/release-notes.js';

/* 之前就在用（扩展设置里已经有画笺的数据）。要在 createApiClient 之前看：它一进来就会把这块数据建好。 */
const existingUser = Boolean(extension_settings?.[MODULE_NAME]);

const compat = createStCompat({
  getContext,
  eventSource,
  eventTypes: event_types,
  saveChatConditional,
  /* 酒馆的防抖保存（改楼、滑动走的就是它）：插件的保存并进同一个防抖，同一秒只写一次盘。老酒馆没有就退回自己防抖。 */
  saveChatDebounced: typeof tavern.saveChatDebounced === 'function' ? tavern.saveChatDebounced : undefined,
  /* 画廊「跳到所在楼层」：目标楼还没画在页面上时，让酒馆把更早的楼层加载出来。 */
  showMoreMessages: typeof tavern.showMoreMessages === 'function' ? tavern.showMoreMessages : undefined,
  getRequestHeaders,
});
const api = createApiClient({
  compat,
  extensionSettings: extension_settings,
  saveSettingsDebounced,
  /* 参考图增删这类不能丢的改动当场写盘；老酒馆没有 saveSettings 就退回防抖。 */
  saveSettingsNow: typeof tavern.saveSettings === 'function' ? tavern.saveSettings : undefined,
  keyStorage: accountStorage,
});
const store = createStore();
let errorDialog;
const { reportProblem, reportError } = createProblemReporter({
  store,
  getDialog: () => errorDialog,
  /* 重 roll、滑走后才画好的图，卡片已经不在眼前，从提醒里直接打开原图。 */
  viewResult: (resultId, attempt) => {
    const prompt = attempt?.promptSnapshot || attempt?.resolvedPrompt || '';
    openImageViewer({
      src: api.fileUrl(resultId),
      alt: prompt.slice(0, 120),
      filename: resultId,
      prompt,
      meta: attempt?.model || '',
    });
  },
});
let reportedServiceError = null;
store.subscribe((state, change) => {
  try {
    if (change?.tagId) return;
    document.documentElement.classList.toggle('stia-disabled', !state.settings.enabled);
    applyThemeMode(state.settings.themeMode);
    /* 连不上服务端插件、读不到聊天里的生图数据等，只在出现新的错误时弹一次。 */
    if (state.serviceError && state.serviceError !== reportedServiceError) {
      reportedServiceError = state.serviceError;
      reportError(state.serviceError, '画笺服务出错');
    }
  } catch (error) {
    console.warn('[画笺] 更新页面状态失败', error);
  }
});
applyThemeMode(store.state.settings.themeMode);
const GALLERY_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;
/* 出图后的自动清理检查往后挪几秒：那一瞬间酒馆要存聊天、要画图，别再挤一件事进去。 */
const GALLERY_CLEANUP_AFTER_RESULT_MS = 3000;

async function runGalleryCleanup() {
  try {
    return await api.cleanupGallery();
  } catch (error) {
    console.warn('[画笺] 画廊自动清理检查失败', error);
    return null;
  }
}

/* 出图浮标：图画好时那张图不在屏幕上，右下角冒个小浮标，点一下看图。渲染器在下面才建，用到时再取。 */
let renderer;
const arrivalChip = createArrivalChip({
  enabled: () => store.state.settings.enableArrivalChip !== false,
  imageElement: item => renderer?.imageElement(item.tagId, item.resultId) || null,
  thumbnail: item => api.fileUrl(item.resultId),
  /* 和点卡片上的图一样（同一张卡的别的图可以左右翻）；卡片刚好被酒馆重画、问不到时，就只看这一张。 */
  open: item => {
    const prompt = item.attempt?.promptSnapshot || item.attempt?.resolvedPrompt || '';
    openImageViewer(renderer?.viewerOptions(item.tagId, item.resultId) || {
      src: api.fileUrl(item.resultId),
      alt: prompt.slice(0, 120),
      filename: item.resultId,
      prompt,
      meta: item.attempt?.model || '',
    });
  },
});

const controller = createGenerationController({
  api,
  store,
  compat,
  onProblem: reportProblem,
  onSucceeded: (attempt, info) => {
    setTimeout(() => void runGalleryCleanup(), GALLERY_CLEANUP_AFTER_RESULT_MS);
    try {
      arrivalChip.arrived({ attempt, ...info });
    } catch (error) {
      console.warn('[画笺] 出图浮标没能显示', error);
    }
  },
  onError: reportError,
});
const { generate } = controller;

const autoQueue = createAutoQueue(generate);
let panel;
let promptOverrideDialog;
const actions = {
  generate,
  adjustRegenerate: async (tag, context = {}) => {
    const provider = store.state.settings.generationProvider || 'openai';
    const value = await promptOverrideDialog.open({
      prompt: context.prompt || tag.prompt,
      negativePrompt: provider === 'novelai'
        ? (context.negativePrompt || store.state.novelAi?.negativePrompt || '')
        : '',
      provider,
    });
    if (!value) return null;
    return generate(tag, 'manual', {
      prompt: value.prompt,
      ...(provider === 'novelai' ? { negativePromptOverride: value.negativePrompt } : {}),
    });
  },
  /* 等不及时「再画一张」（可换预设），正在画的那张留在后台接着画。 */
  reroll: (tag, attemptId, preset) => controller.reroll(tag, attemptId, preset),
  /* 「参考重画」：拿卡片上这张图（或相册选的）当参考再画，人脸、服装跟着它。 */
  referenceRegenerate: (tag, { references, preset } = {}) => generate(tag, 'manual', {
    references,
    ...(preset ? { preset } : {}),
  }),
  /* 失败的卡片上「换备用线路」：用设置里的备用线路重画。 */
  fallback: tag => controller.generateWithBackup(tag),
  cancel: attemptId => controller.cancel(attemptId),
  /* 图没存进酒馆的卡片上「再下载一次」：不重画，用记下的链接再下载；成没成都把这张卡片的记录重新读一遍。 */
  redownload: async (tag, attemptId) => {
    try {
      await api.redownload(attemptId);
      globalThis.toastr?.success?.('图下载下来了，已经存进酒馆和画廊', '画笺', { timeOut: 4000 });
    } finally {
      await controller.refreshTag(tag.tagId).catch(() => {});
    }
    return true;
  },
  /* 卡片上的「换预设」：可选的预设和切换都问设置面板要，走它原来的切换逻辑，面板和卡片不会各说各的。 */
  presetChoices: () => panel?.presetChoices?.() || null,
  switchPreset: async presetId => {
    const outcome = await panel.selectActivePreset(presetId);
    if (outcome.switched && typeof globalThis.toastr?.success === 'function') {
      globalThis.toastr.success(
        `${outcome.kind === 'artist' ? '画师串' : '生图预设'}换成「${outcome.name}」了，之后出的图用它`,
        '画笺',
        { timeOut: 4000 },
      );
    }
    return outcome.switched;
  },
  /* 卡片上的「备用」：换的是设置里的备用线路，同样问面板要、让面板去存。 */
  backupChoices: () => panel?.backupChoices?.() || null,
  switchBackup: async presetId => {
    const outcome = await panel.selectBackupPreset(presetId);
    if (outcome.switched && typeof globalThis.toastr?.success === 'function') {
      globalThis.toastr.success(
        presetId ? `备用线路换成「${outcome.name}」了，主线路失败时可以换它重画` : '已不用备用线路',
        '画笺',
        { timeOut: 4000 },
      );
    }
    return outcome.switched;
  },
  openGallery: () => panel.show('gallery'),
  remove: async tag => removeTag(tag),
};
renderer = createMessageRenderer({ compat, api, store, actions });

/* 2.0.0：打开聊天后如果还有旧格式的楼（整份标签数据写在聊天里），提醒一次去整理。手机上看不到控制台，
   用酒馆的 toastr；每个聊天每次会话只说一遍。只算账，不动任何数据。 */
const legacyNoticed = new Set();
async function noticeLegacyChat() {
  try {
    const chatId = compat.currentChatId();
    if (!chatId || legacyNoticed.has(chatId) || typeof api.organizeChat !== 'function') return;
    const plan = await api.organizeChat({ dryRun: true });
    if (!plan?.containers) return;
    legacyNoticed.add(chatId);
    const text = `这个聊天还有 ${plan.legacyFloors} 楼旧格式的生图数据（${describeBytes(plan.before.bytes)}）。`
      + '到「画笺 → 设置 → 整理旧数据」一次搬完，聊天文件会小很多；整理前建议先用小锚快照或导出一份。';
    if (typeof globalThis.toastr?.info === 'function') globalThis.toastr.info(text, '画笺', { timeOut: 12000 });
    else console.info(`[画笺] ${text}`);
  } catch (error) {
    console.warn('[画笺] 检查旧格式生图数据失败', error);
  }
}

/* 2.0.3：加载聊天时把挂在旧标签上的图认领回卡片（2.0.0～2.0.2 会把图从卡片上弄掉），认领到了就说一声。 */
function noticeAdopted() {
  const count = api.takeAdoptedCount?.() || 0;
  if (!count) return;
  const text = `已把 ${count} 张之前从卡片上掉下来的图接回原来的楼层。图一直在画廊里，没有重画。`;
  if (typeof globalThis.toastr?.success === 'function') globalThis.toastr.success(text, '画笺', { timeOut: 12000 });
  else console.info(`[画笺] ${text}`);
}

const events = createMessageEvents({
  compat,
  api,
  store,
  renderer,
  autoQueue,
  onError: reportError,
  onHydrated: () => {
    noticeAdopted();
    void noticeLegacyChat();
  },
});

/* 一键删除：卡片 + 消息里的 <draw> 注入词 + 标签元数据一起清掉，落盘后不留痕迹。 */
async function removeTag(tag) {
  if (controller.isActive(tag.tagId)) return false;
  const chat = compat.chat();
  const messageId = chat.findIndex(message => {
    const metadata = message?.extra?.stImageAtelier;
    if (!metadata) return false;
    if (metadataTagIds(metadata).includes(tag.tagId)) return true;
    return Boolean(tag.messageUuid) && metadata.messageUuid === tag.messageUuid;
  });
  if (messageId < 0) {
    renderer.removeCard(tag.tagId);
    store.removeTag(tag.tagId);
    arrivalChip.forget(tag.tagId);
    return false;
  }
  const { changed } = removeDrawTagFromMessage(chat[messageId], tag.tagId, { prompt: tag.prompt });
  renderer.removeCard(tag.tagId);
  store.removeTag(tag.tagId);
  arrivalChip.forget(tag.tagId);
  if (!changed) return false;
  /* 它的生成记录在独立存储里，一起清掉（硬删除）。 */
  void Promise.resolve(api.forgetTag?.(tag.tagId)).catch(error => {
    console.warn('[画笺] 清理生图标签的生成记录失败', error);
  });
  try {
    await compat.save();
  } catch (error) {
    console.error('[画笺] 删除生图标签后无法保存聊天', error);
    reportError(error, '删除后保存聊天失败');
  }
  await events.processMessage(messageId, { live: false });
  return true;
}

function installToolButton() {
  installToolMenuEntry({
    root: document,
    onOpen: () => panel.show(),
  });
}

/* 每台设备更新后第一次打开提示一次这次改了什么：手机上看不到控制台，这样能确认更新生效了。全新安装不提示。 */
function announceUpdate() {
  let storage = null;
  try {
    storage = globalThis.localStorage;
  } catch {
    storage = null;
  }
  const memory = createVersionMemory(storage);
  const notice = planUpdateNotice({ current: VERSION, seen: memory.read(), existingUser });
  memory.write(VERSION);
  if (!notice) return;
  if (typeof globalThis.toastr?.info === 'function') globalThis.toastr.info(notice.text, notice.title, { timeOut: 12000 });
  else console.info(`[画笺] ${notice.title}：${notice.text}`);
}

function initialize() {
  errorDialog = createErrorDialog();
  panel = createToolPanel({ api, store, onError: reportError, getArrivals: () => arrivalChip.history() });
  promptOverrideDialog = createPromptOverrideDialog();
  installToolButton();
  events.bind();
  /* 换了聊天：上一个聊天里「刚画好」的浮标收起。 */
  compat.on(['CHAT_CHANGED'], () => arrivalChip.clear());
  void events.hydrate().catch(error => {
    console.error('[画笺] 加载聊天里的生图卡片失败', error);
    reportError(error, '加载聊天里的生图卡片失败');
  });
  void runGalleryCleanup();
  setInterval(() => void runGalleryCleanup(), GALLERY_CLEANUP_INTERVAL_MS);
  /* 页面转入后台（手机切 App、切标签页）或要关掉时，把还在等合并写的记录立刻写掉：切走后定时器会被冻住，
     页面再被系统回收，没写完的就丢了，回来图明明画好了却显示「生成被中断」。 */
  const flushPending = () => void Promise.resolve(api.flushPending?.()).catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPending();
  });
  window.addEventListener('pagehide', flushPending);
  /* 晚一点再说，别和酒馆启动时的一堆提示挤在一起。 */
  setTimeout(announceUpdate, 1500);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initialize, { once: true });
} else {
  initialize();
}
