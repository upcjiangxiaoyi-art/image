/* 生成步骤（2.12.0）：一次生成走到哪一步、每一步花了多久。卡片上的四步条、失败时的「断在哪一步」、
   诊断信息里的「步骤」那一行都从这里算。记录的写法见 direct-client 的 generate：
   attempt.stage 是当前（或断掉时）的那一步，attempt.stageLog 是 [步骤名, 开始后第几毫秒进的] 的列表。 */

/* 记录里的步骤名 → 给人看的说法。 */
export const STAGE_LABELS = Object.freeze({
  prepare: '发请求',
  wait: '等线路',
  receive: '收图',
  download: '下载',
  save: '存酒馆',
});

/* 卡片上的四步条：线路把图片本身传回来（receive）和只给链接再去下载（download）都算「收图」。 */
export const STAGE_STEPS = Object.freeze([
  { key: 'send', label: '发请求', stages: ['prepare'] },
  { key: 'wait', label: '等线路', stages: ['wait'] },
  { key: 'receive', label: '收图', stages: ['receive', 'download'] },
  { key: 'save', label: '存酒馆', stages: ['save'] },
]);

/* 正在这一步时，卡片上那句说明。 */
export const STAGE_HINTS = Object.freeze({
  prepare: '正在准备请求、读参考图',
  wait: '请求发出去了，在等线路回话。它是在排队还是在画，这边看不到，画完才有回音',
  receive: '线路回话了，正在接收图片',
  download: '线路给的是图片链接，正在下载',
  save: '图拿到了，正在存进酒馆。这一步是手机往酒馆传图，网慢会久一些；传不上去图也不会丢',
});

/* 多大：不到 1 MB 用 KB，往上用 MB。 */
function sizeLabel(bytes) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/* 卡片上那句说明。存酒馆时带上这回实际要往酒馆传多少（2.16.0）：压过、转成 JPEG 以后的数。 */
export function stageHint(attempt) {
  const hint = STAGE_HINTS[attempt?.stage] || '';
  const bytes = Number(attempt?.upload?.bytes) || 0;
  if (attempt?.stage !== 'save' || bytes <= 0) return hint;
  return `${hint}。这回要传 ${sizeLabel(bytes)}`;
}

const TERMINAL = new Set(['succeeded', 'failed', 'interrupted', 'cancelled']);

/* 每一步花了多久：[{ stage, label, ms（最后一步还没结束时是 null）, last }]。没有步骤记录（老记录、增强模式）返回空。 */
export function stageDurations(attempt) {
  const log = Array.isArray(attempt?.stageLog) ? attempt.stageLog.filter(item => Array.isArray(item) && STAGE_LABELS[item[0]]) : [];
  if (!log.length) return [];
  const started = Date.parse(attempt.createdAt);
  const finished = Date.parse(attempt.completedAt);
  const total = TERMINAL.has(attempt.status) && Number.isFinite(started) && Number.isFinite(finished) ? finished - started : null;
  return log.map(([stage, at], index) => {
    const next = log[index + 1];
    const end = next ? next[1] : total;
    return {
      stage,
      label: STAGE_LABELS[stage],
      ms: end === null ? null : Math.max(0, end - at),
      last: !next,
    };
  });
}

/* 断在哪一步（失败、被中断、取消的才有）：{ step: 第几步（从 1 数）, label, ms }；没有步骤记录返回 null。 */
export function brokenStage(attempt) {
  if (!['failed', 'interrupted', 'cancelled'].includes(attempt?.status)) return null;
  const last = stageDurations(attempt).at(-1);
  if (!last) return null;
  const step = STAGE_STEPS.findIndex(item => item.stages.includes(last.stage));
  return { step: step + 1, label: STAGE_STEPS[step].label, stage: last.stage, ms: last.ms };
}
