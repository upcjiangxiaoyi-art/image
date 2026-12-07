import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { DirectError, generateImages } from '../../src/ui/api/openai-direct.js';
import { createApiClient } from '../../src/ui/api/client.js';
import { createGalleryPage } from '../../src/ui/pages/gallery/gallery.js';
import {
  createErrorDialog,
  createProblemReporter,
  describeError,
  fallbackAdvice,
  describeGenerationProblem,
  requestedQuality,
} from '../../src/ui/pages/error-dialog/error-dialog.js';
import { blankIcons, iconOf } from '../helpers/icons.js';
import { createStore } from '../../src/ui/state/store.js';

function withDom(t) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://tavern.example/' });
  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    navigator: globalThis.navigator,
  };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  t.after(() => {
    globalThis.document = previous.document;
    globalThis.window = previous.window;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator });
    dom.window.close();
  });
  return dom;
}

function presetFor(extra = {}) {
  return {
    baseUrl: 'https://api.example.com',
    generationPath: '/v1/images/generations',
    selectedModel: 'gpt-image-2',
    sendSize: false,
    sendQuality: true,
    sendN: false,
    defaultQuality: 'auto',
    responseFormat: '',
    timeoutMs: 1000,
    extraBody: {},
    ...extra,
  };
}

function mockFetch(t, handler) {
  const originalFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    bodies.push(body);
    return handler(body, bodies.length, url, options);
  };
  t.after(() => { globalThis.fetch = originalFetch; });
  return bodies;
}

const json = (status, payload) => new Response(JSON.stringify(payload), { status });
const upstreamError = (status, message) => json(status, { error: { message } });
const OK = () => json(200, { data: [{ b64_json: 'AAAA' }] });

async function failedGeneration(options) {
  try {
    await generateImages({ apiKey: 'sk', prompt: 'x', settings: {}, ...options });
  } catch (error) {
    return error;
  }
  return assert.fail('请求应当失败');
}

test('requestedQuality 与实际请求体里的 quality 一致', async t => {
  const bodies = mockFetch(t, OK);
  const cases = [
    [presetFor({ defaultQuality: 'high' }), undefined],
    [presetFor({ defaultQuality: 'high' }), 'max'],
    [presetFor({ defaultQuality: 'high', sendQuality: false }), 'max'],
    [presetFor({ sendQuality: false, extraBody: { quality: 'xhigh' } }), 'max'],
    [presetFor({ extraBody: { quality: 'max' } }), 'low'],
  ];
  for (const [preset, tagQuality] of cases) {
    await generateImages({
      preset, apiKey: 'sk', prompt: 'x', parameters: { quality: tagQuality }, settings: {},
    });
    assert.equal(
      requestedQuality({ preset, tagQuality }),
      bodies.at(-1).quality ?? '',
      JSON.stringify({ preset: { ...preset, baseUrl: undefined }, tagQuality }),
    );
  }
  assert.equal(requestedQuality({ provider: 'novelai', preset: presetFor(), tagQuality: 'max' }), '');
  assert.equal(requestedQuality({ preset: null, tagQuality: 'max' }), '');
});

test('quality=max 被上游 400 拒绝：弹窗带原始报错，并提示只有 gpt-image-2.5 支持', async t => {
  mockFetch(t, () => upstreamError(
    400,
    "Invalid value: 'max'. Supported values are: 'low', 'medium', 'high', and 'auto'.",
  ));
  const error = await failedGeneration({ preset: presetFor(), parameters: { quality: 'max' } });
  const problem = describeGenerationProblem({
    attempt: { status: 'failed', errorCode: error.code, errorMessage: error.message },
    error,
    quality: 'max',
  });
  assert.equal(problem.tone, 'danger');
  assert.equal(problem.title, '生成失败');
  assert.equal(problem.message, error.message, '上游原话已在报错里，不重复追加');
  assert.match(problem.message, /HTTP 400/);
  assert.match(problem.message, /Invalid value: 'max'/);
  assert.match(problem.hint, /quality 是 max/);
  assert.match(problem.hint, /gpt-image-2\.5-flare \/ gpt-image-2\.5-sunburst/);

  const serverSide = describeGenerationProblem({
    attempt: { status: 'failed', errorCode: 'UPSTREAM_HTTP_ERROR', errorMessage: error.message },
    quality: 'xhigh',
  });
  assert.match(serverSide.hint, /quality 是 xhigh/, '增强模式只有落盘的报错文本，也能识别 HTTP 400');
});

test('连不上、超时、审核拦截（含 HTTP 200 里的 unsafe）、鉴权、限流、5xx 都弹，标题直接说是哪类', async t => {
  let respond;
  mockFetch(t, (_body, _call, _url, options) => respond(options));
  const hang = options => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  const cases = [
    ['连不上服务器', () => { throw new TypeError('Failed to fetch'); }, /浏览器连不上生图接口/],
    ['请求超时', hang, /请求超时/],
    ['内容被审核拦截', () => upstreamError(400, 'Your request was rejected as a result of our safety system.'), /safety system/],
    ['内容被审核拦截', () => json(200, { error: { message: 'Generation failed: prompt is unsafe' } }), /上游没有返回图片：Generation failed: prompt is unsafe/],
    ['内容被审核拦截', () => json(200, { code: 1, msg: '提示词包含违规内容' }), /违规内容/],
    ['密钥或权限有问题', () => upstreamError(401, 'invalid api key'), /HTTP 401/],
    ['请求太频繁，被限流了', () => upstreamError(429, 'rate limited'), /HTTP 429/],
    ['上游服务器出错', () => upstreamError(502, 'bad gateway'), /HTTP 502/],
    ['请求超时', () => upstreamError(504, 'gateway timeout'), /HTTP 504/],
  ];
  for (const [title, handler, pattern] of cases) {
    respond = handler;
    const error = await failedGeneration({
      preset: presetFor({ timeoutMs: 30 }),
      parameters: { quality: 'max' },
    });
    const problem = describeGenerationProblem({
      attempt: { status: 'failed', errorCode: error.code, errorMessage: error.message },
      error,
      quality: 'max',
    });
    assert.equal(problem.title, title, `${title}: ${problem.message}`);
    assert.match(problem.message, pattern);
    assert.equal(problem.hint, '', `${title} 与 quality 无关，不提示 2.5 系列`);
  }
});

test('审核拦截的报错即使点名了参数也绝不智能重试', async t => {
  for (const message of ['unsafe prompt: quality not allowed', '内容违规：size 不允许', 'NSFW content, n is invalid']) {
    let calls = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      calls += 1;
      return upstreamError(400, message);
    };
    try {
      const error = await failedGeneration({
        preset: presetFor({ sendSize: true, defaultSize: '1024x1024', sendN: true, defaultCount: 1 }),
        parameters: { quality: 'max' },
        settings: { enableSmartRetry: true },
      });
      assert.match(error.message, /内容审核拒绝/, message);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.equal(calls, 1, message);
  }
});

test('失败弹窗沿用卡片上的报错，并补上卡片没显示的错误详情；中断也弹', () => {
  const error = new DirectError('VALIDATION_FAILED', 'NovelAI 宽高需为 64 的倍数，且不超过 2048');
  const problem = describeGenerationProblem({
    attempt: { status: 'failed', errorCode: error.code, errorMessage: error.message },
    error,
  });
  assert.equal(problem.title, '生成失败');
  assert.equal(problem.message, '请求参数无效（NovelAI 宽高需为 64 的倍数，且不超过 2048）');

  const retried = describeGenerationProblem({
    attempt: {
      status: 'failed',
      errorCode: 'UPSTREAM_HTTP_ERROR',
      errorMessage: '上游生图请求失败（HTTP 400）：second failure；已尝试移除 quality 后重试一次',
    },
    error: new DirectError('UPSTREAM_HTTP_ERROR', 'second failure', 400),
  });
  assert.match(retried.message, /已尝试移除 quality 后重试一次$/, '落盘记录里的重试说明保留');

  const interrupted = describeGenerationProblem({
    attempt: { status: 'interrupted', errorCode: 'ATTEMPT_INTERRUPTED', errorMessage: '服务重启，原生成任务已中断' },
  });
  assert.equal(interrupted.title, '生成被中断');
  assert.equal(interrupted.message, '服务重启，原生成任务已中断');

  const downloadBlocked = describeGenerationProblem({
    error: new DirectError('DIRECT_FETCH_BLOCKED', 'Failed to fetch', 0, true, '生图成功了，但浏览器下载不了上游返回的图片'),
  });
  assert.equal(downloadBlocked.title, '图片下载失败', '生图成功只是下载不了，不说成连不上服务器');
});

test('标签已失效（消息被重 roll、滑走、改动或删除）不弹窗', () => {
  const error = new DirectError('TAG_NOT_FOUND', '找不到对应的生图标签', 404);
  assert.equal(describeGenerationProblem({ error }), null);
  assert.equal(describeGenerationProblem({
    attempt: { status: 'failed', errorCode: 'TAG_NOT_FOUND', errorMessage: error.message },
  }), null);
});

test('生图以外的报错也能描述：按类别起标题，其余用调用方给的标题', () => {
  assert.equal(describeError(null), null);
  assert.deepEqual(describeError(new Error('额外请求参数不是有效 JSON'), '保存预设失败'), {
    tone: 'danger',
    title: '保存预设失败',
    message: '额外请求参数不是有效 JSON',
    hint: '',
  });
  const unavailable = describeError(Object.assign(new Error('服务端插件不可用，请确认已启用 Server Plugins 并重启 SillyTavern'), {
    code: 'SERVER_PLUGIN_UNAVAILABLE',
    status: 503,
  }), '画笺服务出错');
  assert.equal(unavailable.title, '连不上服务器');
  const missingKey = describeError(new DirectError('API_KEY_MISSING'), '测试模型接口失败');
  assert.equal(missingKey.title, '接口还没配置好');
  assert.equal(missingKey.message, '缺少 API 密钥');
});

test('智能重试去掉 quality 才出图时提醒这张不是 max；只回退 response_format 不打扰', async t => {
  mockFetch(t, (_body, call) => (call === 1
    ? upstreamError(422, 'quality must be omitted because it is not supported')
    : OK()));
  const retries = [];
  await generateImages({
    preset: presetFor(),
    apiKey: 'sk',
    prompt: 'x',
    parameters: { quality: 'max' },
    settings: { enableSmartRetry: true },
    onCompatibilityRetry: retry => retries.push(retry),
  });
  const problem = describeGenerationProblem({
    attempt: { status: 'succeeded', compatibilityRetry: retries[0] },
    quality: 'max',
  });
  assert.equal(problem.tone, 'warning');
  assert.match(problem.message, /质量 quality/);
  assert.match(problem.message, /不是 quality=max/);
  assert.match(problem.hint, /gpt-image-2\.5-flare/);

  const sizeOnly = describeGenerationProblem({
    attempt: { status: 'succeeded', compatibilityRetry: { adjustedParameters: ['size', 'response_format'] } },
    quality: 'max',
  });
  assert.match(sizeOnly.message, /尺寸 size/);
  assert.equal(sizeOnly.message.includes('response_format'), false);
  assert.equal(sizeOnly.message.includes('不是 quality'), false);
  assert.equal(sizeOnly.hint, '');

  assert.equal(describeGenerationProblem({
    attempt: { status: 'succeeded', compatibilityRetry: { adjustedParameters: ['response_format'] } },
    quality: 'max',
  }), null);
  assert.equal(describeGenerationProblem({ attempt: { status: 'succeeded' }, quality: 'max' }), null);
  for (const status of ['cancelled', 'generating', 'queued']) {
    assert.equal(describeGenerationProblem({ attempt: { status, errorMessage: '已取消' } }), null, status);
  }
});

/* 2.5.2 线路不认参考图组的「高保真参考」。 */
test('线路不认高保真参考：没自动重试过的失败弹窗给出两个办法；去掉它画成了提醒一次；记着线路不认、一开始就没带的不再弹', () => {
  const details = 'status_code=400, 当前服务尚未接入 input_fidelity 参数';
  const error = new DirectError('UPSTREAM_HTTP_ERROR', details, 400);
  const failed = describeGenerationProblem({
    attempt: { status: 'failed', errorCode: 'UPSTREAM_HTTP_ERROR', errorMessage: `上游生图请求失败（HTTP 400）：${details}` },
    error,
  });
  assert.equal(failed.tone, 'danger');
  assert.match(failed.message, /尚未接入 input_fidelity/, '上游的原话照样在');
  assert.match(failed.hint, /这条线路不认参考图组的「高保真参考」/);
  assert.match(failed.hint, /「生成失败后智能重试」打开/);
  assert.match(failed.hint, /把「高保真参考」关掉/);

  const retriedAndFailed = describeGenerationProblem({
    attempt: {
      status: 'failed',
      errorCode: 'UPSTREAM_HTTP_ERROR',
      errorMessage: '上游生图请求失败（HTTP 400）：别的原因；已尝试移除 input_fidelity 后重试一次',
      compatibilityRetry: { adjustedParameters: ['input_fidelity'] },
    },
    error: new DirectError('UPSTREAM_HTTP_ERROR', '别的原因', 400),
  });
  assert.equal(retriedAndFailed.hint.includes('智能重试」打开'), false, '已经自动去掉重画过了，就不再劝人打开');

  const other = describeGenerationProblem({
    attempt: { status: 'failed', errorCode: 'UPSTREAM_HTTP_ERROR', errorMessage: '上游生图请求失败（HTTP 400）：size 不支持' },
    error: new DirectError('UPSTREAM_HTTP_ERROR', 'size 不支持', 400),
  });
  assert.equal(other.hint.includes('高保真'), false, '别的报错不提高保真');

  const recovered = describeGenerationProblem({
    attempt: { status: 'succeeded', compatibilityRetry: { attempted: true, adjustedParameters: ['input_fidelity'] } },
  });
  assert.equal(recovered.tone, 'warning');
  assert.equal(recovered.title, '参数被上游拒绝，已自动回退');
  assert.match(recovered.message, /高保真参考 input_fidelity/);
  assert.match(recovered.hint, /参考图照带了，只是没有高保真/);
  assert.match(recovered.hint, /这一天里在这条线路上不再带它（刷新页面也记得）/);

  assert.equal(describeGenerationProblem({
    attempt: { status: 'succeeded', compatibilityRetry: { attempted: false, remembered: true, adjustedParameters: ['input_fidelity'] } },
  }), null, '第一次已经提醒过，之后每张图不再弹');
});

test('报错弹窗：点一下任意位置就关，选中文字时不关；同内容计次、不同内容合并', t => {
  const dom = withDom(t);
  const outside = document.createElement('textarea');
  document.body.append(outside);
  outside.focus();
  const dialog = createErrorDialog();
  const panel = dialog.root;
  const items = () => dialog.root.querySelectorAll('.stia-error-dialog__item');
  const click = target => target.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.equal(dialog.root.hidden, true);
  assert.equal(dialog.root.querySelector('button'), null, '没有按钮，整个弹窗点一下就关');

  const failure = { tone: 'danger', title: '连不上服务器', message: '浏览器连不上生图接口', hint: '检查网络' };
  dialog.show(failure);
  assert.equal(dialog.root.hidden, false);
  assert.equal(panel.getAttribute('aria-label'), '连不上服务器');
  assert.match(dialog.root.textContent, /浏览器连不上生图接口/);
  assert.match(dialog.root.textContent, /检查网络/);
  assert.match(dialog.root.textContent, /点一下关闭/);
  assert.equal(document.activeElement, panel, '打开时焦点移到弹窗，读屏和键盘都能用');

  dialog.show(failure);
  assert.equal(items().length, 1);
  assert.match(dialog.root.textContent, /连不上服务器（×2）/);
  dialog.show({ tone: 'warning', title: '参数被上游拒绝，已自动回退', message: 'quality 已去掉', hint: '' });
  assert.equal(items().length, 2);
  assert.match(panel.getAttribute('aria-label'), /2 条报错/);
  assert.equal(panel.dataset.tone, 'danger', '有失败时整体按失败显示');

  const message = dialog.root.querySelector('.stia-error-dialog__message');
  const range = document.createRange();
  range.selectNodeContents(message);
  document.getSelection().removeAllRanges();
  document.getSelection().addRange(range);
  click(message);
  assert.equal(dialog.root.hidden, false, '选中报错文字想复制时不关');
  document.getSelection().removeAllRanges();

  click(message);
  assert.equal(dialog.root.hidden, true, '点弹窗里的文字就关');
  assert.equal(items().length, 0, '关掉后清空，下次只显示新报错');
  assert.equal(document.activeElement, outside, '关掉后焦点回到原来的位置');

  dialog.show(failure);
  click(dialog.root);
  assert.equal(dialog.root.hidden, true, '点背景也关（点 ::backdrop 时事件落在 dialog 本身）');

  dialog.show(failure);
  panel.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(dialog.root.hidden, true, '键盘 Enter 也能关');

  dialog.show({ tone: 'warning', title: '参数被上游拒绝，已自动回退', message: 'size 已去掉' });
  assert.equal(panel.dataset.tone, 'warning');
  let escapesBelow = 0;
  document.addEventListener('keydown', () => { escapesBelow += 1; });
  document.body.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(dialog.root.hidden, true);
  assert.equal(escapesBelow, 0, 'Esc 只关弹窗，不连带关掉下面的设置窗口');

  dialog.show({ tone: 'danger', title: '生成失败' });
  assert.equal(dialog.root.hidden, true, '没有报错内容时不弹');
});

test('弹窗是原生 <dialog>，用 showModal() 放进浏览器顶层；浏览器自己关掉时同步状态', t => {
  const dom = withDom(t);
  const calls = [];
  const proto = dom.window.HTMLDialogElement.prototype;
  proto.showModal = function showModal() {
    calls.push('showModal');
    this.setAttribute('open', '');
  };
  proto.close = function close() {
    calls.push('close');
    this.removeAttribute('open');
    this.dispatchEvent(new dom.window.Event('close'));
  };
  const dialog = createErrorDialog();
  assert.equal(dialog.root.tagName, 'DIALOG');
  assert.equal(dialog.root.getAttribute('role'), 'alertdialog');
  assert.equal(dialog.root.parentElement, document.body);

  dialog.show({ tone: 'danger', title: '请求超时', message: '请求超时' });
  dialog.show({ tone: 'danger', title: '连不上服务器', message: '浏览器连不上生图接口' });
  assert.deepEqual(calls, ['showModal'], '只打开一次，后来的报错合并进同一个弹窗');
  assert.equal(dialog.root.hasAttribute('open'), true);

  dialog.root.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(calls, ['showModal', 'close']);
  assert.equal(dialog.root.hidden, true);

  dialog.show({ tone: 'danger', title: '请求超时', message: '请求超时' });
  dialog.root.removeAttribute('open');
  dialog.root.dispatchEvent(new dom.window.Event('close'));
  assert.equal(dialog.root.hidden, true, '安卓返回手势等由浏览器关掉时同步收起');
  dialog.show({ tone: 'danger', title: '连不上服务器', message: '浏览器连不上生图接口' });
  assert.equal(dialog.root.querySelectorAll('.stia-error-dialog__item').length, 1, '上一次的报错已清空');
  assert.equal(calls.filter(call => call === 'showModal').length, 3);

  const toasts = document.createElement('div');
  toasts.id = 'toast-container';
  dialog.root.append(toasts);
  const cancel = new dom.window.Event('cancel', { cancelable: true });
  dialog.root.dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented, true, 'Esc 触发的 cancel 由弹窗自己收尾');
  assert.equal(dialog.root.hidden, true);
  assert.equal(toasts.parentElement, document.body, '酒馆挪进来的 toast 容器关掉时还回 body');
});

test('关掉后立刻又来新报错：迟到的 close 事件不会把新弹窗关掉', async t => {
  const dom = withDom(t);
  const proto = dom.window.HTMLDialogElement.prototype;
  proto.showModal = function showModal() { this.setAttribute('open', ''); };
  proto.close = function close() {
    this.removeAttribute('open');
    setTimeout(() => this.dispatchEvent(new dom.window.Event('close')), 0);
  };
  const dialog = createErrorDialog();
  dialog.show({ tone: 'danger', title: '接口还没配置好', message: '缺少 API 密钥' });
  dialog.root.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.equal(dialog.root.hidden, true);
  dialog.show({ tone: 'danger', title: '接口还没配置好', message: '缺少 API 密钥' });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(dialog.root.hidden, false, '新弹窗还开着');
  assert.equal(dialog.root.hasAttribute('open'), true);

  dialog.root.removeAttribute('open');
  dialog.show({ tone: 'danger', title: '请求超时', message: '请求超时' });
  assert.equal(dialog.root.hasAttribute('open'), true, '状态对不上时照样重新打开，不会变成隐形弹窗');
});

test('生图失败那条带「重新生成」：点了只收起这一条并重跑，合并的几张一起重跑；点别处只关不重跑', t => {
  const dom = withDom(t);
  const dialog = createErrorDialog();
  const panel = dialog.root;
  const items = () => dialog.root.querySelectorAll('.stia-error-dialog__item');
  const retryButtons = () => [...dialog.root.querySelectorAll('.stia-error-dialog__retry')];
  const runs = [];
  const retryFor = key => ({
    key,
    run: () => {
      runs.push(key);
      return Promise.reject(new Error('重跑又失败了，会由生图流程自己再弹'));
    },
  });
  const timeout = { tone: 'danger', title: '请求超时', message: '请求超时' };

  dialog.show({ ...timeout, retry: retryFor('tag-a') });
  dialog.show({ ...timeout, retry: retryFor('tag-b') });
  dialog.show({ ...timeout, retry: retryFor('tag-a') });
  dialog.show({ tone: 'warning', title: '参数被上游拒绝，已自动回退', message: 'quality 已去掉' });
  dialog.show({ tone: 'danger', title: '连不上服务器', message: '浏览器连不上生图接口', retry: retryFor('tag-c') });
  assert.equal(items().length, 3);
  assert.deepEqual(
    retryButtons().map(button => button.textContent),
    ['全部重新生成', '重新生成'],
    '回退提醒不带按钮',
  );
  assert.deepEqual(retryButtons().map(iconOf), ['refresh', 'refresh']);
  /* 标题前的小圆点：有报错是叉，只有回退提醒是感叹号，图画好了是对勾。 */
  assert.equal(iconOf(dialog.root.querySelector('.stia-error-dialog__icon')), 'close');
  assert.deepEqual(blankIcons(dialog.root), [], '用到的图标都画得出来');

  retryButtons()[0].dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  assert.equal(dialog.root.hidden, false, '焦点在按钮上按 Enter 是按按钮，不是关弹窗');
  assert.deepEqual(runs, []);

  retryButtons()[0].click();
  assert.deepEqual(runs, ['tag-a', 'tag-b'], '合并的两张一起重跑，同一张只跑一次');
  assert.equal(dialog.root.hidden, false, '别的报错还在，弹窗不关');
  assert.equal(items().length, 2);
  assert.equal(dialog.root.textContent.includes('请求超时'), false);
  assert.equal(document.activeElement, panel);

  retryButtons()[0].click();
  assert.deepEqual(runs, ['tag-a', 'tag-b', 'tag-c']);
  assert.equal(items().length, 1, '只剩回退提醒');
  dialog.root.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.equal(dialog.root.hidden, true);
  assert.equal(runs.length, 3, '点别处只是关，不重跑');

  dialog.show({ ...timeout, retry: retryFor('tag-d') });
  retryButtons()[0].click();
  assert.equal(dialog.root.hidden, true, '最后一条点了重新生成，整个弹窗关掉');
  assert.equal(runs.at(-1), 'tag-d');
});

test('画廊报错交给报错弹窗，并带上原始错误', async t => {
  withDom(t);
  const reported = [];
  const failure = Object.assign(new Error('服务端插件不可用'), { code: 'SERVER_PLUGIN_UNAVAILABLE' });
  const page = createGalleryPage({
    cleanupGallery: async () => ({}),
    galleryMetadata: async () => { throw failure; },
    fileUrl: id => `/images/${id}.png`,
  }, { onError: (error, title) => reported.push({ error, title }) });
  document.body.append(page.root);
  await page.load();
  assert.equal(reported.length, 1);
  assert.equal(reported[0].title, '画廊操作失败');
  assert.equal(reported[0].error.message, '服务端插件不可用');
  assert.equal(describeError(reported[0].error, reported[0].title).title, '连不上服务器', '错误类别保留');
});

test('报错弹窗开关只存在浏览器本地，增强模式也不发给服务端', async t => {
  const extensionSettings = { stImageAtelier: { settings: { executionMode: 'server' } } };
  const remote = { enabled: true, autoGenerate: false, enableSmartRetry: false };
  const patches = [];
  mockFetch(t, (body, _call, url, options) => {
    if (!/\/api\/plugins\/st-image-atelier\/settings$/.test(String(url))) {
      return new Response('', { status: 404 });
    }
    if (options?.method === 'PATCH') {
      patches.push(body);
      Object.assign(remote, body);
    }
    return json(200, { ok: true, data: { ...remote } });
  });
  const api = createApiClient({
    compat: { chat: () => [], save: async () => {}, headers: () => ({}) },
    extensionSettings,
    saveSettingsDebounced: () => {},
    keyStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  assert.equal((await api.getSettings()).enableErrorPopup, true, '默认开启');
  const updated = await api.updateSettings({ enableErrorPopup: false });
  assert.equal(updated.enableErrorPopup, false);
  assert.equal(patches.some(patch => 'enableErrorPopup' in patch), false, '不发给服务端插件');
  assert.equal((await api.getSettings()).enableErrorPopup, false);
  assert.equal(extensionSettings.stImageAtelier.settings.enableErrorPopup, false);

  await api.updateSettings({ enableErrorPopup: true, enableSmartRetry: true });
  assert.deepEqual(patches.at(-1), { enableSmartRetry: true }, '其他设置照常同步');

  const backup = await api.updateSettings({ backupPresetId: 'stable', enableAutoFallback: true });
  assert.equal(backup.backupPresetId, 'stable');
  assert.equal(backup.enableAutoFallback, true);
  assert.equal(patches.some(patch => 'backupPresetId' in patch || 'enableAutoFallback' in patch), false, '备用线路也只存本地');

  /* 2.16.0「图存成 JPEG」是浏览器这一端存图时做的事：增强模式下也只存本地，不发给服务端插件。 */
  assert.equal((await api.getSettings()).saveAsJpeg, false);
  assert.equal((await api.updateSettings({ saveAsJpeg: true })).saveAsJpeg, true);
  assert.equal((await api.getSettings()).saveAsJpeg, true);
  assert.equal(patches.some(patch => 'saveAsJpeg' in patch), false);
});

test('卡片不在眼前时画好的图：提醒图去了哪并带「查看」；没画成的注明是上一版的图', () => {
  const attempt = { status: 'succeeded', resultIds: ['r-1', 'r-2'], promptSnapshot: '海边', model: 'gpt-image-2.5-sunburst' };
  assert.equal(describeGenerationProblem({ attempt, placement: 'active' }), null, '卡片还在眼前：普通成功不弹');
  assert.equal(describeGenerationProblem({ attempt }), null, '没说在哪就按还在眼前算');

  const swiped = describeGenerationProblem({ attempt, placement: 'swipe' });
  assert.equal(swiped.tone, 'info');
  assert.equal(swiped.title, '上一版回复的图画好了');
  assert.match(swiped.message, /滑回去就能看到/);
  assert.equal(swiped.resultId, 'r-2', '查看最后一张');
  assert.equal(swiped.hint, '');
  assert.match(describeGenerationProblem({ attempt, placement: 'gone' }).message, /存进了画廊/);
  assert.equal(describeGenerationProblem({ attempt, placement: 'elsewhere' }).title, '另一个聊天里的图画好了');

  const fellBack = describeGenerationProblem({
    attempt: { ...attempt, compatibilityRetry: { adjustedParameters: ['quality'] } },
    quality: 'max',
    placement: 'swipe',
  });
  assert.equal(fellBack.tone, 'info');
  assert.match(fellBack.hint, /不是 quality=max/, '参数回退的提醒并在同一条里');

  const failed = describeGenerationProblem({
    attempt: { status: 'failed', errorCode: 'UPSTREAM_TIMEOUT', errorMessage: '请求超时' },
    placement: 'gone',
  });
  assert.equal(failed.tone, 'danger');
  assert.equal(failed.title, '请求超时');
  assert.match(failed.hint, /上一版回复里的图/);
  assert.match(describeGenerationProblem({
    attempt: { status: 'failed', errorMessage: 'x' },
    placement: 'swipe',
  }).hint, /滑回那一版可以在卡片上重试/);

  const shown = [];
  const viewed = [];
  const reporter = createProblemReporter({
    store: createStore(),
    getDialog: () => ({ show: problem => shown.push(problem) }),
    viewResult: (resultId, value) => viewed.push([resultId, value]),
  });
  reporter.reportProblem({ attempt, placement: 'swipe' });
  assert.equal(typeof shown.at(-1).view, 'function');
  shown.at(-1).view();
  assert.deepEqual(viewed, [['r-2', attempt]], '打开的是这次画好的最后一张');
  reporter.reportProblem({ attempt: { status: 'failed', errorMessage: 'x' }, placement: 'gone' });
  assert.equal('retry' in shown.at(-1), false);
  assert.equal('view' in shown.at(-1), false);
});

test('画好的图的提醒：每张一条，「查看」先把弹窗整个关掉再打开原图', t => {
  withDom(t);
  const dialog = createErrorDialog();
  const viewed = [];
  const notice = resultId => ({
    tone: 'info',
    title: '上一版回复的图画好了',
    message: '已经放回那一版回复里，滑回去就能看到；画廊里也有。',
    hint: '',
    resultId,
    view: () => viewed.push(resultId),
  });
  const viewButtons = () => [...dialog.root.querySelectorAll('.stia-error-dialog__view')];

  dialog.show(notice('r-1'));
  assert.equal(dialog.root.dataset.tone, 'info');
  assert.equal(iconOf(dialog.root.querySelector('.stia-error-dialog__icon')), 'check');
  assert.equal(dialog.root.querySelector('.stia-error-dialog__icon').textContent, '', '圆点里是画的图标，不是符号字符');
  assert.equal(dialog.root.getAttribute('aria-label'), '上一版回复的图画好了');
  assert.equal(dialog.root.querySelector('.stia-error-dialog__retry'), null);
  assert.deepEqual(viewButtons().map(button => button.textContent), ['查看']);
  assert.deepEqual(viewButtons().map(iconOf), ['expand']);

  dialog.show(notice('r-2'));
  assert.equal(viewButtons().length, 2, '两张图各占一条，不合并');
  assert.match(dialog.root.getAttribute('aria-label'), /2 条提醒/);
  dialog.show({ tone: 'danger', title: '请求超时', message: '请求超时' });
  assert.equal(dialog.root.dataset.tone, 'danger', '有报错时整体按报错显示');

  viewButtons()[1].click();
  assert.deepEqual(viewed, ['r-2']);
  assert.equal(dialog.root.hidden, true, '原图查看器不在浏览器顶层，弹窗得先关掉');
  assert.equal(dialog.root.querySelectorAll('.stia-error-dialog__item').length, 0);
});

test('「再画一张」之后后台那张：画好提醒并带「查看」，没画成注明是后台那张；卡片不在眼前时按图去了哪说', () => {
  const attempt = { status: 'succeeded', resultIds: ['r-slow'] };
  const done = describeGenerationProblem({ attempt, placement: 'active', background: true });
  assert.equal(done.tone, 'info');
  assert.equal(done.title, '后台那张也画好了');
  assert.match(done.message, /存进这张卡和画廊/);
  assert.equal(done.resultId, 'r-slow');
  assert.equal(describeGenerationProblem({ attempt, placement: 'active', background: false }), null, '新的这次画好不弹');
  assert.equal(
    describeGenerationProblem({ attempt, placement: 'swipe', background: true }).title,
    '上一版回复的图画好了',
    '卡片不在眼前时先说图去了哪',
  );
  const failed = describeGenerationProblem({
    attempt: { status: 'failed', errorCode: 'UPSTREAM_TIMEOUT', errorMessage: '请求超时' },
    placement: 'active',
    background: true,
  });
  assert.equal(failed.title, '请求超时');
  assert.match(failed.hint, /后台那张/);
});

test('哪些失败值得换备用线路：审核拦截和存进酒馆失败不给；只有明显是线路挂了才自动换', () => {
  const advice = (code, message, status = 0) => fallbackAdvice({
    attempt: { status: 'failed', errorCode: code, errorMessage: message },
    error: Object.assign(new DirectError(code, message, status), { status }),
  });
  const pick = ({ manual, auto }) => ({ manual, auto });
  assert.deepEqual(pick(advice('UPSTREAM_HTTP_ERROR', '上游生图请求失败（HTTP 502）：bad gateway', 502)), { manual: true, auto: true });
  assert.deepEqual(pick(advice('DIRECT_FETCH_BLOCKED', 'Failed to fetch')), { manual: true, auto: true }, '连不上');
  assert.deepEqual(pick(advice('UPSTREAM_RATE_LIMITED', 'too many requests', 429)), { manual: true, auto: true });
  assert.deepEqual(pick(advice('UPSTREAM_AUTH_FAILED', 'invalid api key', 401)), { manual: true, auto: true });
  assert.deepEqual(pick(advice('UPSTREAM_HTTP_ERROR', '上游生图请求失败（HTTP 402）：余额不足', 402)), { manual: true, auto: true }, '余额');
  assert.deepEqual(pick(advice('API_KEY_MISSING', '当前预设尚未保存密钥')), { manual: true, auto: true }, '主线路没配好');
  assert.deepEqual(pick(advice('UPSTREAM_TIMEOUT', '请求已超时或取消', 504)), { manual: true, auto: false }, '超时可能还在画');
  assert.deepEqual(
    pick(advice('DIRECT_FETCH_BLOCKED', '无法下载图片，可能被浏览器 CORS 阻止：Failed to fetch')),
    { manual: true, auto: false },
    '图已经画好了只是下载失败，不自动再花一次',
  );
  /* 2.13.1：线路在画之前就拒了（4xx）：没花钱，换一条线路正合适。以前这种不自动换。 */
  assert.deepEqual(pick(advice('UPSTREAM_HTTP_ERROR', '上游生图请求失败（HTTP 400）：quality not supported', 400)), { manual: true, auto: true });
  assert.deepEqual(pick(advice('UPSTREAM_HTTP_ERROR', '上游生图请求失败（HTTP 400）：Invalid request parameters.', 400)), { manual: true, auto: true });
  assert.equal(advice('UPSTREAM_HTTP_ERROR', '上游生图请求失败（HTTP 400）：Invalid request parameters.', 400).rejected, true);
  for (const status of [404, 413, 422]) {
    assert.equal(advice('UPSTREAM_HTTP_ERROR', `上游生图请求失败（HTTP ${status}）`, status).auto, true, `HTTP ${status}`);
  }
  assert.equal(advice('UPSTREAM_HTTP_ERROR', '上游生图请求失败（HTTP 408）：timeout', 408).auto, false, '408 是超时：可能还在画');
  assert.equal(advice('UPSTREAM_HTTP_ERROR', '上游生图请求失败（HTTP 502）：bad gateway', 502).rejected, false, '5xx 不叫「拒绝」');
  assert.equal(advice('UPSTREAM_RESPONSE_INVALID', '上游没有返回图片', 200).auto, false, '回了 200 却没有图：可能已经扣钱，不自动换');
  assert.equal(advice('IMAGE_DOWNLOAD_FAILED', 'HTTP 403', 403).auto, false, '图床回 403：图已经画好了，不能当成线路拒了请求再花一次');
  assert.equal(advice('IMAGE_DOWNLOAD_FAILED', 'HTTP 403', 403).rejected, false);
  assert.equal(advice('UPSTREAM_HTTP_ERROR', '上游生图请求失败（HTTP 400）：prompt is unsafe', 400).rejected, false, '审核拦截不算');
  assert.deepEqual(pick(advice('UPSTREAM_HTTP_ERROR', '上游生图请求失败（HTTP 400）：prompt is unsafe', 400)), { manual: false, auto: false }, '审核拦截换了也出不来');
  assert.deepEqual(pick(advice('LOCAL_SAVE_FAILED', '无法保存到酒馆')), { manual: false, auto: false });
});

test('弹窗里「换备用线路重画」：写着备用线路的名字，点了收起这一条、照原请求换线路重画；审核拦截不给', t => {
  withDom(t);
  const shown = [];
  const reporter = createProblemReporter({ store: createStore(), getDialog: () => ({ show: problem => shown.push(problem) }) });
  const retry = { key: 'tag-1', run() {} };
  const fallback = { key: 'tag-1', label: '稳定组', run() {} };
  reporter.reportProblem({ attempt: { status: 'failed', errorCode: 'UPSTREAM_HTTP_ERROR', errorMessage: '上游生图请求失败（HTTP 502）' } }, retry, fallback);
  assert.equal(shown.at(-1).fallback, fallback);
  reporter.reportProblem({ attempt: { status: 'failed', errorCode: 'UPSTREAM_HTTP_ERROR', errorMessage: '上游生图请求失败（HTTP 400）：prompt is unsafe' } }, retry, fallback);
  assert.equal('fallback' in shown.at(-1), false, '审核拦截不给换备用线路');
  assert.equal(shown.at(-1).retry, retry);

  const dialog = createErrorDialog();
  const runs = [];
  const failure = { tone: 'danger', title: '上游服务器出错', message: '上游生图请求失败（HTTP 502）' };
  dialog.show({ ...failure, retry: { key: 'a', run: () => runs.push('retry-a') }, fallback: { key: 'a', label: '稳定组', run: () => runs.push('backup-a') } });
  const buttons = () => [...dialog.root.querySelectorAll('.stia-error-dialog__actions button')].map(button => button.textContent);
  assert.deepEqual(buttons(), ['换「稳定组」重画', '重新生成']);
  assert.deepEqual([...dialog.root.querySelectorAll('.stia-error-dialog__actions button')].map(iconOf), ['swap', 'refresh']);
  dialog.show({ ...failure, retry: { key: 'b', run: () => runs.push('retry-b') }, fallback: { key: 'b', label: '稳定组', run: () => runs.push('backup-b') } });
  assert.deepEqual(buttons(), ['全部换「稳定组」重画', '全部重新生成'], '同一条合并了两张');
  dialog.root.querySelector('.stia-error-dialog__fallback').click();
  assert.deepEqual(runs, ['backup-a', 'backup-b'], '两张都换备用线路，原线路不重跑');
  assert.equal(dialog.root.hidden, true, '只有这一条，点了就关');
});

test('2.9.0 图画好了没存进酒馆、但卡片上从链接显示着：弹窗里说一声图还在，别让人以为白花了钱', () => {
  const attempt = {
    status: 'failed',
    errorCode: 'DIRECT_FETCH_BLOCKED',
    errorMessage: '生图成功了，但这条线路没按要求把图片本身传回来，只给了一个链接（在 img.cdn.example 上），浏览器下载不了它。',
    remoteImages: ['https://img.cdn.example/a.png'],
  };
  const problem = describeGenerationProblem({ attempt });
  assert.equal(problem.title, '图片下载失败');
  assert.match(problem.hint, /图还在：卡片上直接显示着线路给的那张，长按可以存到相册/);
  assert.equal(describeGenerationProblem({ attempt: { ...attempt, remoteImages: [] } }).hint.includes('图还在'), false);
  assert.equal(describeGenerationProblem({ attempt: { ...attempt, remoteImages: undefined } }).hint.includes('图还在'), false);
  /* 卡片不在眼前（滑走了、切了聊天）：不说「卡片上显示着」。 */
  assert.equal(describeGenerationProblem({ attempt, placement: 'gone' }).hint.includes('图还在'), false);
});

/* 2.15.0 存酒馆这一步没成：图已经画好、留在这台设备上了。弹窗别说成线路的事，也别引着人再花一次钱。 */
test('2.15.0 图没传进酒馆：标题说是存酒馆的事（哪怕报的是 504）；说清图还在、去卡片上「再存一次」；不自动换线路', () => {
  const attempt = {
    status: 'failed',
    errorCode: 'LOCAL_SAVE_FAILED',
    errorMessage: '图已经拿到，但没能传进酒馆（传了 3 遍都没成，多半是这会儿网不稳）：HTTP 504',
    heldImages: 1,
  };
  const problem = describeGenerationProblem({ attempt });
  assert.equal(problem.title, '图画好了，没存进酒馆', '不是「请求超时」：那是说线路的');
  assert.match(problem.hint, /图还在：留在这台设备上/);
  assert.match(problem.hint, /「再存一次」/);
  assert.match(problem.hint, /不重画、不扣钱/);
  /* 没留下图的（老版本的记录）：照旧。 */
  assert.equal(describeGenerationProblem({ attempt: { ...attempt, heldImages: 0 } }).title, '保存到酒馆失败');
  assert.equal(describeGenerationProblem({ attempt: { ...attempt, heldImages: 0 } }).hint.includes('图还在'), false);
  /* 卡片滑走了、在别的聊天里：叫人回到那张卡片上点。卡片已经不在了：没有地方点，照实说，不提「再存一次」。 */
  assert.match(describeGenerationProblem({ attempt, placement: 'swipe' }).hint, /回到那张卡片上点「再存一次」/);
  const gone = describeGenerationProblem({ attempt, placement: 'gone' }).hint;
  assert.match(gone, /留在这台设备上；但它那张卡片已经不在了/);
  assert.equal(gone.includes('再存一次'), false);

  /* 酒馆那头报「存储额度不够」之类的，不能被当成线路欠费去自动换备用线路（那会再画一张、再扣一次钱）。 */
  const quota = { status: 'failed', errorCode: 'LOCAL_SAVE_FAILED', errorMessage: '图片保存到酒馆失败：insufficient storage quota' };
  assert.deepEqual(
    (({ manual, auto }) => ({ manual, auto }))(fallbackAdvice({ attempt: quota })),
    { manual: false, auto: false },
  );
});

test('2.15.0 图留在设备上的那条报错：弹窗里不给「重新生成」（会再扣一次钱），别的失败照旧给', t => {
  withDom(t);
  const shown = [];
  const reporter = createProblemReporter({ store: createStore(), getDialog: () => ({ show: problem => shown.push(problem) }) });
  const retry = { key: 'tag-1', run() {} };
  reporter.reportProblem({ attempt: { status: 'failed', errorCode: 'LOCAL_SAVE_FAILED', errorMessage: '图已经拿到，但没能传进酒馆', heldImages: 1 } }, retry);
  assert.equal('retry' in shown.at(-1), false);
  reporter.reportProblem({ attempt: { status: 'failed', errorCode: 'LOCAL_SAVE_FAILED', errorMessage: '图片保存到酒馆失败' } }, retry);
  assert.equal(shown.at(-1).retry, retry);
});
