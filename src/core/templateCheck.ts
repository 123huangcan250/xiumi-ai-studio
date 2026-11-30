// 模板体检：这套模板适不适合这篇推文，套用后会不会留下原推文的示例文字和照片。
// 示例文字的判断：生成结果里仍然和模板原文一字不差、又不是这篇文案里的文字，就是原推文留下来的。
import type { Kit } from './assemble'
import type { Copy } from './copy'
import { roleDef, type RoleId } from './roles'
import { cleanText, extractSlots, fillSlots, isPhotoSlot, type ImageSlot, type Parse, type SlotValues, type TextSlot } from './slots'
import type { Block } from './types'

const CJK = /[一-鿿]/
/** 关注引导、结束语这类通用文字不算示例 */
const GENERIC = /关注|扫码|二维码|长按|感谢|阅读|END|在看|点赞|分享|点击|蓝字|星标|转发/i
/** 中英混排的栏目名（“FIELD NOTES · 实践手记”） */
const COLUMN = /[A-Za-z]{3,}.*[·|｜/]|[·|｜/].*[A-Za-z]{3,}/

export interface Sample {
  text: string
  /** 来自哪个名称的模块 */
  role: RoleId
  /** 结果里出现几次 */
  count: number
  /** 默认保留（像栏目名、机构名）；否则默认清掉 */
  keep: boolean
  why: string
}
export type SampleChoice = Record<string, 'keep' | 'clear'>

/** 占位文字（“XXX 老师”“某某”） */
const PLACEHOLDER = /X{2,}|x{3,}|某某|○○|＊{2,}|\*{3,}|示例|样例|此处|请输入/
/** 中文文字和占位文字可能是示例；英文装饰字（“SECTION 01”）是模板的装饰 */
const wanted = (t: string) => CJK.test(t) || PLACEHOLDER.test(t)
const norm = (s: string) => cleanText(s).replace(/\*\*/g, '')
const cjkCount = (s: string) => s.match(/[一-鿿]/g)?.length ?? 0

/** 这篇文案自己的文字（标题、正文、引言、署名、图注） */
export function copyTexts(copy: Copy, captions: string[] = []): Set<string> {
  const out = new Set<string>()
  const add = (s?: string) => {
    if (!s?.trim()) return
    out.add(norm(s))
    for (const line of s.split('\n')) if (line.trim()) out.add(norm(line))
  }
  add(copy.title)
  add(copy.subtitle)
  for (const it of copy.items) {
    add(it.text)
    if (it.kind === 'quote' && it.source) add(it.source)
  }
  copy.credits.forEach(add)
  captions.forEach(add)
  return out
}

/** 所用模块里原有的中文文字 → 所在模块的名称 */
export function sampleSources(kit: Kit, parse?: Parse): Map<string, RoleId> {
  const out = new Map<string, RoleId>()
  for (const e of Object.values(kit)) {
    if (!e || e.block.type !== 'html') continue
    for (const s of extractSlots(e.block.props.html, parse)) {
      if (s.kind !== 'text' || !wanted(s.text)) continue
      const t = norm(s.text)
      if (t && !out.has(t)) out.set(t, e.role)
    }
  }
  return out
}

/** 署名栏的标签（“带队教师”“摄影”），名字由文案的署名填 */
const CREDIT_LABEL = /^[一-鿿]{0,4}(教师|老师|成员|顾问|指导|主编|编辑|出品|监制|策划|统筹|审核|校对|责编|摄影|文字|文案|排版|美编|供稿|图片)$/
/** 机构名：同一个公众号每篇都会用 */
const ORG = /(学生会|团委|团支部|协会|社团|学院|书院|中心|委员会|俱乐部|工作室|支队|实践队|研究会|新闻社|大学|[^体关]系|部|社|班)$/

function classify(text: string, role: RoleId): Pick<Sample, 'keep' | 'why'> {
  const plain = !/[，。！？、；：:]/.test(text)
  if (PLACEHOLDER.test(text)) return { keep: false, why: '像是占位文字' }
  if (COLUMN.test(text) && cjkCount(text) <= 6) return { keep: true, why: '像是版块的栏目名，默认保留' }
  if (plain && CREDIT_LABEL.test(text)) return { keep: true, why: '署名栏的标签，默认保留' }
  if (plain && text.length <= 12 && ORG.test(text)) return { keep: true, why: '像是机构名，默认保留' }
  return { keep: false, why: `原推文「${roleDef(role).name}」里的文字` }
}

/** 序号位（“第一章”）会按章节重新编号，不算示例文字；英文装饰字不算，占位的“XXX”算 */
const textSlots = (html: string, parse?: Parse) => extractSlots(html, parse).filter((s): s is TextSlot => s.kind === 'text' && s.role !== 'number' && wanted(s.text))

/** 生成结果里留下的示例文字（同一句只列一次） */
export function findSamples(blocks: Block[], sources: Map<string, RoleId>, own: Set<string>, parse?: Parse): Sample[] {
  const found = new Map<string, Sample>()
  for (const b of blocks) {
    if (b.type !== 'html') continue
    for (const s of textSlots(b.props.html, parse)) {
      const t = norm(s.text)
      const role = sources.get(t)
      if (!role || own.has(t) || GENERIC.test(t)) continue
      const hit = found.get(t)
      if (hit) hit.count++
      else found.set(t, { text: t, role, count: 1, ...classify(t, role) })
    }
  }
  return [...found.values()]
}

/** 按用户的选择（没选过的按默认）要清掉哪些 */
export function samplesToClear(samples: Sample[], choice: SampleChoice): Set<string> {
  return new Set(samples.filter((s) => (choice[s.text] ?? (s.keep ? 'keep' : 'clear')) === 'clear').map((s) => s.text))
}

/** 清掉示例文字：只删这一行文字，模块的版式和装饰不动 */
export function scrubSamples(blocks: Block[], clear: Set<string>, parse?: Parse): { blocks: Block[]; cleared: number } {
  if (!clear.size) return { blocks, cleared: 0 }
  let cleared = 0
  const out = blocks.map((b): Block => {
    if (b.type !== 'html') return b
    const values: SlotValues = {}
    for (const s of textSlots(b.props.html, parse)) if (clear.has(norm(s.text))) values[s.id] = ''
    const n = Object.keys(values).length
    if (!n) return b
    cleared += n
    return { ...b, props: { ...b.props, html: fillSlots(b.props.html, values, { parse }) } }
  })
  return { blocks: out, cleared }
}

/** 结果里仍是模板原来的照片（原样复制的装饰、分割模块里带着的照片） */
export function templatePhotosLeft(blocks: Block[], kit: Kit, opts: { parse?: Parse; ratios?: Record<string, number> } = {}): number {
  const old = new Set<string>()
  for (const e of Object.values(kit)) {
    if (e?.block.type !== 'html') continue
    for (const s of extractSlots(e.block.props.html, opts.parse)) if (s.kind === 'image' && isPhotoSlot(s, opts.ratios) && s.src) old.add(s.src)
  }
  let n = 0
  for (const b of blocks) {
    if (b.type !== 'html') continue
    for (const s of extractSlots(b.props.html, opts.parse)) if (s.kind === 'image' && isPhotoSlot(s as ImageSlot, opts.ratios) && old.has(s.src)) n++
  }
  return n
}

export type FitLevel = 'good' | 'ok' | 'poor'

/** 适合度：缺的模块越少越合适 */
export function fitLevel(met: number, total: number): FitLevel {
  const missing = total - met
  return missing === 0 ? 'good' : missing <= 2 && met >= missing ? 'ok' : 'poor'
}

export const FIT_TEXT: Record<FitLevel, string> = {
  good: '适合这篇推文：要用的模块都有',
  ok: '基本适合：缺的模块不多，生成前在匹配预览里补上即可',
  poor: '不太适合：缺的模块较多，可以换一套模板，或和其他模板、收藏组件搭配使用',
}
