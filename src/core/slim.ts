// 瘦身：草稿箱接口限 2 万字符，排好的推文常常超出。这里只做看起来不变的压缩：
// 1. 行内样式：去掉多余空格、重复的声明，颜色写短；
// 2. 装饰图形（SVG）：路径坐标保留两位小数，折线上偏差不到 0.02 个单位的点去掉（虚线不去点）；
//    相邻图形相同的可继承属性（描边色、字体……）提到一个分组上，只写一次。
// 不改文字、图片、版式，也不去掉任何图形。
import type { Parse } from './slots'

const defaultParse: Parse = (s) => new DOMParser().parseFromString(s, 'text/html')

/** 按分号拆样式声明，括号和引号里的分号不拆（背景图的 data URL 里有分号） */
export function splitDecls(style: string): string[] {
  const out: string[] = []
  let depth = 0
  let quote = ''
  let cur = ''
  for (const ch of style) {
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") quote = ch
    else if (ch === '(') depth++
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (ch === ';' && depth === 0) {
      if (cur.trim()) out.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

const hex2 = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0')
/** #AABBCC → #abc；rgb(255, 255, 255) → #fff */
export function shortColor(v: string): string {
  return v
    .replace(/rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/gi, (_m, r, g, b) => `#${hex2(+r)}${hex2(+g)}${hex2(+b)}`)
    .replace(/#([0-9a-f]{6})\b/gi, (_m, h: string) => {
      const l = h.toLowerCase()
      return l[0] === l[1] && l[2] === l[3] && l[4] === l[5] ? `#${l[0]}${l[2]}${l[4]}` : `#${l}`
    })
    .replace(/#([0-9a-f]{3})\b/gi, (_m, h: string) => `#${h.toLowerCase()}`)
}

/** 只压缩 url(...) 以外的部分 */
const outsideUrls = (v: string, fn: (s: string) => string) => v.split(/(url\([^)]*\))/i).map((s, i) => (i % 2 ? s : fn(s))).join('')

function slimValue(v: string): string {
  return outsideUrls(v.trim(), (s) => shortColor(s.replace(/\s+/g, ' ').replace(/\s*,\s*/g, ',').replace(/(^|[\s(,])0px\b/g, '$10')))
}

/** 行内样式：同一属性写了几次只留生效的那次（带 !important 的优先），写成紧凑形式 */
export function slimStyle(style: string): string {
  const map = new Map<string, string>()
  for (const d of splitDecls(style)) {
    const i = d.indexOf(':')
    if (i <= 0) continue
    const prop = d.slice(0, i).trim().toLowerCase()
    const value = slimValue(d.slice(i + 1))
    if (!value) continue
    const prev = map.get(prop)
    if (prev && /!important$/i.test(prev) && !/!important$/i.test(value)) continue
    map.delete(prop)
    map.set(prop, value.replace(/\s*!important$/i, '!important'))
  }
  return [...map].map(([p, v]) => `${p}:${v}`).join(';')
}

// ---------- SVG 路径 ----------
const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 }

const num = (n: number) => {
  const s = String(Math.round(n * 100) / 100)
  return s.replace(/^(-?)0\./, '$1.')
}

/** 点到线段的距离 */
function distance(p: number[], a: number[], b: number[]) {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const len = dx * dx + dy * dy
  if (!len) return Math.hypot(p[0] - a[0], p[1] - a[1])
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

/** 折线简化（Ramer–Douglas–Peucker）：去掉偏差小于 tol 的点 */
export function simplify(points: number[][], tol: number): number[][] {
  if (points.length < 3) return points
  let max = 0
  let at = 0
  for (let i = 1; i < points.length - 1; i++) {
    const d = distance(points[i], points[0], points[points.length - 1])
    if (d > max) [max, at] = [d, i]
  }
  if (max <= tol) return [points[0], points[points.length - 1]]
  return [...simplify(points.slice(0, at + 1), tol).slice(0, -1), ...simplify(points.slice(at), tol)]
}

/**
 * 路径数据：只处理绝对坐标的 M/L/H/V/C/S/Q/T/Z（相对坐标、弧线原样保留，弧线的标志位容易被误拆）。
 * 返回 null 表示没有处理。
 */
export function slimPath(d: string, tol = 0.02): string | null {
  if (/[^MLHVCSQTZ\d\s,.eE+-]/.test(d)) return null
  const tokens = d.match(/[MLHVCSQTZ]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g)
  if (!tokens || tokens[0] !== 'M') return null
  const segs: { cmd: string; args: number[] }[] = []
  let cmd = ''
  let buf: number[] = []
  const flush = () => {
    const n = ARGS[cmd]
    if (!cmd) return true
    if (n === 0) {
      if (buf.length) return false
      segs.push({ cmd, args: [] })
      return true
    }
    if (!buf.length || buf.length % n) return false
    for (let i = 0; i < buf.length; i += n) segs.push({ cmd: i && cmd === 'M' ? 'L' : cmd, args: buf.slice(i, i + n) })
    return true
  }
  for (const t of tokens) {
    if (/[A-Z]/.test(t)) {
      if (!flush()) return null
      cmd = t
      buf = []
    } else buf.push(Number(t))
  }
  if (!flush()) return null
  // 连续的直线段：简化折线
  const out: { cmd: string; args: number[] }[] = []
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]
    if (s.cmd !== 'L') {
      out.push(s)
      continue
    }
    const start = out[out.length - 1]
    const from = start && (start.cmd === 'M' || start.cmd === 'L') ? start.args : null
    const run: number[][] = []
    while (i < segs.length && segs[i].cmd === 'L') run.push(segs[i++].args)
    i--
    const pts = from ? simplify([from, ...run], tol).slice(1) : run
    for (const p of pts) out.push({ cmd: 'L', args: p })
  }
  // 以 0.01 为单位取整后再写：直线段改写成相对坐标（差值在整数单位上精确，不会累积误差）
  const h = (v: number) => Math.round(v * 100)
  const join = (vals: number[], after: string) => {
    let t = ''
    for (const v of vals) {
      const a = num(v / 100)
      const prev = after + t
      // 负号、以及上一个数已有小数点时的「.5」都能直接接上，不用空格
      const glued = a.startsWith('-') || (a.startsWith('.') && /\.\d*$/.test(prev))
      t += (/[\d.]$/.test(prev) && !glued ? ' ' : '') + a
    }
    return t
  }
  let s = ''
  let last = ''
  let [cx, cy, sx, sy] = [0, 0, 0, 0]
  for (const seg of out) {
    const a = seg.args.map(h)
    let cmd = seg.cmd
    let vals = a
    if (cmd === 'L') {
      // 绝对和相对哪种短用哪种；和上一段同一种命令时不用再写字母（M 之后的 L 也可省）
      const absLetter = last === 'L' || last === 'M' ? '' : 'L'
      const relLetter = last === 'l' ? '' : 'l'
      const rel = [a[0] - cx, a[1] - cy]
      if (relLetter.length + join(rel, s + relLetter).length < absLetter.length + join(a, s + absLetter).length) [cmd, vals] = ['l', rel]
    }
    const implicit = vals.length > 0 && ((cmd === last && cmd !== 'M') || (cmd === 'L' && last === 'M'))
    if (!implicit) s += cmd
    s += join(vals, s)
    last = cmd === 'L' && last === 'M' ? 'L' : cmd
    if (seg.cmd === 'M') [cx, cy, sx, sy] = [a[0], a[1], a[0], a[1]]
    else if (seg.cmd === 'L' || seg.cmd === 'T') [cx, cy] = [a[0], a[1]]
    else if (seg.cmd === 'H') cx = a[0]
    else if (seg.cmd === 'V') cy = a[0]
    else if (seg.cmd === 'C') [cx, cy] = [a[4], a[5]]
    else if (seg.cmd === 'S' || seg.cmd === 'Q') [cx, cy] = [a[2], a[3]]
    else if (seg.cmd === 'Z') [cx, cy] = [sx, sy]
  }
  return s
}

// ---------- SVG 属性 ----------
/** 可以从分组继承、不改变效果的属性（opacity 不继承，不能提） */
const INHERITED = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'stroke-opacity', 'fill-opacity', 'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'letter-spacing']
const LEAF = new Set(['line', 'rect', 'circle', 'ellipse', 'path', 'polyline', 'polygon', 'text'])
const COLOR_ATTRS = ['fill', 'stroke', 'stop-color', 'flood-color', 'color']

function shared(els: Element[]): [string, string][] {
  return INHERITED.flatMap((a): [string, string][] => {
    const v = els[0].getAttribute(a)
    return v !== null && els.every((e) => e.getAttribute(a) === v) ? [[a, v]] : []
  })
}
const saving = (els: Element[], attrs: [string, string][]) => attrs.reduce((n, [a, v]) => n + (a.length + v.length + 4) * (els.length - 1), 0) - 7

/** 相邻的同类图形把相同的可继承属性提到一个 <g> 上 */
function groupAttrs(parent: Element) {
  const kids = Array.from(parent.childNodes)
  const isLeaf = (n: ChildNode): n is Element => n.nodeType === 1 && LEAF.has((n as Element).localName) && !(n as Element).children.length
  let i = 0
  while (i < kids.length) {
    if (!isLeaf(kids[i])) {
      i++
      continue
    }
    const run: Element[] = [kids[i] as Element]
    let attrs = shared(run)
    let j = i + 1
    while (j < kids.length && isLeaf(kids[j])) {
      const next = shared([...run, kids[j] as Element])
      if (!next.length) break
      run.push(kids[j] as Element)
      attrs = next
      j++
    }
    if (run.length > 1 && attrs.length && saving(run, attrs) > 0) {
      const g = parent.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'g')
      for (const [a, v] of attrs) g.setAttribute(a, v)
      parent.insertBefore(g, run[0])
      for (const el of run) {
        for (const [a] of attrs) el.removeAttribute(a)
        g.appendChild(el)
      }
    }
    i = j
  }
}

export interface SlimResult {
  html: string
  before: number
  after: number
}

/** 压缩整篇 HTML（看起来不变） */
export function slimHtml(html: string, parse: Parse = defaultParse): SlimResult {
  const body = parse(`<!doctype html><html><body>${html}</body></html>`).body
  for (const el of Array.from(body.querySelectorAll('[style]'))) {
    const s = slimStyle(el.getAttribute('style') ?? '')
    if (s) el.setAttribute('style', s)
    else el.removeAttribute('style')
  }
  for (const svg of Array.from(body.querySelectorAll('svg'))) {
    for (const el of [svg, ...Array.from(svg.querySelectorAll('*'))]) {
      for (const a of COLOR_ATTRS) {
        const v = el.getAttribute(a)
        if (v) el.setAttribute(a, shortColor(v))
      }
      if (el.localName === 'path') {
        const d = el.getAttribute('d')
        // 虚线的花纹沿路径长度排布、标记画在顶点上：去点会让花纹错位，只保留两位小数
        const exact = !!el.closest('[stroke-dasharray], [style*="stroke-dasharray"], [marker-start], [marker-mid], [marker-end], [style*="marker"]')
        // 偏差 0.02 个单位：按两倍分辨率逐像素对比也看不出差别（0.1 时细线的抗锯齿就会变）
        const slim = d ? slimPath(d, exact ? 0 : 0.02) : null
        if (slim && slim.length < d!.length) el.setAttribute('d', slim)
      }
    }
    for (const parent of [svg, ...Array.from(svg.querySelectorAll('g'))]) groupAttrs(parent)
  }
  const out = body.innerHTML
  return out.length < html.length ? { html: out, before: html.length, after: out.length } : { html, before: html.length, after: html.length }
}
