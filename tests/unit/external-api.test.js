import test from 'node:test';
import assert from 'node:assert/strict';
import { createExternalApi, EXTERNAL_API_VERSION, installExternalApi } from '../../src/ui/external/external-api.js';

test('2.18.0 入口挂在 stImageAtelier 上：带接口版本和画笺版本，对象不能被改', () => {
  const target = {};
  const external = installExternalApi(target, { api: {}, version: '2.18.0' });
  assert.equal(target.stImageAtelier, external);
  assert.equal(external.apiVersion, EXTERNAL_API_VERSION);
  assert.equal(external.version, '2.18.0');
  assert.ok(Object.isFrozen(external));
});

test('2.18.0 generate 只把认识的字段交给画笺，结果原样交回', async () => {
  const calls = [];
  const result = { images: [{ bytes: new Uint8Array([1]), mimeType: 'image/png', extension: 'png' }] };
  const external = createExternalApi({
    api: { generateExternal: async input => { calls.push(input); return result; } },
    version: '2.18.0',
  });
  const signal = new AbortController().signal;
  const got = await external.generate({
    prompt: '一只兔子', ratio: 'portrait', quality: 'high', referenceSets: ['character'], preset: 'preset-phone', signal,
    tagId: '想混进聊天的', apiKey: '想自己带密钥',
  });
  assert.equal(got, result);
  assert.deepEqual(calls, [{
    prompt: '一只兔子', ratio: 'portrait', quality: 'high', referenceSets: ['character'], preset: 'preset-phone', signal,
  }]);
});

test('2.18.0 出错时抛一句能直接给人看的话：带上上游的原话和错误码；取消的原样抛', async () => {
  const upstream = Object.assign(new Error('上游服务错误'), { code: 'UPSTREAM_HTTP_ERROR', details: 'HTTP 500: boom' });
  const external = createExternalApi({ api: { generateExternal: async () => { throw upstream; } }, version: '2.18.0' });
  await assert.rejects(external.generate({ prompt: 'x' }), error => {
    assert.equal(error.message, '上游服务错误：HTTP 500: boom');
    assert.equal(error.code, 'UPSTREAM_HTTP_ERROR');
    assert.equal(error.cause, upstream);
    return true;
  });
  const said = Object.assign(new Error('画笺的总开关关着，先在画笺里打开'), { code: 'VALIDATION_FAILED', details: '画笺关着' });
  const off = createExternalApi({ api: { generateExternal: async () => { throw said; } }, version: '2.18.0' });
  await assert.rejects(off.generate({ prompt: 'x' }), /画笺的总开关关着，先在画笺里打开：画笺关着/);

  const controller = new AbortController();
  const abort = new DOMException('aborted', 'AbortError');
  const cancelled = createExternalApi({
    api: { generateExternal: async () => { controller.abort(); throw abort; } },
    version: '2.18.0',
  });
  await assert.rejects(cancelled.generate({ prompt: 'x', signal: controller.signal }), error => error === abort);
});

test('2.18.0 referenceSets 交回参考图组清单', () => {
  const overview = { sets: [{ id: 'a', name: '港哥', count: 2, useReferences: true }], character: 'a' };
  const external = createExternalApi({ api: { externalReferenceSets: () => overview }, version: '2.18.0' });
  assert.deepEqual(external.referenceSets(), overview);
});

test('2.19.0 presets 交回 API 预设清单', () => {
  const overview = { presets: [{ id: 'p1', name: '手机', model: 'gpt-image-1-mini', size: '1024x1024', quality: 'low' }], active: 'p0', provider: 'openai' };
  const external = createExternalApi({ api: { externalPresets: () => overview }, version: '2.19.0' });
  assert.deepEqual(external.presets(), overview);
});

test('2.20.0 外部调用可以明确按组限张，保留零，不透传无关字段', async () => {
  const api = createExternalApi({ api: { generateExternal: async input => input } });
  assert.equal(api.supportsReferenceLimits, true);
  const input = await api.generate({ referenceSets: ['a', 'b', 'c'], referenceLimits: [2, 0, 2], secret: true });
  assert.deepEqual(input.referenceLimits, [2, 0, 2]);
  assert.equal('secret' in input, false);
});
