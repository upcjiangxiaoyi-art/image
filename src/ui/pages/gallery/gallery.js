import { makeImageSaveable, openImageViewer } from '../../media/image-viewer.js';
import { imageInfo } from '../../renderer/card.js';
import { filterGalleryItems, galleryFilterOptions, normalizeGalleryItem } from './gallery-query.js';
import { belongsToChat, hasChat } from '../../state/chat-scope.js';
import { icon, setIconLabel } from '../../icons.js';

const PAGE_SIZE = 30;

// 保留输入顺序和每项失败信息，不一次发起整座画廊的请求。
export async function runBatch(items, action) {
  const results = [];
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      try {
        results[index] = { status: 'fulfilled', value: await action(items[index]) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  }
  await Promise.all([worker(), worker()]);
  return results;
}

function formatDate(value) {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function button(label, className = '', iconName = '') {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = `stia-button ${className}`.trim();
  if (iconName) setIconLabel(element, iconName, label);
  else element.textContent = label;
  return element;
}

function select(options) {
  const element = document.createElement('select');
  for (const [value, label] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    element.append(option);
  }
  return element;
}

function replaceOptions(control, options) {
  const previous = control.value;
  control.replaceChildren();
  for (const [value, label] of options) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    control.append(option);
  }
  control.value = [...control.options].some(option => option.value === previous) ? previous : '';
}

function isMobileBrowser() {
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
}

/* 这张图是哪条渠道画的：GPT 显示 API 预设名，NovelAI 显示画师串；没记的只标引擎。
   和卡片下方的信息同一套规则（imageInfo），画廊里没有生成记录，只看图片记录。 */
export function galleryBadges(result) {
  const info = imageInfo(result, null);
  const novelai = result?.provider === 'novelai';
  const engine = novelai ? 'NAI' : 'GPT';
  const badges = [{
    kind: novelai ? 'novelai' : 'openai',
    text: info.preset ? `${engine} · ${info.preset}` : engine,
  }];
  /* 画质只有 GPT 有；1.7.0 之前的记录没记，就不标。 */
  if (!novelai && info.quality) badges.push({ kind: 'quality', text: info.quality });
  return { info, badges };
}

/* onNavigate：从画廊跳去聊天里的某一楼时调用（设置面板用它把自己关掉）。 */
export function createGalleryPage(api, { onError = () => {}, onNavigate = () => {}, studio } = {}) {
  const root = document.createElement('section');
  root.className = 'stia-gallery-page';
  /* 图片上面的一行：左边是张数，右边是「清除筛选」。没在搜索、筛选时右边什么都没有。
     「画廊」两个字顶上的标签页已经写了，这里不再写一遍。 */
  const heading = document.createElement('div');
  heading.className = 'stia-gallery-heading';
  const count = document.createElement('span');
  count.className = 'stia-gallery-count';
  count.textContent = '0 张';
  const clear = button('清除筛选', 'stia-button--ghost stia-gallery-clear', 'close');
  clear.setAttribute('aria-label', '清除搜索和筛选');
  clear.hidden = true;
  heading.append(count, clear);

  const tools = document.createElement('div');
  tools.className = 'stia-gallery-tools';
  const searchBox = document.createElement('label');
  searchBox.className = 'stia-gallery-search';
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = '搜索提示词、模型、预设或画师串';
  search.setAttribute('aria-label', '搜索画廊');
  searchBox.append(icon('search'), search);
  const batchToggle = button('批量选择', '', 'select');
  batchToggle.setAttribute('aria-pressed', 'false');
  /* 只看这个聊天：按当前聊天里的引用认，聊天改过名也认得。 */
  const scopeToggle = button('只看这个聊天', '', 'chat');
  scopeToggle.setAttribute('aria-pressed', 'false');
  tools.append(searchBox, scopeToggle, batchToggle);

  const filtersPanel = document.createElement('details');
  filtersPanel.className = 'stia-gallery-filters';
  const filtersSummary = document.createElement('summary');
  const filtersLabel = document.createElement('span');
  filtersLabel.textContent = '筛选';
  /* 收着的时候也看得出选了几项。 */
  const filtersActive = document.createElement('span');
  filtersActive.className = 'stia-gallery-filters__active';
  filtersActive.hidden = true;
  filtersSummary.append(icon('filter'), filtersLabel, filtersActive);
  const filters = document.createElement('div');
  filters.className = 'stia-gallery-filters__grid';
  const favoriteFilter = select([
    ['all', '全部收藏状态'],
    ['favorite', '仅收藏'],
    ['not-favorite', '未收藏'],
  ]);
  const providerFilter = select([
    ['all', '全部引擎'],
    ['openai', 'GPT / OpenAI'],
    ['novelai', 'NovelAI'],
  ]);
  const modelFilter = select([['', '全部模型']]);
  const sourceFilter = select([['', '全部 API 预设 / 画师串']]);
  const dateFilter = select([
    ['', '全部日期'],
    ['today', '今天'],
    ['7d', '最近 7 天'],
    ['30d', '最近 30 天'],
  ]);
  const role = select([['', '全部角色']]);
  const folder = select([['', '全部收藏夹']]);
  for (const control of [favoriteFilter, providerFilter, modelFilter, sourceFilter, dateFilter, role, folder]) {
    control.setAttribute('aria-label', control.options[0].textContent);
    filters.append(control);
  }
  filtersPanel.append(filtersSummary, filters);

  const batchBar = document.createElement('div');
  batchBar.className = 'stia-gallery-batch';
  batchBar.hidden = true;
  const selectVisible = button('选已加载');
  const selectAll = button('选全部结果');
  const move = button('放入收藏夹');
  move.hidden = !api.setFolder || api.mode?.() === 'server';
  const clearSelection = button('取消全选');
  const favoriteSelected = button('批量收藏', '', 'star');
  const unfavoriteSelected = button('取消收藏');
  const downloadSelected = button('批量下载', '', 'download');
  const deleteSelected = button('批量删除', 'stia-button--danger-soft', 'trash');
  const exitBatch = button('退出批量', 'stia-button--ghost stia-gallery-batch__exit');
  batchBar.append(selectVisible, selectAll, clearSelection, move, favoriteSelected, unfavoriteSelected,
    downloadSelected, deleteSelected, exitBatch);

  const status = document.createElement('p');
  status.className = 'stia-status';
  status.setAttribute('role', 'status');
  status.hidden = true;
  const grid = document.createElement('div');
  grid.className = 'stia-gallery-grid';
  const empty = document.createElement('div');
  empty.className = 'stia-empty';
  const emptyText = document.createElement('p');
  const emptyClear = button('清除搜索和筛选');
  empty.append(icon('image'), emptyText, emptyClear);
  const loadMore = button('加载更多');

  let allItems = [];
  let filteredItems = [];
  let visibleCount = PAGE_SIZE;
  let loading = false;
  let batchMode = false;
  let onlyThisChat = false;
  const selectedIds = new Set();

  function currentScope() {
    return typeof api.chatScope === 'function' ? api.chatScope() : null;
  }

  function syncScopeToggle() {
    const available = hasChat(currentScope());
    if (!available) onlyThisChat = false;
    scopeToggle.disabled = !available;
    scopeToggle.title = available ? '' : '先打开一个聊天';
    scopeToggle.classList.toggle('stia-button--primary', onlyThisChat);
    scopeToggle.setAttribute('aria-pressed', String(onlyThisChat));
    setIconLabel(scopeToggle, onlyThisChat ? 'check' : 'chat', '只看这个聊天');
  }

  /* 下拉里选了几项（不算搜索框和「只看这个聊天」）。 */
  function activeFilterCount() {
    return [role.value, folder.value, favoriteFilter.value !== 'all', providerFilter.value !== 'all', modelFilter.value, sourceFilter.value, dateFilter.value]
      .filter(Boolean).length;
  }

  function syncFilterState() {
    const amount = activeFilterCount();
    filtersActive.hidden = amount === 0;
    filtersActive.textContent = amount ? `${amount} 项` : '';
    clear.hidden = !(amount || search.value.trim() || onlyThisChat);
  }

  function currentFilters() {
    return {
      scope: onlyThisChat ? currentScope() : null,
      query: search.value,
      favorite: favoriteFilter.value,
      provider: providerFilter.value,
      model: modelFilter.value,
      source: sourceFilter.value,
      date: dateFilter.value,
    };
  }

  function announce(message, isError = false, error = null) {
    status.hidden = !message;
    status.textContent = message || '';
    status.className = `stia-status${isError ? ' stia-error' : ''}`;
    if (isError && message) onError({ ...error, message }, '画廊操作失败');
  }

  function syncFilterOptions() {
    const roles = new Map();
    const folders = new Set();
    for (const item of allItems) {
      roles.set(item.characterKey || '-', item.characterName || item.characterKey || '未记录角色');
      if (item.folder && item.favorite) folders.add(item.folder);
    }
    replaceOptions(role, [['', '全部角色'], ...roles]);
    replaceOptions(folder, [['', '全部收藏夹'], ...[...folders].sort().map(name => [name, name])]);
    const options = galleryFilterOptions(allItems);
    replaceOptions(modelFilter, [['', '全部模型'], ...options.models.map(value => [value, value])]);
    replaceOptions(sourceFilter, [['', '全部 API 预设 / 画师串'], ...options.sources.map(item => [item.value, item.label])]);
  }

  function promptOf(result) {
    return result.prompt || '';
  }

  async function removeResult(result, { ask = true } = {}) {
    if (ask) {
      const warning = result.favorite
        ? '这张图片已收藏。确定仍要永久删除吗？此操作不可撤销。'
        : '确定删除这张本地图片吗？此操作不可撤销。';
      if (!confirm(warning)) return false;
    }
    await api.deleteResult(result.resultId);
    allItems = allItems.filter(item => item.resultId !== result.resultId);
    selectedIds.delete(result.resultId);
    syncFilterOptions();
    applyFilters({ preserveSelection: true });
    return true;
  }

  /* 跳到这张图所在的楼层：关掉看图器和面板，聊天滚到那一楼并闪一下。 */
  async function jumpTo(result) {
    const outcome = await api.jumpToResult(result);
    if (!outcome?.ok) {
      return outcome?.reason === 'not-rendered'
        ? `这张图在第 ${outcome.messageId} 楼，但酒馆没能把这一楼加载出来；在聊天里往上翻到那一楼再试`
        : '当前聊天里找不到这张图所在的楼层（那一楼可能删了或重新生成过）';
    }
    onNavigate(outcome);
    if (outcome.placement === 'swipe') {
      globalThis.toastr?.info?.('这张图在这一楼的另一个滑动版本里，左右滑一下能看到。', '画笺', { timeOut: 8000 });
    }
    return true;
  }

  /* 看图器关掉时：画廊停在最后看的那张上（翻过好多张以后不用再从原来的位置往下找）。
     那张还没加载出来（在「加载更多」后面）就先加载到它。本来就在眼前的不动。 */
  function reveal(resultId) {
    const index = filteredItems.findIndex(item => item.resultId === resultId);
    if (index < 0) return;
    if (index >= visibleCount) {
      visibleCount = Math.ceil((index + 1) / PAGE_SIZE) * PAGE_SIZE;
      render();
    }
    const card = [...grid.children].find(entry => entry.dataset?.resultId === resultId);
    card?.scrollIntoView?.({ block: 'nearest' });
  }

  /* 看图器里这张图的内容。左右翻按画廊现在的顺序（搜索、筛选之后的全部，不只是已经加载出来的那几十张），
     每次都按当时的列表现算：翻着看时删了一张，前后还是接得上。 */
  function viewerOptions(result) {
    const { info, badges } = galleryBadges(result);
    const scope = currentScope();
    const here = belongsToChat(scope, result);
    const indexNow = () => filteredItems.findIndex(item => item.resultId === result.resultId);
    return {
      src: api.fileUrl(result.resultId),
      alt: promptOf(result).slice(0, 120),
      filename: result.resultId,
      prompt: promptOf(result),
      meta: [
        result.apiModel || '未知模型',
        ...badges.map(badge => (badge.kind === 'quality' ? `画质 ${badge.text}` : badge.text)),
        info.size && info.size !== '默认尺寸' ? info.size : '',
        formatDate(result.createdAt),
        `${Math.round((result.byteSize || 0) / 1024)} KB`,
        /* 不是当前聊天的图：写明是哪个聊天里画的，要跳过去得先打开那个聊天。 */
        scope && !here && result.chatId ? `画于聊天「${result.chatId}」` : '',
      ].filter(Boolean).join(' · '),
      onJump: here && typeof api.jumpToResult === 'function' ? () => jumpTo(result) : undefined,
      onDelete: () => removeResult(result),
      position: () => {
        const index = indexNow();
        return index < 0 ? null : { index, total: filteredItems.length };
      },
      neighbor: delta => {
        const index = indexNow();
        const target = index < 0 ? null : filteredItems[index + delta];
        return target ? viewerOptions(target) : null;
      },
      onClose: () => reveal(result.resultId),
    };
  }

  function detail(result) {
    openImageViewer(viewerOptions(result));
  }

  async function toggleFavorite(result, favorite) {
    const previousFolder = result.folder;
    const wasFiltered = Boolean(folder.value);
    const next = !result.favorite;
    const updated = normalizeGalleryItem(await api.setFavorite(result.resultId, next));
    const index = allItems.findIndex(item => item.resultId === result.resultId);
    if (index >= 0) allItems[index] = updated;
    Object.assign(result, updated);
    studio?.updateImage(updated);
    if (previousFolder) syncFilterOptions();
    if (favoriteFilter.value !== 'all' || wasFiltered) applyFilters({ preserveSelection: true });
    else {
      favorite.classList.toggle('is-on', next);
      favorite.setAttribute('aria-pressed', String(next));
      favorite.setAttribute('aria-label', next ? '取消收藏' : '收藏');
      favorite.replaceChildren(icon('star', { filled: next }));
    }
    announce(next ? '已收藏' : '已取消收藏');
  }

  function toggleSelection(resultId, card) {
    if (selectedIds.has(resultId)) selectedIds.delete(resultId);
    else selectedIds.add(resultId);
    syncCard(card);
    syncBatchState();
  }

  /* 格子里放缩略图（有就用，没有退回原图）；点开看图器、下载都是原图。 */
  function tileUrl(result) {
    return typeof api.thumbnailUrl === 'function' ? api.thumbnailUrl(result.resultId) : api.fileUrl(result.resultId);
  }

  const isShown = () => root.isConnected && !root.hidden && !root.closest('[hidden]');
  let backfillToken = 0;
  /* 1.9.0 之前的图没有缩略图：这一屏里缺的在后台一张张补（同一时刻只做一张），补好就把格子换成小图，
     大图的解码内存随手释放。重画这一屏、关掉画廊就停。 */
  async function backfillThumbnails() {
    if (typeof api.ensureThumbnail !== 'function') return;
    backfillToken += 1;
    const token = backfillToken;
    const pending = filteredItems.slice(0, visibleCount).filter(item => !item.thumbnailPath);
    for (const item of pending) {
      if (token !== backfillToken || !isShown()) return;
      const path = await api.ensureThumbnail(item.resultId).catch(() => null);
      if (!path) continue;
      item.thumbnailPath = path;
      const stored = allItems.find(entry => entry.resultId === item.resultId);
      if (stored) stored.thumbnailPath = path;
      if (token !== backfillToken) return;
      const card = [...grid.children].find(entry => entry.dataset?.resultId === item.resultId);
      const tile = card?.querySelector('img');
      if (tile) tile.src = tileUrl(item);
    }
  }

  function addCard(result) {
    const card = document.createElement('article');
    card.className = 'stia-gallery-card';
    card.dataset.resultId = result.resultId;
    card.classList.toggle('is-selected', selectedIds.has(result.resultId));
    const cardTools = document.createElement('div');
    cardTools.className = 'stia-gallery-card__tools';
    const favorite = document.createElement('button');
    favorite.type = 'button';
    favorite.className = 'stia-gallery-card__favorite';
    favorite.classList.toggle('is-on', Boolean(result.favorite));
    favorite.append(icon('star', { filled: Boolean(result.favorite) }));
    favorite.setAttribute('aria-label', result.favorite ? '取消收藏' : '收藏');
    favorite.setAttribute('aria-pressed', String(result.favorite));
    favorite.addEventListener('click', event => {
      event.stopPropagation();
      favorite.disabled = true;
      void toggleFavorite(result, favorite).catch(error => announce(error.message, true, error))
        .finally(() => { favorite.disabled = false; });
    });
    cardTools.append(favorite);
    if (batchMode) {
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selectedIds.has(result.resultId);
      checkbox.setAttribute('aria-label', `选择图片 ${result.resultId}`);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedIds.add(result.resultId);
        else selectedIds.delete(result.resultId);
        syncCard(card);
        syncBatchState();
      });
      cardTools.prepend(checkbox);
    }
    const image = document.createElement('img');
    image.src = tileUrl(result);
    /* 缩略图文件不在了（手动清过目录）就退回原图。 */
    image.addEventListener('error', () => {
      const fallback = api.fileUrl(result.resultId);
      if (image.getAttribute('src') !== fallback) image.src = fallback;
    }, { once: true });
    image.alt = promptOf(result).slice(0, 100);
    image.loading = 'lazy';
    image.decoding = 'async';
    makeImageSaveable(image, () => {
      if (batchMode) {
        toggleSelection(result.resultId, card);
        return;
      }
      detail(result);
    });
    image.setAttribute(
      'aria-label',
      batchMode
        ? `${selectedIds.has(result.resultId) ? '取消选择' : '选择'}图片 ${result.resultId}`
        : '查看原图；手机可长按图片保存',
    );
    const caption = document.createElement('button');
    caption.type = 'button';
    caption.className = 'stia-gallery-card__caption';
    caption.setAttribute('aria-label', '查看这张原图');
    /* 一眼看出是哪条渠道画的、什么画质：预设 / 画师串一枚，GPT 的画质再一枚。 */
    const badges = document.createElement('div');
    badges.className = 'stia-gallery-card__badges';
    for (const badge of galleryBadges(result).badges) {
      const chip = document.createElement('span');
      chip.className = `stia-gallery-card__badge is-${badge.kind}`;
      chip.textContent = badge.text;
      chip.title = badge.kind === 'quality' ? `画质 ${badge.text}` : badge.text;
      badges.append(chip);
    }
    const model = document.createElement('strong');
    model.textContent = result.apiModel || '未知模型';
    const prompt = document.createElement('span');
    prompt.textContent = promptOf(result);
    const time = document.createElement('time');
    time.dateTime = result.createdAt;
    time.textContent = formatDate(result.createdAt);
    caption.append(badges, model, prompt, time);
    caption.addEventListener('click', () => {
      if (!batchMode) return detail(result);
      toggleSelection(result.resultId, card);
    });
    card.append(cardTools, image, caption);
    grid.append(card);
  }

  function syncCard(card) {
    const id = card.dataset.resultId;
    const active = selectedIds.has(id);
    card.classList.toggle('is-selected', active);
    const check = card.querySelector('input');
    if (check) check.checked = active;
    card.querySelector('img')?.setAttribute('aria-label', (active ? '取消选择' : '选择') + '图片 ' + id);
  }

  function syncBatchState() {
    selectVisible.textContent = '选已加载 ' + Math.min(filteredItems.length, visibleCount) + ' 张';
    selectAll.textContent = '选全部结果 ' + filteredItems.length + ' 张';
    move.disabled = !selectedIds.size;
    move.hidden = !api.setFolder || api.mode?.() === 'server';
    const amount = selectedIds.size;
    for (const control of [clearSelection, favoriteSelected, unfavoriteSelected, downloadSelected, deleteSelected]) {
      control.disabled = amount === 0;
    }
    batchToggle.classList.toggle('stia-button--primary', batchMode);
    batchToggle.setAttribute('aria-pressed', String(batchMode));
    setIconLabel(batchToggle, 'select', batchMode ? `已选择 ${amount} 张` : '批量选择');
  }

  function render(append = false) {
    if (!append) grid.replaceChildren();
    empty.remove();
    for (const result of filteredItems.slice(grid.children.length, visibleCount)) addCard(result);
    count.textContent = filteredItems.length === allItems.length
      ? `${allItems.length} 张`
      : `${filteredItems.length} / ${allItems.length} 张`;
    loadMore.hidden = visibleCount >= filteredItems.length;
    if (!filteredItems.length) {
      emptyText.textContent = allItems.length
        ? (onlyThisChat ? '这个聊天里没有符合条件的图片。点下面的按钮看全部聊天的图。' : '没有符合当前搜索和筛选条件的图片。')
        : '还没有生成过图片。';
      emptyClear.hidden = !allItems.length;
      root.insertBefore(empty, loadMore);
    }
    syncScopeToggle();
    syncFilterState();
    syncBatchState();
    void backfillThumbnails();
  }

  function applyFilters({ preserveSelection = false, keepPage = preserveSelection } = {}) {
    if (!preserveSelection) selectedIds.clear();
    /* 聊天关掉了（回到角色列表）：别卡在「只看这个聊天」上什么都看不到。 */
    if (onlyThisChat && !hasChat(currentScope())) onlyThisChat = false;
    filteredItems = filterGalleryItems(allItems, currentFilters())
      .filter(item => !role.value || (item.characterKey || '-') === role.value)
      .filter(item => !folder.value || (item.favorite && item.folder === folder.value));
    if (!keepPage) visibleCount = PAGE_SIZE;
    render();
  }

  function clearFilters() {
    onlyThisChat = false;
    search.value = '';
    favoriteFilter.value = 'all';
    providerFilter.value = 'all';
    modelFilter.value = '';
    sourceFilter.value = '';
    dateFilter.value = role.value = folder.value = '';
    announce('');
    applyFilters();
  }

  async function load({ reset = false } = {}) {
    if (loading) return;
    loading = true;
    loadMore.disabled = true;
    try {
      if (reset) {
        await api.cleanupGallery().catch(error => {
          console.warn('[画笺] 打开画廊时自动清理失败', error);
        });
      }
      const data = await api.galleryMetadata();
      allItems = (data.items || []).map(normalizeGalleryItem);
      syncFilterOptions();
      applyFilters({ keepPage: true });
    } catch (error) {
      announce(error.message, true, error);
      allItems = [];
      filteredItems = [];
      render();
    } finally {
      loading = false;
      loadMore.disabled = false;
    }
  }

  async function batchFavorite(value, targetFolder) {
    const ids = [...selectedIds];
    const positions = new Map(allItems.map((item, index) => [item.resultId, index]));
    const outcomes = await runBatch(ids, id => targetFolder == null ? api.setFavorite(id, value) : api.setFolder(id, targetFolder));
    let success = 0;
    outcomes.forEach((outcome, index) => {
      if (outcome.status !== 'fulfilled') return;
      success += 1;
      studio?.updateImage(outcome.value);
      const itemIndex = positions.get(ids[index]);
      if (itemIndex >= 0) allItems[itemIndex] = normalizeGalleryItem(outcome.value);
    });
    selectedIds.clear();
    syncFilterOptions();
    applyFilters({ preserveSelection: true });
    announce(`${value ? '收藏' : '取消收藏'}成功 ${success} 张，失败 ${ids.length - success} 张`, success !== ids.length);
  }

  async function batchDelete() {
    const items = allItems.filter(item => selectedIds.has(item.resultId));
    if (!items.length) return;
    const favoriteCount = items.filter(item => item.favorite).length;
    const favoriteWarning = favoriteCount ? `，其中 ${favoriteCount} 张已收藏` : '';
    if (!confirm(`确定永久删除选中的 ${items.length} 张图片${favoriteWarning}吗？此操作不可撤销。`)) return;
    const outcomes = await runBatch(items, item => api.deleteResult(item.resultId));
    const deleted = new Set();
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') deleted.add(items[index].resultId);
    });
    allItems = allItems.filter(item => !deleted.has(item.resultId));
    syncFilterOptions();
    for (const id of deleted) selectedIds.delete(id);
    applyFilters({ preserveSelection: true });
    announce(`删除成功 ${deleted.size} 张，失败 ${items.length - deleted.size} 张`, deleted.size !== items.length);
  }

  function batchDownload() {
    const items = allItems.filter(item => selectedIds.has(item.resultId));
    if (!items.length) return;
    if (items.length > 1 && isMobileBrowser()) {
      announce('当前移动端浏览器通常会阻止多文件下载，请逐张点开原图后长按保存。', true);
      return;
    }
    for (const item of items) {
      const link = document.createElement('a');
      link.href = api.downloadUrl(item.resultId);
      link.download = item.resultId;
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
    }
    announce(`已发起 ${items.length} 张图片下载；若浏览器拦截多文件，请允许下载或改为逐张保存。`);
  }

  let searchTimer;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applyFilters(), 120);
  });
  for (const control of [favoriteFilter, providerFilter, modelFilter, sourceFilter, dateFilter, role, folder]) {
    control.addEventListener('change', () => applyFilters());
  }
  scopeToggle.addEventListener('click', () => {
    onlyThisChat = !onlyThisChat;
    announce('');
    applyFilters();
  });
  clear.addEventListener('click', clearFilters);
  emptyClear.addEventListener('click', clearFilters);
  batchToggle.addEventListener('click', () => {
    batchMode = !batchMode;
    batchBar.hidden = !batchMode;
    if (!batchMode) selectedIds.clear();
    render();
  });
  exitBatch.addEventListener('click', () => {
    batchMode = false;
    batchBar.hidden = true;
    selectedIds.clear();
    render();
  });
  selectVisible.addEventListener('click', () => {
    selectedIds.clear();
    for (const item of filteredItems.slice(0, visibleCount)) selectedIds.add(item.resultId);
    [...grid.children].forEach(syncCard);
    syncBatchState();
  });
  selectAll.addEventListener('click', () => {
    for (const item of filteredItems) selectedIds.add(item.resultId);
    [...grid.children].forEach(syncCard);
    syncBatchState();
  });
  move.addEventListener('click', () => {
    const name = prompt('输入新建或已有的收藏夹名（最多 40 字）。留空移回普通收藏。', folder.value);
    if (name == null) return;
    void busy(() => batchFavorite(true, name.trim()));
  });
  clearSelection.addEventListener('click', () => {
    selectedIds.clear();
    [...grid.children].forEach(syncCard);
    syncBatchState();
  });
  async function busy(action) {
    if (root.inert) return;
    root.inert = true;
    try { await action(); }
    catch (error) { announce(error.message, true, error); }
    finally { root.inert = false; }
  }
  favoriteSelected.addEventListener('click', () => {
    void busy(() => batchFavorite(true));
  });
  unfavoriteSelected.addEventListener('click', () => {
    void busy(() => batchFavorite(false));
  });
  deleteSelected.addEventListener('click', () => {
    void busy(batchDelete);
  });
  downloadSelected.addEventListener('click', batchDownload);
  loadMore.addEventListener('click', () => {
    visibleCount += PAGE_SIZE;
    render(true);
  });

  root.append(tools, filtersPanel, batchBar, heading, status, grid, loadMore);
  return { root, load };
}
