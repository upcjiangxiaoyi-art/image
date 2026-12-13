import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  createPromptOverrideDialog,
  validatePromptOverride,
} from '../../src/ui/pages/prompt-override/prompt-override.js';
import { createCard } from '../../src/ui/renderer/card.js';

function withDom(t) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const previous = { document: globalThis.document, window: globalThis.window };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  t.after(() => {
    globalThis.document = previous.document;
    globalThis.window = previous.window;
    dom.window.close();
  });
  return dom;
}

test('临时提示词校验非空与字符上限：GPT 跟 OpenAI 官方一样 32000，NovelAI 和负面提示词 20000', () => {
  assert.throws(() => validatePromptOverride('   '), /不能为空/);
  assert.equal(validatePromptOverride('x'.repeat(32_000)).prompt.length, 32_000, 'GPT 最多 32000');
  assert.throws(() => validatePromptOverride('x'.repeat(32_001)), /32000/);
  assert.throws(() => validatePromptOverride('x'.repeat(20_001), '', { provider: 'novelai' }), /20000/);
  assert.equal(validatePromptOverride('x'.repeat(20_000), '', { provider: 'novelai' }).prompt.length, 20_000);
  assert.throws(() => validatePromptOverride('ok', 'x'.repeat(20_001)), /20000/);
  assert.deepEqual(validatePromptOverride('  new prompt  ', '  bad hands  '), {
    prompt: 'new prompt',
    negativePrompt: 'bad hands',
  });
});

test('弹窗取消不提交；NovelAI 显示并提交临时负面提示词', async t => {
  withDom(t);
  const dialog = createPromptOverrideDialog();
  const cancelled = dialog.open({ prompt: 'old prompt' });
  dialog.root.querySelector('button').click();
  assert.equal(await cancelled, null);

  const submitted = dialog.open({
    prompt: 'old prompt',
    negativePrompt: 'old negative',
    provider: 'novelai',
  });
  const textareas = dialog.root.querySelectorAll('textarea');
  assert.equal(textareas[1].closest('label').hidden, false);
  textareas[0].value = 'next prompt';
  textareas[1].value = 'next negative';
  [...dialog.root.querySelectorAll('button')]
    .find(button => button.textContent === '用此提示词生成').click();
  assert.deepEqual(await submitted, { prompt: 'next prompt', negativePrompt: 'next negative' });
});

test('调整后重绘入口受总开关控制，并以上次实际提示词快照为起点', t => {
  withDom(t);
  const tag = { tagId: 'tag', prompt: 'original prompt' };
  const state = {
    tag: { latestResultId: 'result' },
    attempts: [{ attemptId: 'attempt', status: 'succeeded', provider: 'novelai' }],
    results: [{
      resultId: 'result',
      status: 'available',
      provider: 'novelai',
      promptSnapshot: 'last actual prompt',
      negativePromptSnapshot: 'last actual negative',
    }],
  };
  const contexts = [];
  const settings = { enablePromptOverrideRegenerate: false };
  const card = createCard({
    tag,
    api: { fileUrl: () => '/image.png' },
    getState: () => state,
    getSettings: () => settings,
    onGenerate() {},
    onOpenGallery() {},
    onCancel() {},
    onAdjustRegenerate: (_tag, context) => contexts.push(context),
  });
  card.render();
  assert.equal(card.root.textContent.includes('调整后重绘'), false);
  settings.enablePromptOverrideRegenerate = true;
  card.render();
  [...card.root.querySelectorAll('button')]
    .find(button => button.textContent.includes('调整后重绘')).click();
  assert.equal(contexts[0].prompt, 'last actual prompt');
  assert.equal(contexts[0].negativePrompt, 'last actual negative');
});

test('调整后重绘的输入框按引擎给上限：GPT 32000，NovelAI 20000', async t => {
  withDom(t);
  const dialog = createPromptOverrideDialog();
  const textarea = () => dialog.root.querySelector('textarea');
  const gpt = dialog.open({ prompt: 'a', provider: 'openai' });
  assert.equal(textarea().maxLength, 32_000);
  dialog.root.querySelector('button').click();
  await gpt;
  const nai = dialog.open({ prompt: 'a', provider: 'novelai' });
  assert.equal(textarea().maxLength, 20_000);
  dialog.root.querySelector('button').click();
  await nai;
});

/* ---------- 2.17.1：手机上点「调整后重绘」只弹出键盘、看不到弹窗 ----------
   以前这个弹窗是一层普通的固定定位浮层，手机上贴着屏幕底、一打开就点进输入框。iPhone 上键盘一出来，
   它被盖在键盘后面（有的主题下干脆被挪到屏幕外），眼前只有键盘。现在和报错弹窗一样用原生 <dialog> 的
   showModal() 放进浏览器顶层；触屏上打开时不点进输入框；键盘出来以后缩到键盘上面那一块。 */

function nativeDialog(dom) {
  const calls = [];
  const proto = dom.window.HTMLDialogElement.prototype;
  proto.showModal = function showModal() {
    calls.push('showModal');
    this.setAttribute('open', '');
    /* 浏览器的规矩：打开时把焦点给里面第一个能点进去的东西。 */
    const first = [...this.querySelectorAll('textarea, button')].find(element => !element.disabled && !element.closest('[hidden]'));
    first?.focus();
  };
  proto.close = function close() {
    calls.push('close');
    this.removeAttribute('open');
    this.dispatchEvent(new dom.window.Event('close'));
  };
  return calls;
}

function withTouch(t, touch) {
  const previous = globalThis.matchMedia;
  globalThis.matchMedia = query => ({ matches: touch && /pointer: coarse/.test(query) });
  t.after(() => { globalThis.matchMedia = previous; });
}

function fakeViewport(t, initial) {
  const listeners = new Map();
  const viewport = {
    ...initial,
    scale: 1,
    addEventListener: (type, handler) => listeners.set(type, handler),
    removeEventListener: (type, handler) => { if (listeners.get(type) === handler) listeners.delete(type); },
    fire: type => listeners.get(type)?.(),
    listeners,
  };
  const previous = globalThis.visualViewport;
  globalThis.visualViewport = viewport;
  t.after(() => { globalThis.visualViewport = previous; });
  return viewport;
}

const submitButton = dialog => [...dialog.root.querySelectorAll('button')]
  .find(button => button.textContent === '用此提示词生成');
const cancelButton = dialog => [...dialog.root.querySelectorAll('button')]
  .find(button => button.textContent === '取消');

test('2.17.1 弹窗是原生 <dialog>，用 showModal() 放进浏览器顶层；关掉时把酒馆的提示容器还回去', async t => {
  const dom = withDom(t);
  const calls = nativeDialog(dom);
  const dialog = createPromptOverrideDialog();
  assert.equal(dialog.root.tagName, 'DIALOG');
  assert.equal(dialog.root.parentElement, document.body);
  assert.equal(dialog.root.hidden, true);
  assert.equal(dialog.root.hasAttribute('open'), false);

  const cancelled = dialog.open({ prompt: 'old prompt' });
  assert.deepEqual(calls, ['showModal']);
  assert.equal(dialog.root.hidden, false);
  assert.equal(dialog.root.hasAttribute('open'), true);
  const toasts = document.createElement('div');
  toasts.id = 'toast-container';
  dialog.root.append(toasts);
  cancelButton(dialog).click();
  assert.equal(await cancelled, null);
  assert.deepEqual(calls, ['showModal', 'close']);
  assert.equal(dialog.root.hidden, true);
  assert.equal(dialog.root.hasAttribute('open'), false);
  assert.equal(toasts.parentElement, document.body, '酒馆挪进来的 toast 容器关掉时还回 body');

  const submitted = dialog.open({ prompt: 'old prompt' });
  dialog.root.querySelector('textarea').value = 'new prompt';
  submitButton(dialog).click();
  assert.deepEqual(await submitted, { prompt: 'new prompt', negativePrompt: '' });
  assert.equal(dialog.root.hasAttribute('open'), false);
  assert.equal(calls.filter(call => call === 'showModal').length, 2);
});

test('2.17.1 Esc、安卓返回手势这些由浏览器关掉的：当作取消，不会留一个打不开的弹窗', async t => {
  const dom = withDom(t);
  nativeDialog(dom);
  const dialog = createPromptOverrideDialog();

  const escaped = dialog.open({ prompt: 'a' });
  const cancel = new dom.window.Event('cancel', { cancelable: true });
  dialog.root.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true);
  assert.equal(await escaped, null);
  assert.equal(dialog.root.hidden, true);

  const closedByBrowser = dialog.open({ prompt: 'a' });
  dialog.root.removeAttribute('open');
  dialog.root.dispatchEvent(new dom.window.Event('close'));
  assert.equal(await closedByBrowser, null);
  assert.equal(dialog.root.hidden, true);

  const again = dialog.open({ prompt: 'b' });
  assert.equal(dialog.root.hasAttribute('open'), true, '之后照样打得开');
  assert.equal(dialog.root.querySelector('textarea').value, 'b');
  cancelButton(dialog).click();
  await again;
});

test('2.17.1 触屏上打开时不点进输入框（键盘不会一上来就盖住弹窗）；有鼠标的设备照旧直接能打字', async t => {
  const dom = withDom(t);
  nativeDialog(dom);

  withTouch(t, true);
  const phone = createPromptOverrideDialog();
  const textarea = phone.root.querySelector('textarea');
  let focused = 0;
  textarea.addEventListener('focus', () => { focused += 1; });
  const onPhone = phone.open({ prompt: 'a' });
  assert.equal(focused, 0, '打开的过程中输入框一下都没被点进去过（点进去一下键盘就会冒出来）');
  assert.notEqual(document.activeElement, textarea, '手机上不自动点进输入框');
  assert.equal(document.activeElement, phone.root, '焦点放在弹窗自己身上');
  assert.equal(textarea.disabled, false, '输入框照样能点、能改');
  assert.equal(phone.root.querySelectorAll('textarea')[1].disabled, false);
  cancelButton(phone).click();
  await onPhone;

  globalThis.matchMedia = () => ({ matches: false });
  const desktop = createPromptOverrideDialog();
  const onDesktop = desktop.open({ prompt: 'a' });
  assert.equal(document.activeElement, desktop.root.querySelector('textarea'));
  cancelButton(desktop).click();
  await onDesktop;

  /* 老浏览器没有 showModal：退回普通的固定定位，照样打得开、关得掉，电脑上照样直接能打字。 */
  delete dom.window.HTMLDialogElement.prototype.showModal;
  delete dom.window.HTMLDialogElement.prototype.close;
  const old = createPromptOverrideDialog();
  const onOld = old.open({ prompt: 'a' });
  assert.equal(old.root.hasAttribute('open'), true);
  assert.equal(old.root.hidden, false);
  assert.equal(document.activeElement, old.root.querySelector('textarea'));
  cancelButton(old).click();
  assert.equal(await onOld, null);
  assert.equal(old.root.hasAttribute('open'), false);
  assert.equal(old.root.hidden, true);
});

test('2.17.1 键盘弹出来时，弹窗缩到键盘上面看得见的那一块；关掉后不再跟着屏幕变', async t => {
  const dom = withDom(t);
  nativeDialog(dom);
  const viewport = fakeViewport(t, { height: 812, offsetTop: 0 });
  const dialog = createPromptOverrideDialog();
  const style = name => dialog.root.style.getPropertyValue(name);
  assert.equal(style('--stia-vv-height'), '', '没打开时不动');

  const pending = dialog.open({ prompt: 'a' });
  assert.equal(style('--stia-vv-height'), '812px');
  assert.equal(style('--stia-vv-top'), '0px');
  assert.equal(dialog.root.hasAttribute('data-keyboard'), false);

  /* 键盘出来：看得见的地方矮了一大截，系统还把页面往上推了一点。 */
  viewport.height = 470.5;
  viewport.offsetTop = 36;
  viewport.fire('resize');
  assert.equal(style('--stia-vv-height'), '470px');
  assert.equal(style('--stia-vv-top'), '36px');
  assert.equal(dialog.root.dataset.keyboard, 'open');
  viewport.offsetTop = 0;
  viewport.fire('scroll');
  assert.equal(style('--stia-vv-top'), '0px');

  /* 键盘收起。 */
  viewport.height = 812;
  viewport.fire('resize');
  assert.equal(style('--stia-vv-height'), '812px');
  assert.equal(dialog.root.hasAttribute('data-keyboard'), false);

  /* 双指放大了页面：看得见的地方变小不是因为键盘，这时候不跟。 */
  viewport.scale = 2;
  viewport.height = 406;
  viewport.fire('resize');
  assert.equal(style('--stia-vv-height'), '');
  assert.equal(dialog.root.hasAttribute('data-keyboard'), false);
  viewport.scale = 1;
  viewport.height = 812;
  viewport.fire('resize');
  assert.equal(style('--stia-vv-height'), '812px');

  cancelButton(dialog).click();
  await pending;
  assert.equal(viewport.listeners.size, 0, '关掉后把监听摘掉');
  assert.equal(style('--stia-vv-height'), '');
  assert.equal(style('--stia-vv-top'), '');
});

test('2.17.1 改过字以后点到弹窗外面不会把改的东西丢掉；没改过的点外面照旧关掉', async t => {
  const dom = withDom(t);
  nativeDialog(dom);
  const dialog = createPromptOverrideDialog();
  const outside = () => dialog.root.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));

  let settled = false;
  const edited = dialog.open({ prompt: 'old prompt' });
  edited.then(() => { settled = true; });
  dialog.root.querySelector('textarea').value = 'old prompt, new detail';
  outside();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(settled, false, '改到一半手滑点到外面，弹窗还在');
  assert.equal(dialog.root.hasAttribute('open'), true);
  assert.equal(dialog.root.querySelector('textarea').value, 'old prompt, new detail');
  submitButton(dialog).click();
  assert.deepEqual(await edited, { prompt: 'old prompt, new detail', negativePrompt: '' });

  const untouched = dialog.open({ prompt: 'old prompt' });
  dialog.root.querySelector('section').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.equal(dialog.root.hasAttribute('open'), true, '点弹窗里面不关');
  outside();
  assert.equal(await untouched, null);
});

test('取消编辑后草稿按图隔离，主动点恢复才填回', async t => {
  withDom(t);
  const dialog = createPromptOverrideDialog();
  const restore = [...dialog.root.querySelectorAll('button')].find(b => b.textContent === '恢复上次草稿');
  const field = dialog.root.querySelector('textarea');
  let p = dialog.open({ prompt: 'a', draftKey: 'one' });
  field.value = 'changed';
  cancelButton(dialog).click();
  await p;
  p = dialog.open({ prompt: 'b', draftKey: 'two' });
  assert.ok(restore.hidden);
  cancelButton(dialog).click();
  await p;
  p = dialog.open({ prompt: 'a', draftKey: 'one' });
  assert.equal(field.value, 'a');
  restore.click();
  assert.equal(field.value, 'changed');
  submitButton(dialog).click();
  assert.equal((await p).prompt, 'changed');
});
