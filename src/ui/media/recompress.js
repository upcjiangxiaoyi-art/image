/* 存成 JPEG（2.16.0，设置里开了才做，默认关）。
   线路给的多半是 PNG：一张 1024×1792 的图三四 MB，全靠手机的上行传进酒馆。转成高画质 JPEG 只有它的
   五分之一上下，肉眼看不出差别，这一步要传的东西一下少掉一大半，酒馆里占的地方、之后每次看图的流量也跟着少。

   不该转的不转，转不了的照原样存，绝不因为它出不了图：
   - 只转 PNG。JPEG、WebP 本来就小。
   - 带透明的不转（JPEG 没有透明）。PNG 头里说没有透明通道的直接转；说有的再看一眼像素，真有透明才留着。
   - 太大的不转（手机的画布有上限，硬来会得到一张黑图）。
   - 转完没小多少的不转。
   - 浏览器做不了（没有 createImageBitmap / canvas）、出错、卡住：返回 null，照原样存。 */
import { defaultDecode, defaultEncode, fitWithin, makeCanvas } from './thumbnail.js';

export const JPEG_QUALITY = 0.92;
/* 超过这么多像素的不转：iPhone 的画布上限在 1600 万像素上下。4K（3840×2160）是 830 万。 */
export const JPEG_MAX_PIXELS = 16_000_000;
/* 转完至少要小到原来的九成以下才用。 */
export const JPEG_WORTH_RATIO = 0.9;
export const JPEG_TIMEOUT_MS = 10_000;
const PROBE_EDGE = 64;
/* 透明度低于这个才算「真有透明」（缩小时边缘会有一点点误差）。 */
const OPAQUE_ALPHA = 250;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const uint32 = (bytes, offset) => ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
const chunkType = (bytes, offset) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);

/* 读 PNG 的头：{ width, height, alpha（可能带透明）}；不是 PNG 返回 null。 */
export function pngInfo(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 33) return null;
  if (!PNG_SIGNATURE.every((value, index) => bytes[index] === value)) return null;
  if (chunkType(bytes, 12) !== 'IHDR') return null;
  const width = uint32(bytes, 16);
  const height = uint32(bytes, 20);
  if (!width || !height) return null;
  const colorType = bytes[25];
  /* 4 = 灰度带透明，6 = 彩色带透明。别的类型要看图像数据前面有没有 tRNS（透明色）这一块。 */
  let alpha = colorType === 4 || colorType === 6;
  for (let offset = 33; !alpha && offset + 8 <= bytes.length;) {
    const type = chunkType(bytes, offset + 4);
    if (type === 'IDAT' || type === 'IEND') break;
    if (type === 'tRNS') alpha = true;
    offset += 12 + uint32(bytes, offset);
  }
  return { width, height, alpha };
}

/* 缩到很小看一眼透明度：整张都不透明才返回 true。看不了就当它有透明（不转）。 */
async function defaultOpaque(bitmap) {
  const size = fitWithin(bitmap.width, bitmap.height, PROBE_EDGE);
  const canvas = makeCanvas(size.width, size.height);
  const context = canvas?.getContext?.('2d', { willReadFrequently: true });
  if (!context) return false;
  context.clearRect(0, 0, size.width, size.height);
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  const { data } = context.getImageData(0, 0, size.width, size.height);
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] < OPAQUE_ALPHA) return false;
  }
  return true;
}

/* 把一张 PNG 转成 JPEG：返回 { bytes, mimeType, extension }；不该转、转不了返回 null。
   decode / encode / opaque 可注入（测试用）。 */
export async function toJpeg(bytes, {
  quality = JPEG_QUALITY,
  maxPixels = JPEG_MAX_PIXELS,
  worthRatio = JPEG_WORTH_RATIO,
  timeoutMs = JPEG_TIMEOUT_MS,
  decode = defaultDecode,
  encode = defaultEncode,
  opaque = defaultOpaque,
} = {}) {
  const info = pngInfo(bytes);
  if (!info || info.width * info.height > maxPixels) return null;
  const convert = async () => {
    const bitmap = await decode(new Blob([bytes], { type: 'image/png' }));
    if (!bitmap) return null;
    try {
      if (info.alpha && !(await opaque(bitmap))) return null;
      const blob = await encode(bitmap, {
        width: bitmap.width,
        height: bitmap.height,
        type: 'image/jpeg',
        quality,
        background: '#ffffff',
      });
      if (!blob) return null;
      const converted = new Uint8Array(await blob.arrayBuffer());
      /* 浏览器编不了 JPEG 时会悄悄给一张 PNG：认文件头，不认它自己说的类型。 */
      if (!(converted[0] === 0xff && converted[1] === 0xd8 && converted[2] === 0xff)) return null;
      if (converted.byteLength >= bytes.byteLength * worthRatio) return null;
      return { bytes: converted, mimeType: 'image/jpeg', extension: 'jpg' };
    } finally {
      bitmap.close?.();
    }
  };
  let timer;
  try {
    return await Promise.race([
      convert(),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`超过 ${timeoutMs} 毫秒没转完`)), timeoutMs);
      }),
    ]);
  } catch (error) {
    console.warn('[画笺] 转 JPEG 没成，这张照原样存', error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}
