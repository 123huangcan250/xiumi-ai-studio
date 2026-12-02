// 自己安排标题：把文案按行列出来，每一行是推文标题、一/二/三级标题或正文。
// 自动识别经常不准（没有 # 标记的文案里，短行都会被当成一级标题，也会漏掉“主讲内容”这种后面直接跟标题的小标题），
// 所以这里按“原文每一行”逐行安排，不丢任何一行；确认后写回带 # 标记的文案，之后的解析就和这里完全一致。
import { LABELED_RE, type Copy } from './copy'
import { CREDIT_RE, looksLikeHeading, TIME_RE, TITLE_LABEL_RE } from './outline'

export type LineKind = 'title' | 'h1' | 'h2' | 'h3' | 'body'
export interface PlanLine {
  text: string
  kind: LineKind
}

export const LEVEL_KINDS = ['h1', 'h2', 'h3'] as const
export const KIND_NAMES: Record<LineKind, string> = { title: '推文标题', h1: '一级标题', h2: '二级标题', h3: '三级标题', body: '正文' }
export const isHeading = (k: LineKind): k is (typeof LEVEL_KINDS)[number] => k === 'h1' || k === 'h2' || k === 'h3'

const stripBold = (s: string) => s.replace(/^\*\*(.+)\*\*$/, '$1').trim()

/** 当前文案每一行的安排：写了 # 标记的按标记，没写的按规则猜（猜得不准，由用户在界面里改） */
export function planLines(input: string): PlanLine[] {
  const lines = input.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean)
  if (!lines.length) return []
  const marked = lines.some((l) => /^#{2,4}\s/.test(l) || LABELED_RE.test(l))
  const out: PlanLine[] = []
  if (marked) {
    // 和 parseCopy 一样：实际用到的 # 个数从少到多依次对应一、二、三级
    const depths = [...new Set(lines.map((l) => l.match(/^(#{2,4})\s/)?.[1].length).filter((d): d is number => !!d))].sort()
    lines.forEach((line, i) => {
      const h = line.match(/^(#{1,4})\s+(.+)$/)
      const labeled = line.match(LABELED_RE)
      if (h && h[1].length === 1) out.push({ text: stripBold(h[2]), kind: out.some((l) => l.kind === 'title') ? 'h1' : 'title' })
      else if (h) out.push({ text: stripBold(h[2]), kind: LEVEL_KINDS[Math.min(2, Math.max(0, depths.indexOf(h[1].length)))] })
      else if (labeled) out.push({ text: stripBold(line.slice(labeled[0].length)), kind: LEVEL_KINDS['一二三'.indexOf(labeled[1])] })
      else if (i === 0) out.push({ text: line.replace(TITLE_LABEL_RE, ''), kind: 'title' })
      else out.push({ text: line, kind: 'body' })
    })
    return out
  }
  lines.forEach((line, i) => {
    if (i === 0) out.push({ text: line.replace(/^#+\s*/, '').replace(TITLE_LABEL_RE, ''), kind: 'title' })
    else if (!line.startsWith('|') && looksLikeHeading(line) && !TIME_RE.test(line) && !CREDIT_RE.test(line)) out.push({ text: line, kind: 'h1' })
    else out.push({ text: line, kind: 'body' })
  })
  return out
}

/** 写回带 # 标记的文案 */
export function planToText(lines: PlanLine[]): string {
  return lines
    .map((l) => (l.kind === 'title' ? `# ${l.text}` : l.kind === 'body' ? l.text : `${'#'.repeat(LEVEL_KINDS.indexOf(l.kind) + 2)} ${l.text}`))
    .join('\n\n')
}

/** 实际生效的级别：没有一级标题时，二级自动当作一级（解析文案时就是这样压缩的） */
export function effectiveLevels(lines: PlanLine[]): (number | 0)[] {
  const used = LEVEL_KINDS.filter((k) => lines.some((l) => l.kind === k))
  return lines.map((l) => (isHeading(l.kind) ? used.indexOf(l.kind) + 1 : 0))
}

/** 把第 i 行安排成某种类型；第一行是推文标题，不能改 */
export function setKind(lines: PlanLine[], i: number, kind: LineKind): PlanLine[] {
  if (!lines[i] || lines[i].kind === 'title' || kind === 'title') return lines
  return lines.map((l, j) => (j === i ? { ...l, kind } : l))
}

/**
 * 把第 i 行里选中的那段文字安排成某种类型：选中整行就直接改；只选了一部分，
 * 选中的部分单独成一行，前后剩下的文字各自保持正文。start/end 是文字里的位置。
 */
export function setSelection(lines: PlanLine[], i: number, start: number, end: number, kind: LineKind): PlanLine[] {
  const line = lines[i]
  if (!line || line.kind === 'title' || kind === 'title') return lines
  const a = Math.max(0, Math.min(start, end))
  const b = Math.min(line.text.length, Math.max(start, end))
  const before = line.text.slice(0, a).trim()
  const mid = line.text.slice(a, b).trim()
  const after = line.text.slice(b).trim()
  if (!mid) return lines
  if (!before && !after) return setKind(lines, i, kind)
  const parts: PlanLine[] = []
  if (before) parts.push({ text: before, kind: 'body' })
  parts.push({ text: mid, kind })
  if (after) parts.push({ text: after, kind: 'body' })
  return [...lines.slice(0, i), ...parts, ...lines.slice(i + 1)]
}

/** 升级（dir = -1）或降级（dir = 1）一个标题；已经是最高、最低级时不变 */
export function shiftKind(lines: PlanLine[], i: number, dir: -1 | 1): PlanLine[] {
  const k = lines[i]?.kind
  if (!k || !isHeading(k)) return lines
  const next = LEVEL_KINDS[LEVEL_KINDS.indexOf(k) + dir]
  return next ? setKind(lines, i, next) : lines
}

/** 删除标题：这一行不再是标题，改回正文 */
export const clearHeading = (lines: PlanLine[], i: number): PlanLine[] => (lines[i] && isHeading(lines[i].kind) ? setKind(lines, i, 'body') : lines)

// ---------- 匹配预览：按目前的安排生成，各级标题分别是什么 ----------

export interface OutlineRow {
  level: number
  text: string
  /** 这个标题下面（到下一个标题之前）有几段正文 */
  paras: number
}

/** 文案里的各级标题，按原文顺序，附带每个标题下的正文段数 */
export function outlineRows(copy: Copy): OutlineRow[] {
  const rows: OutlineRow[] = []
  for (const it of copy.items) {
    if (it.kind === 'heading') rows.push({ level: it.level, text: it.text, paras: 0 })
    else if (rows.length) rows[rows.length - 1].paras++
  }
  return rows
}
