/* 留在本机的图：图画好了、也收到了，却没能传进酒馆（网断了、太慢被掐掉）。
   钱已经花了，图不能丢。先放在这台设备的 IndexedDB 里：卡片照样把它显示出来，网好了点「再存一次」
   把它补传进酒馆，不重画、不扣钱。

   - 放在 IndexedDB、不放内存：手机的 Safari 切到后台再回来常会把页面重新载入，放内存里的就没了。
   - 不进酒馆的任何文件：它本来就是「传不上去」才留下的。
   - 不会越攒越多：只留最近几次生成的，放了一周的清掉；补存成功、卡片删掉时当场清。
   - 这台设备存不了（隐私模式、被禁用、存满了）就退回放在内存里，至少不刷新页面就还能补存；
     put 的返回值里 durable 说的就是「刷新以后还在不在」。
   - 分两个仓：meta 只记哪次生成、几张、多大、什么时候放的；data 才是图片字节。清理、列清单只读 meta，
     不把几十 MB 的图读进内存。
   - 每一步都有等待上限：有的手机浏览器的 IndexedDB 会卡住不回话。卡住了就当它存不了，退回内存，
     绝不让出图跟着卡住。 */

const DATABASE = 'stImageAtelier.held';
const META = 'meta';
const DATA = 'data';
export const HELD_MAX_ATTEMPTS = 6;
export const HELD_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/* 打开库、读写一次最多等多久。 */
export const HELD_TIMEOUT_MS = 5000;

/* 这台设备的 IndexedDB；有的环境连碰一下都会抛错。 */
export function deviceIndexedDb() {
  try {
    return globalThis.indexedDB || null;
  } catch {
    return null;
  }
}

function settle(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB 请求失败'));
  });
}

function finished(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('IndexedDB 事务失败'));
    transaction.onabort = () => reject(transaction.error || new Error('IndexedDB 事务被中止'));
  });
}

/* 等 promise，最多等 ms 毫秒；到点还没回话就当失败。 */
function limited(promise, ms, what) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what}超过 ${ms} 毫秒没有回话`)), ms);
    promise.then(
      value => { clearTimeout(timer); resolve(value); },
      error => { clearTimeout(timer); reject(error); },
    );
  });
}

const copyBytes = value => new Uint8Array(value instanceof ArrayBuffer ? value.slice(0) : new Uint8Array(value));

export function createHeldImages({
  indexedDB = deviceIndexedDb(),
  now = () => Date.now(),
  maxAttempts = HELD_MAX_ATTEMPTS,
  maxAgeMs = HELD_MAX_AGE_MS,
  timeoutMs = HELD_TIMEOUT_MS,
} = {}) {
  /* 存不进 IndexedDB 时顶上的那份：attemptId → { at, images: [{ mimeType, bytes }] }。 */
  const memory = new Map();
  let opening = null;

  /* 打不开就是 null，之后都走内存。 */
  function database() {
    if (!indexedDB) return Promise.resolve(null);
    if (!opening) {
      opening = new Promise(resolve => {
        let request;
        try {
          request = indexedDB.open(DATABASE, 1);
        } catch {
          resolve(null);
          return;
        }
        /* 一直不回话（有的 iOS 版本会这样）：当它存不了。 */
        const timer = setTimeout(() => resolve(null), timeoutMs);
        const answer = value => {
          clearTimeout(timer);
          resolve(value);
        };
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'attemptId' });
          if (!db.objectStoreNames.contains(DATA)) db.createObjectStore(DATA, { keyPath: 'attemptId' });
        };
        request.onsuccess = () => answer(request.result);
        request.onerror = () => answer(null);
        request.onblocked = () => answer(null);
      });
    }
    return opening;
  }

  const expired = at => !Number.isFinite(at) || now() - at >= maxAgeMs;

  /* 哪些该清：放太久的，和超出份数的那些最早的。 */
  function surplus(entries) {
    const alive = entries.filter(entry => !expired(entry.at)).sort((left, right) => right.at - left.at);
    const keep = new Set(alive.slice(0, maxAttempts).map(entry => entry.attemptId));
    return entries.filter(entry => !keep.has(entry.attemptId)).map(entry => entry.attemptId);
  }

  function pruneMemory() {
    const entries = [...memory].map(([attemptId, record]) => ({ attemptId, at: record.at }));
    for (const attemptId of surplus(entries)) memory.delete(attemptId);
  }

  async function writeDurable(db, attemptId, record, meta) {
    const transaction = db.transaction([META, DATA], 'readwrite');
    const done = finished(transaction);
    const metaStore = transaction.objectStore(META);
    const dataStore = transaction.objectStore(DATA);
    metaStore.put(meta);
    dataStore.put({ attemptId, images: record.images.map(image => ({ mimeType: image.mimeType, bytes: image.bytes.buffer })) });
    const entries = await settle(metaStore.getAll());
    for (const stale of surplus(entries)) {
      if (stale === attemptId) continue;
      metaStore.delete(stale);
      dataStore.delete(stale);
    }
    await done;
  }

  async function readMeta(db) {
    const transaction = db.transaction([META], 'readonly');
    return settle(transaction.objectStore(META).getAll());
  }

  return {
    /* 放一次生成的图。返回 { count, durable }：放了几张、刷新页面以后还在不在。 */
    async put(attemptId, images) {
      const usable = (images || [])
        .filter(image => image?.bytes?.byteLength > 0)
        .map(image => ({ mimeType: String(image.mimeType || 'image/png'), bytes: copyBytes(image.bytes) }));
      if (!attemptId || !usable.length) return { count: 0, durable: false };
      const record = { at: now(), images: usable };
      const meta = {
        attemptId,
        at: record.at,
        count: usable.length,
        byteSize: usable.reduce((sum, image) => sum + image.bytes.byteLength, 0),
      };
      const db = await database();
      if (db) {
        try {
          await limited(writeDurable(db, attemptId, record, meta), timeoutMs, '写入');
          memory.delete(attemptId);
          return { count: usable.length, durable: true };
        } catch (error) {
          console.warn('[画笺] 图没能留在这台设备的存储里，先放在内存里（刷新页面会丢）', error);
        }
      }
      memory.set(attemptId, record);
      pruneMemory();
      return { count: usable.length, durable: false };
    },

    /* 这次生成留着的图：[{ bytes, mimeType }]；没有、过期了就是空的。 */
    async get(attemptId) {
      if (!attemptId) return [];
      const local = memory.get(attemptId);
      if (local) {
        if (expired(local.at)) {
          memory.delete(attemptId);
          return [];
        }
        return local.images.map(image => ({ mimeType: image.mimeType, bytes: copyBytes(image.bytes) }));
      }
      const db = await database();
      if (!db) return [];
      try {
        return await limited((async () => {
          const transaction = db.transaction([META, DATA], 'readonly');
          const meta = await settle(transaction.objectStore(META).get(attemptId));
          if (!meta || expired(meta.at)) return [];
          const record = await settle(transaction.objectStore(DATA).get(attemptId));
          return (record?.images || [])
            .filter(image => image?.bytes?.byteLength > 0)
            .map(image => ({ mimeType: image.mimeType, bytes: copyBytes(image.bytes) }));
        })(), timeoutMs, '读取');
      } catch (error) {
        console.warn('[画笺] 读不出留在这台设备上的图', error);
        return [];
      }
    },

    /* 用不着了（补存成功、卡片删了）：清掉。 */
    async remove(attemptId) {
      if (!attemptId) return;
      memory.delete(attemptId);
      const db = await database();
      if (!db) return;
      try {
        await limited((async () => {
          const transaction = db.transaction([META, DATA], 'readwrite');
          const done = finished(transaction);
          transaction.objectStore(META).delete(attemptId);
          transaction.objectStore(DATA).delete(attemptId);
          await done;
        })(), timeoutMs, '清理');
      } catch (error) {
        console.warn('[画笺] 清理留在这台设备上的图失败', error);
      }
    },

    /* 现在留着哪些，最新的在前；诊断信息里用。只读清单，不读图片。 */
    async summary() {
      const rows = new Map();
      const db = await database();
      if (db) {
        try {
          for (const meta of await limited(readMeta(db), timeoutMs, '读清单')) {
            if (!expired(meta.at)) rows.set(meta.attemptId, { attemptId: meta.attemptId, count: meta.count, byteSize: meta.byteSize, at: meta.at });
          }
        } catch (error) {
          console.warn('[画笺] 读不出留在这台设备上的图的清单', error);
        }
      }
      for (const [attemptId, record] of memory) {
        if (expired(record.at)) continue;
        rows.set(attemptId, {
          attemptId,
          count: record.images.length,
          byteSize: record.images.reduce((sum, image) => sum + image.bytes.byteLength, 0),
          at: record.at,
        });
      }
      return [...rows.values()].sort((left, right) => right.at - left.at);
    },
  };
}
