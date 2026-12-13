import { createGalleryPage } from '../gallery/gallery.js';
import { VERSION } from '../../../shared/constants.js';
import { RELEASE_NOTES } from '../../../shared/release-notes.js';
import { describeBytes } from '../../state/tag-footprint.js';
import { describeStorage } from './storage-status.js';
import { buildDiagnostics } from './diagnostics.js';
import { copyText } from '../../media/copy-text.js';
import { icon, setIconLabel } from '../../icons.js';
import {
  NOVELAI_MODELS,
  NOVELAI_SAMPLERS,
  normalizeNovelAiEndpoint,
} from '../../api/novelai-direct.js';

/* 三个生图参数下拉都带一个「不发送」：选中后无论 <draw> 标签写了什么都不发这个字段，
   交给上游用自己的默认值。对应预设里的 sendSize / sendQuality / sendN。 */
export const SKIP_PARAM_OPTION = Object.freeze(['', '不发送（由上游决定）']);
/* 成功的状态提示挂这么久自己收起。 */
const STATUS_LINGER_MS = 6000;

export const IMAGE_SIZE_OPTIONS = Object.freeze([
  ['auto', 'auto（由模型决定）'],
  ['256x256', '256 × 256（方图）'],
  ['512x512', '512 × 512（方图）'],
  ['640x640', '640 × 640（方图）'],
  ['768x768', '768 × 768（方图）'],
  ['1024x1024', '1024 × 1024（方图）'],
  ['2048x2048', '2048 × 2048（方图，2K）'],
  ['4096x4096', '4096 × 4096（方图，4K）'],
  ['512x768', '512 × 768（竖图 2:3）'],
  ['512x1024', '512 × 1024（竖图 1:2）'],
  ['576x1024', '576 × 1024（竖图 9:16）'],
  ['768x1024', '768 × 1024（竖图 3:4）'],
  ['768x1152', '768 × 1152（竖图 2:3）'],
  ['832x1216', '832 × 1216（竖图）'],
  ['896x1152', '896 × 1152（竖图）'],
  ['1024x1536', '1024 × 1536（竖图 2:3）'],
  ['1024x1792', '1024 × 1792（竖图）'],
  ['1536x2048', '1536 × 2048（竖图 3:4，大图）'],
  ['2400x3200', '2400 × 3200（竖图 3:4，超大图）'],
  ['1440x2560', '1440 × 2560（竖图 9:16，2K）'],
  ['2160x3840', '2160 × 3840（竖图 9:16，4K）'],
  ['3072x4096', '3072 × 4096（竖图 3:4，4K）'],
  ['768x512', '768 × 512（横图 3:2）'],
  ['1024x512', '1024 × 512（横图 2:1）'],
  ['1024x576', '1024 × 576（横图 16:9）'],
  ['1024x768', '1024 × 768（横图 4:3）'],
  ['1152x768', '1152 × 768（横图 3:2）'],
  ['1216x832', '1216 × 832（横图）'],
  ['1152x896', '1152 × 896（横图）'],
  ['1536x1024', '1536 × 1024（横图 3:2）'],
  ['1792x1024', '1792 × 1024（横图）'],
  ['2048x1536', '2048 × 1536（横图 4:3，大图）'],
  ['3200x2400', '3200 × 2400（横图 4:3，超大图）'],
  ['2560x1440', '2560 × 1440（横图 16:9，2K）'],
  ['3840x2160', '3840 × 2160（横图 16:9，4K）'],
  ['4096x3072', '4096 × 3072（横图 4:3，4K）'],
]);

/* xhigh / max 只有 gpt-image-2.5-flare / gpt-image-2.5-sunburst（含 -2026-09-08 快照）支持，
   其他 GPT Image 模型最高 high；standard / hd 只给 dall-e-3。 */
export const IMAGE_QUALITY_OPTIONS = Object.freeze([
  ['auto', 'auto'],
  ['low', 'low'],
  ['medium', 'medium'],
  ['high', 'high'],
  ['xhigh', 'xhigh（仅 2.5 系列）'],
  ['max', 'max（仅 2.5 系列）'],
  ['standard', 'standard'],
  ['hd', 'hd'],
]);

function field(labelText, control) {
  const label = document.createElement('label');
  label.className = 'stia-field';
  const text = document.createElement('span');
  text.textContent = labelText;
  label.append(text, control);
  return label;
}

function input(type = 'text') {
  const element = document.createElement('input');
  element.type = type;
  return element;
}

function select(options = []) {
  const element = document.createElement('select');
  for (const [value, label] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    element.append(option);
  }
  return element;
}

/* 按钮。iconName 是 src/ui/icons.js 里的名字，给了就是「图标 + 文字」。 */
function action(label, handler, primary = false, iconName = '') {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `stia-button${primary ? ' stia-button--primary' : ''}`;
  if (iconName) setIconLabel(element, iconName, label);
  else element.textContent = label;
  element.addEventListener('click', handler);
  return element;
}

/* 区块标题：「图标 + 文字」。 */
function sectionTitle(iconName, text) {
  const title = document.createElement('h3');
  const badge = document.createElement('span');
  badge.setAttribute('aria-hidden', 'true');
  badge.append(icon(iconName));
  title.append(badge, text);
  return title;
}

function safeFilename(value) {
  return String(value || 'artist-presets')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
    .replace(/[. ]+$/g, '')
    .slice(0, 60) || 'artist-presets';
}

function downloadJson(filename, value) {
  const blob = new Blob([`${JSON.stringify(value, null, 2)}\n`], {
    type: 'application/json;charset=utf-8',
  });
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 0);
}

/* 按钮文字去掉前面的符号，拼成报错弹窗的标题，例如「测试模型接口失败」。 */
function actionTitle(control) {
  const label = control?.tagName === 'BUTTON'
    ? String(control.textContent || '').replace(/^[^\p{L}\p{N}]+/u, '').trim()
    : '';
  return label ? `${label}失败` : '设置操作失败';
}

export function createToolPanel({ api, store, studio, onError = () => {} }) {
  const overlay = document.createElement('div');
  overlay.className = 'stia-overlay';
  overlay.hidden = true;
  const panel = document.createElement('section');
  panel.className = 'stia-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', '画笺工具窗口');

  const header = document.createElement('header');
  const heading = document.createElement('h2');
  heading.textContent = '画笺';
  /* 版本号就写在标题旁边：手机上看不到控制台，更新有没有生效看这里。 */
  const versionTag = document.createElement('small');
  versionTag.className = 'stia-version';
  versionTag.textContent = VERSION;
  versionTag.title = `画笺 ${VERSION}`;
  heading.append(' ', versionTag);
  const health = document.createElement('span');
  health.className = 'stia-health';
  health.textContent = '正在连接…';
  const close = action('', () => hide());
  close.className = 'stia-icon-button stia-panel__close';
  close.replaceChildren(icon('close'));
  close.setAttribute('aria-label', '关闭');
  header.append(heading, health, close);

  const tabs = document.createElement('nav');
  tabs.className = 'stia-tabs';
  const settingsTab = action('设置', () => showTab('settings'), true);
  const galleryTab = action('画廊', () => showTab('gallery'));
  tabs.append(settingsTab, galleryTab);
  if (studio) tabs.append(action('任务', () => studio.openTasks()));

  const settingsPage = document.createElement('section');
  settingsPage.className = 'stia-settings-page';
  /* 从画廊跳去聊天里的某一楼：先把这个面板关掉。 */
  const gallery = createGalleryPage(api, { studio, onError, onNavigate: () => hide() });
  gallery.root.hidden = true;

  const enabled = input('checkbox');
  const autoGenerate = input('checkbox');
  const enablePromptOverrideRegenerate = input('checkbox');
  const enableSmartRetry = input('checkbox');
  const enableAutoFallback = input('checkbox');
  const enableErrorPopup = input('checkbox');
  const saveAsJpeg = input('checkbox');
  const themeMode = select([
    ['tavern', '跟随酒馆主题'],
    ['light', '日间模式'],
    ['dark', '夜间模式'],
  ]);
  const cleanupByAge = input('checkbox');
  const cleanupDays = input('number');
  cleanupDays.min = '1';
  cleanupDays.max = '3650';
  cleanupDays.inputMode = 'numeric';
  const cleanupByCount = input('checkbox');
  const cleanupCount = input('number');
  cleanupCount.min = '1';
  cleanupCount.max = '10000';
  cleanupCount.inputMode = 'numeric';
  const executionMode = select([
    ['direct', '免服务端直连（推荐，一键安装）'],
    ['server', 'Server Plugin 增强模式'],
  ]);
  const allowHttp = input('checkbox');
  const generationProvider = input('hidden');
  generationProvider.value = 'openai';
  const presetSelector = select();
  presetSelector.setAttribute('aria-label', '选择 API 预设');
  const backupSelector = select();
  backupSelector.setAttribute('aria-label', '选择备用线路');
  const presetName = input();
  presetName.placeholder = '例如：主站 API、备用 API';
  const baseUrl = input('url');
  baseUrl.placeholder = 'https://api.example.com';
  const apiKey = input('password');
  apiKey.placeholder = '留空则保留当前预设的密钥';
  apiKey.autocomplete = 'new-password';
  const model = select([['', '请先拉取模型']]);
  const modelsPath = input();
  modelsPath.placeholder = '/v1/models';
  const generationPath = input();
  generationPath.placeholder = '/v1/images/generations';
  const defaultSize = select([SKIP_PARAM_OPTION, ...IMAGE_SIZE_OPTIONS]);
  const defaultQuality = select([SKIP_PARAM_OPTION, ...IMAGE_QUALITY_OPTIONS]);
  const defaultCount = select([
    SKIP_PARAM_OPTION,
    ['1', '1 张'],
    ['2', '2 张'],
    ['3', '3 张'],
    ['4', '4 张'],
  ]);
  const timeout = input('number');
  timeout.min = '30';
  timeout.max = '7200';
  const extraBody = document.createElement('textarea');
  extraBody.rows = 4;
  extraBody.placeholder = '{"background":"transparent"}';
  const responseFormat = select([
    ['b64_json', 'b64_json（内嵌返回，推荐）'],
    ['url', 'url（图床地址，需图床允许 CORS）'],
    ['', '不发送（由上游决定）'],
  ]);

  const novelAiBaseUrl = input('url');
  novelAiBaseUrl.placeholder = '例如：https://中转站/api（填 /api/v1 也会自动兼容）';
  const novelAiGenerationPath = input();
  novelAiGenerationPath.placeholder = '/ai/generate-image';
  const novelAiKey = input('password');
  novelAiKey.placeholder = '留空则保留当前中转站 Key / NAI Token';
  novelAiKey.autocomplete = 'new-password';
  const novelAiModel = select(NOVELAI_MODELS.map(item => [item.id, item.label]));
  const novelAiSampler = select(NOVELAI_SAMPLERS);
  const novelAiSchedule = select([
    ['karras', 'Karras'],
    ['native', 'Native'],
    ['exponential', 'Exponential'],
    ['polyexponential', 'Polyexponential'],
  ]);
  const novelAiSize = select(IMAGE_SIZE_OPTIONS.filter(([value]) => value !== 'auto'));
  const novelAiCount = select([
    ['1', '1 张'],
    ['2', '2 张'],
    ['3', '3 张'],
    ['4', '4 张'],
  ]);
  const novelAiSteps = input('number');
  novelAiSteps.min = '1';
  novelAiSteps.max = '50';
  const novelAiScale = input('number');
  novelAiScale.min = '0';
  novelAiScale.max = '20';
  novelAiScale.step = '0.1';
  const novelAiCfgRescale = input('number');
  novelAiCfgRescale.min = '0';
  novelAiCfgRescale.max = '1';
  novelAiCfgRescale.step = '0.01';
  const novelAiSeed = input('number');
  novelAiSeed.min = '-1';
  novelAiSeed.placeholder = '-1 表示随机';
  const novelAiTimeout = input('number');
  novelAiTimeout.min = '30';
  novelAiTimeout.max = '600';
  const novelAiNegative = document.createElement('textarea');
  novelAiNegative.rows = 4;
  novelAiNegative.placeholder = '所有画师预设都会附加的全局负面词；通常留空';
  const novelAiQualityTags = input('checkbox');
  const novelAiV5QualityPreset = select([
    ['none', '关闭（不自动追加）'],
    ['light', 'Light（清爽质量词）'],
    ['standard', 'Standard（标准质量词）'],
  ]);
  const novelAiV5UcPreset = select([
    ['none', '无（只使用自己填写的负面词）'],
    ['light', 'Light（轻量纠错）'],
    ['heavy', 'Heavy（强力排错）'],
    ['human_focus', 'Human Focus（人物优先）'],
  ]);
  const novelAiSmea = input('checkbox');
  const novelAiSmeaDyn = input('checkbox');
  const novelAiVariety = input('checkbox');

  const artistSelector = select();
  artistSelector.setAttribute('aria-label', '选择画师串预设');
  const artistName = input();
  artistName.placeholder = '例如：柔光厚涂、赛璐璐';
  const artistPrompt = document.createElement('textarea');
  artistPrompt.rows = 4;
  artistPrompt.placeholder = '输入正面画师标签或风格串；生成时会自动放在正文提示词前';
  const artistNegativePrompt = document.createElement('textarea');
  artistNegativePrompt.rows = 4;
  artistNegativePrompt.placeholder = '输入这套画师串配套的负面标签；可留空';
  const artistImportInput = input('file');
  artistImportInput.accept = '.json,application/json';
  artistImportInput.hidden = true;
  const status = document.createElement('p');
  status.className = 'stia-status';
  status.setAttribute('role', 'status');
  /* 状态条贴在面板底边（见 atelier.css），在长页面的哪一段操作都看得到结果。成功的提示过几秒自己收起，
     免得一直挡着内容；报错和「处理中」留着，直到下一次操作。 */
  let statusTimer = null;
  const StatusObserver = status.ownerDocument?.defaultView?.MutationObserver;
  if (typeof StatusObserver === 'function') {
    new StatusObserver(() => {
      clearTimeout(statusTimer);
      const text = status.textContent;
      if (!text || status.classList.contains('stia-error') || /…$/.test(text)) return;
      statusTimer = setTimeout(() => {
        if (status.textContent === text) status.textContent = '';
      }, STATUS_LINGER_MS);
      statusTimer.unref?.();
    }).observe(status, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  }
  const urlPreview = document.createElement('code');
  urlPreview.className = 'stia-url-preview';
  const novelAiUrlPreview = document.createElement('code');
  novelAiUrlPreview.className = 'stia-url-preview';
  let presets = [];
  let activePresetId = '';
  let artistPresets = [];
  let activeArtistPresetId = '';
  let novelAiConfig = null;
  let openAiExecutionMode = 'direct';
  let generationSaveHint = null;
  let generationSaveButton = null;

  function setGenerationParametersDirty(dirty) {
    if (!generationSaveHint || !generationSaveButton) return;
    generationSaveHint.textContent = dirty
      ? '参数已修改，点“保存生图参数”后才会用于下次生图。'
      : '当前生图参数已保存。';
    generationSaveButton.classList.toggle('stia-button--primary', dirty);
  }

  function normalizePreview() {
    try {
      const url = new URL(baseUrl.value);
      const baseParts = url.pathname.split('/').filter(Boolean);
      const route = String(generationPath.value || '/v1/images/generations')
        .split('/')
        .filter(Boolean);
      if (baseParts.at(-1)?.toLowerCase() === 'v1' && route[0]?.toLowerCase() === 'v1') {
        route.shift();
      }
      url.pathname = `/${[...baseParts, ...route].join('/')}`;
      urlPreview.textContent = url.toString();
    } catch {
      urlPreview.textContent = '填写 Base URL 后显示最终请求地址';
    }
  }
  baseUrl.addEventListener('input', normalizePreview);
  generationPath.addEventListener('input', normalizePreview);

  function normalizeNovelAiPreview() {
    try {
      novelAiUrlPreview.textContent = normalizeNovelAiEndpoint(
        novelAiBaseUrl.value,
        novelAiGenerationPath.value || '/ai/generate-image',
      );
    } catch {
      novelAiUrlPreview.textContent = '填写 NAI 中转站或兼容站地址后显示最终请求地址';
    }
  }
  novelAiBaseUrl.addEventListener('input', normalizeNovelAiPreview);
  novelAiGenerationPath.addEventListener('input', normalizeNovelAiPreview);

  async function run(control, operation) {
    control.disabled = true;
    status.className = 'stia-status';
    status.textContent = '处理中…';
    try {
      await operation();
    } catch (error) {
      status.className = 'stia-status stia-error';
      status.textContent = error.message;
      onError(error, actionTitle(control));
    } finally {
      control.disabled = false;
      syncQuick();
    }
  }

  function syncCleanupControls() {
    cleanupDays.disabled = !cleanupByAge.checked;
    cleanupCount.disabled = !cleanupByCount.checked;
  }

  cleanupByAge.addEventListener('change', syncCleanupControls);
  cleanupByCount.addEventListener('change', syncCleanupControls);
  themeMode.addEventListener('change', async () => {
    store.set({
      settings: { ...store.state.settings, themeMode: themeMode.value },
    });
    await run(themeMode, async () => {
      const nextSettings = await api.updateSettings({ themeMode: themeMode.value });
      store.set({ settings: nextSettings });
      status.textContent = themeMode.value === 'tavern'
        ? '已跟随酒馆主题'
        : `已切换为${themeMode.value === 'light' ? '日间' : '夜间'}模式`;
    });
  });

  async function persistBooleanSetting(control, key, enabledText, disabledText) {
    const previous = store.state.settings?.[key] === true;
    const desired = control.checked;
    control.disabled = true;
    status.className = 'stia-status';
    status.textContent = '正在保存…';
    store.set({ settings: { ...store.state.settings, [key]: desired } });
    try {
      const nextSettings = await api.updateSettings({ [key]: desired });
      control.checked = nextSettings?.[key] ?? desired;
      store.set({ settings: { ...store.state.settings, ...nextSettings, [key]: control.checked } });
      status.textContent = control.checked ? enabledText : disabledText;
    } catch (error) {
      control.checked = previous;
      store.set({ settings: { ...store.state.settings, [key]: previous } });
      status.className = 'stia-status stia-error';
      status.textContent = `保存失败：${error.message}`;
      onError(error, '设置保存失败');
    } finally {
      control.disabled = false;
      syncQuick();
    }
  }

  enabled.addEventListener('change', () => {
    void persistBooleanSetting(enabled, 'enabled', '扩展已启用', '扩展已关闭');
  });
  autoGenerate.addEventListener('change', () => {
    void persistBooleanSetting(autoGenerate, 'autoGenerate', '自动生图已开启', '自动生图已关闭');
  });
  enablePromptOverrideRegenerate.addEventListener('change', () => {
    void persistBooleanSetting(
      enablePromptOverrideRegenerate,
      'enablePromptOverrideRegenerate',
      '临时修改提示词后重绘已开启',
      '临时修改提示词后重绘已关闭',
    );
  });
  enableSmartRetry.addEventListener('change', () => {
    void persistBooleanSetting(
      enableSmartRetry,
      'enableSmartRetry',
      '生成失败后智能重试已开启',
      '生成失败后智能重试已关闭',
    );
  });
  enableErrorPopup.addEventListener('change', () => {
    void persistBooleanSetting(enableErrorPopup, 'enableErrorPopup', '报错弹窗已开启', '报错弹窗已关闭');
  });
  saveAsJpeg.addEventListener('change', () => {
    void persistBooleanSetting(saveAsJpeg, 'saveAsJpeg', '之后的图会转成 JPEG 再存进酒馆', '之后的图照线路给的原样存');
  });
  enableAutoFallback.addEventListener('change', () => {
    void persistBooleanSetting(
      enableAutoFallback,
      'enableAutoFallback',
      '主线路挂了会自动换备用线路重画',
      '已关闭自动换备用线路',
    );
  });

  function updateModelList(models, selectedValue = '') {
    const values = (models || []).map(item => item.id).filter(Boolean);
    if (selectedValue && !values.includes(selectedValue)) values.unshift(selectedValue);
    model.replaceChildren();
    if (!values.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '请先拉取模型';
      model.append(option);
      return;
    }
    for (const value of values) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value === selectedValue && !(models || []).some(item => item.id === value)
        ? `${value}（已保存）`
        : value;
      model.append(option);
    }
    model.value = selectedValue && values.includes(selectedValue) ? selectedValue : values[0];
  }

  function setSelectValue(control, value, label = value) {
    const normalized = String(value || '').replace(/(\d)\s*[×✕✖＊*X]\s*(\d)/g, '$1x$2');
    if (normalized && ![...control.options].some(option => option.value === normalized)) {
      const option = document.createElement('option');
      option.value = normalized;
      option.textContent = label;
      control.append(option);
    }
    control.value = normalized;
  }

  function updateArtistSelector(activeId = activeArtistPresetId) {
    artistSelector.replaceChildren();
    for (const preset of artistPresets) {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.name;
      artistSelector.append(option);
    }
    artistSelector.value = activeId;
    syncQuick();
  }

  function loadArtistFields(preset) {
    if (!preset) return;
    activeArtistPresetId = preset.id;
    artistSelector.value = preset.id;
    artistName.value = preset.name || '';
    artistPrompt.value = preset.prompt || '';
    artistNegativePrompt.value = preset.negativePrompt || '';
  }

  function loadNovelAiFields(config) {
    if (!config) return;
    novelAiConfig = config;
    novelAiBaseUrl.value = config.baseUrl || '';
    novelAiGenerationPath.value = config.generationPath || '/ai/generate-image';
    novelAiKey.value = '';
    novelAiKey.placeholder = config.hasApiKey
      ? `当前已保存：${config.apiKeyMask}`
      : '当前尚未保存中转站 Key / NAI Token';
    setSelectValue(novelAiModel, config.model || 'nai-diffusion-4-5-full');
    setSelectValue(novelAiSampler, config.sampler || 'k_euler');
    setSelectValue(novelAiSchedule, config.noiseSchedule || 'karras');
    setSelectValue(
      novelAiSize,
      config.defaultSize || '832x1216',
      String(config.defaultSize || '832x1216').replace(/x/gi, ' × '),
    );
    setSelectValue(novelAiCount, String(config.defaultCount || 1), `${config.defaultCount || 1} 张`);
    novelAiSteps.value = String(config.steps ?? 28);
    novelAiScale.value = String(config.scale ?? 5);
    novelAiCfgRescale.value = String(config.cfgRescale ?? 0);
    novelAiSeed.value = String(config.seed ?? -1);
    novelAiTimeout.value = String(Math.round((config.timeoutMs || 180000) / 1000));
    novelAiNegative.value = config.negativePrompt || '';
    novelAiQualityTags.checked = config.qualityTags !== false;
    setSelectValue(
      novelAiV5QualityPreset,
      config.v5QualityPreset || (config.qualityTags === false ? 'none' : 'standard'),
    );
    setSelectValue(novelAiV5UcPreset, config.v5UcPreset || 'none');
    novelAiSmea.checked = Boolean(config.smea);
    novelAiSmeaDyn.checked = Boolean(config.smeaDyn);
    novelAiVariety.checked = config.variety !== false;
    syncNovelAiModelControls();
    normalizeNovelAiPreview();
  }

  function syncNovelAiModelControls() {
    const isV3 = novelAiModel.value === 'nai-diffusion-3';
    const isV5 = novelAiModel.value.includes('nai-diffusion-5');
    novelAiSmea.disabled = !isV3;
    novelAiSmeaDyn.disabled = !isV3 || !novelAiSmea.checked;
    novelAiLegacyQualityField.hidden = isV5;
    novelAiV5QualityField.hidden = !isV5;
    novelAiV5UcField.hidden = !isV5;
  }

  async function saveCurrentArtistPreset(presetId = activeArtistPresetId) {
    if (!presetId) throw new Error('没有可保存的画师串预设');
    const preset = await api.updateArtistPreset(presetId, {
      name: artistName.value.trim() || '未命名画师串',
      prompt: artistPrompt.value.trim(),
      negativePrompt: artistNegativePrompt.value.trim(),
    });
    const index = artistPresets.findIndex(item => item.id === preset.id);
    if (index >= 0) artistPresets[index] = preset;
    else artistPresets.push(preset);
    updateArtistSelector(preset.id);
    loadArtistFields(preset);
    return preset;
  }

  async function saveNovelAiConfig() {
    const config = await api.updateNovelAi({
      baseUrl: novelAiBaseUrl.value.trim(),
      generationPath: novelAiGenerationPath.value.trim() || '/ai/generate-image',
      apiKey: novelAiKey.value,
      model: novelAiModel.value,
      sampler: novelAiSampler.value,
      noiseSchedule: novelAiSchedule.value,
      defaultSize: novelAiSize.value,
      defaultCount: Number(novelAiCount.value),
      steps: Number(novelAiSteps.value),
      scale: Number(novelAiScale.value),
      cfgRescale: Number(novelAiCfgRescale.value),
      seed: Number(novelAiSeed.value),
      timeoutMs: Number(novelAiTimeout.value) * 1000,
      negativePrompt: novelAiNegative.value.trim(),
      qualityTags: novelAiModel.value.includes('nai-diffusion-5')
        ? novelAiV5QualityPreset.value !== 'none'
        : novelAiQualityTags.checked,
      v5QualityPreset: novelAiV5QualityPreset.value,
      v5UcPreset: novelAiV5UcPreset.value,
      smea: novelAiSmea.checked,
      smeaDyn: novelAiSmeaDyn.checked,
      variety: novelAiVariety.checked,
    });
    novelAiKey.value = '';
    novelAiKey.placeholder = config.hasApiKey
      ? `当前已保存：${config.apiKeyMask}`
      : '当前尚未保存中转站 Key / NAI Token';
    novelAiConfig = config;
    return config;
  }

  function loadPresetFields(preset) {
    if (!preset) return;
    activePresetId = preset.id;
    presetSelector.value = preset.id;
    presetName.value = preset.name || '';
    baseUrl.value = preset.baseUrl || '';
    modelsPath.value = preset.modelsPath || '/v1/models';
    generationPath.value = preset.generationPath || '/v1/images/generations';
    if (preset.sendSize === false) {
      defaultSize.value = '';
    } else {
      setSelectValue(
        defaultSize,
        preset.defaultSize || '1024x1024',
        String(preset.defaultSize || '1024x1024').replace(/x/gi, ' × '),
      );
    }
    if (preset.sendQuality === false) {
      defaultQuality.value = '';
    } else {
      setSelectValue(defaultQuality, preset.defaultQuality || 'auto');
    }
    if (preset.sendN === false) {
      defaultCount.value = '';
    } else {
      setSelectValue(defaultCount, String(preset.defaultCount || 1), `${preset.defaultCount || 1} 张`);
    }
    timeout.value = String(Math.round((preset.timeoutMs || 3_600_000) / 1000));
    extraBody.value = JSON.stringify(preset.extraBody || {}, null, 2);
    setSelectValue(responseFormat, preset.responseFormat ?? 'b64_json');
    apiKey.value = '';
    apiKey.placeholder = preset.hasApiKey
      ? `当前预设已保存：${preset.apiKeyMask}`
      : '当前预设尚未保存密钥';
    updateModelList(preset.cachedModels, preset.selectedModel);
    normalizePreview();
    setGenerationParametersDirty(false);
  }

  function updatePresetSelector(activeId = activePresetId) {
    presetSelector.replaceChildren();
    for (const preset of presets) {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.name;
      presetSelector.append(option);
    }
    presetSelector.value = activeId;
    updateBackupSelector();
    syncQuick();
  }

  /* 备用线路：从已有的 API 预设里挑一个，或者不用。预设增删改名时跟着更新。 */
  function updateBackupSelector() {
    const current = store.state.settings?.backupPresetId || '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '不用';
    backupSelector.replaceChildren(none, ...presets.map(preset => {
      const option = document.createElement('option');
      option.value = preset.id;
      option.textContent = preset.name;
      return option;
    }));
    backupSelector.value = presets.some(preset => preset.id === current) ? current : '';
  }

  /* 把下拉里选中的那个存成备用线路；没存成就把下拉拨回去。卡片上的「备用」也走这里。 */
  async function switchBackupPreset() {
    const previous = store.state.settings?.backupPresetId || '';
    const desired = backupSelector.value;
    const name = presets.find(preset => preset.id === desired)?.name || '';
    await run(backupSelector, async () => {
      const nextSettings = await api.updateSettings({ backupPresetId: desired });
      store.set({ settings: { ...store.state.settings, ...nextSettings } });
      status.textContent = desired ? `备用线路已设为“${name}”` : '已不用备用线路';
    });
    if ((store.state.settings?.backupPresetId || '') !== desired) backupSelector.value = previous;
  }

  backupSelector.addEventListener('change', switchBackupPreset);

  function parseExtraBody() {
    try {
      return extraBody.value.trim() ? JSON.parse(extraBody.value) : {};
    } catch {
      throw new Error('额外请求参数不是有效 JSON');
    }
  }

  async function saveCurrentPreset(presetId = activePresetId) {
    if (!presetId) throw new Error('没有可保存的 API 预设');
    const previous = presets.find(item => item.id === presetId) || {};
    const preset = await api.updatePreset(presetId, {
      name: presetName.value.trim() || '未命名预设',
      baseUrl: baseUrl.value.trim(),
      apiKey: apiKey.value,
      modelsPath: modelsPath.value.trim() || '/v1/models',
      generationPath: generationPath.value.trim() || '/v1/images/generations',
      selectedModel: model.value,
      /* 「不发送」时保留上一次的默认值，改回来不用重新选 */
      defaultSize: defaultSize.value || previous.defaultSize || '1024x1024',
      defaultQuality: defaultQuality.value || previous.defaultQuality || 'auto',
      defaultCount: Number(defaultCount.value || previous.defaultCount || 1),
      timeoutMs: Number(timeout.value) * 1000,
      sendSize: defaultSize.value !== '',
      sendQuality: defaultQuality.value !== '',
      sendN: defaultCount.value !== '',
      responseFormat: responseFormat.value,
      extraBody: parseExtraBody(),
    });
    apiKey.value = '';
    apiKey.placeholder = preset.hasApiKey
      ? `当前预设已保存：${preset.apiKeyMask}`
      : '当前预设尚未保存密钥';
    const index = presets.findIndex(item => item.id === preset.id);
    if (index >= 0) presets[index] = preset;
    else presets.push(preset);
    updatePresetSelector(preset.id);
    setGenerationParametersDirty(false);
    return preset;
  }

  async function saveGenerationParameters() {
    if (!activePresetId) throw new Error('没有可保存的 API 预设');
    const previous = presets.find(item => item.id === activePresetId) || {};
    const preset = await api.updatePreset(activePresetId, {
      /* 只保存这三个生图参数，避免触碰尚未完成的 URL / Key / 高级 JSON 编辑。 */
      defaultSize: defaultSize.value || previous.defaultSize || '1024x1024',
      defaultQuality: defaultQuality.value || previous.defaultQuality || 'auto',
      defaultCount: Number(defaultCount.value || previous.defaultCount || 1),
      sendSize: defaultSize.value !== '',
      sendQuality: defaultQuality.value !== '',
      sendN: defaultCount.value !== '',
    });
    const index = presets.findIndex(item => item.id === preset.id);
    if (index >= 0) presets[index] = preset;
    else presets.push(preset);
    store.set({ preset });
    setGenerationParametersDirty(false);
    return preset;
  }

  const fetchModels = action('拉取模型', async () => run(fetchModels, async () => {
    let preset = await saveCurrentPreset();
    const result = await api.listModels(activePresetId);
    updateModelList(result.models, preset.selectedModel);
    if (!model.value && result.models[0]?.id) model.value = result.models[0].id;
    preset = await api.updatePreset(activePresetId, { selectedModel: model.value });
    const index = presets.findIndex(item => item.id === preset.id);
    if (index >= 0) presets[index] = { ...preset, cachedModels: result.models };
    store.set({ preset });
    status.textContent = `已拉取 ${result.models.length} 个模型，请在左侧下拉框选择`;
  }));

  const modelRow = document.createElement('div');
  modelRow.className = 'stia-inline-control';
  modelRow.append(model, fetchModels);

  const createPreset = action('新建', async () => {
    const name = window.prompt('给这个 API 预设起个名字', '新预设');
    if (name == null) return;
    await run(createPreset, async () => {
      if (activePresetId) await saveCurrentPreset();
      const preset = await api.createPreset({ name: name.trim() || '新预设' });
      presets.push(preset);
      activePresetId = preset.id;
      updatePresetSelector(preset.id);
      loadPresetFields(preset);
      store.set({ preset });
      status.textContent = `已新建预设“${preset.name}”`;
    });
  });

  const deletePreset = action('删除', async () => {
    const current = presets.find(item => item.id === activePresetId);
    if (!current || !confirm(`确定删除 API 预设“${current.name}”吗？`)) return;
    await run(deletePreset, async () => {
      const deletedId = activePresetId;
      const result = await api.deletePreset(deletedId);
      presets = presets.filter(item => item.id !== deletedId);
      if (store.state.settings?.backupPresetId === deletedId) {
        store.set({ settings: { ...store.state.settings, backupPresetId: '' } });
      }
      const preset = result.activePreset;
      activePresetId = preset.id;
      updatePresetSelector(preset.id);
      loadPresetFields(preset);
      store.set({ preset });
      status.textContent = '预设已删除';
    });
  });
  deletePreset.classList.add('stia-button--danger');

  const presetRow = document.createElement('div');
  presetRow.className = 'stia-inline-control';
  presetRow.append(presetSelector, createPreset, deletePreset);

  /* 选择框的值已经是要换去的那个：先把正在编辑的保存回原来那个预设，再切、再把字段读进来。
     没切成（保存失败、切换失败）选择框回到原来那个。面板里的选择框、顶上的快捷开关、卡片上的「换预设」都走这里。 */
  async function switchApiPreset() {
    const nextId = presetSelector.value;
    const previousId = activePresetId;
    if (!nextId || nextId === previousId) return;
    await run(presetSelector, async () => {
      await saveCurrentPreset(previousId);
      const selected = await api.selectPreset(nextId);
      activePresetId = selected.id;
      const local = presets.find(item => item.id === selected.id);
      const preset = { ...local, ...selected };
      loadPresetFields(preset);
      store.set({ preset });
      status.textContent = `已切换到“${preset.name}”`;
    });
    if (activePresetId === previousId) presetSelector.value = previousId;
  }
  presetSelector.addEventListener('change', switchApiPreset);

  const createArtistPreset = action('新建', async () => {
    const name = window.prompt('给这套画师串起个名字', '新画师串');
    if (name == null) return;
    await run(createArtistPreset, async () => {
      if (activeArtistPresetId) await saveCurrentArtistPreset();
      const preset = await api.createArtistPreset({ name: name.trim() || '新画师串' });
      artistPresets.push(preset);
      activeArtistPresetId = preset.id;
      updateArtistSelector(preset.id);
      loadArtistFields(preset);
      store.set({ artistPreset: preset });
      status.textContent = `已新建画师串“${preset.name}”`;
    });
  });

  const deleteArtistPreset = action('删除', async () => {
    const current = artistPresets.find(item => item.id === activeArtistPresetId);
    if (!current || !confirm(`确定删除画师串预设“${current.name}”吗？`)) return;
    await run(deleteArtistPreset, async () => {
      const result = await api.deleteArtistPreset(activeArtistPresetId);
      artistPresets = artistPresets.filter(item => item.id !== activeArtistPresetId);
      const preset = result.activeArtistPreset;
      activeArtistPresetId = preset.id;
      updateArtistSelector(preset.id);
      loadArtistFields(preset);
      store.set({ artistPreset: preset });
      status.textContent = '画师串预设已删除';
    });
  });
  deleteArtistPreset.classList.add('stia-button--danger');

  const artistPresetRow = document.createElement('div');
  artistPresetRow.className = 'stia-inline-control';
  artistPresetRow.append(artistSelector, createArtistPreset, deleteArtistPreset);

  const exportCurrentArtistPreset = action('导出当前', async () => {
    await run(exportCurrentArtistPreset, async () => {
      const preset = await saveCurrentArtistPreset();
      const payload = await api.exportArtistPresets({ presetIds: [preset.id] });
      downloadJson(`image-atelier-${safeFilename(preset.name)}.json`, payload);
      store.set({ artistPreset: preset });
      status.textContent = `已导出画师串“${preset.name}”`;
    });
  });

  const exportAllArtistPresets = action('导出全部', async () => {
    await run(exportAllArtistPresets, async () => {
      const preset = await saveCurrentArtistPreset();
      const payload = await api.exportArtistPresets();
      const date = new Date().toISOString().slice(0, 10);
      downloadJson(`image-atelier-artist-presets-${date}.json`, payload);
      store.set({ artistPreset: preset });
      status.textContent = `已导出 ${payload.presets.length} 条非空画师串预设`;
    });
  });

  const importArtistPresets = action('导入 JSON', () => {
    artistImportInput.value = '';
    artistImportInput.click();
  });

  setIconLabel(exportCurrentArtistPreset, 'share', '导出当前');
  setIconLabel(exportAllArtistPresets, 'share', '导出全部');
  setIconLabel(importArtistPresets, 'download', '导入 JSON');

  artistImportInput.addEventListener('change', async () => {
    const file = artistImportInput.files?.[0];
    if (!file) return;
    await run(importArtistPresets, async () => {
      if (file.size > 2 * 1024 * 1024) throw new Error('分享文件不能超过 2 MB');
      await saveCurrentArtistPreset();
      let payload;
      try {
        payload = JSON.parse(await file.text());
      } catch {
        throw new Error('无法读取这个 JSON 文件，请确认文件内容完整');
      }
      const result = await api.importArtistPresets(payload);
      artistPresets = result.artistPresets;
      activeArtistPresetId = result.activeArtistPresetId;
      updateArtistSelector(activeArtistPresetId);
      loadArtistFields(result.activeArtistPreset);
      store.set({ artistPreset: result.activeArtistPreset });
      status.textContent = result.skippedCount
        ? `已导入 ${result.importedCount} 条，跳过 ${result.skippedCount} 条完全重复的画师串`
        : `已导入 ${result.importedCount} 条画师串预设`;
    });
  });

  const artistTransferActions = document.createElement('div');
  artistTransferActions.className = 'stia-actions stia-actions--fill';
  artistTransferActions.append(
    exportCurrentArtistPreset,
    exportAllArtistPresets,
    importArtistPresets,
    artistImportInput,
  );

  async function switchArtistPreset() {
    const nextId = artistSelector.value;
    const previousId = activeArtistPresetId;
    if (!nextId || nextId === previousId) return;
    await run(artistSelector, async () => {
      await saveCurrentArtistPreset(previousId);
      const preset = await api.selectArtistPreset(nextId);
      activeArtistPresetId = preset.id;
      loadArtistFields(preset);
      store.set({ artistPreset: preset });
      status.textContent = `已切换到画师串“${preset.name}”`;
    });
    if (activeArtistPresetId === previousId) artistSelector.value = previousId;
  }
  artistSelector.addEventListener('change', switchArtistPreset);

  const clearNovelAiKey = action('清除', async () => {
    if (!confirm('确定清除已保存的 NAI 中转站 Key / Token 吗？')) return;
    await run(clearNovelAiKey, async () => {
      await api.clearNovelAiSecret();
      if (novelAiConfig) Object.assign(novelAiConfig, { hasApiKey: false, apiKeyMask: '' });
      novelAiKey.value = '';
      novelAiKey.placeholder = '当前尚未保存中转站 Key / NAI Token';
      status.textContent = 'NAI 中转站 Key / Token 已清除';
    });
  });
  clearNovelAiKey.classList.add('stia-button--danger-soft', 'stia-button--compact');

  const save = action('保存预设', saveSettings, true);
  const test = action('测试模型接口', async () => run(test, async () => {
    const preset = await saveCurrentPreset();
    const result = await api.testPreset(preset.id);
    store.set({ preset });
    status.textContent = `模型接口连接成功，共发现 ${result.modelCount} 个模型；生图接口会在实际生成时单独验证`;
  }));
  const clearKey = action('清除当前预设密钥', async () => {
    if (!confirm('确定清除当前 API 预设保存的密钥吗？')) return;
    await run(clearKey, async () => {
      await api.clearSecret(activePresetId);
      const current = presets.find(item => item.id === activePresetId);
      if (current) Object.assign(current, { hasApiKey: false, apiKeyMask: '' });
      apiKey.value = '';
      apiKey.placeholder = '当前预设尚未保存密钥';
      status.textContent = '当前预设的密钥已清除';
    });
  });
  clearKey.textContent = '清除';
  clearKey.setAttribute('aria-label', '清除当前预设密钥');
  clearKey.classList.add('stia-button--danger-soft', 'stia-button--compact');

  const pageHeading = document.createElement('div');
  pageHeading.className = 'stia-page-heading';
  const pageTitle = document.createElement('div');
  pageTitle.className = 'stia-page-title';
  const pageTitleText = document.createElement('strong');
  pageTitleText.textContent = '设置';
  pageTitle.append(pageTitleText);
  const enabledField = field('扩展已启用', enabled);
  enabledField.classList.add('stia-switch-field');
  pageHeading.append(pageTitle, enabledField);

  /* 快捷开关：最常动的三样放在页面最上面，不用在长页面里翻。它们不另存一份状态，改这里等于改下面各区块里的
     原控件（把值写过去、替它发一次 change），所以保存、报错、回滚都是原来那一套；原控件变了这里跟着变（syncQuick）。 */
  const quickSection = document.createElement('section');
  quickSection.className = 'stia-section stia-section--compact stia-quick';
  quickSection.setAttribute('aria-label', '快捷开关');
  const quickAuto = input('checkbox');
  const quickAutoField = field('自动生图', quickAuto);
  quickAutoField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const quickAutoDescription = document.createElement('small');
  quickAutoDescription.textContent = '新回复写完后自动画；已经在聊天里的旧楼不会自己画';
  quickAutoField.querySelector('span')?.append(quickAutoDescription);
  const quickPreset = select();
  const quickPresetField = field('当前预设', quickPreset);
  const quickPresetLabel = quickPresetField.querySelector('span');
  const quickReference = select();
  const quickReferenceField = field('参考图组', quickReference);
  const quickReferenceLabel = quickReferenceField.querySelector('span');
  const quickGrid = document.createElement('div');
  quickGrid.className = 'stia-quick__grid';
  quickGrid.append(quickPresetField, quickReferenceField);
  quickSection.append(quickAutoField, quickGrid);

  function mirrorSelect(source, target) {
    const options = [...source.options].map(option => {
      const copy = document.createElement('option');
      copy.value = option.value;
      copy.textContent = option.textContent;
      return copy;
    });
    target.replaceChildren(...options);
    target.value = source.value;
    target.disabled = source.disabled || !options.length;
  }

  function syncQuick() {
    const isNovelAi = generationProvider.value === 'novelai';
    quickAuto.checked = autoGenerate.checked;
    quickAuto.disabled = autoGenerate.disabled;
    mirrorSelect(isNovelAi ? artistSelector : presetSelector, quickPreset);
    quickPresetLabel.textContent = isNovelAi ? '当前画师串' : '当前预设';
    quickPreset.setAttribute('aria-label', isNovelAi ? '快捷切换画师串预设' : '快捷切换 API 预设');
    /* 参考图只有 GPT 这边有。 */
    quickReferenceField.hidden = isNovelAi;
    mirrorSelect(characterSelect, quickReference);
    const { character } = referenceOverview;
    quickReferenceLabel.textContent = character.key
      ? `「${character.name || '当前角色'}」的参考图组`
      : '参考图组（先打开一个角色卡的聊天）';
    quickReference.setAttribute('aria-label', '快捷切换当前角色的参考图组');
  }

  /* 把值写到原控件上，再替它发一次 change：走的就是原控件自己的保存逻辑。 */
  function forward(source, value) {
    const EventClass = source.ownerDocument?.defaultView?.Event || globalThis.Event;
    if (source.type === 'checkbox') source.checked = value;
    else source.value = value;
    source.dispatchEvent(new EventClass('change', { bubbles: true }));
  }
  quickAuto.addEventListener('change', () => forward(autoGenerate, quickAuto.checked));
  quickPreset.addEventListener('change', () => {
    forward(generationProvider.value === 'novelai' ? artistSelector : presetSelector, quickPreset.value);
  });
  quickReference.addEventListener('change', () => forward(characterSelect, quickReference.value));

  const engineSwitch = document.createElement('div');
  engineSwitch.className = 'stia-engine-switch';
  const openAiEngine = action('GPT / OpenAI', async () => run(openAiEngine, () => changeProvider('openai')));
  const novelAiEngine = action('NovelAI', async () => run(novelAiEngine, () => changeProvider('novelai')));
  engineSwitch.append(openAiEngine, novelAiEngine);

  const apiSection = document.createElement('section');
  apiSection.className = 'stia-section';
  const apiTitle = document.createElement('h3');
  apiTitle.replaceChildren(...sectionTitle('sliders', 'API 配置').childNodes);
  const apiGrid = document.createElement('div');
  apiGrid.className = 'stia-form-stack';
  const presetField = field('API 预设', presetRow);
  const backupField = field('备用线路', backupSelector);
  const backupDescription = document.createElement('small');
  backupDescription.className = 'stia-muted';
  backupDescription.textContent = '主线路（这次出图用的预设）失败时，弹窗和失败的卡片上可以一键换它重画；挑一个稳定的。';
  backupField.append(backupDescription);
  const keyRow = document.createElement('div');
  keyRow.className = 'stia-inline-control';
  keyRow.append(apiKey, clearKey);
  const urlField = field('Base URL', baseUrl);
  urlField.append(urlPreview);
  apiGrid.append(
    presetField,
    backupField,
    field('预设名称', presetName),
    urlField,
    field('API Key', keyRow),
    field('模型', modelRow),
  );
  const apiActions = document.createElement('div');
  apiActions.className = 'stia-actions stia-actions--fill';
  setIconLabel(save, 'check', '保存预设');
  setIconLabel(test, 'bolt', '测试模型接口');
  apiActions.append(save, test);
  apiSection.append(apiTitle, apiGrid, apiActions);

  const generationSection = document.createElement('section');
  generationSection.className = 'stia-section';
  const generationTitle = document.createElement('h3');
  generationTitle.replaceChildren(...sectionTitle('sparkles', '生图参数').childNodes);
  const generationGrid = document.createElement('div');
  generationGrid.className = 'stia-form-grid stia-form-grid--compact';
  const defaultSizeField = field('默认尺寸（标签未指定 ratio 时）', defaultSize);
  const sizeDescription = document.createElement('small');
  sizeDescription.className = 'stia-muted';
  sizeDescription.textContent = '标签上的 ratio 会使用高级设置中对应的比例映射，并优先于这里；选“不发送”则始终不发 size。';
  defaultSizeField.append(sizeDescription);
  const defaultQualityField = field('默认质量', defaultQuality);
  const qualityDescription = document.createElement('small');
  qualityDescription.className = 'stia-muted';
  qualityDescription.textContent = '标签上的 quality 属性优先于这里；选「不发送」则无论标签写了什么都不发该参数。xhigh / max 只有 gpt-image-2.5 / 2.6 系列支持。';
  defaultQualityField.append(qualityDescription);
  generationGrid.append(
    defaultSizeField,
    defaultQualityField,
    field('默认数量', defaultCount),
  );
  generationSaveHint = document.createElement('small');
  generationSaveHint.className = 'stia-muted';
  generationSaveButton = action('保存生图参数', async () => run(generationSaveButton, async () => {
    const preset = await saveGenerationParameters();
    const sizeText = preset.sendSize === false ? '不发送 size' : preset.defaultSize;
    const qualityText = preset.sendQuality === false ? '不发送 quality' : preset.defaultQuality;
    const countText = preset.sendN === false ? '不发送 n' : `${preset.defaultCount} 张`;
    status.textContent = `生图参数已保存：${sizeText} · ${qualityText} · ${countText}`;
  }), true);
  setIconLabel(generationSaveButton, 'check', '保存生图参数');
  const generationActions = document.createElement('div');
  generationActions.className = 'stia-actions stia-actions--fill';
  generationActions.append(generationSaveButton);
  for (const control of [defaultSize, defaultQuality, defaultCount]) {
    control.addEventListener('change', () => setGenerationParametersDirty(true));
  }
  setGenerationParametersDirty(false);
  const autoField = field('自动生图', autoGenerate);
  autoField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const autoDescription = document.createElement('small');
  autoDescription.textContent = '新消息完成后自动生成图片';
  autoField.querySelector('span')?.append(autoDescription);

  /* 参考图组（垫图）：参考图不跟 API 预设走。组是全局的，换渠道不用重传；每个角色卡可以记住自己用哪一组，
     换卡自动换脸；没单独设置的角色用默认组。 */
  const referenceSection = document.createElement('section');
  referenceSection.className = 'stia-section';
  const referenceTitle = document.createElement('h3');
  referenceTitle.replaceChildren(...sectionTitle('portrait', '参考图组（垫图）').childNodes);
  const referenceHint = document.createElement('small');
  referenceHint.className = 'stia-muted';
  referenceHint.textContent = '传几张角色的脸和服装，出图就跟着参考走。参考图组不跟 API 预设走：换渠道不用重传；每个角色卡可以记住自己用哪一组，换卡自动换脸，没单独设置的角色用默认组。走 OpenAI 的 /v1/images/edits 接口，中转站要支持；只有免服务端直连的 GPT 有，NovelAI 和增强模式暂不支持。';

  const characterSelect = select([['__default__', '跟默认组']]);
  characterSelect.setAttribute('aria-label', '当前角色出图用哪组参考图');
  const characterField = field('当前角色出图用', characterSelect);
  const characterLabel = characterField.querySelector('span');

  const editSelect = select([['', '还没有参考图组']]);
  editSelect.setAttribute('aria-label', '编辑哪一组参考图');
  const editField = field('编辑哪一组', editSelect);

  const referenceHeading = document.createElement('h4');
  referenceHeading.className = 'stia-subheading';
  referenceHeading.textContent = '参考图（最多 4 张）';
  const referenceList = document.createElement('div');
  referenceList.className = 'stia-reference-list';
  const referenceInput = input('file');
  referenceInput.accept = 'image/png,image/jpeg,image/webp';
  referenceInput.multiple = true;
  referenceInput.hidden = true;
  const addReference = action('添加参考图', () => referenceInput.click(), false, 'plus');
  /* 「换一张」：单选一张，原位替换这张参考图（顺序不变，满 4 张也能换）。记下换的是哪张、点的是哪个按钮。 */
  const replaceInput = input('file');
  replaceInput.accept = 'image/png,image/jpeg,image/webp';
  replaceInput.hidden = true;
  let replacingReferenceId = '';
  let replacingControl = null;
  const useReferences = input('checkbox');
  const useReferencesField = field('每张图自动带上参考图（这一组）', useReferences);
  useReferencesField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const useReferencesDescription = document.createElement('small');
  useReferencesDescription.textContent = '开着时用这组的角色出的每张图都带上面的参考图；关掉只在卡片上点「参考重画」时才带。';
  useReferencesField.querySelector('span')?.append(useReferencesDescription);
  const referenceFidelity = input('checkbox');
  const referenceFidelityField = field('高保真参考（input_fidelity: high）', referenceFidelity);
  referenceFidelityField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const referenceFidelityDescription = document.createElement('small');
  referenceFidelityDescription.textContent = '更贴近参考图的脸和细节，多花一点；跟着这一组走。只有一部分线路认它，不认的会报参数不支持：开着「生成失败后智能重试」时自动去掉它重画，并记住这条线路这次不再带。';
  referenceFidelityField.querySelector('span')?.append(referenceFidelityDescription);
  const referenceActions = document.createElement('div');
  referenceActions.className = 'stia-actions stia-actions--fill';
  referenceActions.append(addReference, referenceInput, replaceInput);

  function referenceUrl(path) {
    const value = String(path || '');
    return !value || value.startsWith('/') || /^(?:https?:|data:|blob:)/i.test(value) ? value : `/${value}`;
  }

  let referenceOverview = { sets: [], defaultSetId: '', character: { key: '', name: '', setId: null, follows: true }, activeSetId: '' };
  let editingSetId = '';
  const editingSet = () => referenceOverview.sets.find(set => set.id === editingSetId) || null;
  const setName = setId => referenceOverview.sets.find(set => set.id === setId)?.name || '';

  function renderReferences(set) {
    referenceList.replaceChildren();
    const items = Array.isArray(set?.references) ? set.references : [];
    referenceHeading.textContent = set ? `「${set.name}」里的参考图（最多 4 张）` : '参考图（最多 4 张）';
    items.forEach((reference, position) => {
      const item = document.createElement('figure');
      item.className = 'stia-reference-item';
      const image = document.createElement('img');
      image.src = referenceUrl(reference.path);
      image.alt = reference.name || `参考图 ${position + 1}`;
      image.title = reference.name || '';
      image.loading = 'lazy';
      image.decoding = 'async';
      /* 缩略图下面两个写着字的按钮，手机上手指点得到。 */
      const replace = action('换一张', () => {
        replacingReferenceId = reference.id;
        replacingControl = replace;
        replaceInput.click();
      });
      replace.className = 'stia-button stia-reference-item__button';
      replace.setAttribute('aria-label', `换掉第 ${position + 1} 张参考图`);
      const remove = action('删除', async () => run(remove, async () => {
        applyReferenceOverview(await api.removeReference(set.id, reference.id));
        status.textContent = `已删除参考图${reference.name ? `「${reference.name}」` : ''}，「${set.name}」现在共 ${editingSet()?.references.length || 0} 张`;
      }));
      remove.className = 'stia-button stia-button--danger stia-reference-item__button';
      remove.setAttribute('aria-label', `删除第 ${position + 1} 张参考图`);
      const itemActions = document.createElement('div');
      itemActions.className = 'stia-reference-item__actions';
      itemActions.append(replace, remove);
      item.append(image, itemActions);
      referenceList.append(item);
    });
    if (!items.length) {
      const empty = document.createElement('p');
      empty.className = 'stia-reference-empty';
      empty.textContent = set ? '这一组还没有参考图。' : '还没有参考图组：先点上面的「新建」建一组，再传几张角色的脸和服装。';
      referenceList.append(empty);
    }
    addReference.disabled = !set || items.length >= 4;
    setIconLabel(addReference, 'plus', !set
      ? '添加参考图'
      : (items.length >= 4 ? '已满 4 张' : `添加参考图（${items.length} / 4）`));
    useReferences.disabled = !set;
    referenceFidelity.disabled = !set;
    useReferences.checked = Boolean(set) && set.useReferences !== false;
    referenceFidelity.checked = set?.referenceFidelity === 'high';
  }

  function renderReferenceSets() {
    const { sets, defaultSetId, character } = referenceOverview;
    const defaultName = setName(defaultSetId);
    characterSelect.replaceChildren();
    for (const [value, label] of [
      ['__default__', defaultName ? `跟默认组（${defaultName}）` : '跟默认组（现在没有默认组，不带参考图）'],
      ['', '不带参考图'],
      ...sets.map(set => [set.id, set.name]),
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      characterSelect.append(option);
    }
    characterSelect.value = character.follows ? '__default__' : (character.setId || '');
    characterSelect.disabled = !character.key;
    characterLabel.textContent = character.key
      ? `「${character.name || '当前角色'}」出图用`
      : '当前没有打开角色卡（打开聊天后再设置它用哪组）';

    editSelect.replaceChildren();
    if (!sets.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '还没有参考图组';
      editSelect.append(option);
    }
    for (const set of sets) {
      const option = document.createElement('option');
      option.value = set.id;
      option.textContent = `${set.name}${set.id === defaultSetId ? '（默认组）' : ''}${set.references.length ? ` · ${set.references.length} 张` : ''}`;
      editSelect.append(option);
    }
    editSelect.value = editingSetId;
    editSelect.disabled = !sets.length;
    syncQuick();
    renameSet.disabled = !editingSetId;
    deleteSet.disabled = !editingSetId;
    makeDefault.disabled = !editingSetId || editingSetId === defaultSetId;
    if (editingSetId && editingSetId === defaultSetId) setIconLabel(makeDefault, 'check', '默认组');
    else makeDefault.textContent = '设为默认';
    renderReferences(editingSet());
  }

  function applyReferenceOverview(overview, { keepEditing = true, editSetId = '' } = {}) {
    referenceOverview = overview;
    const known = id => overview.sets.some(set => set.id === id);
    if (editSetId && known(editSetId)) {
      editingSetId = editSetId;
    } else if (!keepEditing || !known(editingSetId)) {
      editingSetId = known(overview.activeSetId) ? overview.activeSetId : (overview.sets[0]?.id || '');
    }
    renderReferenceSets();
  }

  async function loadReferenceSets() {
    if (typeof api.getReferenceSets !== 'function') return;
    try {
      applyReferenceOverview(await api.getReferenceSets(), { keepEditing: false });
    } catch (error) {
      console.warn('[画笺] 读取参考图组失败', error);
    }
  }

  characterSelect.addEventListener('change', async () => {
    const value = characterSelect.value;
    await run(characterSelect, async () => {
      const overview = await api.bindReferenceSet(value === '__default__' ? null : value);
      applyReferenceOverview(overview);
      const who = `「${overview.character.name || '当前角色'}」`;
      const defaultName = setName(overview.defaultSetId);
      status.textContent = value === '__default__'
        ? `${who}出图跟默认组${defaultName ? `（${defaultName}）` : '（现在没有默认组，不带参考图）'}`
        : (value === '' ? `${who}出图不带参考图` : `${who}出图用「${setName(value)}」`);
    });
  });
  editSelect.addEventListener('change', () => {
    editingSetId = editSelect.value;
    renderReferenceSets();
  });
  const createSet = action('新建', async () => {
    const name = window.prompt('给这组参考图起个名字', referenceOverview.character.name || '新参考图组');
    if (name == null) return;
    await run(createSet, async () => {
      const overview = await api.createReferenceSet({ name: name.trim() || '新参考图组' });
      applyReferenceOverview(overview, { editSetId: overview.created?.setId });
      const created = overview.created || {};
      const tail = created.becameDefault
        ? '，已设为默认组'
        : (created.boundCharacter ? `，「${overview.character.name || '当前角色'}」出图改用这组` : '');
      status.textContent = `已新建「${setName(created.setId)}」${tail}；在下面添加参考图`;
    });
  });
  const renameSet = action('重命名', async () => {
    const set = editingSet();
    if (!set) return;
    const name = window.prompt('这组参考图改叫什么', set.name);
    if (name == null || !name.trim() || name.trim() === set.name) return;
    await run(renameSet, async () => {
      applyReferenceOverview(await api.renameReferenceSet(set.id, name.trim()));
      status.textContent = `已改名为「${name.trim()}」`;
    });
  });
  const deleteSet = action('删除', async () => {
    const set = editingSet();
    if (!set) return;
    const count = set.references.length;
    if (!confirm(`确定删除参考图组「${set.name}」吗？${count ? `里面的 ${count} 张参考图文件会一起删除；` : ''}用这组的角色会改回跟默认组。`)) return;
    await run(deleteSet, async () => {
      applyReferenceOverview(await api.deleteReferenceSet(set.id), { keepEditing: false });
      status.textContent = `已删除参考图组「${set.name}」`;
    });
  });
  deleteSet.classList.add('stia-button--danger');
  const makeDefault = action('设为默认', async () => {
    const set = editingSet();
    if (!set) return;
    await run(makeDefault, async () => {
      applyReferenceOverview(await api.setDefaultReferenceSet(set.id));
      status.textContent = `默认组改为「${set.name}」：没单独设置的角色出图都用它`;
    });
  });
  const setActions = document.createElement('div');
  /* 四个按钮：手机上两个一行，字不会被挤成竖排。 */
  setActions.className = 'stia-actions stia-actions--fill stia-actions--pairs';
  setActions.append(createSet, renameSet, deleteSet, makeDefault);

  referenceInput.addEventListener('change', async () => {
    const files = [...(referenceInput.files || [])];
    referenceInput.value = '';
    const set = editingSet();
    if (!files.length || !set) return;
    await run(addReference, async () => {
      let overview = referenceOverview;
      let added = 0;
      for (const file of files) {
        if ((overview.sets.find(item => item.id === set.id)?.references.length || 0) >= 4) break;
        const bytes = new Uint8Array(await file.arrayBuffer());
        overview = await api.addReference(set.id, { bytes, filename: file.name });
        added += 1;
      }
      applyReferenceOverview(overview);
      const total = editingSet()?.references.length || 0;
      status.textContent = added
        ? `「${set.name}」已添加 ${added} 张参考图，现在共 ${total} 张`
        : `「${set.name}」已经有 4 张参考图了，先删一张再加`;
    });
  });
  replaceInput.addEventListener('change', async () => {
    const [file] = [...(replaceInput.files || [])];
    replaceInput.value = '';
    const referenceId = replacingReferenceId;
    const control = replacingControl || addReference;
    replacingReferenceId = '';
    replacingControl = null;
    const set = editingSet();
    if (!file || !referenceId || !set) return;
    await run(control, async () => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      applyReferenceOverview(await api.replaceReference(set.id, referenceId, { bytes, filename: file.name }));
      status.textContent = `已换成「${file.name}」，位置和顺序不变`;
    });
  });
  useReferences.addEventListener('change', async () => {
    const set = editingSet();
    if (!set) return;
    await run(useReferences, async () => {
      applyReferenceOverview(await api.updateReferenceSet(set.id, { useReferences: useReferences.checked }));
      status.textContent = useReferences.checked
        ? `用「${set.name}」的角色出的每张图都会带上参考图`
        : `「${set.name}」只在卡片上点「参考重画」时才带参考图`;
    });
  });
  referenceFidelity.addEventListener('change', async () => {
    const set = editingSet();
    if (!set) return;
    await run(referenceFidelity, async () => {
      applyReferenceOverview(await api.updateReferenceSet(set.id, { referenceFidelity: referenceFidelity.checked ? 'high' : '' }));
      status.textContent = referenceFidelity.checked
        ? `「${set.name}」改为高保真参考（input_fidelity: high）`
        : `「${set.name}」改回默认保真度`;
    });
  });

  referenceSection.append(
    referenceTitle,
    referenceHint,
    characterField,
    editField,
    setActions,
    referenceHeading,
    referenceList,
    referenceActions,
    useReferencesField,
    referenceFidelityField,
  );

  generationSection.append(
    generationTitle,
    generationGrid,
    generationSaveHint,
    generationActions,
  );

  const novelAiSection = document.createElement('section');
  novelAiSection.className = 'stia-section stia-section--novelai';
  novelAiSection.hidden = true;
  const novelAiTitle = document.createElement('h3');
  novelAiTitle.replaceChildren(...sectionTitle('sparkles', 'NovelAI 配置').childNodes);
  const novelAiGrid = document.createElement('div');
  novelAiGrid.className = 'stia-form-stack';
  const novelAiKeyRow = document.createElement('div');
  novelAiKeyRow.className = 'stia-inline-control';
  novelAiKeyRow.append(novelAiKey, clearNovelAiKey);
  const novelAiUrlField = field('NAI 中转站 / 兼容站 URL', novelAiBaseUrl);
  novelAiUrlField.append(novelAiUrlPreview);
  novelAiGrid.append(
    novelAiUrlField,
    field('中转站 Key / NAI Token', novelAiKeyRow),
    field('模型', novelAiModel),
  );

  const artistHeading = document.createElement('h4');
  artistHeading.className = 'stia-subheading';
  artistHeading.textContent = '画师串预设（每套独立正面 + 负面）';
  const artistGrid = document.createElement('div');
  artistGrid.className = 'stia-form-stack stia-artist-preset';
  artistGrid.append(
    field('选择预设', artistPresetRow),
    field('预设分享（JSON）', artistTransferActions),
    field('预设名称', artistName),
    field('正面画师串 / 风格串', artistPrompt),
    field('该预设的负面画师串 / 排除串', artistNegativePrompt),
  );
  const artistHint = document.createElement('small');
  artistHint.className = 'stia-muted';
  artistHint.textContent = '切换画师预设时，名称、正面串和负面串会一起保存并切换。正面按“该预设正面串 → 正文 → 质量标签”组合；负面按“该预设负面串 → 全局附加负面词 → V5 负面预设”组合。';
  artistGrid.append(artistHint);

  const novelAiParametersHeading = document.createElement('h4');
  novelAiParametersHeading.className = 'stia-subheading';
  novelAiParametersHeading.textContent = '生图参数';
  const novelAiParameters = document.createElement('div');
  novelAiParameters.className = 'stia-form-grid stia-form-grid--compact';
  novelAiParameters.append(
    field('默认尺寸', novelAiSize),
    field('默认数量', novelAiCount),
    field('采样器', novelAiSampler),
    field('噪声调度', novelAiSchedule),
    field('步数', novelAiSteps),
    field('Prompt Guidance', novelAiScale),
    field('种子（-1 随机）', novelAiSeed),
  );

  const novelAiAdvanced = document.createElement('details');
  novelAiAdvanced.className = 'stia-advanced';
  const novelAiAdvancedSummary = document.createElement('summary');
  novelAiAdvancedSummary.textContent = 'NovelAI 高级设置';
  const novelAiAdvancedGrid = document.createElement('div');
  novelAiAdvancedGrid.className = 'stia-form-grid';
  const novelAiLegacyQualityField = field('自动加入模型质量标签', novelAiQualityTags);
  novelAiLegacyQualityField.classList.add('stia-field--check');
  const novelAiV5QualityField = field('V5 质量词预设', novelAiV5QualityPreset);
  const v5QualityHint = document.createElement('small');
  v5QualityHint.className = 'stia-muted';
  v5QualityHint.textContent = 'Light 追加 amazing quality；Standard 追加 masterpiece。强画风需要保真时可关闭。';
  novelAiV5QualityField.append(v5QualityHint);
  const novelAiV5UcField = field('V5 负面预设', novelAiV5UcPreset);
  const v5UcHint = document.createElement('small');
  v5UcHint.className = 'stia-muted';
  v5UcHint.textContent = '会在画师串负面词与全局负面词之后合并官方 V5 排错词；只对 V5 生效。';
  novelAiV5UcField.append(v5UcHint);
  novelAiAdvancedGrid.append(
    novelAiLegacyQualityField,
    novelAiV5QualityField,
    novelAiV5UcField,
  );
  for (const [labelText, control] of [
    ['SMEA', novelAiSmea],
    ['SMEA DYN', novelAiSmeaDyn],
    ['Variety', novelAiVariety],
  ]) {
    const item = field(labelText, control);
    item.classList.add('stia-field--check');
    novelAiAdvancedGrid.append(item);
  }
  novelAiAdvancedGrid.append(
    field('Guidance Rescale', novelAiCfgRescale),
    field('生图路径', novelAiGenerationPath),
    field('超时（秒）', novelAiTimeout),
    field('全局附加负面提示词（所有预设共用，可留空）', novelAiNegative),
  );
  novelAiAdvanced.append(novelAiAdvancedSummary, novelAiAdvancedGrid);

  const saveNovelAi = action('保存 NovelAI 配置', saveSettings, true, 'check');
  const novelAiActions = document.createElement('div');
  novelAiActions.className = 'stia-actions stia-actions--fill';
  novelAiActions.append(saveNovelAi);
  const novelAiNotice = document.createElement('p');
  novelAiNotice.className = 'stia-warning';
  novelAiNotice.textContent = '支持 NAI 原生站与 Aurora 中转：官方/原生站使用 /ai/generate-image；Aurora 可填写以 /api 或 /api/v1 结尾的地址，插件会自动请求 /api/generate-direct。也可直接填写完整生图端点；兼容 ZIP、JSON/Base64 与流式 NDJSON 图片返回。Key 只保存在当前酒馆账户中。';
  novelAiSection.append(
    novelAiTitle,
    novelAiGrid,
    artistHeading,
    artistGrid,
    novelAiParametersHeading,
    novelAiParameters,
    novelAiAdvanced,
    novelAiActions,
    novelAiNotice,
  );

  const automationSection = document.createElement('section');
  automationSection.className = 'stia-section stia-section--compact';
  const promptOverrideField = field('允许临时修改提示词后重绘', enablePromptOverrideRegenerate);
  promptOverrideField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const promptOverrideDescription = document.createElement('small');
  promptOverrideDescription.textContent = '在卡片上显示“调整后重绘”；只影响下一次生成，不改聊天正文';
  promptOverrideField.querySelector('span')?.append(promptOverrideDescription);
  const smartRetryField = field('生成失败后智能重试', enableSmartRetry);
  smartRetryField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const smartRetryDescription = document.createElement('small');
  smartRetryDescription.textContent = '仅在上游明确拒绝可选参数时自动回退一次；不会重试审核、限流、网络或 5xx 错误';
  smartRetryField.querySelector('span')?.append(smartRetryDescription);
  const errorPopupField = field('报错弹窗', enableErrorPopup);
  errorPopupField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const errorPopupDescription = document.createElement('small');
  errorPopupDescription.textContent = '生图失败、连不上、超时、被审核拦截等报错时弹出提示，点一下就关；重 roll 后上一版的图画好了也在这里提醒';
  errorPopupField.querySelector('span')?.append(errorPopupDescription);
  const autoFallbackField = field('主线路挂了自动换备用线路', enableAutoFallback);
  autoFallbackField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const autoFallbackDescription = document.createElement('small');
  autoFallbackDescription.textContent = '要先设好备用线路。连不上、上游 5xx、限流、密钥或余额出问题，或者线路一上来就把请求拒了（没花钱）时，'
    + '自动换一次，不弹报错；超时、审核拦截、图已经画好只是没下载下来的不换。会多花一次备用线路的钱';
  autoFallbackField.querySelector('span')?.append(autoFallbackDescription);
  /* 存成 JPEG（2.16.0）：只在免服务端模式下有用，存图是浏览器这一端做的。 */
  const saveAsJpegField = field('图存成 JPEG（省流量）', saveAsJpeg);
  saveAsJpegField.classList.add('stia-switch-field', 'stia-switch-field--row');
  const saveAsJpegDescription = document.createElement('small');
  saveAsJpegDescription.textContent = '线路给的 PNG 先在手机上转成高画质 JPEG 再存进酒馆：一张图从几 MB 变成几百 KB，'
    + '「存酒馆」这一步快得多、不容易断，以后看图也省流量。肉眼基本看不出差别；带透明底的图不转；已经存好的图不动';
  saveAsJpegField.querySelector('span')?.append(saveAsJpegDescription);
  automationSection.append(autoField, promptOverrideField, smartRetryField, autoFallbackField, errorPopupField, saveAsJpegField);

  /* 备用线路只在免服务端模式的 GPT 下有：NovelAI 只有一套配置，增强模式只有一个预设。 */
  function syncBackupControls() {
    const unavailable = generationProvider.value === 'novelai' || executionMode.value === 'server';
    backupField.hidden = unavailable;
    autoFallbackField.hidden = unavailable;
    saveAsJpegField.hidden = executionMode.value === 'server';
  }

  const appearanceSection = document.createElement('section');
  appearanceSection.className = 'stia-section';
  const appearanceTitle = document.createElement('h3');
  appearanceTitle.replaceChildren(...sectionTitle('contrast', '界面与画廊').childNodes);
  const themeField = field('界面主题', themeMode);
  const themeHint = document.createElement('small');
  themeHint.className = 'stia-muted';
  themeHint.textContent = '日间和夜间模式使用独立高对比配色；跟随模式会读取酒馆当前主题色。';
  themeField.append(themeHint);

  const cleanupHeading = document.createElement('h4');
  cleanupHeading.className = 'stia-subheading';
  cleanupHeading.textContent = '画廊自动清理';
  const retentionGrid = document.createElement('div');
  retentionGrid.className = 'stia-retention-grid';
  const ageToggle = field('按时间自动清理', cleanupByAge);
  ageToggle.classList.add('stia-switch-field', 'stia-switch-field--row');
  const ageDescription = document.createElement('small');
  ageDescription.textContent = '删除早于指定天数的图片';
  ageToggle.querySelector('span')?.append(ageDescription);
  const countToggle = field('按数量自动清理', cleanupByCount);
  countToggle.classList.add('stia-switch-field', 'stia-switch-field--row');
  const countDescription = document.createElement('small');
  countDescription.textContent = '只保留最新的指定张数';
  countToggle.querySelector('span')?.append(countDescription);
  retentionGrid.append(
    ageToggle,
    field('保留天数', cleanupDays),
    countToggle,
    field('最多保留图片数', cleanupCount),
  );
  const cleanupNotice = document.createElement('p');
  cleanupNotice.className = 'stia-warning';
  cleanupNotice.textContent = '两项可单独或同时启用；同时启用时，任一规则命中的旧图片都会被永久删除。仅清理画笺自己登记的图片，不会触碰酒馆或其他扩展的图片。';
  const saveMaintenance = action('保存规则并立即检查', async () => {
    if ((cleanupByAge.checked || cleanupByCount.checked)
      && !confirm('保存后会立即按规则永久删除旧图片，且无法撤销。确定继续吗？')) return;
    await run(saveMaintenance, async () => {
      const nextSettings = await api.updateSettings({
        themeMode: themeMode.value,
        galleryCleanupByAge: cleanupByAge.checked,
        galleryMaxAgeDays: Number(cleanupDays.value) || 7,
        galleryCleanupByCount: cleanupByCount.checked,
        galleryMaxCount: Number(cleanupCount.value) || 200,
      });
      store.set({ settings: nextSettings });
      const result = await api.cleanupGallery();
      status.textContent = result.enabled
        ? `清理规则已保存；本次删除 ${result.deletedCount} 张，保留 ${result.keptCount} 张${result.failedCount ? `，${result.failedCount} 张删除失败` : ''}`
        : '画廊自动清理已关闭';
    });
  }, true);
  saveMaintenance.classList.add('stia-button--full');
  setIconLabel(saveMaintenance, 'check', '保存规则并立即检查');

  /* 整理旧数据：2.0.0 之前楼层里写着整份标签状态（1.7.0 之前还有整份生成记录），楼层一多聊天文件就几十 MB，
     酒馆每次保存都整份上传、重写、备份。先算账再确认，做完只保存一次聊天。 */
  const slimHeading = document.createElement('h4');
  slimHeading.className = 'stia-subheading';
  slimHeading.textContent = '整理旧数据';
  const slimNotice = document.createElement('p');
  slimNotice.className = 'stia-muted';
  slimNotice.textContent = '2.0.0 起每一楼只留百来字节的引用，提示词在正文里、标签状态在按聊天分的侧文件里，出图不再保存聊天。旧聊天里还带着整份标签数据的楼，点这里一次搬完：先把侧文件和画廊整理好，再把每一楼换成引用，只保存一次聊天。开始前建议先用小锚「立即快照」或导出一份聊天。重复执行没有副作用。';
  const slimChat = action('整理旧数据', async () => {
    await run(slimChat, async () => {
      const plan = await api.organizeChat({ dryRun: true });
      if (!plan.messages) {
        status.textContent = '当前没有打开聊天';
        return;
      }
      if (!plan.containers) {
        status.textContent = `当前聊天 ${plan.messages} 楼都已经是引用格式（生图标签数据 ${describeBytes(plan.before.bytes)}），不用整理`;
        return;
      }
      const summary = `当前聊天 ${plan.messages} 楼，其中 ${plan.legacyFloors} 楼还是旧格式，生图标签数据 ${describeBytes(plan.before.bytes)}`
        + `（${plan.tags} 个标签，${plan.legacyTags} 个带着旧版记录）。`;
      const deletion = plan.deletedImages
        ? `会删除 ${plan.deletedImages} 张超过每张卡 10 张上限的旧图（收藏的不删）；`
        : '';
      if (!confirm(`${summary}
整理会把生成记录搬到独立文件、标签状态写进侧文件、每一楼只留引用；${deletion}然后保存一次聊天。

建议先用小锚「立即快照」或导出一份聊天再继续。确定继续吗？`)) {
        status.textContent = '已取消整理';
        return;
      }
      const result = await api.organizeChat();
      const saved = Math.max(0, result.before.bytes - result.after.bytes);
      const percent = result.before.bytes ? Math.round((saved / result.before.bytes) * 100) : 0;
      status.textContent = result.changed
        ? `整理完成：${describeBytes(result.before.bytes)} → ${describeBytes(result.after.bytes)}（省下 ${percent}%）；${result.legacyFloors} 楼换成引用`
          + `${result.movedAttempts ? `，搬走 ${result.movedAttempts} 条生成记录` : ''}`
          + `${result.restoredResults ? `，补回 ${result.restoredResults} 张图的画廊记录` : ''}`
          + `${result.deletedImages ? `，删除 ${result.deletedImages} 张超出上限的旧图` : ''}`
          + `${result.droppedRefs ? `，去掉 ${result.droppedRefs} 个文件已不在的引用` : ''}；聊天已保存一次`
        : `当前聊天已经是引用格式（${describeBytes(result.after.bytes)}），没有需要改的`;
    });
  });
  slimChat.classList.add('stia-button--full');
  setIconLabel(slimChat, 'archive', '整理旧数据');
  /* 1.9.0 画廊缩略图：新图自动带；以前的图在画廊里翻到时后台慢慢补，也可以在这里一次补全。原图不动。 */
  const thumbnailHeading = document.createElement('h4');
  thumbnailHeading.className = 'stia-subheading';
  thumbnailHeading.textContent = '画廊缩略图';
  const thumbnailNotice = document.createElement('p');
  thumbnailNotice.className = 'stia-muted';
  thumbnailNotice.textContent = '画廊格子里放的是缩略图，点开、下载、参考重画、聊天里的卡片都是原图，原图一个字节不动。新出的图自动带缩略图；以前的图在画廊里翻到时后台慢慢补，也可以在这里一次补全（每张原图要解码一遍，建议在电脑上做，手机上做会热）。';
  let thumbnailAbort = null;
  const backfillThumbnails = action('补全画廊缩略图', async () => {
    if (thumbnailAbort) {
      thumbnailAbort.abort();
      return;
    }
    thumbnailAbort = new AbortController();
    setIconLabel(backfillThumbnails, 'stop', '停止补全');
    status.className = 'stia-status';
    status.textContent = '正在清点没有缩略图的图片…';
    try {
      const summary = await api.backfillThumbnails({
        signal: thumbnailAbort.signal,
        onProgress: progress => {
          status.textContent = `已补 ${progress.done} / ${progress.total} 张${progress.failed ? `，失败 ${progress.failed} 张` : ''}`;
        },
      });
      status.textContent = summary.total
        ? `${summary.aborted ? '已停止：' : '补全完成：'}${summary.done} / ${summary.total} 张`
          + `${summary.failed ? `，失败 ${summary.failed} 张（原图不受影响，下次再试）` : ''}`
        : '所有图片都已经有缩略图';
    } catch (error) {
      status.className = 'stia-status stia-error';
      status.textContent = error.message;
      onError(error, '补全画廊缩略图');
    } finally {
      thumbnailAbort = null;
      setIconLabel(backfillThumbnails, 'grid', '补全画廊缩略图');
    }
  });
  backfillThumbnails.classList.add('stia-button--full');
  setIconLabel(backfillThumbnails, 'grid', '补全画廊缩略图');
  /* 2.4.0 画廊索引、生成记录拆成小文件存：这里写着现在是拆开的还是整份的，拆分没成功也能看到原因。 */
  const storageHeading = document.createElement('h4');
  storageHeading.className = 'stia-subheading';
  storageHeading.textContent = '数据文件';
  const storageNotice = document.createElement('p');
  storageNotice.className = 'stia-muted stia-storage-status';
  storageNotice.textContent = '画廊索引和生成记录拆成小文件存在酒馆里，出一张图只重写其中一小份。';
  /* 只是给人看一眼的状态：读不到就留着上面那句说明，不弹错。 */
  async function loadStorageStatus() {
    if (typeof api.storageStatus !== 'function') return;
    try {
      const lines = describeStorage(await api.storageStatus());
      if (lines.length) storageNotice.textContent = lines.join('\n');
    } catch {
      /* 留着默认的说明。 */
    }
  }
  appearanceSection.append(
    appearanceTitle,
    themeField,
    cleanupHeading,
    retentionGrid,
    cleanupNotice,
    saveMaintenance,
    slimHeading,
    slimNotice,
    slimChat,
    thumbnailHeading,
    thumbnailNotice,
    backfillThumbnails,
    storageHeading,
    storageNotice,
  );

  const warning = document.createElement('p');
  warning.className = 'stia-warning';
  warning.textContent = '直连模式下，每个预设的 Key 独立保存在当前酒馆账户中；中转站必须允许 CORS。HTTP 仅适合受信任的本地服务。';
  const advanced = document.createElement('details');
  advanced.className = 'stia-advanced';
  const advancedSummary = document.createElement('summary');
  advancedSummary.textContent = '高级设置';
  const advancedGrid = document.createElement('div');
  advancedGrid.className = 'stia-form-grid';
  for (const [labelText, control] of [
    ['允许 HTTP（不安全）', allowHttp],
  ]) {
    const item = field(labelText, control);
    item.classList.add('stia-field--check');
    advancedGrid.append(item);
  }
  advancedGrid.append(
    field('运行模式', executionMode),
    field('模型列表路径', modelsPath),
    field('生图路径', generationPath),
    field('超时（秒）', timeout),
    field('图片返回格式', responseFormat),
    field('额外请求参数 JSON', extraBody),
    warning,
  );
  advanced.append(advancedSummary, advancedGrid);

  /* 最近更新：每版一句话，不用去翻仓库。 */
  const releaseNotes = document.createElement('details');
  releaseNotes.className = 'stia-advanced stia-release-notes';
  const releaseSummary = document.createElement('summary');
  releaseSummary.textContent = `最近更新 · 当前版本 ${VERSION}`;
  const releaseList = document.createElement('ul');
  for (const note of RELEASE_NOTES) {
    const item = document.createElement('li');
    const version = document.createElement('strong');
    version.textContent = note.version;
    const summary = document.createElement('span');
    summary.textContent = note.summary;
    const date = document.createElement('time');
    date.dateTime = note.date;
    date.textContent = note.date.slice(5);
    item.append(version, summary, date);
    releaseList.append(item);
  }
  releaseNotes.append(releaseSummary, releaseList);

  /* 诊断信息：手机上看不到控制台，出了问题只能截图描述。点一下，把排查要看的东西写成一段文字复制走。 */
  const diagnosticsSection = document.createElement('section');
  diagnosticsSection.className = 'stia-section stia-diagnostics';
  const diagnosticsHint = document.createElement('p');
  diagnosticsHint.className = 'stia-muted';
  diagnosticsHint.textContent = '出了问题想让人帮忙看时，点下面的按钮，把复制到的文字贴过去。里面有版本、各个开关、当前预设、数据文件状态，'
    + '还有最近 8 次生成的结果和报错原文；没有密钥和提示词。';
  const diagnosticsDetails = document.createElement('details');
  diagnosticsDetails.className = 'stia-diagnostics__preview';
  const diagnosticsSummary = document.createElement('summary');
  diagnosticsSummary.textContent = '看看复制了什么';
  const diagnosticsPreview = document.createElement('textarea');
  diagnosticsPreview.readOnly = true;
  diagnosticsPreview.rows = 12;
  diagnosticsPreview.setAttribute('aria-label', '诊断信息');
  diagnosticsPreview.placeholder = '点上面的按钮之后，复制的内容会显示在这里';
  diagnosticsDetails.append(diagnosticsSummary, diagnosticsPreview);

  /* 原料读不到（增强模式下的老接口、存储还没准备好）也给一份只有基本信息的，并写明哪块没读到。 */
  async function collectDiagnostics() {
    let data = {};
    let problem = '';
    try {
      if (typeof api.diagnostics === 'function') data = await api.diagnostics() || {};
      else problem = '这个版本的接口不提供';
    } catch (error) {
      problem = error?.message || '读取失败';
    }
    const text = buildDiagnostics({
      mode: api.mode(),
      settings: store.state.settings,
      ...data,
      version: VERSION,
      now: new Date(),
      userAgent: globalThis.navigator?.userAgent || '',
      viewport: `${globalThis.window?.innerWidth ?? '?'} × ${globalThis.window?.innerHeight ?? '?'}`,
    });
    return problem ? `${text}\n\n【预设、数据文件、生成记录这些没读到：${problem}】` : text;
  }

  const copyDiagnostics = action('复制诊断信息', async () => {
    await run(copyDiagnostics, async () => {
      const text = await collectDiagnostics();
      diagnosticsPreview.value = text;
      if (await copyText(text)) {
        status.textContent = `已复制诊断信息（${text.split('\n').length} 行），贴出去就行`;
        return;
      }
      /* 剪贴板用不了（局域网 http、没给权限）：把那段文字展开、选中，让人自己复制。 */
      diagnosticsDetails.open = true;
      try {
        diagnosticsPreview.select();
        diagnosticsPreview.setSelectionRange(0, text.length);
      } catch {
        // 选不中也没关系，长按照样能全选。
      }
      status.textContent = '复制不了（浏览器没给剪贴板）。请长按下面的文字，全选后手动复制';
    });
  }, false, 'copy');
  diagnosticsSection.append(sectionTitle('info', '诊断信息'), diagnosticsHint, copyDiagnostics, diagnosticsDetails);

  function setProvider(provider, announce = true) {
    const isNovelAi = provider === 'novelai';
    const wasNovelAi = generationProvider.value === 'novelai';
    if (isNovelAi && !wasNovelAi) openAiExecutionMode = executionMode.value || 'direct';
    if (!isNovelAi && wasNovelAi) executionMode.value = openAiExecutionMode;
    generationProvider.value = isNovelAi ? 'novelai' : 'openai';
    apiSection.hidden = isNovelAi;
    generationSection.hidden = isNovelAi;
    referenceSection.hidden = isNovelAi;
    advanced.hidden = isNovelAi;
    novelAiSection.hidden = !isNovelAi;
    syncQuick();
    openAiEngine.classList.toggle('stia-button--primary', !isNovelAi);
    novelAiEngine.classList.toggle('stia-button--primary', isNovelAi);
    openAiEngine.setAttribute('aria-pressed', String(!isNovelAi));
    novelAiEngine.setAttribute('aria-pressed', String(isNovelAi));
    executionMode.disabled = isNovelAi;
    if (isNovelAi) executionMode.value = 'direct';
    createPreset.disabled = !isNovelAi && executionMode.value === 'server';
    deletePreset.disabled = !isNovelAi && executionMode.value === 'server';
    syncBackupControls();
    health.textContent = isNovelAi
      ? 'NovelAI 兼容接口已就绪'
      : api.mode() === 'server'
        ? 'Server Plugin 已连接'
        : '免服务端模式已就绪';
    store.set({
      settings: {
        ...store.state.settings,
        generationProvider: isNovelAi ? 'novelai' : 'openai',
        ...(isNovelAi ? { executionMode: 'direct' } : {}),
      },
    });
    if (announce) {
      status.className = 'stia-status';
      status.textContent = isNovelAi
        ? '已切换到 NovelAI；保存配置后，正文中的生图标签将使用 NAI'
        : '已切换到 GPT / OpenAI-compatible 生图';
    }
  }

  async function changeProvider(provider) {
    setProvider(provider, false);
    const isNovelAi = provider === 'novelai';
    const nextSettings = await api.updateSettings({
      generationProvider: isNovelAi ? 'novelai' : 'openai',
      executionMode: isNovelAi ? 'direct' : executionMode.value,
    });
    store.set({ settings: nextSettings });
    status.className = 'stia-status';
    status.textContent = isNovelAi
      ? '已切换到 NovelAI；正文中的生图标签将使用当前 NAI 配置'
      : '已切换到 GPT / OpenAI-compatible 生图';
  }

  novelAiSmea.addEventListener('change', () => {
    novelAiSmeaDyn.disabled = novelAiModel.value !== 'nai-diffusion-3' || !novelAiSmea.checked;
    if (!novelAiSmea.checked) novelAiSmeaDyn.checked = false;
  });
  novelAiModel.addEventListener('change', syncNovelAiModelControls);

  settingsPage.append(
    pageHeading,
    quickSection,
    ...(studio ? [studio.settings] : []),
    engineSwitch,
    apiSection,
    generationSection,
    referenceSection,
    novelAiSection,
    automationSection,
    appearanceSection,
    advanced,
    releaseNotes,
    diagnosticsSection,
    status,
  );

  async function saveSettings() {
    const saveControl = generationProvider.value === 'novelai' ? saveNovelAi : save;
    await run(saveControl, async () => {
      const previousMode = api.mode();
      const provider = generationProvider.value === 'novelai' ? 'novelai' : 'openai';
      const requestedMode = provider === 'novelai' ? 'direct' : executionMode.value;
      let preset = store.state.preset;
      let savedNovelAi = store.state.novelAi;
      let savedArtist = store.state.artistPreset;
      if (provider === 'novelai') {
        savedNovelAi = await saveNovelAiConfig();
        savedArtist = await saveCurrentArtistPreset();
      } else {
        preset = await saveCurrentPreset();
      }
      const nextSettings = await api.updateSettings({
        enabled: enabled.checked,
        autoGenerate: autoGenerate.checked,
        enablePromptOverrideRegenerate: enablePromptOverrideRegenerate.checked,
        enableSmartRetry: enableSmartRetry.checked,
        enableErrorPopup: enableErrorPopup.checked,
        saveAsJpeg: saveAsJpeg.checked,
        generationProvider: provider,
        executionMode: requestedMode,
        allowHttp: allowHttp.checked,
        themeMode: themeMode.value,
        galleryCleanupByAge: cleanupByAge.checked,
        galleryMaxAgeDays: Number(cleanupDays.value) || 7,
        galleryCleanupByCount: cleanupByCount.checked,
        galleryMaxCount: Number(cleanupCount.value) || 200,
      });
      if (provider === 'openai' && previousMode !== requestedMode) {
        const presetData = await api.getPresets();
        presets = presetData.items || [];
        preset = presets.find(item => item.id === presetData.activePresetId) || presets[0];
        if (!preset) throw new Error('切换运行模式后没有可用的 API 预设');
        activePresetId = preset.id;
        updatePresetSelector(preset.id);
        loadPresetFields(preset);
      }
      store.set({
        settings: nextSettings,
        preset,
        novelAi: savedNovelAi,
        artistPreset: savedArtist,
      });
      const healthData = await api.health();
      health.textContent = provider === 'novelai'
        ? 'NovelAI 兼容接口已就绪'
        : healthData.mode === 'direct'
          ? '免服务端模式已就绪'
          : 'Server Plugin 已连接';
      health.classList.add('is-ready');
      status.textContent = provider === 'novelai'
        ? `NovelAI 配置与画师串“${savedArtist.name}”已保存`
        : executionMode.value === 'direct'
          ? `API 预设“${preset.name}”已保存`
          : '设置已保存；当前为 Server Plugin 增强模式';
    });
  }

  async function load() {
    try {
      const [healthData, settings, presetData, novelAiData] = await Promise.all([
        api.health(), api.getSettings(), api.getPresets(), api.getNovelAi(),
      ]);
      presets = presetData.items || [];
      const preset = presets.find(item => item.id === presetData.activePresetId) || presets[0];
      if (!preset) throw new Error('没有可用的 API 预设');
      artistPresets = novelAiData.artistPresets || [];
      const artistPreset = artistPresets
        .find(item => item.id === novelAiData.activeArtistPresetId) || artistPresets[0];
      if (!artistPreset) throw new Error('没有可用的画师串预设');
      activePresetId = preset.id;
      activeArtistPresetId = artistPreset.id;
      updatePresetSelector(preset.id);
      updateArtistSelector(artistPreset.id);
      void loadReferenceSets();
      const provider = settings.generationProvider === 'novelai' ? 'novelai' : 'openai';
      health.textContent = provider === 'novelai'
        ? 'NovelAI 兼容接口已就绪'
        : healthData.mode === 'direct'
          ? '免服务端模式已就绪'
          : 'Server Plugin 已连接';
      health.classList.add('is-ready');
      enabled.checked = settings.enabled;
      autoGenerate.checked = settings.autoGenerate;
      enablePromptOverrideRegenerate.checked = settings.enablePromptOverrideRegenerate === true;
      enableSmartRetry.checked = settings.enableSmartRetry === true;
      enableErrorPopup.checked = settings.enableErrorPopup !== false;
      enableAutoFallback.checked = settings.enableAutoFallback === true;
      saveAsJpeg.checked = settings.saveAsJpeg === true;
      themeMode.value = ['tavern', 'light', 'dark'].includes(settings.themeMode)
        ? settings.themeMode
        : 'tavern';
      cleanupByAge.checked = settings.galleryCleanupByAge === true;
      cleanupDays.value = String(settings.galleryMaxAgeDays || 7);
      cleanupByCount.checked = settings.galleryCleanupByCount === true;
      cleanupCount.value = String(settings.galleryMaxCount || 200);
      syncCleanupControls();
      executionMode.value = provider === 'novelai'
        ? 'direct'
        : settings.executionMode || healthData.mode || 'direct';
      openAiExecutionMode = settings.executionMode || healthData.mode || 'direct';
      allowHttp.checked = settings.allowHttp;
      createPreset.disabled = executionMode.value === 'server';
      deletePreset.disabled = executionMode.value === 'server';
      loadPresetFields(preset);
      loadNovelAiFields(novelAiData.config);
      loadArtistFields(artistPreset);
      syncNovelAiModelControls();
      syncQuick();
      store.set({
        health: healthData,
        settings,
        preset,
        novelAi: novelAiData.config,
        artistPreset,
        serviceError: null,
      });
      updateBackupSelector();
      setProvider(provider, false);
    } catch (error) {
      health.textContent = api.mode() === 'server'
        ? 'Server Plugin 未连接'
        : '免服务端模式初始化失败';
      health.classList.remove('is-ready');
      status.className = 'stia-status stia-error';
      status.textContent = error.message;
      store.set({ serviceError: error });
    }
  }

  executionMode.addEventListener('change', () => {
    if (generationProvider.value === 'openai') openAiExecutionMode = executionMode.value;
    const serverMode = executionMode.value === 'server';
    createPreset.disabled = serverMode;
    deletePreset.disabled = serverMode;
    syncBackupControls();
  });

  let galleryTop = 0;
  let pageToken = 0;
  function showTab(name) {
    const token = ++pageToken;
    if (!gallery.root.hidden && !overlay.hidden && panel.scrollTop > 0) galleryTop = panel.scrollTop;
    const isSettings = name === 'settings';
    settingsPage.hidden = !isSettings;
    gallery.root.hidden = isSettings;
    settingsTab.classList.toggle('stia-button--primary', isSettings);
    galleryTab.classList.toggle('stia-button--primary', !isSettings);
    if (isSettings) panel.scrollTop = 0;
    else void gallery.load({ reset: true }).then(() => {
      if (pageToken === token && !overlay.hidden) panel.scrollTop = galleryTop;
    });
  }

  function show(tabName = 'settings') {
    overlay.hidden = false;
    document.body.classList.add('stia-modal-open');
    showTab(tabName);
    /* 打开面板时重读参考图组：换了聊天，「当前角色出图用」要跟着换。 */
    void loadReferenceSets();
    void loadStorageStatus();
    close.focus({ preventScroll: true });
  }

  function hide() {
    if (!gallery.root.hidden) galleryTop = panel.scrollTop;
    pageToken++;
    overlay.hidden = true;
    document.body.classList.remove('stia-modal-open');
  }

  overlay.addEventListener('click', event => {
    if (event.target === overlay) hide();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !overlay.hidden && !document.querySelector('.stia-studio[open]')) hide();
  });
  panel.append(header, tabs, settingsPage, gallery.root);
  overlay.append(panel);
  document.body.append(overlay);
  /* 卡片上的「换预设」用：当前引擎下可选的预设（NovelAI 时是画师串）、现在用的是哪个、是不是正忙着。 */
  function presetChoices() {
    const artist = generationProvider.value === 'novelai';
    const source = artist ? artistSelector : presetSelector;
    return {
      kind: artist ? 'artist' : 'api',
      activeId: source.value,
      busy: source.disabled,
      items: [...source.options].map(option => ({ id: option.value, name: option.textContent })),
    };
  }

  /* 把当前预设切到 id：把值写到面板原来的选择框上，走它自己的切换逻辑，面板里看到的和卡片上切的是同一回事。
     返回 { switched, kind, name }；没切成的原因由面板原来那套报错弹出来。 */
  async function selectActivePreset(id) {
    const artist = generationProvider.value === 'novelai';
    const source = artist ? artistSelector : presetSelector;
    const kind = artist ? 'artist' : 'api';
    const target = [...source.options].find(option => option.value === id);
    if (!target || source.disabled) return { switched: false, kind, name: '' };
    if (source.value !== id) {
      source.value = id;
      await (artist ? switchArtistPreset() : switchApiPreset());
    }
    return { switched: source.value === id, kind, name: target.textContent };
  }

  void load();
  /* 卡片上的「备用」用的两个：可选的备用线路（「不用」加所有 API 预设）和当前是哪个；
     available 为 false 是这会儿用不了备用线路（NovelAI、增强模式）。 */
  function backupChoices() {
    return {
      available: !backupField.hidden,
      activeId: backupSelector.value,
      busy: backupSelector.disabled,
      items: [...backupSelector.options].map(option => ({ id: option.value, name: option.textContent })),
    };
  }

  async function selectBackupPreset(id) {
    const target = [...backupSelector.options].find(option => option.value === id);
    if (!target || backupField.hidden || backupSelector.disabled) return { switched: false, name: '' };
    if (backupSelector.value !== id) {
      backupSelector.value = id;
      await switchBackupPreset();
    }
    return { switched: backupSelector.value === id, name: target.textContent };
  }

  return { show, hide, load, presetChoices, selectActivePreset, backupChoices, selectBackupPreset };
}
