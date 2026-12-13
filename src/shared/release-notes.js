/* 最近几版各一句话的更新说明。更新后第一次打开页面会提示（手机上看不到控制台，这样能确认更新生效了），
   设置页最下面的「最近更新」也能展开看。
   每发一版在最前面加一条；测试会检查第一条的版本号等于当前版本，忘了加就过不了。只留最近十来条。 */
export const RELEASE_NOTES = Object.freeze([
  { version: '2.21.1', date: '2026-12-13', summary: '出图后常用按钮留在外面，点「更多操作」看参数和其他工具，提示词可单独展开' },
  { version: '2.21.0', date: '2026-12-13', summary: '卡片可定封面、双图对比和复用配方。新增任务、收藏夹和精简模式，减少翻图和长聊天开销' },
  { version: '2.20.0', date: '2026-12-12', summary: '互动手机合照可以给每人分配参考图，两人各有三张时各取两张。正文出图照旧' },
  { version: '2.19.0', date: '2026-12-10', summary: '互动手机可以单独用一个 API 预设出图（小尺寸、低画质），不动卡片出图用的预设' },
  { version: '2.18.0', date: '2026-12-10', summary: '互动手机可以让画笺代为出图并垫参考图；别的扩展的输入框不再挡住卡片' },
  { version: '2.17.1', date: '2026-12-08', summary: '修：手机上点「调整后重绘」只弹键盘、看不到弹窗，改不了提示词' },
  { version: '2.17.0', date: '2026-12-08', summary: '图床不让浏览器下载时让酒馆代为下载，seedream 这类只给链接的图能存进酒馆了' },
  { version: '2.16.0', date: '2026-12-07', summary: '存酒馆先压一下，少传四分之一；设置里可开「图存成 JPEG」再省一大半' },
  { version: '2.15.0', date: '2026-12-07', summary: '存酒馆断网自动再传；传不上去图留在手机上，「再存一次」不重画不扣钱' },
  { version: '2.14.2', date: '2026-12-03', summary: '撤掉出图浮标（手机上冒不出来），其余和 2.13.1 一样' },
  { version: '2.13.1', date: '2026-12-02', summary: '线路一上来就拒绝请求时，也会自动换备用线路重画' },
  { version: '2.13.0', date: '2026-12-02', summary: '图没存进酒馆时可以「再下载一次」，不重画不扣钱；下载等得更久' },
]);

function parts(version) {
  return String(version || '').split('.').map(part => Number.parseInt(part, 10) || 0);
}

/* 版本号比较：a 比 b 新返回正数，一样返回 0。 */
export function compareVersions(left, right) {
  const a = parts(left);
  const b = parts(right);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference) return difference;
  }
  return 0;
}

/* 比 previous 新的那些说明，最新的在前。previous 不认识（空的、乱写的）就只给最新一条。 */
export function notesSince(previous, notes = RELEASE_NOTES) {
  if (!/^\d+(\.\d+)*$/.test(String(previous || ''))) return notes.slice(0, 1);
  return notes.filter(note => compareVersions(note.version, previous) > 0);
}

/* 更新后第一次打开要不要提示、提示什么。
   seen：这台设备上次见到的版本（没有就是 null）；existingUser：之前就在用（扩展设置里已经有画笺的数据）。
   全新安装不提示；版本没变不提示；从更高的版本降回来也不提示。 */
export function planUpdateNotice({ current, seen, existingUser = false, notes = RELEASE_NOTES, limit = 3 }) {
  if (seen === current) return null;
  if (!seen && !existingUser) return null;
  if (seen && compareVersions(current, seen) < 0) return null;
  const fresh = notesSince(seen, notes).filter(note => compareVersions(note.version, current) <= 0);
  const shown = fresh.slice(0, limit);
  const lines = shown.map(note => `${note.version}：${note.summary}`);
  const more = fresh.length - shown.length;
  return {
    title: `画笺已更新到 ${current}`,
    text: lines.join('；') + (more > 0 ? `；还有 ${more} 条在「设置 → 最近更新」里` : ''),
    notes: shown,
  };
}

/* 记住这台设备见过的版本。本机存储用不了（隐私模式）就只在这次页面里记着。 */
export function createVersionMemory(storage, key = 'stImageAtelier.seenVersion') {
  let fallback = null;
  return {
    read() {
      try {
        return storage?.getItem?.(key) ?? fallback;
      } catch {
        return fallback;
      }
    },
    write(version) {
      fallback = version;
      try {
        storage?.setItem?.(key, version);
      } catch {
        /* 存不了就算了，这次页面里不会重复提示。 */
      }
    },
  };
}
