import { findMessageForRecord } from './state/chat-scope.js';

const labels = {
  queued: '排队中', generating: '生成中', saving: '保存中', downloading: '下载中',
  failed: '失败', interrupted: '已中断', cancelled: '已取消', succeeded: '已完成',
};
const active = new Set(['queued', 'generating', 'saving', 'downloading']);
const warn = error => globalThis.toastr?.warning?.(error.message || String(error), '画笺');

function el(name, text, css) {
  const node = document.createElement(name);
  if (text != null) node.textContent = text;
  if (css) node.className = css;
  return node;
}

function action(text, run, primary = false) {
  const node = el('button', text, 'stia-button' + (primary ? ' stia-button--primary' : ''));
  node.type = 'button';
  node.onclick = async () => {
    node.disabled = true;
    try { await run(); } catch (error) { warn(error); }
    finally { node.disabled = false; }
  };
  return node;
}

function sheet(title) {
  const root = el('dialog', null, 'stia-studio');
  const box = el('div', null, 'stia-work');
  const close = () => {
    const toast = root.querySelector('#toast-container');
    if (toast) document.body.append(toast);
    if (root.open) root.close();
    root.remove();
  };
  root.oncancel = event => { event.preventDefault(); close(); };
  root.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
  const header = el('header');
  header.append(el('strong', title), action('关闭', close));
  root.append(header, box);
  document.body.append(root);
  root.showModal();
  return { root, box, close };
}

function specs(r) {
  return [r.artistPresetNameSnapshot || r.presetNameSnapshot, r.apiModel,
    r.requestedSize, r.qualitySnapshot, r.generationSeed != null ? '种子 ' + r.generationSeed : '',
    '参考图 ' + (r.references?.length ?? '未知')].filter(Boolean).join(' · ');
}

export function createStudio({ api, compat, store, storage, generate, queue, hidePanel }) {
  const read = key => {
    try { return storage.getItem('stia.studio.' + key) || ''; } catch { return ''; }
  };
  const write = (key, value) => {
    try {
      if (value) storage.setItem('stia.studio.' + key, value);
      else storage.removeItem('stia.studio.' + key);
    } catch { warn('无法保存本机偏好'); }
  };
  const options = { compact: false, guard: false, notify: false };
  const settings = el('details', null, 'stia-work stia-preferences');
  settings.append(el('summary', '看图与重画偏好'));
  for (const [key, title] of Object.entries({
    compact: '精简卡片，缩小按钮周围的留白', guard: '手动生图或重画前确认', notify: '出图完成时轻提示',
  })) {
    const row = el('label');
    const control = el('input');
    control.type = 'checkbox';
    control.checked = options[key] = read(key) === '1';
    control.onchange = () => {
      options[key] = control.checked;
      write(key, control.checked ? '1' : '');
      if (key === 'compact') store.set({});
    };
    row.append(control, title);
    settings.append(row);
  }
  const cover = id => read('cover.' + id);
  function updateImage(image) {
    const value = store.state.tagStates.get(image.tagId);
    if (!value?.results) return;
    store.setTag(image.tagId, { ...value, results: value.results.map(r =>
      r.resultId === image.resultId ? { ...r, ...image } : r) });
  }
  async function favorite(image) {
    const updated = await api.setFavorite(image.resultId, !image.favorite);
    Object.assign(image, updated);
    updateImage(image);
  }

  // 只记本页发出的任务。任务面板关闭后不创建行、不刷新计时器。
  const tasks = new Map();
  let showing = null;
  function refresh() {
    if (!showing?.isConnected) return;
    const rows = [...queue.waiting().map(tag => ({ tag, status: 'queued', waiting: true })),
      ...[...tasks.values()].reverse()];
    showing.replaceChildren(el('small', '本次打开酒馆后的任务 · 保留最近 30 条已结束记录'));
    if (!rows.length) showing.append(el('p', '还没有任务'));
    for (const row of rows) {
      const item = el('div', null, 'stia-job');
      item.append(el('strong', [labels[row.status] || row.status, row.name, row.model].filter(Boolean).join(' · ')),
        el('span', row.preview || row.tag.prompt?.slice(0, 42)));
      if (row.error) item.append(el('span', row.error));
      if (row.waiting) item.append(action('取消排队', () => queue.remove(row.tag.tagId)));
      if (row.tag.chatId === compat.currentChatId()) {
        item.append(action('跳到楼层', async () => {
          const found = findMessageForRecord(compat.chat(), row.tag);
          if (!found) return warn('楼层已变化，当前聊天找不到这张卡');
          showing.closest('dialog')?.close();
          hidePanel();
          await compat.jumpToMessage(found.messageId);
          if (found.placement === 'swipe') warn('图片在这一楼的其他回复版本里');
        }));
      }
      showing.append(item);
    }
  }
  function task(tag, attempt) {
    const id = attempt.attemptId;
    tasks.set(id, {
      tag: { tagId: tag.tagId, chatId: tag.chatId, messageUuid: tag.messageUuid },
      name: tasks.get(id)?.name || compat.currentCharacterName?.(),
      model: attempt.model, preview: (attempt.promptSnapshot || tag.prompt || '').slice(0, 42),
      status: attempt.status, error: attempt.errorMessage?.slice(0, 180),
    });
    const done = [...tasks].filter(([, row]) => !active.has(row.status));
    for (const [key] of done.slice(0, -30)) tasks.delete(key);
    refresh();
  }
  function openTasks() {
    const { box, root, close } = sheet('生图任务');
    root.onclose = () => { if (showing === box) showing = null; close(); };
    showing = box;
    refresh();
  }

  function compare(list, shown) {
    const { box } = sheet('双图对比');
    const pair = el('div', null, 'stia-pair');
    const a = list.indexOf(shown);
    const diff = el('details');
    function differences() {
      const [left, right] = indices.map(i => list[i]);
      diff.replaceChildren(el('summary', '查看参数差异'));
      for (const [key, name] of Object.entries({
        presetNameSnapshot: '预设', apiModel: '模型', qualitySnapshot: '画质', requestedSize: '尺寸',
        artistPresetNameSnapshot: '画师串', generationSeed: '种子', prompt: '提示词',
        negativePrompt: '负面提示词', artistPromptSnapshot: '画师词', artistNegativePromptSnapshot: '负面画师词',
        references: '参考图',
      })) {
        if (JSON.stringify(left[key]) === JSON.stringify(right[key])) continue;
        diff.append(el('strong', name));
        for (const [label, value] of [['左', left[key]], ['右', right[key]]]) {
          diff.append(el('p', label + ' · ' + (Array.isArray(value) ? value.join('、') || '无' : value ?? '未记录')));
        }
      }
      if (diff.children.length === 1) diff.append(el('p', '已记录的参数相同'));
    }
    const indices = [a, a > 0 ? a - 1 : 1];
    const panes = [];
    const images = [];
    const captions = [];
    const stars = [];
    const selects = [];
    const change = () => {
      differences();
      indices.forEach((index, i) => {
        const r = list[index];
        selects[i].value = String(index);
        images[i].src = api.fileUrl(r.resultId);
        captions[i].textContent = specs(r);
        stars[i].textContent = r.favorite ? '已收藏' : '收藏';
        panes[i].scrollTop = panes[i].scrollLeft = 0;
      });
    };
    for (let i = 0; i < 2; i++) {
      const side = el('div');
      const select = el('select');
      select.setAttribute('aria-label', i ? '右图' : '左图');
      list.forEach((_, j) => select.add(new Option('第 ' + (j + 1) + ' 张', j)));
      select.onchange = () => {
        const index = Number(select.value);
        if (indices[1-i] === index) indices[1-i] = indices[i];
        indices[i] = index;
        change();
      };
      selects.push(select);
      const pane = el('div', null, 'stia-crop');
      const img = el('img');
      img.alt = i ? '右图' : '左图';
      images.push(img);
      pane.append(img);
      panes.push(pane);
      pane.onscroll = () => {
        const other = panes[1-i];
        if (!other || pair.classList.contains('single')) return;
        for (const [pos, size, client] of [['scrollTop','scrollHeight','clientHeight'],['scrollLeft','scrollWidth','clientWidth']]) {
          const target = pane[pos] / Math.max(1, pane[size] - pane[client]) * (other[size] - other[client]);
          if (Math.abs(other[pos] - target) > 1) other[pos] = target;
        }
      };
      const caption = el('small');
      captions.push(caption);
      const star = action('收藏', async () => { await favorite(list[indices[i]]); change(); });
      stars.push(star);
      side.append(select, pane, star, caption);
      pair.append(side);
    }
    const slider = el('input');
    slider.type = 'range';
    slider.min = '1'; slider.max = '4'; slider.step = '0.1'; slider.value = '1';
    slider.setAttribute('aria-label', '同步缩放');
    slider.oninput = () => pair.style.setProperty('--studio-scale', slider.value);
    const toggle = action('单图切换', () => {
      const single = pair.classList.toggle('single');
      toggle.textContent = single ? '回到并排' : '单图切换';
      hold.hidden = !single;
      pair.classList.remove('right');
    });
    const hold = el('button', '按住看右图', 'stia-button');
    hold.oncontextmenu = event => event.preventDefault();
    hold.hidden = true;
    hold.style.touchAction = 'none';
    hold.onpointerdown = e => { hold.setPointerCapture(e.pointerId); pair.classList.add('right'); };
    hold.onlostpointercapture = hold.onpointercancel = () => pair.classList.remove('right');
    box.append(pair, '同步缩放', slider, toggle, hold, diff);
    change();
  }

  async function prepare(tag, image) {
    const provider = store.state.settings.generationProvider || 'openai';
    const nai = provider === 'novelai';
    if (image && (image.provider || 'openai') !== provider) return warn('请先切换到原图使用的生图引擎');
    const data = nai ? await api.getNovelAi() : await api.getPresets();
    const id = nai ? image?.artistPresetId || data.activeArtistPresetId : image?.presetId || data.activePresetId;
    const preset = (nai ? data.artistPresets : data.items).find(item => item.id === id);
    if (!preset || (image && !(nai ? image.artistPresetId : image.presetId))) return warn('原预设不存在或缺少记录，未生成图片');
    const groups = nai ? null : await api.getReferenceSets();
    const current = groups?.sets.find(g => g.id === groups.activeSetId);
    const paths = image ? (image.references || []) : current?.useReferences === false ? [] : current?.references.map(r => r.path) || [];
    const selected = [...new Set(paths)].slice(0, 4);
    const groupOf = path => groups?.sets.find(g => g.references.some(r => r.path === path))?.name || '历史参考图';
    const { box, close } = sheet(image ? '复用本图配方' : '本次参考图');
    const dropped = image?.compatibilityRetry?.adjustedParameters || [];
    const recipe = image && {
      provider, model: image.apiModel, size: dropped.includes('size') ? '' : image.requestedSize,
      quality: dropped.includes('quality') ? '' : image.qualitySnapshot,
      artist: image.artistPromptSnapshot, negativeArtist: image.artistNegativePromptSnapshot,
      seed: image.generationSeed,
    };
    if (image && !image.prompt && !image.promptSnapshot) box.append(el('small', '未记录原提示词，已填入卡片当前提示词，请核对'));
    if (dropped.length) box.append(el('small', '上次线路未采用 · ' + dropped.join('、')));
    box.append(el('strong', (nai ? '画师串 · ' : '线路 · ') + preset.name));
    if (image) {
      box.append(el('span', specs(image)));
      const missing = [!recipe.model && '模型', !recipe.size && '尺寸', !nai && !recipe.quality && '画质',
        nai && recipe.artist == null && '画师串', nai && recipe.seed == null && '种子'].filter(Boolean);
      if (missing.length) box.append(el('small', '未记录或上游未采用，沿用当前设置 · ' + missing.join('、')));
      if (!nai && !Array.isArray(image.references)) box.append(el('small', '缺少参考图记录，默认不带图'));
      box.append(el('small', '仅本次生成一张。线路地址、额外参数及未记录的设置沿用现值，结果可能不同。'));
    }
    const prompt = el('textarea');
    prompt.rows = 5;
    prompt.value = image?.prompt || image?.promptSnapshot || tag.prompt;
    prompt.setAttribute('aria-label', '本次提示词');
    box.append(prompt);
    const negative = el('textarea');
    if (nai) {
      negative.value = image?.negativePrompt ?? data.config.negativePrompt ?? '';
      negative.setAttribute('aria-label', '本次负面提示词');
      box.append('负面提示词', negative);
    } else {
      const strip = el('div', null, 'stia-work');
      const picker = el('select');
      picker.setAttribute('aria-label', '从已有参考图组添加');
      const choose = el('div', null, 'stia-refs');
      picker.add(new Option('从已有参考图组添加或替换', ''));
      for (const g of groups.sets) picker.add(new Option(g.name, g.id));
      const thumb = path => {
        const node = el('img');
        node.alt = groupOf(path);
        if (safePath(path)) node.src = '/' + path.replace(/^\/+/, '');
        return node;
      };
      function render() {
        strip.replaceChildren(el('strong', '实际携带 ' + selected.length + ' / 4 张'));
        selected.forEach((path, i) => {
          const row = el('div', null, 'stia-ref-row');
          row.append(thumb(path), el('span', (i+1) + ' · ' + groupOf(path)));
          if (i) row.append(action('上移', () => {
            [selected[i-1], selected[i]] = [selected[i], selected[i-1]];
            render();
          }));
          row.append(action('移除', () => { selected.splice(i, 1); render(); }));
          strip.append(row);
        });
      }
      picker.onchange = () => {
        choose.replaceChildren();
        const group = groups.sets.find(g => g.id === picker.value);
        group?.references.forEach(({ path }, i) => {
          const add = action('添加 ' + (i+1), () => {
            if (selected.includes(path)) return warn('这张已经选过了');
            if (selected.length >= 4) return warn('请先移除要替换的图片');
            selected.push(path); render();
          });
          add.prepend(thumb(path));
          choose.append(add);
        });
      };
      render();
      box.append(strip, picker, choose);
    }
    if (options.guard) box.append(el('small', '点击下方按钮即确认发起付费请求。'));
    box.append(action(image ? '按配方生成 1 张（计费）' : '确认生成（计费）', () => {
      if (!prompt.value.trim()) return warn('请填写提示词');
      if (!selected.every(safePath)) return warn('参考图路径无效，请移除后重新选择');
      if (api.mode() !== 'direct' || (store.state.settings.generationProvider || 'openai') !== provider ||
          tag.chatId !== compat.currentChatId()) return warn('聊天或引擎已切换，请重新打开');
      close();
      void generate(tag, 'manual', {
        confirmed: true, prompt: prompt.value.trim(), exactReferences: true,
        references: selected.map(path => ({ path })), recipe,
        ...(nai ? { artistPresetId: id, negativePromptOverride: negative.value } : { preset }),
      }).catch(warn);
    }, true));
  }

  function tools(tag, list, shown, render, { generating = false } = {}) {
    function prepareAction(label, image) {
      const control = action(label, () => prepare(tag, image));
      if (generating) {
        control.disabled = true;
        control.title = '等当前图片生成完再使用';
      }
      return control;
    }
    const row = el('div', null, 'stia-tools');
    if (shown) {
      row.append(action(shown.favorite ? '已收藏' : '收藏', () => favorite(shown)));
      const pinned = cover(tag.tagId) === shown.resultId;
      row.append(action(pinned ? '取消封面' : '设为封面', async () => {
        if (!pinned && !shown.favorite) await favorite(shown);
        write('cover.' + tag.tagId, pinned ? '' : shown.resultId);
        render();
        if (!pinned) globalThis.toastr?.info?.('已设为封面并收藏，取消封面会保留收藏');
      }));
      if (list.length > 1) row.append(action('双图对比', () => compare(list, shown)));
      if (api.mode() === 'direct') row.append(prepareAction('复用配方', shown));
    }
    if (api.mode() === 'direct' && store.state.settings.generationProvider !== 'novelai') {
      row.append(prepareAction('选参考图'));
    }
    return row;
  }

  return { tools, settings, options, openTasks, task, refresh, updateImage, cover };
}

function safePath(path) {
  return typeof path === 'string' && !/^[a-z]+:|^\/\/|\\/i.test(path)
    && new URL('/' + path.replace(/^\/+/, ''), location.origin).pathname.startsWith('/user/images/');
}
