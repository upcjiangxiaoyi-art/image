import { MAX_PROMPT_LENGTH } from '../../api/openai-direct.js';

/* 提示词上限：GPT Image 跟 OpenAI 官方一致是 32000 个字符；NovelAI 真正的限制按 token 算、
   小得多，这里的 20000 只是兜底，和 novelai-direct 一致。负面提示词只有 NovelAI 用。 */
const NOVELAI_PROMPT_LENGTH = 20_000;

export function promptLimitFor(provider = 'openai') {
  return provider === 'novelai' ? NOVELAI_PROMPT_LENGTH : MAX_PROMPT_LENGTH;
}

export function validatePromptOverride(prompt, negativePrompt = '', { provider = 'openai' } = {}) {
  const normalizedPrompt = String(prompt || '').trim();
  const normalizedNegative = String(negativePrompt || '').trim();
  const limit = promptLimitFor(provider);
  if (!normalizedPrompt) throw new Error('本次提示词不能为空');
  if (normalizedPrompt.length > limit) throw new Error(`本次提示词不能超过 ${limit} 个字符`);
  if (normalizedNegative.length > NOVELAI_PROMPT_LENGTH) {
    throw new Error(`本次负面提示词不能超过 ${NOVELAI_PROMPT_LENGTH} 个字符`);
  }
  return { prompt: normalizedPrompt, negativePrompt: normalizedNegative };
}

function action(label, className = '') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `stia-button ${className}`.trim();
  button.textContent = label;
  return button;
}

function field(labelText, control) {
  const label = document.createElement('label');
  label.className = 'stia-field';
  const text = document.createElement('span');
  text.textContent = labelText;
  label.append(text, control);
  return label;
}

/* 触屏设备（手机、平板）：打开时不点进输入框，见下面 open()。 */
function isTouchDevice() {
  try {
    return globalThis.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches === true;
  } catch {
    return false;
  }
}

/* 键盘比这个矮的不算键盘（地址栏收放、横竖屏的小变化）。 */
const KEYBOARD_MIN_HEIGHT = 120;

/* 「调整后重绘」的弹窗。和报错弹窗一样用原生 <dialog> + showModal() 放进浏览器顶层（2.17.1）：
   以前是一层普通的固定定位浮层，手机上贴着屏幕底、一打开就点进输入框。iPhone 上键盘一出来，它整个被盖在
   键盘后面（主题给 body 加了 transform 之类的属性时还会被挪到屏幕外），眼前只有键盘、看不到弹窗。
   - 顶层的东西永远相对屏幕摆，主题挪不动、别的装饰也盖不住。
   - 触屏上打开时不点进输入框：先看到整段提示词，点哪儿改哪儿，键盘到那时才出来。
   - 键盘出来以后，弹窗缩到键盘上面看得见的那一块（visualViewport），输入框和两个按钮都还在眼前。
   浏览器不支持 showModal 时退回普通的固定定位。 */
export function createPromptOverrideDialog() {
  const root = document.createElement('dialog');
  root.className = 'stia-prompt-override';
  root.hidden = true;
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', '临时调整提示词后重绘');
  root.tabIndex = -1;
  const panel = document.createElement('section');
  panel.className = 'stia-prompt-override__panel';
  const heading = document.createElement('h3');
  heading.textContent = '调整后重绘';
  const hint = document.createElement('p');
  hint.className = 'stia-muted';
  hint.textContent = '本次修改只用于下一次生成，不会改写聊天正文或原生图标签。';
  const prompt = document.createElement('textarea');
  prompt.rows = 9;
  prompt.maxLength = MAX_PROMPT_LENGTH;
  const promptField = field('本次提示词', prompt);
  promptField.classList.add('stia-prompt-override__main');
  const negative = document.createElement('textarea');
  negative.rows = 5;
  negative.maxLength = NOVELAI_PROMPT_LENGTH;
  const negativeField = field('本次负面提示词', negative);
  const error = document.createElement('p');
  error.className = 'stia-status stia-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const buttons = document.createElement('div');
  buttons.className = 'stia-actions stia-actions--fill';
  const cancel = action('取消');
  const submit = action('用此提示词生成', 'stia-button--primary');
  buttons.append(cancel, submit);
  panel.append(heading, hint, promptField, negativeField, error, buttons);
  root.append(panel);
  document.body.append(root);

  const drafts = new Map();
  let activeKey = '';
  const restore = action('恢复上次草稿');
  restore.hidden = true;
  restore.onclick = () => {
    const saved = drafts.get(activeKey);
    if (!saved) return;
    prompt.value = saved.prompt;
    negative.value = saved.negative;
    restore.hidden = true;
  };
  buttons.append(restore);
  let resolvePending = null;
  let currentProvider = 'openai';
  let initial = { prompt: '', negative: '' };
  let stopTracking = null;

  /* 跟着「看得见的那一块屏幕」走：键盘出来它变矮，系统把页面往上推时它的顶也跟着动。
     双指放大了页面时那一块变小不是因为键盘，不跟。 */
  function trackViewport() {
    const viewport = globalThis.visualViewport;
    if (!viewport || typeof viewport.addEventListener !== 'function') return null;
    let tallest = 0;
    const clear = () => {
      root.style.removeProperty('--stia-vv-height');
      root.style.removeProperty('--stia-vv-top');
      delete root.dataset.keyboard;
    };
    const apply = () => {
      const height = Number(viewport.height);
      if (!(height > 0) || Math.abs((Number(viewport.scale) || 1) - 1) > 0.01) {
        clear();
        return;
      }
      tallest = Math.max(tallest, height);
      root.style.setProperty('--stia-vv-height', `${Math.floor(height)}px`);
      root.style.setProperty('--stia-vv-top', `${Math.max(0, Math.round(Number(viewport.offsetTop) || 0))}px`);
      if (tallest - height >= KEYBOARD_MIN_HEIGHT) root.dataset.keyboard = 'open';
      else delete root.dataset.keyboard;
    };
    apply();
    viewport.addEventListener('resize', apply);
    viewport.addEventListener('scroll', apply);
    return () => {
      viewport.removeEventListener('resize', apply);
      viewport.removeEventListener('scroll', apply);
      clear();
    };
  }

  function show() {
    if (!root.isConnected) document.body.append(root);
    root.hidden = false;
    try {
      if (typeof root.showModal === 'function') {
        if (!root.hasAttribute('open')) root.showModal();
      } else {
        root.setAttribute('open', '');
      }
    } catch {
      root.setAttribute('open', '');
    }
  }

  function hide() {
    root.hidden = true;
    stopTracking?.();
    stopTracking = null;
    if (root.hasAttribute('open')) {
      if (typeof root.close === 'function') root.close();
      else root.removeAttribute('open');
    }
    /* 酒馆会把 toast 提示容器挪进最后打开的 <dialog>；关掉时还回 body，免得酒馆的提示跟着看不见。 */
    const toasts = root.querySelector('#toast-container');
    if (toasts) document.body.append(toasts);
    document.body.classList.remove('stia-modal-open');
  }

  function finish(value) {
    if (!resolvePending) return;
    if (activeKey && !value && edited()) {
      drafts.delete(activeKey);
      drafts.set(activeKey, { prompt: prompt.value, negative: negative.value });
      if (drafts.size > 12) drafts.delete(drafts.keys().next().value);
    } else if (value) drafts.delete(activeKey);
    const resolve = resolvePending;
    resolvePending = null;
    hide();
    resolve(value);
  }

  const edited = () => prompt.value !== initial.prompt || negative.value !== initial.negative;

  cancel.addEventListener('click', () => finish(null));
  /* 点到弹窗外面（背景那一层的点击也算在 <dialog> 自己头上）：没改过字就关；改过的不关，
     免得手机上手滑一下，改了半天的提示词没了。 */
  root.addEventListener('click', event => {
    if (event.target === root && !edited()) finish(null);
  });
  /* Esc、安卓返回手势：浏览器要关，我们自己收尾。 */
  root.addEventListener('cancel', event => {
    event.preventDefault();
    finish(null);
  });
  /* close 事件是异步派发的：只在弹窗真的已经关着时才当作取消，免得迟到的事件把刚重新打开的关掉。 */
  root.addEventListener('close', () => {
    if (!root.hasAttribute('open')) finish(null);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !root.hidden) finish(null);
  });
  submit.addEventListener('click', () => {
    try {
      const value = validatePromptOverride(prompt.value, negative.value, { provider: currentProvider });
      error.hidden = true;
      finish(value);
    } catch (validationError) {
      error.textContent = validationError.message;
      error.hidden = false;
    }
  });

  function open({ draftKey, prompt: initialPrompt, negativePrompt = '', provider = 'openai' }) {
    if (resolvePending) finish(null);
    activeKey = draftKey;
    restore.hidden = !drafts.has(activeKey);
    currentProvider = provider === 'novelai' ? 'novelai' : 'openai';
    prompt.maxLength = promptLimitFor(currentProvider);
    prompt.value = String(initialPrompt || '');
    negative.value = String(negativePrompt || '');
    /* 浏览器会把换行统一一下，拿它实际收下的字当「没改过」的样子。 */
    initial = { prompt: prompt.value, negative: negative.value };
    negativeField.hidden = provider !== 'novelai';
    error.hidden = true;
    const touch = isTouchDevice();
    /* showModal() 会把焦点给里面第一个能点进去的东西，也就是输入框；手机上那就等于一打开就弹键盘。
       打开的那一下先让两个输入框点不进去，开完马上恢复，焦点放在弹窗自己身上。 */
    if (touch) {
      prompt.disabled = true;
      negative.disabled = true;
    }
    try {
      show();
    } finally {
      if (touch) {
        prompt.disabled = false;
        negative.disabled = false;
      }
    }
    document.body.classList.add('stia-modal-open');
    stopTracking?.();
    stopTracking = trackViewport();
    if (touch) root.focus({ preventScroll: true });
    else prompt.focus();
    return new Promise(resolve => { resolvePending = resolve; });
  }

  return { open, close: () => finish(null), root };
}
