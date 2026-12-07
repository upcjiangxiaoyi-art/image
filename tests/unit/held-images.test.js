/* 2.15.0 留在本机的图（src/ui/api/held-images.js）：图画好了、也收到了，却没传进酒馆（网断了）。
   钱已经花了，图不能丢：先放在这台设备的 IndexedDB 里，卡片照样显示，网好了点「再存一次」补传。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { createHeldImages } from '../../src/ui/api/held-images.js';

const png = (...extra) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...extra]);

test('放进去、拿出来：字节原样，几张都在；拿到的是抄的一份', async () => {
  const held = createHeldImages({ indexedDB: new IDBFactory() });
  const outcome = await held.put('a-1', [
    { bytes: png(1, 2, 3), mimeType: 'image/png' },
    { bytes: png(9), mimeType: 'image/jpeg' },
  ]);
  assert.deepEqual(outcome, { count: 2, durable: true });
  const images = await held.get('a-1');
  assert.equal(images.length, 2);
  assert.deepEqual([...images[0].bytes], [...png(1, 2, 3)]);
  assert.ok(images[0].bytes instanceof Uint8Array);
  assert.equal(images[0].mimeType, 'image/png');
  assert.equal(images[1].mimeType, 'image/jpeg');
  images[0].bytes[0] = 0;
  assert.equal((await held.get('a-1'))[0].bytes[0], 0x89, '改拿出来的不影响存着的');
  assert.deepEqual(await held.get('没有这次'), []);
  assert.deepEqual(await held.get(''), []);
});

test('刷新页面以后还在：换一个新的对象（同一台设备的库）照样拿得到', async () => {
  const indexedDB = new IDBFactory();
  await createHeldImages({ indexedDB }).put('a-1', [{ bytes: png(7), mimeType: 'image/png' }]);
  const afterReload = createHeldImages({ indexedDB });
  assert.deepEqual([...(await afterReload.get('a-1'))[0].bytes], [...png(7)]);
  await afterReload.remove('a-1');
  assert.deepEqual(await createHeldImages({ indexedDB }).get('a-1'), [], '补存成功以后清掉，不留在设备上');
  await afterReload.remove('a-1');
});

test('不会越攒越多：只留最近几次生成的；放太久的清掉', async () => {
  const indexedDB = new IDBFactory();
  let clock = 1_000;
  const held = createHeldImages({ indexedDB, now: () => clock, maxAttempts: 3, maxAgeMs: 10_000 });
  for (const id of ['a-1', 'a-2', 'a-3', 'a-4']) {
    clock += 100;
    await held.put(id, [{ bytes: png(1), mimeType: 'image/png' }]);
  }
  assert.deepEqual(await held.get('a-1'), [], '最早的那次被挤掉');
  assert.equal((await held.get('a-2')).length, 1);
  assert.deepEqual((await held.summary()).map(item => item.attemptId), ['a-4', 'a-3', 'a-2'], '最新的在前');
  assert.deepEqual((await held.summary())[0], { attemptId: 'a-4', count: 1, byteSize: 5, at: 1_400 });
  clock += 9_850;
  /* a-2（1 200）放了超过 10 秒；a-3、a-4 还没到。 */
  assert.deepEqual(await held.get('a-2'), [], '过期的拿不到');
  assert.equal((await held.get('a-4')).length, 1);
  await held.put('a-5', [{ bytes: png(2), mimeType: 'image/png' }]);
  assert.deepEqual((await held.summary()).map(item => item.attemptId), ['a-5', 'a-4', 'a-3']);
});

test('同一次生成再放一遍是换掉，不是加', async () => {
  const held = createHeldImages({ indexedDB: new IDBFactory() });
  await held.put('a-1', [{ bytes: png(1), mimeType: 'image/png' }, { bytes: png(2), mimeType: 'image/png' }]);
  await held.put('a-1', [{ bytes: png(3), mimeType: 'image/png' }]);
  const images = await held.get('a-1');
  assert.equal(images.length, 1);
  assert.equal(images[0].bytes[4], 3);
});

test('空的、不是图的不收', async () => {
  const held = createHeldImages({ indexedDB: new IDBFactory() });
  assert.deepEqual(await held.put('a-1', []), { count: 0, durable: false });
  assert.deepEqual(await held.put('a-1', [{ bytes: new Uint8Array(0), mimeType: 'image/png' }]), { count: 0, durable: false });
  assert.deepEqual(await held.put('', [{ bytes: png(1), mimeType: 'image/png' }]), { count: 0, durable: false });
  assert.deepEqual(await held.get('a-1'), []);
});

/* 隐私模式、被禁用、存满了：退回只放在这次打开页面期间，至少不刷新就还能补存。 */
test('这台设备存不了：退回放在内存里，说清不是长期的；刷新就没了', async () => {
  for (const indexedDB of [null, { open() { throw new Error('被禁用'); } }]) {
    const held = createHeldImages({ indexedDB });
    assert.deepEqual(await held.put('a-1', [{ bytes: png(5), mimeType: 'image/png' }]), { count: 1, durable: false });
    assert.equal((await held.get('a-1'))[0].bytes[4], 5);
    assert.equal((await held.summary()).length, 1);
    await held.remove('a-1');
    assert.deepEqual(await held.get('a-1'), []);
    assert.deepEqual(await createHeldImages({ indexedDB }).get('a-1'), []);
  }
});

test('库打得开、写不进去（存满了）：这一份放内存，拿得到', async () => {
  const real = new IDBFactory();
  /* 打开以后，把写操作弄坏。 */
  const broken = {
    open(...args) {
      const request = real.open(...args);
      const patch = () => {
        const database = request.result;
        const original = database.transaction.bind(database);
        database.transaction = (stores, mode) => {
          if (mode === 'readwrite') throw new Error('QuotaExceededError');
          return original(stores, mode);
        };
      };
      request.addEventListener('success', patch);
      return request;
    },
  };
  const held = createHeldImages({ indexedDB: broken });
  assert.deepEqual(await held.put('a-1', [{ bytes: png(6), mimeType: 'image/png' }]), { count: 1, durable: false });
  assert.equal((await held.get('a-1'))[0].bytes[4], 6);
});

/* 有的手机浏览器的 IndexedDB 会卡住不回话：不能让出图跟着卡住。 */
test('库一直不回话（打开卡住、写入卡住）：等到上限就退回内存，不会一直等下去', async () => {
  const silent = { open: () => ({}) };
  const stuckOpen = createHeldImages({ indexedDB: silent, timeoutMs: 20 });
  assert.deepEqual(await stuckOpen.put('a-1', [{ bytes: png(1), mimeType: 'image/png' }]), { count: 1, durable: false });
  assert.equal((await stuckOpen.get('a-1')).length, 1);

  const real = new IDBFactory();
  const stuckWrite = {
    open(...args) {
      const request = real.open(...args);
      request.addEventListener('success', () => {
        const database = request.result;
        const original = database.transaction.bind(database);
        database.transaction = (stores, mode) => {
          const transaction = original(stores, mode);
          if (mode !== 'readwrite') return transaction;
          /* 事务对象照给，但永远不说「写完了」。 */
          return {
            objectStore: name => transaction.objectStore(name),
            set oncomplete(value) {},
            set onerror(value) {},
            set onabort(value) {},
          };
        };
      });
      return request;
    },
  };
  const held = createHeldImages({ indexedDB: stuckWrite, timeoutMs: 20 });
  assert.deepEqual(await held.put('a-1', [{ bytes: png(8), mimeType: 'image/png' }]), { count: 1, durable: false });
  assert.equal((await held.get('a-1'))[0].bytes[4], 8);
});
