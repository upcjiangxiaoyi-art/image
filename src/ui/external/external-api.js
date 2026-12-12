/* 给别的扩展用的入口（2.18.0）：globalThis.stImageAtelier。

   别的扩展（比如聊天里的「手机」面板）想让画笺替它出一张图时用：出图用的是画笺现在这套设置（当前引擎、
   当前 API 预设和密钥），可以点名带哪几组参考图。它不碰聊天、不建卡片、不进画廊，图片字节原样交回去，
   存在哪、怎么显示由调用方自己管。

   用法：
     const atelier = globalThis.stImageAtelier;
     if (atelier?.apiVersion >= 1) {
       const { sets, character } = atelier.referenceSets();
       const { images } = await atelier.generate({
         prompt: '……',
         ratio: 'portrait',              // 可省：square / portrait / landscape，按预设里的比例对应尺寸
         quality: 'high',                // 可省：不给就用预设默认画质
         referenceSets: ['character'],   // 可省：组 id，或 'character'（这个角色现在用的那组）
         referenceLimits: [2],         // 可省（2.20.0）：按组限制张数，先检查 supportsReferenceLimits
         preset: presetId,               // 可省（2.19.0）：点名用哪个 API 预设，见下
         signal,                         // 可省：AbortSignal
       });
       // images[0] = { bytes: Uint8Array, mimeType, extension }
     }

   2.19.0：可以点名用哪个 API 预设，不用画笺现在选的那个。先看 typeof atelier.presets === 'function'
   （2.18.0 没有，给了 preset 也不认）：
     const { presets, active, provider } = atelier.presets();   // presets: [{ id, name, model, size, quality }]
   点名的预设走 GPT 这边，不管画笺现在的引擎是什么；预设不在了就报错，不悄悄换成当前预设。

   apiVersion 只在不兼容的改动时加一；加字段不算。出错时抛 Error：message 是能直接给人看的一句话，
   code 是画笺的错误码（API_KEY_MISSING、UPSTREAM_HTTP_ERROR……），details 是上游回的原话。 */
export const EXTERNAL_API_VERSION = 1;

function readable(error) {
  const message = String(error?.message || '生图请求失败');
  const details = String(error?.details || '').trim();
  const text = details && !message.includes(details) ? `${message}：${details.slice(0, 300)}` : message;
  const wrapped = new Error(text);
  wrapped.name = error?.name || 'Error';
  wrapped.code = error?.code || '';
  wrapped.details = details;
  wrapped.cause = error;
  return wrapped;
}

export function createExternalApi({ api, version }) {
  return Object.freeze({
    apiVersion: EXTERNAL_API_VERSION,
    version: String(version || ''),
    supportsReferenceLimits: true,
    /* { sets: [{ id, name, count, useReferences }], character: 这个角色现在用的那组的 id 或 '' } */
    referenceSets() {
      return api.externalReferenceSets();
    },
    /* { presets: [{ id, name, model, size, quality }], active: 画笺现在选的预设 id, provider: 现在的引擎 } */
    presets() {
      return api.externalPresets();
    },
    /* { images: [{ bytes, mimeType, extension }], provider, presetName, model, size, references: [每组带了几张] } */
    async generate(input = {}) {
      try {
        return await api.generateExternal({
          prompt: input.prompt,
          ratio: input.ratio,
          quality: input.quality,
          referenceSets: input.referenceSets,
          ...(Array.isArray(input.referenceLimits) ? { referenceLimits: input.referenceLimits } : {}),
          preset: input.preset,
          signal: input.signal,
        });
      } catch (error) {
        /* 取消的原样抛出去：调用方靠 AbortError 认。 */
        if (input.signal?.aborted) throw error;
        throw readable(error);
      }
    },
  });
}

export function installExternalApi(target, { api, version }) {
  const external = createExternalApi({ api, version });
  target.stImageAtelier = external;
  return external;
}
