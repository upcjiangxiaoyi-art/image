import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  filterGalleryItems,
  galleryFilterOptions,
  normalizeGalleryItem,
} from '../../src/ui/pages/gallery/gallery-query.js';
import { createGalleryPage, galleryBadges } from '../../src/ui/pages/gallery/gallery.js';
import { blankIcons, iconOf } from '../helpers/icons.js';

const NOW = Date.parse('2026-09-07T12:00:00.000Z');

function item(overrides = {}) {
  return {
    resultId: overrides.resultId || crypto.randomUUID(),
    status: 'available',
    createdAt: '2026-09-07T08:00:00.000Z',
    prompt: 'cat in sunlight',
    apiModel: 'gpt-image-1',
    presetId: 'main',
    presetNameSnapshot: '主站 API',
    provider: 'openai',
    favorite: false,
    ...overrides,
  };
}

test('旧画廊数据迁移为单份提示词并补齐收藏默认值', () => {
  const normalized = normalizeGalleryItem({
    resultId: 'old',
    prompt: 'legacy prompt',
    presetId: 'novelai',
  });
  assert.equal(normalized.favorite, false);
  assert.equal(normalized.prompt, 'legacy prompt');
  assert.equal('promptSnapshot' in normalized, false);
  assert.equal(normalized.provider, 'novelai');
});

test('搜索和多个筛选条件组合生效，缺字段与空结果不报错', () => {
  const values = [
    item({ resultId: 'cat', favorite: true }),
    item({
      resultId: 'nai',
      prompt: '1girl, moon',
      apiModel: 'nai-diffusion-4-5-full',
      provider: 'novelai',
      presetId: 'novelai',
      artistPresetId: 'soft',
      artistPresetNameSnapshot: '柔光画师串',
      artistPromptSnapshot: 'artist:sample, watercolor',
      favorite: true,
    }),
    item({
      resultId: 'old',
      prompt: 'old cat',
      createdAt: '2026-08-01T00:00:00.000Z',
    }),
    { resultId: 'missing-fields', status: 'available' },
  ];
  assert.deepEqual(filterGalleryItems(values, {
    query: 'WATERCOLOR',
    favorite: 'favorite',
    provider: 'novelai',
    model: 'nai-diffusion-4-5-full',
    source: 'artist:soft',
    date: '7d',
  }, NOW).map(value => value.resultId), ['nai']);
  assert.deepEqual(filterGalleryItems(values, { query: 'not-found' }, NOW), []);
  const options = galleryFilterOptions(values);
  assert.ok(options.models.includes('gpt-image-1'));
  assert.ok(options.sources.some(value => value.label === '画师串：柔光画师串'));
  assert.ok(options.sources.some(value => value.label === 'API 预设：主站 API'));
});

test('批量收藏、取消收藏和删除只作用于当前筛选后选中的项目', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'https://tavern.example/',
  });
  const previous = {
    document: globalThis.document,
    window: globalThis.window,
    navigator: globalThis.navigator,
    confirm: globalThis.confirm,
  };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  globalThis.confirm = () => true;
  t.after(() => {
    globalThis.document = previous.document;
    globalThis.window = previous.window;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator });
    globalThis.confirm = previous.confirm;
    dom.window.close();
  });

  const values = [
    item({ resultId: 'cat-1', prompt: 'cat one' }),
    item({ resultId: 'cat-2', prompt: 'cat two' }),
    item({ resultId: 'dog', prompt: 'dog' }),
  ];
  const favoriteCalls = [];
  const deleteCalls = [];
  const api = {
    cleanupGallery: async () => ({}),
    galleryMetadata: async () => ({ items: structuredClone(values), total: values.length }),
    fileUrl: id => `/images/${id}.png`,
    downloadUrl: id => `/download/${id}`,
    setFavorite: async (id, favorite) => {
      favoriteCalls.push([id, favorite]);
      return { ...values.find(value => value.resultId === id), favorite };
    },
    deleteResult: async id => { deleteCalls.push(id); },
  };
  const page = createGalleryPage(api);
  document.body.append(page.root);
  await page.load();

  const buttons = () => [...page.root.querySelectorAll('button')];
  const click = label => buttons().find(value => value.textContent === label).click();
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  const search = page.root.querySelector('input[type="search"]');
  search.value = 'cat';
  search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 150));
  click('批量选择');
  const firstCatImage = page.root.querySelector('[data-result-id="cat-1"] img');
  firstCatImage.click();
  assert.equal(buttons().some(value => value.textContent === '已选择 1 张'), true);
  assert.equal(page.root.querySelector('[data-result-id="cat-1"] input[type="checkbox"]').checked, true);
  firstCatImage.click();
  assert.equal(buttons().some(value => value.textContent === '已选择 0 张'), true);
  click('选全部结果 2 张');
  click('批量收藏');
  await settle();
  assert.deepEqual(favoriteCalls, [['cat-1', true], ['cat-2', true]]);

  click('选全部结果 2 张');
  click('取消收藏');
  await settle();
  assert.deepEqual(favoriteCalls.slice(2), [['cat-1', false], ['cat-2', false]]);

  click('选全部结果 2 张');
  click('批量删除');
  await settle();
  assert.deepEqual(deleteCalls, ['cat-1', 'cat-2']);
  assert.equal(deleteCalls.includes('dog'), false);
});

test('画廊卡片标出渠道和画质：GPT 显示预设名和画质，NovelAI 显示画师串，老记录没记画质就不标', async t => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://tavern.example/' });
  const previous = { document: globalThis.document, window: globalThis.window, navigator: globalThis.navigator };
  globalThis.document = dom.window.document;
  globalThis.window = dom.window;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  t.after(() => {
    globalThis.document = previous.document;
    globalThis.window = previous.window;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator });
    dom.window.close();
  });

  const values = [
    item({ resultId: 'gpt-new', presetNameSnapshot: '稳定组', qualitySnapshot: 'max', requestedSize: '1024x1536', createdAt: '2026-09-07T09:00:00.000Z' }),
    item({ resultId: 'gpt-default', presetNameSnapshot: '主站 API', qualitySnapshot: '', createdAt: '2026-09-07T08:30:00.000Z' }),
    item({ resultId: 'gpt-dropped', presetNameSnapshot: '主站 API', qualitySnapshot: 'xhigh', compatibilityRetry: { adjustedParameters: ['quality'] }, createdAt: '2026-09-07T08:15:00.000Z' }),
    item({ resultId: 'gpt-old', presetNameSnapshot: '主站 API', createdAt: '2026-09-07T08:00:00.000Z' }),
    item({ resultId: 'gpt-bare', presetNameSnapshot: '', presetId: '', createdAt: '2026-09-07T07:30:00.000Z' }),
    item({
      resultId: 'nai', provider: 'novelai', presetId: 'novelai', apiModel: 'nai-diffusion-4-5-full',
      artistPresetId: 'soft', artistPresetNameSnapshot: '柔光画师串', createdAt: '2026-09-07T07:00:00.000Z',
    }),
  ];
  const api = {
    cleanupGallery: async () => ({}),
    galleryMetadata: async () => ({ items: structuredClone(values), total: values.length }),
    fileUrl: id => `/images/${id}.png`,
    downloadUrl: id => `/download/${id}`,
    setFavorite: async () => ({}),
    deleteResult: async () => {},
  };
  const page = createGalleryPage(api);
  document.body.append(page.root);
  await page.load();
  const badgesOf = id => [...page.root.querySelectorAll(`[data-result-id="${id}"] .stia-gallery-card__badge`)]
    .map(element => element.textContent);
  assert.deepEqual(badgesOf('gpt-new'), ['GPT · 稳定组', 'max']);
  assert.deepEqual(badgesOf('gpt-default'), ['GPT · 主站 API', '默认'], '没发 quality 的标「默认」');
  assert.deepEqual(badgesOf('gpt-dropped'), ['GPT · 主站 API', '默认（xhigh 被拒）'], '智能重试去掉过画质的照卡片的说法');
  assert.deepEqual(badgesOf('gpt-old'), ['GPT · 主站 API'], '1.7.0 之前的记录没记画质，不标');
  assert.deepEqual(badgesOf('gpt-bare'), ['GPT'], '连预设名都没记的只标引擎');
  assert.deepEqual(badgesOf('nai'), ['NAI · 柔光画师串'], 'NovelAI 标画师串，没有画质');
  assert.ok(page.root.querySelector('[data-result-id="nai"] .stia-gallery-card__badge').classList.contains('is-novelai'));
  assert.ok(page.root.querySelector('[data-result-id="gpt-new"] .stia-gallery-card__badge.is-quality'));
  assert.equal(page.root.querySelector('[data-result-id="gpt-new"] .stia-gallery-card__badges').nextElementSibling.tagName, 'STRONG', '小标在模型名上面');

  const search = page.root.querySelector('input[type="search"]');
  search.value = 'max';
  search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.deepEqual([...page.root.querySelectorAll('.stia-gallery-card')].map(card => card.dataset.resultId), ['gpt-new'], '搜索也认画质');

  const { info, badges } = galleryBadges(values[0]);
  assert.equal(info.size, '1024×1536', '原图查看层的信息行顺带带上尺寸');
  assert.deepEqual(badges.map(badge => badge.kind), ['openai', 'quality']);
});

test('画廊格子用缩略图；没有的先放原图、后台补好后换成小图；只给缺的那张补', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://tavern.example/' });
  const previous = { document: globalThis.document, window: globalThis.window };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  try {
    const values = [
      item({ resultId: 'with-thumb', thumbnailPath: 'user/images/st-image-atelier-thumbs/with-thumb-thumb.jpeg' }),
      item({ resultId: 'no-thumb' }),
    ];
    const ensured = [];
    const api = {
      cleanupGallery: async () => ({}),
      galleryMetadata: async () => ({ items: structuredClone(values), total: values.length }),
      fileUrl: id => `/images/${id}.png`,
      downloadUrl: id => `/download/${id}`,
      thumbnailUrl: id => (values.find(value => value.resultId === id)?.thumbnailPath ? `/thumbs/${id}.jpeg` : `/images/${id}.png`),
      ensureThumbnail: async id => {
        ensured.push(id);
        const path = `user/images/st-image-atelier-thumbs/${id}-thumb.jpeg`;
        values.find(value => value.resultId === id).thumbnailPath = path;
        return path;
      },
      setFavorite: async () => ({}),
      deleteResult: async () => {},
    };
    const page = createGalleryPage(api);
    document.body.append(page.root);
    await page.load();
    const src = id => page.root.querySelector(`[data-result-id="${id}"] img`).getAttribute('src');
    assert.equal(src('with-thumb'), '/thumbs/with-thumb.jpeg', '有缩略图的格子用缩略图');
    assert.equal(src('no-thumb'), '/images/no-thumb.png', '没有的先放原图');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.deepEqual(ensured, ['no-thumb'], '只给没有缩略图的那张补');
    assert.equal(src('no-thumb'), '/thumbs/no-thumb.jpeg', '补好后格子换成小图');
  } finally {
    globalThis.document = previous.document;
    globalThis.window = previous.window;
  }
});

test('filterGalleryItems：scope 只留当前聊天的图，和搜索、别的筛选叠加', async () => {
  const { chatScope } = await import('../../src/ui/state/chat-scope.js');
  const scope = chatScope([{ extra: { stImageAtelier: { messageUuid: 'm1', tagIds: ['t1'] } } }], '这个聊天');
  const values = [
    item({ resultId: 'here-by-tag', tagId: 't1', chatId: '改名前', prompt: 'cat' }),
    item({ resultId: 'here-by-name', tagId: 'x', chatId: '这个聊天', prompt: 'dog' }),
    item({ resultId: 'elsewhere', tagId: 'y', chatId: '别的聊天', prompt: 'cat' }),
  ];
  assert.deepEqual(filterGalleryItems(values, { scope }, NOW).map(value => value.resultId).sort(), ['here-by-name', 'here-by-tag']);
  assert.deepEqual(filterGalleryItems(values, { scope, query: 'cat' }, NOW).map(value => value.resultId), ['here-by-tag']);
  assert.equal(filterGalleryItems(values, {}, NOW).length, 3, '不给 scope 就是全部');
});

test('画廊「只看这个聊天」和看图器里的「跳到所在楼层」', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://tavern.example/' });
  const previous = { document: globalThis.document, window: globalThis.window, navigator: globalThis.navigator };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  try {
    const { chatScope } = await import('../../src/ui/state/chat-scope.js');
    const values = [
      item({ resultId: 'here', tagId: 't1', messageUuid: 'm1', chatId: '这个聊天', prompt: 'cat here' }),
      item({ resultId: 'other', tagId: 't9', messageUuid: 'm9', chatId: '别的聊天', prompt: 'cat elsewhere' }),
    ];
    let scope = chatScope([{ extra: { stImageAtelier: { messageUuid: 'm1', tagIds: ['t1'] } } }], '这个聊天');
    const jumps = [];
    let outcome = { ok: true, messageId: 12, placement: 'active' };
    const navigated = [];
    const api = {
      cleanupGallery: async () => ({}),
      galleryMetadata: async () => ({ items: structuredClone(values), total: values.length }),
      fileUrl: id => `/images/${id}.png`,
      downloadUrl: id => `/download/${id}`,
      chatScope: () => scope,
      jumpToResult: async record => { jumps.push(record.resultId); return outcome; },
      setFavorite: async () => ({}),
      deleteResult: async () => {},
    };
    const page = createGalleryPage(api, { onNavigate: value => navigated.push(value) });
    document.body.append(page.root);
    await page.load();
    const ids = () => [...page.root.querySelectorAll('[data-result-id]')].map(node => node.dataset.resultId);
    const toggle = [...page.root.querySelectorAll('button')].find(node => node.textContent.includes('只看这个聊天'));
    assert.deepEqual(ids().sort(), ['here', 'other'], '默认是全部聊天的图');
    assert.equal(toggle.disabled, false);
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');

    toggle.click();
    assert.deepEqual(ids(), ['here'], '只剩这个聊天的图');
    assert.equal(toggle.getAttribute('aria-pressed'), 'true');
    assert.match(page.root.textContent, /1 \/ 2 张/);

    /* 这个聊天的图：看图器里有「跳到所在楼层」。 */
    page.root.querySelector('[data-result-id="here"] img').click();
    const viewer = () => document.querySelector('.stia-image-viewer');
    const jump = () => [...(viewer()?.querySelectorAll('button') || [])].find(node => node.textContent === '跳到所在楼层');
    assert.ok(jump(), '有跳转按钮');
    jump().click();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(jumps, ['here']);
    assert.deepEqual(navigated, [outcome], '告诉面板该关了');
    assert.equal(viewer(), null, '跳过去之后看图器关掉');

    /* 那一楼已经不在了：留在看图器里把原因写出来。 */
    outcome = { ok: false, reason: 'not-in-chat' };
    page.root.querySelector('[data-result-id="here"] img').click();
    jump().click();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.match(viewer().textContent, /找不到这张图所在的楼层/);
    assert.equal(navigated.length, 1);
    viewer().querySelector('.stia-image-viewer__close').click();

    /* 别的聊天的图：没有跳转按钮，写明是哪个聊天里画的。 */
    toggle.click();
    assert.deepEqual(ids().sort(), ['here', 'other']);
    page.root.querySelector('[data-result-id="other"] img').click();
    assert.equal(jump(), undefined, '不是这个聊天的图不给跳');
    assert.match(viewer().textContent, /画于聊天「别的聊天」/);
    viewer().querySelector('.stia-image-viewer__close').click();

    /* 没打开聊天：开关用不了，也不会卡在「只看这个聊天」上。 */
    toggle.click();
    scope = chatScope([], '');
    await page.load();
    assert.equal(toggle.disabled, true);
    assert.equal(toggle.getAttribute('aria-pressed'), 'false');
    assert.deepEqual(ids().sort(), ['here', 'other']);
  } finally {
    globalThis.document = previous.document;
    globalThis.window = previous.window;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator });
  }
});

test('2.6.0 画廊的样子：搜索框带放大镜，两个开关各带图标；在搜索、筛选时才有「清除筛选」，「筛选」收着也写着选了几项；星星是画的', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://tavern.example/' });
  const previous = { document: globalThis.document, window: globalThis.window, navigator: globalThis.navigator };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  try {
    const { chatScope } = await import('../../src/ui/state/chat-scope.js');
    const values = [
      item({ resultId: 'loved', tagId: 't1', messageUuid: 'm1', chatId: '这个聊天', prompt: 'cat', favorite: true }),
      item({ resultId: 'plain', tagId: 't2', messageUuid: 'm2', chatId: '别的聊天', prompt: 'dog' }),
    ];
    const api = {
      cleanupGallery: async () => ({}),
      galleryMetadata: async () => ({ items: structuredClone(values), total: values.length }),
      fileUrl: id => `/images/${id}.png`,
      downloadUrl: id => `/download/${id}`,
      chatScope: () => chatScope([{ extra: { stImageAtelier: { messageUuid: 'm1', tagIds: ['t1'] } } }], '这个聊天'),
      setFavorite: async (id, favorite) => ({ ...values.find(value => value.resultId === id), favorite }),
      deleteResult: async () => {},
    };
    const page = createGalleryPage(api);
    document.body.append(page.root);
    await page.load();
    const root = page.root;
    const byText = text => [...root.querySelectorAll('button')].find(node => node.textContent === text);
    const change = control => control.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    const clear = root.querySelector('.stia-gallery-clear');
    const count = () => root.querySelector('.stia-gallery-count').textContent;

    /* 顶上：搜索、两个开关、筛选；张数那一行紧挨着图片。「画廊」两个字标签页上已经有了，这里不再写。 */
    assert.deepEqual(
      [...root.children].map(node => node.className.split(' ')[0]),
      ['stia-gallery-tools', 'stia-gallery-filters', 'stia-gallery-batch', 'stia-gallery-heading', 'stia-status', 'stia-gallery-grid', 'stia-button'],
    );
    assert.equal(root.querySelector('.stia-gallery-heading strong'), null);
    assert.equal(count(), '2 张');
    const tools = [...root.querySelector('.stia-gallery-tools').children];
    assert.deepEqual(tools.map(node => node.tagName), ['LABEL', 'BUTTON', 'BUTTON']);
    assert.equal(iconOf(tools[0]), 'search');
    assert.ok(tools[0].querySelector('input[type="search"]'));
    assert.deepEqual(tools.slice(1).map(node => [iconOf(node), node.textContent, node.getAttribute('aria-pressed')]), [
      ['chat', '只看这个聊天', 'false'],
      ['select', '批量选择', 'false'],
    ]);
    assert.equal(iconOf(root.querySelector('.stia-gallery-filters summary')), 'filter');
    assert.deepEqual(blankIcons(root), [], '用到的图标都画得出来');

    /* 没在搜索、筛选：没有「清除筛选」，「筛选」后面也没有数字。 */
    const active = root.querySelector('.stia-gallery-filters__active');
    assert.equal(clear.hidden, true);
    assert.equal(active.hidden, true);
    assert.equal(clear.textContent, '清除筛选');
    assert.equal(clear.getAttribute('aria-label'), '清除搜索和筛选');

    /* 选了一个下拉。 */
    const [favoriteFilter, providerFilter] = root.querySelectorAll('.stia-gallery-filters select');
    favoriteFilter.value = 'favorite';
    change(favoriteFilter);
    assert.equal(count(), '1 / 2 张');
    assert.equal(clear.hidden, false);
    assert.equal(active.hidden, false);
    assert.equal(active.textContent, '1 项');
    providerFilter.value = 'openai';
    change(providerFilter);
    assert.equal(active.textContent, '2 项');

    /* 点「清除筛选」：全回去。 */
    clear.click();
    assert.equal(count(), '2 张');
    assert.equal(favoriteFilter.value, 'all');
    assert.equal(clear.hidden, true);
    assert.equal(active.hidden, true);

    /* 只开「只看这个聊天」、只在搜索框里打字，也都算在筛选。 */
    byText('只看这个聊天').click();
    assert.equal(clear.hidden, false);
    assert.equal(active.hidden, true, '「几项」只数下拉');
    const scopeToggle = byText('只看这个聊天');
    assert.equal(iconOf(scopeToggle), 'check', '开着时图标换成对勾');
    assert.ok(scopeToggle.classList.contains('stia-button--primary'));
    clear.click();
    assert.equal(iconOf(byText('只看这个聊天')), 'chat');
    const search = root.querySelector('input[type="search"]');
    search.value = 'dog';
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(count(), '1 / 2 张');
    assert.equal(clear.hidden, false);
    clear.click();
    assert.equal(search.value, '');

    /* 星星：收藏了的是实心、金色那一档；没收藏的是空心。名字写在 aria-label 上。 */
    const star = id => root.querySelector(`[data-result-id="${id}"] .stia-gallery-card__favorite`);
    assert.equal(star('loved').textContent, '');
    assert.equal(iconOf(star('loved')), 'star');
    assert.equal(star('loved').querySelector('.stia-icon').getAttribute('fill'), 'currentColor');
    assert.ok(star('loved').classList.contains('is-on'));
    assert.equal(star('loved').getAttribute('aria-label'), '取消收藏');
    assert.equal(star('plain').querySelector('.stia-icon').getAttribute('fill'), 'none');
    assert.equal(star('plain').classList.contains('is-on'), false);
    assert.equal(star('plain').getAttribute('aria-label'), '收藏');
    assert.equal(star('plain').classList.contains('stia-button'), false, '不套普通按钮的底色');
    star('plain').click();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.ok(star('plain').classList.contains('is-on'), '点了就变实心');

    /* 批量选择：开关亮起来，写着选了几张；批量那一排最后是「退出批量」。 */
    byText('批量选择').click();
    const batchToggle = byText('已选择 0 张');
    assert.equal(batchToggle.getAttribute('aria-pressed'), 'true');
    assert.ok(batchToggle.classList.contains('stia-button--primary'));
    assert.equal(iconOf(batchToggle), 'select');
    const batch = [...root.querySelector('.stia-gallery-batch').children];
    assert.equal(root.querySelector('.stia-gallery-batch').hidden, false);
    assert.deepEqual(batch.map(node => node.textContent), ['选已加载 2 张', '选全部结果 2 张', '取消全选', '放入收藏夹', '批量收藏', '取消收藏', '批量下载', '批量删除', '退出批量']);
    assert.ok(batch.at(-1).classList.contains('stia-gallery-batch__exit'));
    assert.deepEqual(blankIcons(root), []);
    byText('退出批量').click();
    assert.equal(byText('批量选择').getAttribute('aria-pressed'), 'false');

    /* 搜不到：一个图标、一句话、一个清除键。 */
    search.value = '没有这样的图';
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 150));
    const empty = root.querySelector('.stia-empty');
    assert.equal(iconOf(empty), 'image');
    assert.match(empty.textContent, /没有符合当前搜索和筛选条件的图片/);
    assert.equal(empty.querySelector('button').textContent, '清除搜索和筛选');
    empty.querySelector('button').click();
    assert.equal(root.querySelector('.stia-empty'), null);
    assert.equal(count(), '2 张');
  } finally {
    globalThis.document = previous.document;
    globalThis.window = previous.window;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator });
  }
});

test('2.7.0 画廊里点开一张后在看图器里左右翻：按画廊现在的顺序（筛选之后的全部），删掉一张接着看下一张，关掉后画廊停在最后看的那张上', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://tavern.example/' });
  const previous = { document: globalThis.document, window: globalThis.window, navigator: globalThis.navigator };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  const revealed = [];
  dom.window.Element.prototype.scrollIntoView = function scrollIntoView(options) {
    revealed.push([this.dataset.resultId, options?.block]);
  };
  const confirmed = [];
  globalThis.confirm = message => { confirmed.push(message); return true; };
  try {
    /* 35 张：一页只加载 30 张，后 5 张在「加载更多」后面。时间从新到旧：n01 最新。 */
    const values = Array.from({ length: 35 }, (_, index) => {
      const number = String(index + 1).padStart(2, '0');
      return item({
        resultId: `n${number}`,
        prompt: index % 2 ? `dog ${number}` : `cat ${number}`,
        createdAt: new Date(Date.UTC(2026, 8, 7, 8, 0, 0) - index * 60_000).toISOString(),
      });
    });
    const deleted = [];
    const api = {
      cleanupGallery: async () => ({}),
      galleryMetadata: async () => ({ items: structuredClone(values), total: values.length }),
      fileUrl: id => `/images/${id}.png`,
      downloadUrl: id => `/download/${id}`,
      setFavorite: async () => ({}),
      deleteResult: async id => { deleted.push(id); },
    };
    const page = createGalleryPage(api);
    document.body.append(page.root);
    await page.load();
    const tiles = () => [...page.root.querySelectorAll('[data-result-id]')].map(node => node.dataset.resultId);
    const viewer = () => document.querySelector('.stia-image-viewer');
    const title = () => viewer().querySelector('.stia-image-viewer__toolbar strong').textContent;
    const shown = () => viewer().querySelector('.stia-image-viewer__image').getAttribute('src');
    const arrow = name => viewer().querySelector(`.stia-image-viewer__nav.${name}`);
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(tiles().length, 30);

    /* 点开第 30 张（这一页最后一张）：标题写着是 35 张里的第 30 张，还能往后翻到没加载出来的那几张。 */
    page.root.querySelector('[data-result-id="n30"] img').click();
    assert.equal(title(), '30 / 35');
    assert.equal(shown(), '/images/n30.png');
    arrow('is-next').click();
    assert.equal(title(), '31 / 35');
    assert.equal(shown(), '/images/n31.png');
    assert.match(viewer().textContent, /cat 31/, '提示词是这一张的');
    arrow('is-prev').click();
    arrow('is-prev').click();
    assert.equal(shown(), '/images/n29.png');
    arrow('is-next').click();
    arrow('is-next').click();
    arrow('is-next').click();
    assert.equal(shown(), '/images/n32.png');

    /* 关掉：画廊加载到这一张，并把它滚到眼前。 */
    viewer().querySelector('.stia-image-viewer__close').click();
    assert.equal(viewer(), null);
    assert.equal(tiles().length, 35, '后面那几张加载出来了');
    assert.deepEqual(revealed.at(-1), ['n32', 'nearest'], '停在最后看的那张上；本来就在眼前的话不动');

    /* 翻着看时删一张：接着看后面那张，画廊里也少了一张。 */
    page.root.querySelector('[data-result-id="n02"] img').click();
    assert.equal(title(), '2 / 35');
    [...viewer().querySelectorAll('button')].find(node => node.textContent === '删除').click();
    await settle();
    assert.deepEqual(deleted, ['n02']);
    assert.equal(confirmed.length, 1);
    assert.ok(viewer(), '看图器不关');
    assert.equal(shown(), '/images/n03.png');
    assert.equal(title(), '2 / 34');
    assert.equal(tiles().includes('n02'), false);
    viewer().querySelector('.stia-image-viewer__close').click();

    /* 搜索之后翻的是搜出来的那些。 */
    const search = page.root.querySelector('input[type="search"]');
    search.value = 'dog';
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 150));
    page.root.querySelector('[data-result-id="n04"] img').click();
    assert.equal(title(), '1 / 16', 'n02 删了，剩 16 张 dog');
    assert.equal(arrow('is-prev').hidden, true);
    arrow('is-next').click();
    assert.equal(shown(), '/images/n06.png', '跳过中间那张 cat');
    viewer().querySelector('.stia-image-viewer__close').click();

    /* 只有一张时没有箭头。 */
    search.value = 'cat 35';
    search.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 150));
    page.root.querySelector('[data-result-id="n35"] img').click();
    assert.equal(title(), '查看原图');
    assert.equal(arrow('is-prev').hidden, true);
    assert.equal(arrow('is-next').hidden, true);
    viewer().querySelector('.stia-image-viewer__close').click();
  } finally {
    delete globalThis.confirm;
    globalThis.document = previous.document;
    globalThis.window = previous.window;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: previous.navigator });
  }
});

test('追加、单选、收藏保留前面的格子，区分已加载和所有搜索结果', async t => {
  const dom = new JSDOM('<body></body>');
  const previous = globalThis.document;
  globalThis.document = dom.window.document;
  t.after(() => { globalThis.document = previous; dom.window.close(); });
  const items = Array.from({ length: 83 }, (_, i) => item({ resultId: 'i' + i }));
  const page = createGalleryPage({
    galleryMetadata: async () => ({ items }),
    setFavorite: async (id, favorite) => ({ ...items.find(r => r.resultId === id), favorite }),
    fileUrl: id => '/' + id,
  });
  document.body.append(page.root);
  await page.load();
  const click = label => [...document.querySelectorAll('button')].find(b => b.textContent === label).click();
  const first = document.querySelector('article');
  click('加载更多');
  assert.ok(first.isConnected);
  first.querySelector('button').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(document.querySelectorAll('article').length, 60);
  assert.ok(first.isConnected);
  click('批量选择');
  const current = document.querySelector('article');
  current.querySelector('img').click();
  assert.ok(current.isConnected);
  click('选全部结果 83 张');
  assert.ok(page.root.textContent.includes('已选择 83 张'));
  click('选已加载 60 张');
  assert.ok(page.root.textContent.includes('已选择 60 张'));
});

test('批量任务最多同时两项，单张失败不影响后面的图', async () => {
  const { runBatch } = await import('../../src/ui/pages/gallery/gallery.js');
  let active = 0;
  let peak = 0;
  const done = await runBatch([1, 2, 3, 4, 5], async n => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    if (n === 2) throw Error('failed');
    return n;
  });
  assert.equal(peak, 2);
  assert.equal(done[1].status, 'rejected');
  assert.equal(done[4].value, 5);
});
