export function createAutoQueue(generate, changed = () => {}) {
  const queue = [];
  const pending = new Set();
  const cancelled = new Set();
  let running = false;

  async function drain() {
    if (running) return;
    running = true;
    while (queue.length) {
      const tag = queue.shift();
      changed();
      try {
        await generate(tag, 'auto');
      } catch (error) {
        console.warn('[画笺] 自动生图失败，不会自动重试', error);
      } finally {
        pending.delete(tag.tagId);
      }
    }
    running = false;
  }

  return {
    waiting: () => queue.slice(),
    remove(tagId) {
      const index = queue.findIndex(tag => tag.tagId === tagId);
      if (index < 0) return false;
      queue.splice(index, 1);
      pending.delete(tagId);
      cancelled.add(tagId);
      changed();
      return true;
    },
    enqueue(tag) {
      if (cancelled.has(tag.tagId) || pending.has(tag.tagId)) return false;
      pending.add(tag.tagId);
      queue.push(tag);
      changed();
      void drain();
      return true;
    },
  };
}
