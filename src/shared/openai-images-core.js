/* 直连（浏览器）和可选的 Server Plugin（Node）共用的 OpenAI Images 兼容请求逻辑：地址拼接、
   请求体、报错归类与提示、智能重试、响应解析。两边只各自提供报错类和「网络不通」时的说法。
   Server Plugin 是 CommonJS，用动态 import() 加载这份文件，安装脚本会把它拷进插件目录，
   所以这里不能 import 任何别的文件，只用 fetch / URL / AbortController 这些两边都有的东西。 */

/* 审核拦截的说法五花八门：OpenAI 是 safety system / moderation_blocked，中转站常见 unsafe、
   NSFW、违规、敏感词。命中时给审核提示，也绝不智能重试。 */
export const MODERATION_PATTERN = /moderation|moderated|content (?:was )?rejected|safety|unsafe|nsfw|content policy|policy violation|内容审核|审核不通过|审核未通过|内容政策|安全策略|内容违规|违规内容|涉嫌违规|违规词|敏感词|敏感内容|不安全内容|内容不安全/i;
export const MODERATION_HINT = '；提示词被上游内容审核拒绝，请减少强迫、暴力、露骨或高风险内容后重试';
export const RESPONSE_FORMATS = Object.freeze(['b64_json', 'url', '']);
/* OpenAI 官方 SDK：GPT Image 系列的 prompt 最多 32000 个字符（dall-e-3 是 4000，dall-e-2 是 1000）。
   Server Plugin 的 validatePrompt 用的是同一个数。 */
export const MAX_PROMPT_LENGTH = 32_000;

const SMART_RETRY_PARAMETERS = Object.freeze([
  ['response_format', /response[_ -]?format/i],
  ['size', /\bsize\b|尺寸/i],
  ['quality', /\bquality\b|质量/i],
  ['n', /(?:parameter|param|field|参数)\s*['"`]?n(?:['"`]|\b)|\bn_samples\b|number of images|张数/i],
  /* 参考图组的「高保真参考」：只有一部分线路认，不认的会点名拒绝。 */
  ['input_fidelity', /input[_ -]?fidelity|保真/i],
]);
/* 「这个参数我不认」的各种说法。光有这句不重试，还得点名一个这次确实发了的参数（见 detectCompatibilityRetry）。
   「尚未接入」「未接入」「暂未支持」是中转站的说法（当前服务尚未接入 xxx 参数）。 */
const PARAMETER_INCOMPATIBLE = /unsupported|not support|unknown (?:parameter|field)|unrecognized|invalid|unexpected|not allowed|must be|expected|not (?:yet )?implemented|not available|不支持|未知参数|无效|非法|不兼容|不允许|尚未接入|未接入|尚未支持|暂未支持|未实现/i;
/* 有的中转把上游的 400 包成自己的 5xx，正文里写着 status_code=400。 */
const EMBEDDED_REJECTION_STATUS = /status[_ ]?code\s*[=:：]\s*(?:400|422)\b/i;
const NEVER_RETRY_REASON = /余额|quota|配额/i;

export function normalizeImageSize(value) {
  return String(value || '')
    .trim()
    .replace(/(\d)\s*[×✕✖＊*X]\s*(\d)/g, '$1x$2');
}

export function normalizeResponseFormat(value) {
  if (value === undefined || value === null) return 'b64_json';
  const text = String(value).trim();
  return RESPONSE_FORMATS.includes(text) ? text : 'b64_json';
}

export function sanitizeUpstreamText(value) {
  return String(value || '')
    .replace(/\bBearer\s+[^\s"',}]+/gi, 'Bearer [已隐藏]')
    .replace(/\b(?:sk|key)-[A-Za-z0-9._-]{6,}\b/g, '[已隐藏密钥]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
}

export function extractUpstreamError(bodyText) {
  let value = bodyText;
  try {
    const payload = JSON.parse(bodyText);
    value = payload?.error?.message
      || payload?.error?.detail
      || payload?.message
      || payload?.detail
      || (typeof payload?.error === 'string' ? payload.error : '')
      || bodyText;
  } catch {
    // Plain-text error bodies are common among OpenAI-compatible gateways.
  }
  return sanitizeUpstreamText(value) || '上游没有返回错误详情';
}

/* 一张图可以长什么样：一个字符串（链接、data URL、裸 base64），或者对象里的 b64_json / url / image / base64 /
   image_url（OpenRouter 式 { image_url: { url } }）。中转站五花八门，能认的都认。 */
function sourceOfString(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(text)) return { sourceType: 'base64', value: text };
  if (/^https?:\/\//i.test(text)) return { sourceType: 'url', value: text };
  if (text.length >= 64 && /^[A-Za-z0-9+/]+={0,2}$/.test(text.replace(/\s+/g, ''))) {
    return { sourceType: 'base64', value: text };
  }
  return null;
}

const IMAGE_ITEM_KEYS = ['url', 'image', 'base64', 'b64', 'image_base64', 'imageUrl', 'image_url'];

function imageItemOf(item) {
  if (typeof item === 'string') return sourceOfString(item);
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  if (typeof item.b64_json === 'string' && item.b64_json) return { sourceType: 'base64', value: item.b64_json };
  for (const key of IMAGE_ITEM_KEYS) {
    const value = item[key];
    if (typeof value === 'string' && value) {
      const found = sourceOfString(value);
      if (found) return found;
      if (key === 'url') return { sourceType: 'url', value };
    } else if (value && typeof value === 'object' && typeof value.url === 'string' && value.url) {
      return sourceOfString(value.url) || { sourceType: 'url', value: value.url };
    }
  }
  return null;
}

/* 走聊天接口的中转把图塞在 message.content 里：Markdown 图、data URL、裸的图片链接。 */
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*([^)\s]+)\s*\)/g;
const DATA_IMAGE_URL = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
const BARE_IMAGE_URL = /https?:\/\/[^\s)'"<>]+?\.(?:png|jpe?g|webp)(?:\?[^\s)'"<>]*)?/gi;

export function imagesInText(text) {
  const found = [];
  const push = value => {
    if (value && !found.includes(value)) found.push(value);
  };
  const source = String(text || '');
  for (const match of source.matchAll(MARKDOWN_IMAGE)) push(match[1]);
  for (const match of source.matchAll(DATA_IMAGE_URL)) push(match[0]);
  for (const match of source.matchAll(BARE_IMAGE_URL)) push(match[0]);
  return found;
}

const IMAGE_ARRAY_KEYS = ['data', 'images', 'assets', 'result', 'results', 'output', 'outputs', 'response'];

/* 在返回里找图片列表：data / images / result / output / response 下面的数组或单张；顶层直接就是一张；
   聊天格式的 choices[0].message.images 或正文里的图。 */
function findImageItems(payload, depth = 0) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object' || depth > 3) return null;
  for (const key of IMAGE_ARRAY_KEYS) {
    const value = payload[key];
    if (Array.isArray(value)) return value;
    if (typeof value === 'string') {
      if (sourceOfString(value)) return [value];
      continue;
    }
    if (value && typeof value === 'object') {
      if (imageItemOf(value)) return [value];
      const nested = findImageItems(value, depth + 1);
      if (nested) return nested;
    }
  }
  if (imageItemOf(payload)) return [payload];
  const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
  if (choice && typeof choice === 'object') {
    const message = choice.message && typeof choice.message === 'object' ? choice.message : null;
    if (Array.isArray(message?.images) && message.images.length) return message.images;
    const content = typeof message?.content === 'string'
      ? message.content
      : (typeof choice.text === 'string' ? choice.text : '');
    const found = imagesInText(content);
    if (found.length) return found;
  }
  return null;
}

function snippetOf(value) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return sanitizeUpstreamText(text).slice(0, 600) || '（空）';
}

/* 认不出来的时候把收到的东西说清楚：顶层有哪些字段、内容的前 300 字（密钥脱敏），站子回了什么一眼就知道。 */
export function describePayload(payload) {
  if (payload === null || payload === undefined || payload === '') return '空响应';
  if (Array.isArray(payload)) return `一个 ${payload.length} 项的数组，内容 ${snippetOf(payload)}`;
  if (typeof payload !== 'object') {
    return `一个${typeof payload === 'string' ? '字符串' : typeof payload}，内容 ${snippetOf(payload)}`;
  }
  const keys = Object.keys(payload);
  if (!keys.length) return '一个空对象 {}';
  return `顶层字段 ${keys.slice(0, 40).join('、')}${keys.length > 40 ? '…' : ''}，内容 ${snippetOf(payload)}`;
}

/* 有些中转站拦截时照样回 HTTP 200，只在正文里写 error / message，没有图片。 */
function payloadErrorOf(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
  const { error } = payload;
  const value = (typeof error === 'string' ? error : error?.message || error?.detail)
    || payload.message
    || payload.detail
    || payload.msg;
  return typeof value === 'string' ? sanitizeUpstreamText(value) : '';
}

function authorization(apiKey) {
  return { Authorization: `Bearer ${apiKey}` };
}

/* ErrorClass 的构造参数统一为 (code, details, status, retryable, publicMessage)。
   httpStatus 决定报错里的 status：浏览器直接用上游状态码；Server Plugin 把上游 HTTP
   错误报成 502，状态码另存在 upstreamStatus。networkError 给出「请求根本没发出去」的说法。 */
/* fetchImpl：默认用当前环境的 fetch（调用时再取，测试可以替换）。Server Plugin 换成自己的
   HTTP 客户端，因为 Node 自带的 fetch 300 秒拿不到响应头就放弃，排队慢的图等不完。 */
export function createOpenAiImagesCore({
  ErrorClass,
  networkError,
  httpStatus = (_code, status) => status,
  fetchImpl = (url, options) => fetch(url, options),
  asyncPollIntervalMs = 2500,
}) {
  const fail = (code, details = '', status = 400, retryable = false, publicMessage = '') =>
    new ErrorClass(code, details, status, retryable, publicMessage);

  function normalizeEndpoint(baseUrl, endpointPath) {
    let url;
    try {
      url = new URL(baseUrl);
    } catch {
      throw fail('VALIDATION_FAILED', 'Base URL 无效');
    }
    const baseParts = url.pathname.split('/').filter(Boolean);
    const endpointParts = String(endpointPath || '').split('/').filter(Boolean);
    if (baseParts.at(-1)?.toLowerCase() === 'v1' && endpointParts[0]?.toLowerCase() === 'v1') {
      endpointParts.shift();
    }
    url.pathname = `/${[...baseParts, ...endpointParts].join('/')}`;
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  }

  function validateEndpoint(urlString, allowHttp = false) {
    const url = new URL(urlString);
    if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
      throw fail('VALIDATION_FAILED', '默认只允许 HTTPS；本地服务需明确开启 HTTP');
    }
    if (url.username || url.password) {
      throw fail('VALIDATION_FAILED', 'URL 不得包含用户名或密码');
    }
    return url;
  }

  function parseImageResponse(payload) {
    const items = findImageItems(payload);
    if (!items?.length) {
      const reason = payloadErrorOf(payload);
      if (reason) {
        throw fail(
          'UPSTREAM_RESPONSE_INVALID',
          reason,
          502,
          false,
          `上游没有返回图片：${reason}${MODERATION_PATTERN.test(reason) ? MODERATION_HINT : ''}`,
        );
      }
      throw fail('UPSTREAM_RESPONSE_INVALID', `响应中没有图片数组；收到的是${describePayload(payload)}`);
    }
    const results = items.map((item, generationIndex) => {
      const found = imageItemOf(item);
      return found ? { ...found, generationIndex } : null;
    }).filter(Boolean);
    if (!results.length) {
      throw fail('UPSTREAM_RESPONSE_INVALID', `响应中没有 url 或 b64_json；数组元素长这样：${snippetOf(items.slice(0, 2))}`);
    }
    return results;
  }

  function parseModelsResponse(payload) {
    const items = Array.isArray(payload) ? payload : payload?.data;
    if (!Array.isArray(items)) throw fail('UPSTREAM_RESPONSE_INVALID', '模型列表格式不兼容');
    return items
      .map(item => typeof item === 'string'
        ? { id: item }
        : { id: String(item?.id ?? ''), ...(item?.owned_by ? { ownedBy: item.owned_by } : {}) })
      .filter(item => item.id);
  }

  function mapStatus(status, bodyText) {
    const reason = extractUpstreamError(bodyText);
    let error;
    if (status === 401 || status === 403) {
      error = fail(
        'UPSTREAM_AUTH_FAILED',
        reason,
        httpStatus('UPSTREAM_AUTH_FAILED', status),
        false,
        `API 鉴权失败（HTTP ${status}）：${reason}`,
      );
    } else if (status === 429) {
      error = fail(
        'UPSTREAM_RATE_LIMITED',
        reason,
        httpStatus('UPSTREAM_RATE_LIMITED', status),
        true,
        `API 限流（HTTP 429）：${reason}`,
      );
    } else {
      const hint = status === 404
        ? '；请检查“生图路径”是否与该 API 一致'
        : MODERATION_PATTERN.test(reason)
          ? MODERATION_HINT
          : status === 400
            ? '；若上游提示参数不支持，可把「默认尺寸 / 默认质量 / 默认数量」改成「不发送」'
            : '';
      error = fail(
        'UPSTREAM_HTTP_ERROR',
        reason,
        httpStatus('UPSTREAM_HTTP_ERROR', status),
        status >= 500,
        `上游生图请求失败（HTTP ${status}）：${reason}${hint}`,
      );
    }
    error.upstreamStatus = status;
    return error;
  }

  async function fetchJson(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
    const externalSignal = options.signal;
    const abort = () => controller.abort(externalSignal.reason);
    if (externalSignal?.aborted) abort();
    else externalSignal?.addEventListener('abort', abort, { once: true });
    /* onResponse：收到成功的响应头那一刻叫一声（正文还没读）。不是请求的一部分，不发出去。 */
    const { onResponse, ...init } = options;
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error' });
      if (!response.ok) throw mapStatus(response.status, (await response.text()).slice(0, 1000));
      onResponse?.(response.status);
      /* 成功的响应直接按 JSON 读：b64_json 时正文就是整张图，别先把它当字符串留在手里再 parse 出第二份。 */
      try {
        return await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw error;
        throw fail('UPSTREAM_RESPONSE_INVALID', '上游返回的不是 JSON');
      }
    } catch (error) {
      if (error instanceof ErrorClass) throw error;
      if (controller.signal.aborted) {
        throw fail('UPSTREAM_TIMEOUT', '请求已超时或取消', 504, true);
      }
      throw networkError(error);
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', abort);
    }
  }

  /* 有的中转把生图接口做成异步任务：第一次只回一条任务记录（assets 为空、execution_mode: async、auto_poll
     之类），要拿着任务 id 过一会儿再去问，画完了才在 assets / data 里给图。轮询地址优先用它给的 poll_url /
     status_url，没有就按「生图地址/任务 id」猜；每隔几秒问一次，最多等到预设的超时。 */
  const JOB_ID_KEYS = ['id', 'task_id', 'taskId', 'job_id', 'jobId', 'request_id', 'requestId', 'batch_id', 'uuid'];
  const POLL_URL_KEYS = ['poll_url', 'pollUrl', 'status_url', 'statusUrl', 'polling_url', 'result_url', 'resultUrl'];
  const PENDING_STATUS = /pending|queued|processing|running|in_progress|submitted|starting|waiting|created/;
  const FAILED_STATUS = /fail|error|cancel|expired|reject|abort/;

  function asyncJobOf(payload, endpoint) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
    const id = JOB_ID_KEYS.map(key => payload[key])
      .find(value => (typeof value === 'string' && value.trim()) || (typeof value === 'number' && Number.isFinite(value)));
    const explicit = POLL_URL_KEYS.map(key => payload[key]).find(value => typeof value === 'string' && value.trim());
    const status = String(payload.status || payload.state || '').toLowerCase();
    const looksAsync = payload.execution_mode === 'async' || payload.async === true || payload.auto_poll === true
      || PENDING_STATUS.test(status) || Boolean(explicit);
    if (!looksAsync || (!explicit && id === undefined)) return null;
    let pollUrl = explicit ? explicit.trim() : '';
    if (pollUrl && !/^https?:\/\//i.test(pollUrl)) {
      try {
        pollUrl = new URL(pollUrl, endpoint).toString();
      } catch {
        pollUrl = '';
      }
    }
    if (!pollUrl) pollUrl = `${String(endpoint).replace(/\/+$/, '')}/${encodeURIComponent(String(id))}`;
    return { id: id === undefined ? '' : String(id), pollUrl, status };
  }

  function asyncJobFailure(payload) {
    if (!payload || typeof payload !== 'object') return '';
    const reason = payloadErrorOf(payload);
    if (reason) return reason;
    const code = typeof payload.error_code === 'string' ? payload.error_code.trim() : '';
    if (code) return sanitizeUpstreamText(`${code} ${payload.error_stage || ''}`);
    const status = String(payload.status || payload.state || '').toLowerCase();
    return FAILED_STATUS.test(status) ? `任务状态 ${status}` : '';
  }

  function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        reject(signal.reason || new Error('cancelled'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
      }, ms);
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    });
  }

  function jobFailed(reason) {
    return fail(
      'UPSTREAM_RESPONSE_INVALID',
      reason,
      502,
      false,
      `上游的异步任务失败：${reason}${MODERATION_PATTERN.test(reason) ? MODERATION_HINT : ''}`,
    );
  }

  async function settleAsyncJob(payload, { endpoint, apiKey, timeoutMs, signal, onAsyncJob }) {
    if (findImageItems(payload)?.length) return payload;
    const job = asyncJobOf(payload, endpoint);
    if (!job) return payload;
    const failure = asyncJobFailure(payload);
    if (failure) throw jobFailed(failure);
    await onAsyncJob?.({ id: job.id, pollUrl: job.pollUrl, status: job.status });
    const deadline = Date.now() + Math.max(asyncPollIntervalMs * 2, Number(timeoutMs) || 180_000);
    let interval = asyncPollIntervalMs;
    let latest = payload;
    while (Date.now() < deadline) {
      await sleep(Math.min(interval, Math.max(0, deadline - Date.now())), signal);
      if (Date.now() >= deadline) break;
      interval = Math.min(interval * 1.5, asyncPollIntervalMs * 4);
      let status;
      try {
        status = await fetchJson(
          job.pollUrl,
          { method: 'GET', headers: authorization(apiKey), signal },
          Math.max(1000, Math.min(60_000, deadline - Date.now())),
        );
      } catch (error) {
        if (error instanceof ErrorClass && error.code === 'UPSTREAM_HTTP_ERROR') {
          throw fail(
            'UPSTREAM_RESPONSE_INVALID',
            `轮询 ${job.pollUrl} 失败：${error.details || error.message}`,
            502,
            false,
            `上游先回了异步任务记录（${describePayload(payload)}），但轮询任务状态失败：${error.message}。`
              + '请让中转站改成同步返回，或提供轮询地址',
          );
        }
        throw error;
      }
      latest = status;
      if (findImageItems(status)?.length) return status;
      const failed = asyncJobFailure(status);
      if (failed) throw jobFailed(failed);
    }
    throw fail('UPSTREAM_TIMEOUT', `等上游的异步任务超时；最后一次状态：${describePayload(latest)}`, 504, true);
  }

  /* named5xx：中转自己回的 5xx 里没写上游状态码、但点了这几个参数的名说不认，也算（只给图生图里的
     response_format 用：一句「unknown parameter response_format」说的就是没开始画）。 */
  function detectCompatibilityRetry(error, body = {}, { named5xx = [] } = {}) {
    if (!(error instanceof ErrorClass) || error.code !== 'UPSTREAM_HTTP_ERROR') return null;
    const details = String(error.details || '');
    const status = error.upstreamStatus ?? error.status;
    /* 400 / 422 是上游在画之前就拒了。中转自己回的 5xx 只有正文里写明上游是 400 / 422 时才算；
       别的 5xx 上游可能已经开始画了，不重试。 */
    const serverError = status >= 500 && status < 600;
    const rejectedUpFront = [400, 422].includes(status) || (serverError && EMBEDDED_REJECTION_STATUS.test(details));
    if (!rejectedUpFront && !(serverError && named5xx.length)) return null;
    if (!PARAMETER_INCOMPATIBLE.test(details)
      || MODERATION_PATTERN.test(details)
      || NEVER_RETRY_REASON.test(details)) return null;
    const adjustedParameters = SMART_RETRY_PARAMETERS
      .filter(([name, pattern]) => Object.hasOwn(body, name) && pattern.test(details))
      .filter(([name]) => rejectedUpFront || named5xx.includes(name))
      .map(([name]) => name);
    if (!adjustedParameters.length) return null;
    return retryNotice(adjustedParameters);
  }

  /* step：这是这次生成里第几次去掉参数重发（图生图里最多两次，见 generateImages）。 */
  function retryNotice(adjustedParameters, step = 1) {
    return {
      attempted: true,
      adjustedParameters,
      reason: `${adjustedParameters.join('、')} 参数不兼容`,
      /* 画着的卡片上显示的那句。不是报错：这条线路不认这个参数，去掉重发一次就行。 */
      message: `这条线路不认 ${adjustedParameters.join('、')} 参数，已去掉，正在重试（${step}/${step}）`,
    };
  }

  function rejectsResponseFormat(error) {
    return Boolean(detectCompatibilityRetry(error, { response_format: 'b64_json' })
      ?.adjustedParameters.includes('response_format'));
  }

  /* 带参考图（图生图）走 /v1/images/edits：multipart 表单，图片文件加上和生图一样的那几个字段。
     response_format 照预设发（默认 b64_json）。2.8.1 之前模型名以 gpt-image 开头就不发，因为官方接口这类模型
     的图生图不收它、只回 base64；可中转不一定，有的渠道不说要 b64_json 就只回一个链接，浏览器下载不了，
     图画好了却丢了。线路点名不认它时，generateImages 会去掉重发，不用人管。
     高保真（input_fidelity: high）按预设开关发。先算出字段对象（重试要按字段名删），再装进表单。 */
  function buildEditFields({ preset, prompt, parameters = {} }) {
    const fields = buildRequestBody({ preset, prompt, parameters });
    if (preset.referenceFidelity === 'high') fields.input_fidelity = 'high';
    return fields;
  }

  function buildEditForm(fields, references = []) {
    const form = new FormData();
    references.forEach((reference, index) => {
      const mimeType = reference.mimeType || reference.blob?.type || 'image/png';
      const blob = reference.blob instanceof Blob
        ? reference.blob
        : new Blob([reference.bytes], { type: mimeType });
      const name = reference.name || `reference-${index + 1}.${mimeType.split('/')[1] || 'png'}`;
      form.append(references.length > 1 ? 'image[]' : 'image', blob, name);
    });
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined || value === null) continue;
      form.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
    }
    return form;
  }

  /* 标签 quality → 默认质量（选「不发送」则不发）→「额外请求参数 JSON」最后覆盖。
     默认请求 b64_json 内嵌返回：很多中转站会把图片转成图床 URL，浏览器再去拉那张图时
     常被 CORS 或跳转拦下（尤其手机）。内嵌返回跳过这一步。「额外请求参数 JSON」可覆盖。 */
  function buildRequestBody({ preset, prompt, parameters = {} }) {
    const body = { model: preset.selectedModel, prompt };
    if (preset.sendSize) body.size = normalizeImageSize(parameters.size || preset.defaultSize);
    if (preset.sendQuality) body.quality = parameters.quality || preset.defaultQuality;
    if (preset.sendN) body.n = parameters.count || preset.defaultCount;
    const responseFormat = normalizeResponseFormat(preset.responseFormat);
    if (responseFormat) body.response_format = responseFormat;
    Object.assign(body, preset.extraBody || {}, parameters.extraBody || {});
    body.model = preset.selectedModel;
    body.prompt = prompt;
    if ('size' in body) body.size = normalizeImageSize(body.size);
    return body;
  }

  async function generateImages({
    preset,
    apiKey,
    prompt,
    parameters = {},
    settings = {},
    signal,
    onCompatibilityRetry,
    onAsyncJob,
    /* 生成步骤：每发一次请求叫 onStage('request')，线路回了成功的响应头叫 onStage('response')。
       这两个时刻之间线路是在排队还是在画，浏览器看不到。 */
    onStage,
    references = [],
  }) {
    if (!preset.baseUrl) throw fail('PRESET_NOT_CONFIGURED');
    if (!apiKey) throw fail('API_KEY_MISSING');
    if (!preset.selectedModel) throw fail('MODEL_NOT_SELECTED');
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT_LENGTH) {
      throw fail('VALIDATION_FAILED', `提示词必须为 1-${MAX_PROMPT_LENGTH} 个字符`);
    }
    const withReferences = Array.isArray(references) && references.length > 0;
    const endpoint = normalizeEndpoint(
      preset.baseUrl,
      withReferences ? (preset.editsPath || '/v1/images/edits') : preset.generationPath,
    );
    validateEndpoint(endpoint, settings.allowHttp);
    const body = withReferences
      ? buildEditFields({ preset, prompt: prompt.trim(), parameters })
      : buildRequestBody({ preset, prompt: prompt.trim(), parameters });
    const onResponse = () => onStage?.('response');
    /* multipart 不自己写 Content-Type，边界由浏览器填。 */
    const request = payloadBody => {
      onStage?.('request');
      return fetchJson(endpoint, withReferences
        ? { method: 'POST', headers: authorization(apiKey), body: buildEditForm(payloadBody, references), signal, onResponse }
        : {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authorization(apiKey) },
          body: JSON.stringify(payloadBody),
          signal,
          onResponse,
        }, preset.timeoutMs);
    };
    /* 线路点名说不认某个参数（上游在画之前就拒了，不花钱）：去掉重发。两种，各最多一次：
       - 智能重试（看开关）：报错里点了名的那些参数一起去掉。
       - 图生图里的 response_format（不看开关，也不占智能重试那一次）：这是画笺照预设加上的要求，
         官方接口的 gpt-image 图生图就不收它；线路说不认，去掉就是，不该让人为它去开开关或改预设。
       所以图生图最多发三次（两个参数先后被拒），普通生图照旧最多两次。 */
    let payload;
    let current = body;
    let retry = null;
    let smartUsed = false;
    for (;;) {
      try {
        payload = await request(current);
        break;
      } catch (error) {
        const attach = () => {
          if (retry && error && typeof error === 'object') error.compatibilityRetry = retry;
          return error;
        };
        if (signal?.aborted) throw attach();
        const named = detectCompatibilityRetry(error, current, { named5xx: withReferences ? ['response_format'] : [] })
          ?.adjustedParameters || [];
        const strict = detectCompatibilityRetry(error, current)?.adjustedParameters || [];
        /* 去掉之后请求里就没有它了，不会被认成「又被点名」，所以这一条自然只发生一次。 */
        const format = withReferences && named.includes('response_format') ? ['response_format'] : [];
        const smart = settings.enableSmartRetry && !smartUsed ? strict.filter(name => !format.includes(name)) : [];
        const dropped = [...format, ...smart];
        if (!dropped.length) throw attach();
        if (smart.length) smartUsed = true;
        current = { ...current };
        for (const parameter of dropped) delete current[parameter];
        retry = retryNotice([...(retry?.adjustedParameters || []), ...dropped], retry ? 2 : 1);
        console.info('[画笺] 兼容重试', retry.reason);
        await onCompatibilityRetry?.(retry);
        if (signal?.aborted) throw signal.reason || fail('UPSTREAM_TIMEOUT', '请求已取消', 504, true);
      }
    }
    payload = await settleAsyncJob(payload, { endpoint, apiKey, timeoutMs: preset.timeoutMs, signal, onAsyncJob });
    return parseImageResponse(payload);
  }

  async function listModels({ preset, apiKey, settings = {}, signal }) {
    if (!preset.baseUrl) throw fail('PRESET_NOT_CONFIGURED');
    if (!apiKey) throw fail('API_KEY_MISSING');
    const endpoint = normalizeEndpoint(preset.baseUrl, preset.modelsPath);
    validateEndpoint(endpoint, settings.allowHttp);
    const payload = await fetchJson(endpoint, {
      method: 'GET',
      headers: authorization(apiKey),
      signal,
    }, Math.min(preset.timeoutMs, 60_000));
    return parseModelsResponse(payload);
  }

  return {
    normalizeEndpoint,
    validateEndpoint,
    parseImageResponse,
    parseModelsResponse,
    mapStatus,
    fetchJson,
    detectCompatibilityRetry,
    rejectsResponseFormat,
    buildRequestBody,
    buildEditFields,
    buildEditForm,
    asyncJobOf,
    settleAsyncJob,
    generateImages,
    listModels,
  };
}
