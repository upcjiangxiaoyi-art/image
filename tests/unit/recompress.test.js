/* 2.16.0 存成 JPEG（src/ui/media/recompress.js，设置里开了才做）：PNG 转成高画质 JPEG 只有原来的五分之一上下，
   手机往酒馆传的东西少掉一大半。不该转的（带透明、太大、转完没小多少）不转，转不了就照原样存。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pngInfo, toJpeg } from '../../src/ui/media/recompress.js';

const be32 = value => [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
const chunk = (type, data = []) => [...be32(data.length), ...[...type].map(char => char.charCodeAt(0)), ...data, 0, 0, 0, 0];

/* 一个只有头的 PNG（够认格式、读尺寸和颜色类型），后面垫到 size 字节。 */
function png({ width = 1024, height = 1792, colorType = 2, transparency = false, size = 4000 } = {}) {
  const head = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', [...be32(width), ...be32(height), 8, colorType, 0, 0, 0]),
    ...(transparency ? chunk('tRNS', [0, 0, 0, 0, 0, 0]) : []),
    ...chunk('IDAT', [1, 2, 3]),
  ];
  const bytes = new Uint8Array(Math.max(size, head.length));
  bytes.set(head);
  return bytes;
}

const jpegBlob = size => {
  const bytes = new Uint8Array(size);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return new Blob([bytes], { type: 'image/jpeg' });
};

/* 假的浏览器：decode 给一张「位图」，encode 给一张指定大小的 JPEG。 */
function fakes({ jpegSize = 800, opaque = true } = {}) {
  const calls = { decode: 0, encode: [], opaque: 0, closed: 0 };
  return {
    calls,
    decode: async blob => {
      calls.decode += 1;
      assert.equal(blob.type, 'image/png');
      return { width: 1024, height: 1792, close: () => { calls.closed += 1; } };
    },
    encode: async (bitmap, options) => {
      calls.encode.push(options);
      return jpegBlob(jpegSize);
    },
    opaque: async () => {
      calls.opaque += 1;
      return opaque;
    },
  };
}

test('读 PNG 的头：尺寸、会不会带透明；不是 PNG 的不认', () => {
  assert.deepEqual(pngInfo(png()), { width: 1024, height: 1792, alpha: false });
  assert.equal(pngInfo(png({ colorType: 6 })).alpha, true);
  assert.equal(pngInfo(png({ colorType: 4 })).alpha, true);
  assert.equal(pngInfo(png({ colorType: 3 })).alpha, false);
  assert.equal(pngInfo(png({ colorType: 3, transparency: true })).alpha, true, '调色板图靠 tRNS 带透明');
  assert.equal(pngInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(60).fill(0)])), null);
  assert.equal(pngInfo(new Uint8Array(4)), null);
  assert.equal(pngInfo(null), null);
});

test('不透明的 PNG：转成 JPEG，原尺寸、高画质、白底；用完把位图放掉', async () => {
  const fake = fakes({ jpegSize: 800 });
  const converted = await toJpeg(png({ size: 4000 }), fake);
  assert.equal(converted.mimeType, 'image/jpeg');
  assert.equal(converted.extension, 'jpg');
  assert.equal(converted.bytes.byteLength, 800);
  assert.deepEqual([...converted.bytes.slice(0, 3)], [0xff, 0xd8, 0xff]);
  assert.deepEqual(fake.calls.encode, [{ width: 1024, height: 1792, type: 'image/jpeg', quality: 0.92, background: '#ffffff' }]);
  assert.equal(fake.calls.opaque, 0, 'PNG 头里说没有透明通道的不用再看像素');
  assert.equal(fake.calls.closed, 1);
});

test('带透明通道的 PNG：看一眼像素，真有透明的不转，其实不透明的照转', async () => {
  const transparent = fakes({ opaque: false });
  assert.equal(await toJpeg(png({ colorType: 6 }), transparent), null);
  assert.equal(transparent.calls.opaque, 1);
  assert.equal(transparent.calls.encode.length, 0);
  assert.equal(transparent.calls.closed, 1);

  const solid = fakes({ opaque: true });
  assert.equal((await toJpeg(png({ colorType: 6 }), solid)).mimeType, 'image/jpeg');
  assert.equal(solid.calls.opaque, 1);
});

test('不是 PNG、太大的：碰都不碰', async () => {
  const fake = fakes();
  const jpeg = new Uint8Array(4000);
  jpeg.set([0xff, 0xd8, 0xff, 0xe0]);
  assert.equal(await toJpeg(jpeg, fake), null);
  assert.equal(await toJpeg(png({ width: 5000, height: 4000 }), fake), null, '2000 万像素，超过画布上限');
  assert.equal(fake.calls.decode, 0);
  assert.equal((await toJpeg(png({ width: 3840, height: 2160 }), fake)).mimeType, 'image/jpeg', '4K 照转');
});

test('转完没小多少的不用', async () => {
  assert.equal(await toJpeg(png({ size: 4000 }), fakes({ jpegSize: 3700 })), null);
  assert.equal((await toJpeg(png({ size: 4000 }), fakes({ jpegSize: 3500 }))).bytes.byteLength, 3500);
});

test('浏览器做不了、给的不是 JPEG、出错、卡住：都返回 null，不抛错', async () => {
  assert.equal(await toJpeg(png(), { ...fakes(), decode: async () => null }), null, '没有 createImageBitmap');
  assert.equal(await toJpeg(png(), { ...fakes(), encode: async () => null }), null, '没有 canvas');
  const pngInstead = new Blob([png({ size: 100 })], { type: 'image/png' });
  assert.equal(await toJpeg(png(), { ...fakes(), encode: async () => pngInstead }), null, '编不了 JPEG 时浏览器会给 PNG');
  assert.equal(await toJpeg(png(), { ...fakes(), decode: async () => { throw new Error('图坏了'); } }), null);
  assert.equal(await toJpeg(png(), { ...fakes(), encode: () => new Promise(() => {}), timeoutMs: 20 }), null);
  /* 测试环境本来就没有 createImageBitmap：默认实现直接返回 null。 */
  assert.equal(await toJpeg(png()), null);
});
