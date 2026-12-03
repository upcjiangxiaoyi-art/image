import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS } from '../../src/shared/constants.js';
import { createDirectApiClient } from '../../src/ui/api/direct-client.js';
import { createMemoryGalleryMetadataStore } from '../../src/ui/api/gallery-metadata-store.js';
import { createMemoryAttemptStore } from '../../src/ui/api/attempt-store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('扩展主页和自动更新固定指向目标仓库', async () => {
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'manifest.json'), 'utf8'));
  assert.equal(manifest.display_name, '画笺');
  assert.equal(manifest.homePage, 'https://github.com/phyllis-0612/st-image-atelier');
  assert.equal(manifest.auto_update, true);
});

test('两个新开关默认关闭且设置界面提供中文入口', async () => {
  assert.equal(DEFAULT_SETTINGS.enablePromptOverrideRegenerate, false);
  assert.equal(DEFAULT_SETTINGS.enableSmartRetry, false);
  const source = await fs.readFile(path.join(root, 'src/ui/pages/settings/settings.js'), 'utf8');
  assert.match(source, /允许临时修改提示词后重绘/);
  assert.match(source, /生成失败后智能重试/);
  assert.match(source, /enablePromptOverrideRegenerate: enablePromptOverrideRegenerate\.checked/);
  assert.match(source, /enableSmartRetry: enableSmartRetry\.checked/);
});

test('报错弹窗开关默认开启，设置界面有中文入口，直连设置可持久化', async () => {
  assert.equal(DEFAULT_SETTINGS.enableErrorPopup, true);
  const source = await fs.readFile(path.join(root, 'src/ui/pages/settings/settings.js'), 'utf8');
  assert.match(source, /field\('报错弹窗', enableErrorPopup\)/);
  assert.match(source, /enableErrorPopup: enableErrorPopup\.checked/);
  const extensionSettings = { stImageAtelier: { settings: { enabled: true } } };
  const create = () => createDirectApiClient({
    compat: { chat: () => [], save: async () => {}, headers: () => ({}) },
    extensionSettings,
    saveSettingsDebounced: () => {},
    galleryStore: createMemoryGalleryMetadataStore(),
    attemptStore: createMemoryAttemptStore(),
    keyStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  assert.equal((await create().getSettings()).enableErrorPopup, true, '旧设置自动补为开启');
  await create().updateSettings({ enableErrorPopup: false });
  assert.equal((await create().getSettings()).enableErrorPopup, false);
});

test('两个新开关在直连设置中持久化，旧设置自动补默认值', async () => {
  const extensionSettings = { stImageAtelier: { settings: { enabled: true } } };
  const galleryStore = createMemoryGalleryMetadataStore();
  const create = () => createDirectApiClient({
    compat: { chat: () => [], save: async () => {}, headers: () => ({}) },
    extensionSettings,
    saveSettingsDebounced: () => {},
    galleryStore,
    attemptStore: createMemoryAttemptStore(),
    keyStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  let client = create();
  let settings = await client.getSettings();
  assert.equal(settings.enablePromptOverrideRegenerate, false);
  assert.equal(settings.enableSmartRetry, false);
  await client.updateSettings({
    enablePromptOverrideRegenerate: true,
    enableSmartRetry: true,
  });
  client = create();
  settings = await client.getSettings();
  assert.equal(settings.enablePromptOverrideRegenerate, true);
  assert.equal(settings.enableSmartRetry, true);
});

test('全量元数据接口不受旧画廊每页 30 张限制', async () => {
  const gallery = Array.from({ length: 35 }, (_, index) => ({
    resultId: `result-${index}`,
    status: 'available',
    prompt: `prompt ${index}`,
    createdAt: new Date(Date.parse('2026-09-07T00:00:00.000Z') - index * 1000).toISOString(),
  }));
  const client = createDirectApiClient({
    compat: { chat: () => [], save: async () => {}, headers: () => ({}) },
    extensionSettings: { stImageAtelier: { gallery } },
    saveSettingsDebounced: () => {},
    galleryStore: createMemoryGalleryMetadataStore(),
    attemptStore: createMemoryAttemptStore(),
    keyStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  assert.equal((await client.gallery()).items.length, 30);
  assert.equal((await client.galleryMetadata()).items.length, 35);
});

test('消息被重 roll 或删掉后，旧标签的生图在发请求之前就停下，报 TAG_NOT_FOUND', async t => {
  const originalFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = async () => { fetches += 1; throw new Error('不该发请求'); };
  t.after(() => { globalThis.fetch = originalFetch; });
  const client = createDirectApiClient({
    compat: { chat: () => [], save: async () => {}, headers: () => ({}) },
    extensionSettings: { stImageAtelier: { settings: { enabled: true } } },
    saveSettingsDebounced: () => {},
    galleryStore: createMemoryGalleryMetadataStore(),
    attemptStore: createMemoryAttemptStore(),
    keyStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  await assert.rejects(
    client.generate({ tagId: 'gone', attemptId: 'auto:gone', requestMode: 'auto', prompt: 'x', parameters: {} }),
    error => error.code === 'TAG_NOT_FOUND' && /重新生成或改动/.test(error.message),
  );
  assert.equal(fetches, 0);
});

test('版本号只有一个：package.json、lock、manifest、Server Plugin、前端常量和 CHANGELOG 顶部一致', async () => {
  const read = file => fs.readFile(path.join(root, file), 'utf8');
  const { version } = JSON.parse(await read('package.json'));
  const lock = JSON.parse(await read('package-lock.json'));
  const { VERSION } = await import('../../src/shared/constants.js');
  const versions = {
    'package-lock.json': lock.version,
    'package-lock.json packages[""]': lock.packages[''].version,
    'manifest.json': JSON.parse(await read('manifest.json')).version,
    'server-plugin/package.json': JSON.parse(await read('server-plugin/package.json')).version,
    'src/shared/constants.js VERSION': VERSION,
    'CHANGELOG.md 顶部': /^## (\d+\.\d+\.\d+)/m.exec(await read('CHANGELOG.md'))?.[1],
  };
  for (const [where, value] of Object.entries(versions)) assert.equal(value, version, where);
  for (const file of ['src/ui/api/direct-client.js', 'server-plugin/src/routes/index.js']) {
    assert.doesNotMatch(await read(file), /version: '\d+\.\d+\.\d+'/, `${file} 不再写死版本号`);
  }
});

test('npm run version:set 一次改齐所有版本号', async t => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const os = await import('node:os');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'stia-version-'));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  for (const file of ['package.json', 'package-lock.json', 'manifest.json', 'server-plugin/package.json', 'src/shared/constants.js']) {
    await fs.mkdir(path.dirname(path.join(temp, file)), { recursive: true });
    await fs.copyFile(path.join(root, file), path.join(temp, file));
  }
  await promisify(execFile)(process.execPath, [path.join(root, 'scripts', 'bump-version.mjs'), '9.8.7', '--root', temp]);
  const read = file => fs.readFile(path.join(temp, file), 'utf8');
  assert.equal(JSON.parse(await read('package.json')).version, '9.8.7');
  const lock = JSON.parse(await read('package-lock.json'));
  assert.equal(lock.version, '9.8.7');
  assert.equal(lock.packages[''].version, '9.8.7');
  assert.equal(JSON.parse(await read('manifest.json')).version, '9.8.7');
  assert.equal(JSON.parse(await read('server-plugin/package.json')).version, '9.8.7');
  assert.match(await read('src/shared/constants.js'), /export const VERSION = '9\.8\.7';/);
  await assert.rejects(
    promisify(execFile)(process.execPath, [path.join(root, 'scripts', 'bump-version.mjs'), 'v2', '--root', temp]),
    '版本号格式不对时拒绝执行',
  );
});

test('设置页有参考图入口，画质说明包含 2.6', async () => {
  const source = await fs.readFile(path.join(root, 'src/ui/pages/settings/settings.js'), 'utf8');
  assert.match(source, /参考图组（垫图）/, '参考图是独立的组，不跟预设走');
  assert.match(source, /api\.bindReferenceSet\(/, '每个角色卡记住自己用哪组');
  assert.match(source, /api\.createReferenceSet\(/);
  assert.match(source, /api\.setDefaultReferenceSet\(/);
  assert.match(source, /api\.addReference\(/);
  assert.match(source, /api\.removeReference\(/);
  assert.match(source, /每张图自动带上参考图/);
  assert.match(source, /input_fidelity: high/);
  assert.match(source, /gpt-image-2\.5 \/ 2\.6/);
  assert.match(source, /里的参考图（最多 4 张）/, '标题写明是哪一组的');
  assert.match(source, /api\.replaceReference\(/, '缩略图下面能原位换一张');
  assert.match(source, /action\('换一张'/, '「换一张」是写着字的按钮，不是角上的小 ×');
  assert.match(source, /action\('删除', async \(\) => run\(remove/, '「删除」也是写着字的按钮');
  assert.doesNotMatch(source, /stia-reference-item__remove/, '不再用缩略图角上那个 24px 的 ×');
});

test('触屏设备上不做毛玻璃：每一处 backdrop-filter 都在触屏媒体查询里关掉', async () => {
  const css = await fs.readFile(path.join(root, 'src/ui/styles/atelier.css'), 'utf8');
  const block = /@media \(hover: none\) and \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css)?.[1] || '';
  assert.match(block, /backdrop-filter: none/);
  for (const selector of ['.stia-overlay', '.stia-panel > header', '.stia-prompt-override']) {
    assert.ok(block.includes(selector), `${selector} 在触屏上关掉毛玻璃`);
  }
  /* 2.6.0 起看图器顶栏不再盖在别的东西上面，也就不用毛玻璃了：剩三处。 */
  const blurred = css.split('\n').filter(line => /backdrop-filter: blur/.test(line)).length;
  assert.equal(blurred, 3, '新加的毛玻璃也要进触屏关闭列表');
});

test('卡片、画廊、参考图的图片都异步解码', async () => {
  for (const file of ['src/ui/renderer/card.js', 'src/ui/pages/gallery/gallery.js', 'src/ui/pages/settings/settings.js']) {
    assert.match(await fs.readFile(path.join(root, file), 'utf8'), /\.decoding = 'async'/, file);
  }
});

test('画廊缩略图：格子用 thumbnailUrl、看图器用 fileUrl，设置页有一次补全的入口，README 写明原图不动', async () => {
  const gallery = await fs.readFile(path.join(root, 'src/ui/pages/gallery/gallery.js'), 'utf8');
  assert.match(gallery, /image\.src = tileUrl\(result\)/, '格子用缩略图');
  assert.match(gallery, /src: api\.fileUrl\(result\.resultId\)/, '看图器用原图');
  assert.match(gallery, /link\.href = api\.downloadUrl\(item\.resultId\)/, '下载用原图');
  const settings = await fs.readFile(path.join(root, 'src/ui/pages/settings/settings.js'), 'utf8');
  assert.match(settings, /api\.backfillThumbnails\(/);
  assert.match(settings, /补全画廊缩略图/);
  const readme = await fs.readFile(path.join(root, 'README.md'), 'utf8');
  assert.match(readme, /缩略图/);
  assert.match(readme, /原图/);
});

test('2.0.0 聊天里只留引用：设置页有「整理旧数据」并提醒先快照，README 写明侧文件，打开聊天后提醒旧格式', async () => {
  const settings = await fs.readFile(path.join(root, 'src/ui/pages/settings/settings.js'), 'utf8');
  assert.match(settings, /api\.organizeChat\(/);
  assert.match(settings, /整理旧数据/);
  assert.match(settings, /小锚「立即快照」/);
  assert.doesNotMatch(settings, /api\.slimChat\(/, '设置页不再叫瘦身');
  const readme = await fs.readFile(path.join(root, 'README.md'), 'utf8');
  assert.match(readme, /st-image-atelier-chat-/);
  assert.match(readme, /\{ messageUuid, tagIds \}/);
  const index = await fs.readFile(path.join(root, 'index.js'), 'utf8');
  assert.match(index, /onHydrated/, '打开聊天后提醒旧格式');
  const events = await fs.readFile(path.join(root, 'src/ui/events/message-events.js'), 'utf8');
  assert.doesNotMatch(events, /reconcileTagMetadata/, '识别走 reconcileMessage（侧文件）');
});

test('2.0.3 刷新不重画：自动生图只认这次打开页面后才出现的标签，转入后台先写盘，认领了图会提示', async () => {
  const events = await fs.readFile(path.join(root, 'src/ui/events/message-events.js'), 'utf8');
  assert.match(events, /freshTagIds\.has\(tag\.tagId\)/, '不是这次才出现的标签不自动画');
  assert.match(events, /current\.results\?\.length \|\| current\.attempts\?\.length/, '有图、有过生成的不自动画');
  assert.match(events, /received: true/, '收到新回复的那一楼才算新');
  const index = await fs.readFile(path.join(root, 'index.js'), 'utf8');
  assert.match(index, /visibilitychange/);
  assert.match(index, /pagehide/);
  assert.match(index, /api\.flushPending/);
  assert.match(index, /takeAdoptedCount/);
  const pkg = await fs.readFile(path.join(root, 'package.json'), 'utf8');
  assert.match(pkg, /tests\/integration\/refresh-regenerate\.test\.js/, '刷新测试在集成套里');
});

test('2.1.0 设置页：状态条贴在面板底边，触屏上顶栏不透明', async () => {
  const css = await fs.readFile(path.join(root, 'src/ui/styles/atelier.css'), 'utf8');
  const sticky = /\.stia-settings-page > \.stia-status \{([\s\S]*?)\n\}/.exec(css)?.[1] || '';
  assert.match(sticky, /position: sticky/);
  assert.match(sticky, /bottom: /);
  const touch = /@media \(hover: none\) and \(pointer: coarse\) \{([\s\S]*?)\n\}/.exec(css)?.[1] || '';
  assert.match(touch, /\.stia-panel > header \{\s*background: var\(--stia-bg\);/, '没有模糊时顶栏不透明');
  const settings = await fs.readFile(path.join(root, 'src/ui/pages/settings/settings.js'), 'utf8');
  assert.match(settings, /stia-quick/);
  assert.match(settings, /STATUS_LINGER_MS/);
});

test('2.2.0 画廊：只看这个聊天、跳到所在楼层的入口都在，跳转那一楼有高亮样式', async () => {
  const gallery = await fs.readFile(path.join(root, 'src/ui/pages/gallery/gallery.js'), 'utf8');
  assert.match(gallery, /只看这个聊天/);
  assert.match(gallery, /api\.jumpToResult\(result\)/);
  assert.match(gallery, /onJump: here/, '只有当前聊天的图才给跳转按钮');
  const index = await fs.readFile(path.join(root, 'index.js'), 'utf8');
  assert.match(index, /showMoreMessages: typeof tavern\.showMoreMessages === 'function'/, '把酒馆的加载更早楼层交给 compat');
  const css = await fs.readFile(path.join(root, 'src/ui/styles/atelier.css'), 'utf8');
  assert.match(css, /\.mes\.stia-jump-highlight \{/);
});

test('2.3.0 版本号写在面板标题旁，设置页有「最近更新」，更新后第一次打开会提示', async () => {
  const settings = await fs.readFile(path.join(root, 'src/ui/pages/settings/settings.js'), 'utf8');
  assert.match(settings, /versionTag\.textContent = VERSION/);
  assert.match(settings, /最近更新 · 当前版本 \$\{VERSION\}/);
  const index = await fs.readFile(path.join(root, 'index.js'), 'utf8');
  assert.match(index, /planUpdateNotice\(\{ current: VERSION, seen: memory\.read\(\), existingUser \}\)/);
  assert.match(index, /const existingUser = Boolean\(extension_settings\?\.\[MODULE_NAME\]\);[\s\S]*createApiClient\(/, '先看是不是老用户，再建客户端');
});

test('2.5.0 卡片上的「换预设」：卡片问面板要可选的预设、让面板去切；透明的选择框不会让 iOS 放大页面', async () => {
  const index = await fs.readFile(path.join(root, 'index.js'), 'utf8');
  assert.match(index, /presetChoices: \(\) => panel\?\.presetChoices\?\.\(\) \|\| null/, '面板还没建好时不报错');
  assert.match(index, /panel\.selectActivePreset\(presetId\)/, '切换走面板原来的逻辑');
  const renderer = await fs.readFile(path.join(root, 'src/ui/renderer/message-renderer.js'), 'utf8');
  assert.match(renderer, /getPresetChoices: actions\.presetChoices/);
  assert.match(renderer, /onSwitchPreset: actions\.switchPreset/);
  /* 2.11.0 卡片上的「备用」也一样接到面板。 */
  assert.match(index, /backupChoices: \(\) => panel\?\.backupChoices\?\.\(\) \|\| null/);
  assert.match(index, /switchBackup: async presetId => \{\s*const outcome = await panel\.selectBackupPreset\(presetId\);/);
  assert.match(renderer, /getBackupChoices: actions\.backupChoices/);
  assert.match(renderer, /onSwitchBackup: actions\.switchBackup/);
  /* 2.13.0「再下载一次」：成没成都把这张卡片的记录重新读一遍。 */
  assert.match(index, /redownload: async \(tag, attemptId\) => \{\s*try \{\s*await api\.redownload\(attemptId\);[\s\S]*?\} finally \{\s*await controller\.refreshTag\(tag\.tagId\)/);
  assert.match(renderer, /onRedownload: actions\.redownload/);
  const client = await fs.readFile(path.join(root, 'src/ui/api/client.js'), 'utf8');
  assert.match(client, /redownload: attemptId => direct\.redownload\(attemptId\)/, '增强模式下也走直连这份');
  const css = await fs.readFile(path.join(root, 'src/ui/styles/atelier.css'), 'utf8');
  const select = /\.stia-card__preset > \.stia-card__preset-select \{([\s\S]*?)\n\}/.exec(css)?.[1] || '';
  assert.match(select, /opacity: 0 !important/, '看不见，但点得到');
  assert.match(select, /inset: 0 !important/, '盖住整个按钮');
  assert.match(select, /font-size: 16px !important/, 'iOS 聚焦字号小于 16px 的控件会把页面放大');
  const name = /\.stia-card__preset-name \{([\s\S]*?)\n\}/.exec(css)?.[1] || '';
  assert.match(name, /text-overflow: ellipsis/, '预设名太长就省略，不把按钮撑成两行');
});

test('2.14.0 出图浮标：开关默认开、只存在浏览器这一端；出图成功时交给浮标，换聊天、删卡片时收起；样式和测试都接上了', async () => {
  assert.equal(DEFAULT_SETTINGS.enableArrivalChip, true);
  const settings = await fs.readFile(path.join(root, 'src/ui/pages/settings/settings.js'), 'utf8');
  assert.match(settings, /field\('出图浮标', enableArrivalChip\)/);
  assert.match(settings, /enableArrivalChip: enableArrivalChip\.checked/);
  const extensionSettings = { stImageAtelier: { settings: { enabled: true } } };
  const create = () => createDirectApiClient({
    compat: { chat: () => [], save: async () => {}, headers: () => ({}) },
    extensionSettings,
    saveSettingsDebounced: () => {},
    galleryStore: createMemoryGalleryMetadataStore(),
    attemptStore: createMemoryAttemptStore(),
    keyStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  assert.equal((await create().getSettings()).enableArrivalChip, true, '旧设置自动补为开启');
  await create().updateSettings({ enableArrivalChip: false });
  assert.equal((await create().getSettings()).enableArrivalChip, false);
  const client = await fs.readFile(path.join(root, 'src/ui/api/client.js'), 'utf8');
  assert.equal(client.match(/enableArrivalChip: local\.enableArrivalChip/g)?.length, 2, '增强模式下读、存都用本地这份');
  assert.match(client, /delete remotePatch\.enableArrivalChip/, '不发给服务端插件');
  const index = await fs.readFile(path.join(root, 'index.js'), 'utf8');
  assert.match(index, /createArrivalChip\(/);
  assert.match(index, /arrivalChip\.arrived\(\{ attempt, \.\.\.info \}\)/);
  assert.match(index, /enabled: \(\) => store\.state\.settings\.enableArrivalChip !== false/);
  assert.match(index, /imageElement: item => renderer\?\.imageElement\(item\.tagId, item\.resultId\) \|\| null/, '2.14.1：量的是图，不是卡片');
  assert.doesNotMatch(index, /cardElement/);
  assert.match(index, /getArrivals: \(\) => arrivalChip\.history\(\)/, '诊断信息里带上浮标最近几次的经过');
  assert.match(settings, /arrivals: getArrivals\(\)/);
  assert.match(index, /compat\.on\(\['CHAT_CHANGED'\], \(\) => arrivalChip\.clear\(\)\)/);
  assert.match(index, /arrivalChip\.forget\(tag\.tagId\)/);
  const pkg = await fs.readFile(path.join(root, 'package.json'), 'utf8');
  assert.match(pkg, /tests\/unit\/arrival-chip\.test\.js/);
});
