/* 2.16.0 传进酒馆前先压一下（src/ui/api/upload-gzip.js）：图是转成 base64 文字再传的，比图本身大三分之一；
   gzip 压一下基本回到图本身的大小，手机少传四分之一。压了酒馆不认、中间哪一层不放行时要能自己退回去。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { createUploadGzip, deviceGzip, UPLOAD_GZIP_KEY } from '../../src/ui/api/upload-gzip.js';

function memoryStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return {
    getItem: key => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: key => items.delete(key),
    items,
  };
}

const big = { chars: 200_000 };

test('压出来的是标准 gzip，解开和原文一字不差', async () => {
  const gzip = createUploadGzip({ storage: memoryStorage() });
  const text = JSON.stringify({ image: 'QUJD'.repeat(20_000), format: 'png', note: '中文也在' });
  const packed = await gzip.pack(text);
  assert.ok(packed instanceof Uint8Array);
  assert.ok(packed.byteLength < text.length / 2, '重复内容压得很小');
  assert.equal(gunzipSync(packed).toString('utf8'), text);
});

test('太小的不压；够大的才压', () => {
  const gzip = createUploadGzip({ storage: memoryStorage(), minChars: 1000 });
  assert.equal(gzip.wanted({ chars: 999 }), false);
  assert.equal(gzip.wanted({ chars: 1000 }), true);
});

test('这台设备压不了（老浏览器没有 CompressionStream）：一律不压', async () => {
  const gzip = createUploadGzip({ storage: memoryStorage(), compress: null });
  assert.equal(gzip.wanted(big), false);
  assert.equal(await gzip.pack('x'.repeat(100)), null);
  assert.equal(gzip.status().supported, false);
});

test('还没成过：最后一遍不压，免得是压缩害得传不上去；成过一次以后每一遍都压', () => {
  const gzip = createUploadGzip({ storage: memoryStorage() });
  assert.equal(gzip.wanted({ ...big, round: 1, total: 3 }), true);
  assert.equal(gzip.wanted({ ...big, round: 2, total: 3 }), true);
  assert.equal(gzip.wanted({ ...big, round: 3, total: 3 }), false);
  assert.equal(gzip.wanted({ ...big, round: 1, total: 1 }), true, '只传一遍的时候照压');
  gzip.worked();
  assert.equal(gzip.wanted({ ...big, round: 3, total: 3 }), true);
  assert.equal(gzip.status().proven, true);
});

test('酒馆明确不认压缩：记下来，三十天内不再压；到期再试', () => {
  let clock = 1_000_000;
  const storage = memoryStorage();
  const gzip = createUploadGzip({ storage, now: () => clock, offMs: 10_000 });
  gzip.refused('HTTP 415');
  assert.equal(gzip.wanted(big), false);
  assert.deepEqual(
    { off: gzip.status().off, reason: gzip.status().reason },
    { off: true, reason: 'HTTP 415' },
  );
  /* 刷新页面（新的对象、同一台设备）还记得。 */
  assert.equal(createUploadGzip({ storage, now: () => clock, offMs: 10_000 }).wanted(big), false);
  clock += 10_001;
  assert.equal(gzip.wanted(big), true, '到期了再试一次');
  assert.equal(gzip.status().off, false);
});

test('带压缩总传不上、不压一遍就上去了：两回以后停用；中间成过一次就不算', () => {
  const storage = memoryStorage();
  const gzip = createUploadGzip({ storage });
  gzip.doubted();
  assert.equal(gzip.wanted(big), true, '一回可能只是网不好');
  gzip.worked();
  gzip.doubted();
  assert.equal(gzip.wanted(big), true, '成过以后重新数');
  gzip.doubted();
  assert.equal(gzip.wanted(big), false);
  assert.equal(gzip.status().off, true);
  assert.match(gzip.status().reason, /不压/);
});

test('成过以后有一回压着每遍都没传上去：下回最后一遍又不压，免得环境变了一直传不上', () => {
  const gzip = createUploadGzip({ storage: memoryStorage() });
  gzip.worked();
  gzip.faltered();
  assert.equal(gzip.status().proven, false);
  assert.equal(gzip.wanted({ ...big, round: 1, total: 3 }), true, '前几遍照压');
  assert.equal(gzip.wanted({ ...big, round: 3, total: 3 }), false);
  gzip.worked();
  assert.equal(gzip.wanted({ ...big, round: 3, total: 3 }), true, '压着又成了就又算数');
});

test('记在这台设备上；存不了、存的东西坏了都不出错，退回只记在这次打开页面期间', () => {
  const storage = memoryStorage();
  createUploadGzip({ storage }).worked();
  assert.equal(JSON.parse(storage.items.get(UPLOAD_GZIP_KEY)).proven, true);
  assert.equal(createUploadGzip({ storage }).status().proven, true);

  const broken = { getItem() { throw new Error('被禁用'); }, setItem() { throw new Error('存满了'); } };
  const fallback = createUploadGzip({ storage: broken });
  fallback.refused('HTTP 400');
  assert.equal(fallback.wanted(big), false);

  const garbage = createUploadGzip({ storage: memoryStorage({ [UPLOAD_GZIP_KEY]: '{坏的' }) });
  assert.equal(garbage.wanted(big), true);
  assert.equal(createUploadGzip({ storage: null }).wanted(big), true);
});

test('压的时候出错、卡住不回话：当它压不了，这一遍不压，以后也先不压', async () => {
  const failing = createUploadGzip({ storage: memoryStorage(), compress: async () => { throw new Error('坏了'); } });
  assert.equal(await failing.pack('x'.repeat(100)), null);
  assert.equal(failing.wanted(big), false);

  const stuck = createUploadGzip({ storage: memoryStorage(), compress: () => new Promise(() => {}), timeoutMs: 20 });
  assert.equal(await stuck.pack('x'.repeat(100)), null);
  assert.equal(stuck.wanted(big), false);
  assert.match(stuck.status().reason, /压/);

  const empty = createUploadGzip({ storage: memoryStorage(), compress: async () => new Uint8Array(0) });
  assert.equal(await empty.pack('x'.repeat(100)), null, '压出空的不能发');
});

test('这台设备的压缩器：有 CompressionStream 才有', () => {
  assert.equal(typeof deviceGzip(), 'function');
});
