/* 传进酒馆前先压一下（2.16.0）。
   图是转成 base64 文字、包在 JSON 里传给酒馆的，比图本身大三分之一。gzip 压一下基本回到图本身的大小：
   手机少传四分之一，这一步最吃上行网速。酒馆收请求的那一层认 gzip，会自己解开，存下来的文件一字节不差。

   压缩不能反过来害得传不上去，所以：
   - 这台设备压不了（老浏览器没有 CompressionStream）、压的时候出错或卡住：不压，照老样子传。
   - 酒馆（或中间哪一层）明确不认：当场不压再传一遍；不压就成了，记下来，三十天内不再压。
   - 还没成过一次时，最后一遍重传不压：万一是压缩害的，这一遍还能上去。这样的事有过两回就停用三十天。
   - 记在这台设备的 localStorage 里：手机切后台回来页面常被重新载入，只放内存里的会忘。
     只是一份「少走弯路」的记录，丢了、存不了都不要紧。 */
import { deviceStorage } from './line-memory.js';

export const UPLOAD_GZIP_KEY = 'stImageAtelier.uploadGzip';
/* 请求体不到这么多字的不压：省不下多少。图都远比这个大。 */
export const UPLOAD_GZIP_MIN_CHARS = 32 * 1024;
export const UPLOAD_GZIP_OFF_MS = 30 * 24 * 60 * 60 * 1000;
/* 压一次最多等多久。几 MB 的图正常只要零点几秒。 */
export const UPLOAD_GZIP_TIMEOUT_MS = 5000;
const SUSPECT_LIMIT = 2;

/* 这台设备的 gzip：text => Promise<Uint8Array>；没有 CompressionStream 就是 null。 */
export function deviceGzip() {
  let Stream;
  try {
    Stream = globalThis.CompressionStream;
  } catch {
    Stream = null;
  }
  if (typeof Stream !== 'function' || typeof globalThis.Response !== 'function') return null;
  return async text => {
    const stream = new Stream('gzip');
    const writer = stream.writable.getWriter();
    /* 写的一头不等：读的一头在下面才开始读，先等写完会互相卡住。出错从读的那头冒出来。 */
    writer.write(new TextEncoder().encode(text)).catch(() => {});
    writer.close().catch(() => {});
    return new Uint8Array(await new Response(stream.readable).arrayBuffer());
  };
}

const EMPTY = Object.freeze({ proven: false, suspects: 0, offAt: 0, reason: '' });

export function createUploadGzip({
  storage = deviceStorage(),
  now = () => Date.now(),
  compress = deviceGzip(),
  minChars = UPLOAD_GZIP_MIN_CHARS,
  offMs = UPLOAD_GZIP_OFF_MS,
  timeoutMs = UPLOAD_GZIP_TIMEOUT_MS,
  key = UPLOAD_GZIP_KEY,
} = {}) {
  /* 本机存不了时顶上的那份。 */
  let fallback = { ...EMPTY };
  let storageWorks = Boolean(storage);

  function read() {
    if (!storageWorks) return fallback;
    try {
      const data = JSON.parse(storage.getItem(key) || 'null');
      if (!data || typeof data !== 'object') return { ...EMPTY };
      return {
        proven: data.proven === true,
        suspects: Number.isFinite(data.suspects) ? Math.max(0, data.suspects) : 0,
        offAt: Number.isFinite(data.offAt) ? data.offAt : 0,
        reason: typeof data.reason === 'string' ? data.reason.slice(0, 80) : '',
      };
    } catch {
      /* 读不了、存的东西坏了：用这次打开页面期间记着的。 */
      return fallback;
    }
  }

  function write(state) {
    fallback = state;
    if (!storageWorks) return;
    try {
      storage.setItem(key, JSON.stringify(state));
    } catch {
      storageWorks = false;
    }
  }

  /* 停用还没到期；钟被往回拨了一大截（记下的时刻在三十天以后）的也不算。 */
  const off = state => state.offAt > 0 && Math.abs(now() - state.offAt) < offMs;
  const turnOff = reason => write({ proven: false, suspects: 0, offAt: now(), reason: String(reason || '').slice(0, 80) });

  return {
    /* 这一遍要不要压。chars：请求体多少字；round / total：第几遍、一共最多几遍。 */
    wanted({ chars = 0, round = 1, total = 1 } = {}) {
      if (!compress || chars < minChars) return false;
      const state = read();
      if (off(state)) return false;
      if (!state.proven && round > 1 && round >= total) return false;
      return true;
    },

    /* 压一份请求体。压不了、出错、卡住都返回 null（照老样子传），并且先不再压。 */
    async pack(text) {
      if (!compress) return null;
      let timer;
      try {
        const packed = await Promise.race([
          Promise.resolve().then(() => compress(text)),
          new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`超过 ${timeoutMs} 毫秒没压完`)), timeoutMs);
          }),
        ]);
        if (!(packed instanceof Uint8Array) || !packed.byteLength) throw new Error('压出来是空的');
        return packed;
      } catch (error) {
        console.warn('[画笺] 上传前压缩没成，这次照原样传', error);
        turnOff('这台设备压缩时出错');
        return null;
      } finally {
        clearTimeout(timer);
      }
    },

    /* 压着传成了。 */
    worked() {
      const state = read();
      if (state.proven && !state.suspects && !state.offAt) return;
      write({ proven: true, suspects: 0, offAt: 0, reason: '' });
    },

    /* 酒馆明确不认压缩（压着被拒、不压就成了）。 */
    refused(reason) {
      turnOff(reason || '酒馆不认压缩');
    },

    /* 以前成过，这回压着每一遍都没传上去：不再当它「成过」，下回最后一遍又会不压着传。
       只是网不好的话，下回压着一成就又算数；真是压缩出了事（比如中间换了一层代理），两回之内就会停用。 */
    faltered() {
      const state = read();
      if (state.proven) write({ ...state, proven: false });
    },

    /* 压着几遍都没传上去、最后不压一遍就上去了：记一回。可能只是网不好，有过两回才停用。 */
    doubted() {
      const state = read();
      const suspects = state.suspects + 1;
      if (suspects >= SUSPECT_LIMIT) turnOff('压着传不上去，不压就传上去了');
      else write({ ...state, suspects });
    },

    /* 诊断信息用。 */
    status() {
      const state = read();
      return {
        supported: Boolean(compress),
        proven: state.proven,
        off: off(state),
        offAt: state.offAt,
        reason: off(state) ? state.reason : '',
        suspects: state.suspects,
      };
    },
  };
}
