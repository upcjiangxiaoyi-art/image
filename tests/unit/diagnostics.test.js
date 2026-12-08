/* 2.8.0 设置页「复制诊断信息」：把排查要看的东西写成一段文字。这里测那段文字本身。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDiagnostics, hostOf, DIAGNOSTIC_ATTEMPTS } from '../../src/ui/pages/settings/diagnostics.js';

const NOW = new Date('2026-11-18T06:03:22.000Z');
const HOUR = 3_600_000;

function fixture(overrides = {}) {
  return {
    version: '2.8.0',
    now: NOW,
    offsetMinutes: 480,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) Safari/605.1.15',
    viewport: '390 × 664',
    mode: 'direct',
    settings: { enabled: true, autoGenerate: true, enableSmartRetry: false, enableAutoFallback: false, enableErrorPopup: true, enablePromptOverrideRegenerate: false, generationProvider: 'openai', backupPresetId: 'p2' },
    presets: [
      {
        id: 'p1', name: '港', baseUrl: 'https://user:secret@relay.example:8443/proxy/v1?token=sk-in-url', selectedModel: 'gpt-image-2.5-sunburst',
        generationPath: '/v1/images/generations', editsPath: '/v1/images/edits', defaultSize: '1024x1792', defaultQuality: 'max', defaultCount: 1,
        responseFormat: 'b64_json', timeoutMs: 3_600_000, hasApiKey: true, apiKeyMask: 'sk-••••abcd', extraBody: { background: 'opaque', moderation: 'low' },
      },
      { id: 'p2', name: 'FluxPort 备用', baseUrl: 'https://flux.example', selectedModel: 'flux', hasApiKey: false },
    ],
    activePresetId: 'p1',
    references: { active: { name: '港哥', count: 2, useReferences: true, fidelity: 'high' }, total: 2 },
    storage: {
      gallery: { mode: 'segmented', segments: 82, records: 1012, migrating: false, error: '' },
      attempts: { mode: 'segmented', segments: 24, records: 1873, migrating: false, error: '' },
    },
    lineMemory: [
      { line: 'p1|https://relay.example|/v1/images/edits|gpt-image-2.5-sunburst', parameter: 'input_fidelity', learnedAt: NOW.getTime() - 3 * HOUR, expiresAt: NOW.getTime() + 21 * HOUR },
    ],
    attempts: [
      {
        attemptId: 'a2', status: 'failed', requestMode: 'manual', provider: 'openai', presetId: 'p1', presetNameSnapshot: '港', model: 'gpt-image-2.5-sunburst',
        parameters: { size: '1024x1792' }, qualitySnapshot: 'max', references: ['user/images/refs/1.png', 'user/images/refs/2.png'],
        createdAt: '2026-11-18T06:01:10.000Z', completedAt: '2026-11-18T06:01:22.000Z',
        errorCode: 'UPSTREAM_HTTP_ERROR', errorMessage: '上游生图请求失败（HTTP 502）：status_code=400,\n 当前服务尚未接入 input_fidelity 参数',
        compatibilityRetry: { attempted: true, adjustedParameters: ['input_fidelity'] },
        promptSnapshot: '绝对不能出现在诊断信息里的提示词',
      },
      {
        attemptId: 'a1', status: 'succeeded', requestMode: 'auto', provider: 'openai', presetId: 'p1', presetNameSnapshot: '港', model: 'gpt-image-2.5-sunburst',
        parameters: { size: '1024x1792' }, qualitySnapshot: 'max', resultIds: ['r1'],
        createdAt: '2026-11-18T05:40:00.000Z', completedAt: '2026-11-18T05:42:44.000Z',
        compatibilityRetry: { attempted: false, remembered: true, adjustedParameters: ['response_format'] },
      },
    ],
    ...overrides,
  };
}

test('一份完整的诊断信息长什么样', () => {
  assert.equal(buildDiagnostics(fixture()), [
    '画笺诊断信息',
    '版本：2.8.0',
    '时间：2026-11-18 14:03:22（UTC+8）',
    '浏览器：Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) Safari/605.1.15',
    '窗口：390 × 664',
    '运行模式：免服务端直连',
    '引擎：GPT / OpenAI',
    '',
    '【开关】',
    '扩展 开 · 自动生图 开 · 智能重试 关 · 自动换备用线路 关 · 报错弹窗 开 · 调整后重绘 关 · 存成 JPEG 关',
    '',
    '【当前预设】港',
    '地址：relay.example:8443',
    '模型：gpt-image-2.5-sunburst',
    '路径：生图 /v1/images/generations · 图生图 /v1/images/edits',
    '默认：尺寸 1024x1792 · 质量 max · 数量 1 · 返回格式 b64_json · 超时 3600 秒',
    'API Key：已填',
    '额外请求参数：background、moderation',
    '备用线路：FluxPort 备用',
    '其他预设：FluxPort 备用',
    '',
    '【参考图组】',
    '这次出图用的：港哥（2 张 · 自动带上 · 高保真）',
    '一共 2 组',
    '',
    '【数据文件】',
    '画廊索引：已拆成 82 份小文件，共 1012 张图的记录',
    '生成记录：已拆成 24 份小文件，共 1873 条',
    '',
    '【线路记忆】',
    '港 · 图生图 · gpt-image-2.5-sunburst：不带 input_fidelity（还记 21 小时）',
    '',
    '【最近 2 次生成】（最新的在前）',
    '1. 11-18 14:01:10 失败 · 手动 · GPT · 港 · gpt-image-2.5-sunburst · 1024x1792 · 质量 max · 用时 12 秒 · 参考图 2 张',
    '   原因：[UPSTREAM_HTTP_ERROR] 上游生图请求失败（HTTP 502）：status_code=400, 当前服务尚未接入 input_fidelity 参数',
    '   回退：重试时去掉了 input_fidelity',
    '2. 11-18 13:40:00 成功 · 自动 · GPT · 港 · gpt-image-2.5-sunburst · 1024x1792 · 质量 max · 用时 2 分 44 秒 · 出图 1 张',
    '   回退：一开始就没带 response_format（记着这条线路不认）',
  ].join('\n'));
});

test('不该出现的东西一样都没有：密钥、地址里主机名以外的部分、提示词、参考图路径、额外参数的值', () => {
  const text = buildDiagnostics(fixture());
  for (const secret of ['secret', 'sk-in-url', 'sk-••••abcd', '/proxy/v1', 'token=', 'user:', '绝对不能出现', 'refs/1.png', 'opaque']) {
    assert.equal(text.includes(secret), false, secret);
  }
  assert.equal(hostOf('https://user:secret@relay.example:8443/proxy/v1?token=x'), 'relay.example:8443');
  assert.equal(hostOf(''), '没填');
  assert.equal(hostOf('relay.example/v1'), '写得不对');
});

test('各种状态和缺项：NovelAI、增强模式、不发送的参数、没有记录、读不到的块不写', () => {
  const nai = buildDiagnostics(fixture({
    settings: { generationProvider: 'novelai', enabled: true },
    novelAi: { baseUrl: '', model: 'nai-diffusion-4-5-full', hasApiKey: false, artistPresetName: '纯爱二号' },
    attempts: [{
      attemptId: 'n1', status: 'interrupted', requestMode: 'reroll', provider: 'novelai', artistPresetNameSnapshot: '纯爱二号', model: 'nai-diffusion-4-5-full',
      parameters: { size: '832x1216' }, createdAt: '2026-11-18T05:00:00.000Z', statusMessage: '主线路失败，已换备用线路',
    }],
    lineMemory: [],
  }));
  assert.match(nai, /引擎：NovelAI/);
  assert.match(nai, /【当前配置】NovelAI\n地址：官方接口\n模型：nai-diffusion-4-5-full\nToken：没填\n画师串：纯爱二号/);
  assert.equal(nai.includes('【当前预设】'), false);
  assert.equal(nai.includes('【参考图组】'), false, 'NAI 没有参考图');
  assert.match(nai, /【线路记忆】\n没有（没有哪条线路被记着不认某个参数）/);
  assert.match(nai, /1\. 11-18 13:00:00 被中断 · reroll · NAI · 画师串 纯爱二号 · nai-diffusion-4-5-full · 832x1216\n {3}状态：主线路失败，已换备用线路/);

  const server = buildDiagnostics(fixture({ mode: 'server', storage: null, lineMemory: null, attempts: null, references: null }));
  assert.match(server, /运行模式：增强模式（Server Plugin）/);
  for (const heading of ['【数据文件】', '【线路记忆】', '【最近', '【参考图组】']) assert.equal(server.includes(heading), false, heading);

  const bare = fixture();
  Object.assign(bare.presets[0], { sendSize: false, sendQuality: false, sendN: false, responseFormat: '', extraBody: {}, hasApiKey: false, baseUrl: '' });
  bare.settings.backupPresetId = '';
  bare.references = { active: null, total: 0 };
  bare.attempts = [];
  const text = buildDiagnostics(bare);
  assert.match(text, /地址：没填/);
  assert.match(text, /默认：尺寸 不发送 · 质量 不发送 · 数量 不发送 · 返回格式 不发送 · 超时 3600 秒/);
  assert.match(text, /API Key：没填\n额外请求参数：没有\n备用线路：不用/);
  assert.match(text, /这次出图用的：不带参考图\n一共 0 组/);
  assert.match(text, /【最近的生成】\n还没有生成记录/);
});

test('只列最近 8 次；报错太长截到 400 字并写明原来多长；时区不是整点也写得对', () => {
  const attempts = Array.from({ length: 12 }, (_, index) => ({
    attemptId: `a${index}`, status: 'failed', requestMode: 'auto', provider: 'openai', presetNameSnapshot: '港',
    createdAt: new Date(NOW.getTime() - index * 60_000).toISOString(),
    errorMessage: index === 0 ? `开头${'很长'.repeat(400)}` : '短的',
  }));
  const text = buildDiagnostics(fixture({ attempts, offsetMinutes: -210 }));
  assert.equal(DIAGNOSTIC_ATTEMPTS, 8);
  assert.match(text, /【最近 8 次生成】/);
  assert.equal((text.match(/^\d+\. /gm) || []).length, 8);
  assert.equal(text.includes('9. '), false);
  const reason = text.split('\n').find(line => line.includes('开头'));
  assert.equal(reason.length < 440, true);
  assert.match(reason, /…（共 802 字）$/);
  assert.match(text, /时间：2026-11-18 02:33:22（UTC-3:30）/);
});

test('2.12.0 诊断信息里每次生成多一行「步骤」：每一步花了多久、断在哪一步；老记录没有就不写', () => {
  const base = { requestMode: 'manual', provider: 'openai', presetNameSnapshot: '港', createdAt: '2026-11-18T06:00:00.000Z' };
  const text = buildDiagnostics(fixture({
    lineMemory: [],
    attempts: [
      { ...base, status: 'failed', completedAt: '2026-11-18T06:03:04.000Z', errorCode: 'DIRECT_FETCH_BLOCKED', errorMessage: '下载不了', stage: 'download', stageLog: [['prepare', 0], ['wait', 400], ['receive', 122_000], ['download', 124_000]] },
      { ...base, status: 'succeeded', completedAt: '2026-11-18T06:01:05.000Z', stage: 'done', stageLog: [['prepare', 0], ['wait', 1_000], ['receive', 61_000], ['save', 63_000]] },
      { ...base, status: 'failed', completedAt: '2026-11-18T06:00:34.000Z', errorMessage: '上游 502', stage: 'wait', stageLog: [['prepare', 0], ['wait', 200]] },
      { ...base, status: 'failed', completedAt: '2026-11-18T06:00:34.000Z', errorMessage: '老记录' },
      { ...base, status: 'generating', stage: 'wait', stageLog: [['prepare', 0], ['wait', 300]] },
    ],
  }));
  const lines = text.split('\n').filter(line => line.startsWith('   步骤：'));
  assert.deepEqual(lines, [
    '   步骤：发请求 0 秒 → 等线路 2 分 02 秒 → 收图 2 秒 → 下载 1 分 00 秒（断在这一步）',
    '   步骤：发请求 1 秒 → 等线路 1 分 00 秒 → 收图 2 秒 → 存酒馆 2 秒',
    '   步骤：发请求 0 秒 → 等线路 34 秒（断在这一步）',
    '   步骤：发请求 0 秒 → 等线路（还在这一步）',
  ]);
});

test('2.15.0 诊断信息里写着有几张图留在这台设备上、多大、多久了；某次生成留了图也标出来；没有就写没有，老接口没给就不写这一块', () => {
  const text = buildDiagnostics(fixture({
    heldImages: [
      { count: 1, byteSize: 3_250_000, at: NOW.getTime() - 2 * HOUR },
      { count: 2, byteSize: 6_100_000, at: NOW.getTime() - 30 * HOUR },
    ],
    attempts: [{
      attemptId: 'a9', status: 'failed', requestMode: 'manual', provider: 'openai', presetNameSnapshot: '港', model: 'gpt-image-2.5-sunburst',
      parameters: { size: '1024x1792' }, createdAt: '2026-11-18T06:01:10.000Z', completedAt: '2026-11-18T06:03:10.000Z',
      errorCode: 'LOCAL_SAVE_FAILED', errorMessage: '图已经拿到，但没能传进酒馆', heldImages: 1,
    }],
  }));
  assert.match(text, /【留在这台设备上的图】\n2 次生成、共 3 张，约 8\.9 MB/);
  assert.match(text, /1 张 · 3\.1 MB · 2 小时前/);
  assert.match(text, /2 张 · 5\.8 MB · 1 天前/);
  assert.match(text, /图留在设备上 1 张/);
  assert.match(buildDiagnostics(fixture({ heldImages: [] })), /【留在这台设备上的图】\n没有/);
  assert.equal(buildDiagnostics(fixture()).includes('留在这台设备上的图'), false);
});

test('2.16.0 诊断信息里写着上传压缩在不在用、为什么停了；每次生成往酒馆传了多少、原图多大；「存成 JPEG」开没开', () => {
  const attempt = {
    attemptId: 'a9', status: 'succeeded', requestMode: 'manual', provider: 'openai', presetNameSnapshot: '港', model: 'gpt-image-2.5-sunburst',
    parameters: { size: '1024x1792' }, createdAt: '2026-11-18T06:01:10.000Z', completedAt: '2026-11-18T06:03:10.000Z', resultIds: ['r1'],
  };
  const withUpload = upload => buildDiagnostics(fixture({ attempts: [{ ...attempt, upload }] }));
  assert.match(withUpload({ bytes: 640_000, imageBytes: 3_250_000, gzip: true, jpeg: true }), /   上传：0\.6 MB（线路给的图 3\.1 MB · 转成了 JPEG · 压着传的）/);
  assert.match(withUpload({ bytes: 3_260_000, imageBytes: 3_250_000, gzip: true, jpeg: false }), /   上传：3\.1 MB（线路给的图 3\.1 MB · 压着传的）/);
  assert.match(withUpload({ bytes: 4_340_000, imageBytes: 3_250_000, gzip: false, jpeg: false }), /   上传：4\.1 MB（线路给的图 3\.1 MB）/);
  assert.equal(withUpload(undefined).includes('上传：'), false, '老记录没有就不写');

  const gzip = state => buildDiagnostics(fixture({ uploadGzip: { supported: true, proven: false, off: false, offAt: 0, reason: '', suspects: 0, ...state } }));
  assert.match(gzip({ proven: true }), /【上传压缩】\n在用（成过了）/);
  assert.match(gzip({}), /【上传压缩】\n在用（还没成过/);
  assert.match(gzip({ supported: false }), /【上传压缩】\n没用：这个浏览器压不了/);
  assert.match(
    gzip({ off: true, offAt: NOW.getTime() - 50 * HOUR, reason: '酒馆不认压缩（HTTP 415）' }),
    /【上传压缩】\n停用中：酒馆不认压缩（HTTP 415）（2 天前记下的，记三十天）/,
  );
  assert.equal(buildDiagnostics(fixture()).includes('上传压缩'), false, '老接口没给就不写这一块');

  assert.match(buildDiagnostics(fixture()), /存成 JPEG 关/);
  assert.match(buildDiagnostics(fixture({ settings: { ...fixture().settings, saveAsJpeg: true } })), /存成 JPEG 开/);
});

test('2.17.0 诊断信息里写着哪次生成的图是酒馆代为下载的；浏览器自己下的不写', () => {
  const attempt = {
    attemptId: 'a9', status: 'succeeded', requestMode: 'manual', provider: 'openai', presetNameSnapshot: '回', model: 'seedream-5-5',
    parameters: { size: '1024x1792' }, createdAt: '2026-11-18T06:01:10.000Z', completedAt: '2026-11-18T06:03:10.000Z', resultIds: ['r1'],
  };
  assert.match(buildDiagnostics(fixture({ attempts: [{ ...attempt, downloadVia: 'tavern' }] })), /   下载：图床不让浏览器直接下，是酒馆代为下载的/);
  assert.equal(buildDiagnostics(fixture({ attempts: [attempt] })).includes('酒馆代为下载'), false);
});
