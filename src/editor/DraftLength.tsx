// 草稿箱长度：估算推送时的 HTML 长度（图片换成微信图床地址后），超出 2 万字符上限时给出办法：
// 压缩（看起来不变）、复制粘贴（不受限）、拆成几篇、换掉最占长度的模块。
import { useMemo, useState } from 'react'
import { blockMeta, newId } from '../core/blocks'
import { compileDoc } from '../core/compiler'
import { guessRole } from '../core/roles'
import { slimHtml } from '../core/slim'
import { splitBlocks } from '../core/split'
import type { Block, Doc } from '../core/types'
import { api } from './api'
import { parseDoc } from './componentActions'
import { printOf, recalledRole } from './roleMemory'
import { useStore } from './store'

/** 草稿箱接口的上限（官方：正文必须少于 2 万字符） */
export const DRAFT_LIMIT = 20000
/** 拆分时每篇按这个长度装：留出图片地址长短不一的余量 */
const PART_LIMIT = 18500
/** 上传到微信后图片地址的典型长度 */
const WX_URL = `https://mmbiz.qpic.cn/sz_mmbiz_jpg/${'x'.repeat(64)}/640?wx_fmt=jpeg`
const asWechat = (u: string) => (u.startsWith('/media/') || u.startsWith('data:image/png') ? WX_URL : u)

export interface DraftLength {
  /** 推送时的长度（估算） */
  raw: number
  /** 压缩后的长度（估算） */
  slim: number
}

const lengths = new WeakMap<Doc, DraftLength>()
/** 估算推送到草稿箱时的长度（按文档缓存） */
export function draftLength(doc: Doc): DraftLength {
  let r = lengths.get(doc)
  if (!r) {
    const html = compileDoc(doc, { mapImage: asWechat }).html
    r = { raw: html.length, slim: html.length >= DRAFT_LIMIT * 0.8 ? slimHtml(html, parseDoc).after : html.length }
    lengths.set(doc, r)
  }
  return r
}

const sizes = new WeakMap<Doc, number[]>()
/** 每个模块压缩后的长度 */
function blockSizes(doc: Doc): number[] {
  let r = sizes.get(doc)
  if (!r) {
    const base = compileDoc({ ...doc, blocks: [] }, { mapImage: asWechat }).html.length
    r = doc.blocks.map((b) => Math.max(0, slimHtml(compileDoc({ ...doc, blocks: [b] }, { mapImage: asWechat }).html, parseDoc).after - base))
    sizes.set(doc, r)
  }
  return r
}

const nameOf = (b: Block) => (b.type === 'html' ? b.props.label || '原文片段' : blockMeta(b.type).label)

/** 最占长度的模块（同样结构的合在一起算），只列占到一成以上的 */
export function heavyModules(doc: Doc): { name: string; count: number; size: number; share: number }[] {
  const all = blockSizes(doc)
  const total = all.reduce((a, b) => a + b, 0) || 1
  const groups = new Map<string, { name: string; count: number; size: number }>()
  doc.blocks.forEach((b, i) => {
    const key = (b.type === 'html' && printOf(b)) || `${b.type}:${nameOf(b)}`
    const g = groups.get(key) ?? { name: nameOf(b), count: 0, size: 0 }
    g.count++
    g.size += all[i]
    groups.set(key, g)
  })
  return [...groups.values()]
    .map((g) => ({ ...g, share: g.size / total }))
    .filter((g) => g.share >= 0.1)
    .sort((a, b) => b.size - a.size)
    .slice(0, 3)
}

/** 适合在前面断开的模块：章节标题、分割装饰 */
const isBreak = (b: Block) => b.type === 'heading' || b.type === 'divider' || (b.type === 'html' && ['h1', 'divider'].includes(recalledRole(b) ?? guessRole(b, { parse: parseDoc })))

/** 拆成几篇：每篇压缩后都在上限以内 */
export function splitDoc(doc: Doc): { docs: Doc[]; oversize: number[] } {
  const all = blockSizes(doc)
  const base = compileDoc({ ...doc, blocks: [] }).html.length
  const index = new Map(doc.blocks.map((b, i) => [b, i]))
  const r = splitBlocks(doc.blocks, (b) => all[index.get(b)!], PART_LIMIT - base, isBreak)
  const now = Date.now()
  const n = r.parts.length
  const docs = r.parts.map((blocks, i) => ({ ...structuredClone(doc), id: newId(), revision: undefined, title: n > 1 ? `${doc.title}（${i + 1}/${n}）` : doc.title, blocks: structuredClone(blocks), createdAt: now, updatedAt: now }))
  return { docs, oversize: r.oversize }
}

/** 长度提示：导出面板和排版结果共用 */
export function DraftLengthPanel({ doc, slim, setSlim, compact }: { doc: Doc; slim: boolean; setSlim?: (v: boolean) => void; compact?: boolean }) {
  const notify = useStore((s) => s.notify)
  const len = useMemo(() => draftLength(doc), [doc])
  const [busy, setBusy] = useState(false)
  const [heavy, setHeavy] = useState<ReturnType<typeof heavyModules> | null>(null)
  const now = slim ? len.slim : len.raw
  const over = now >= DRAFT_LIMIT
  const parts = useMemo(() => (over && !compact ? Math.ceil(len.slim / PART_LIMIT) : 0), [over, compact, len.slim])
  if (len.raw < DRAFT_LIMIT * 0.8) return null

  const split = async () => {
    setBusy(true)
    // 要逐个模块编译、压缩，长文要一两秒：先让按钮显示处理中
    await new Promise((r) => setTimeout(r, 30))
    const r = splitDoc(doc)
    setBusy(false)
    if (r.oversize.length) return notify(`第 ${r.oversize.join('、')} 个模块单独就超过上限，拆不开；请先把它换成更短的模块`, 'error')
    if (!confirm(`拆成 ${r.docs.length} 篇，另存为 ${r.docs.length} 个新项目（标题后加「（1/${r.docs.length}）」…），当前项目不变。\n\n之后在「项目」里逐篇打开、推送到草稿箱。继续吗？`)) return
    setBusy(true)
    try {
      for (const d of r.docs) await api.saveProject(d)
      window.dispatchEvent(new Event('projects-changed'))
      notify(`已拆成 ${r.docs.length} 篇，另存为项目「${r.docs[0].title}」等；当前项目没有改动`)
    } catch (e: any) {
      notify(`拆分保存失败：${e.message}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={`draft-length${over ? ' over' : ''}`} data-testid="draft-length">
      <p>
        <b>草稿箱长度约 {now.toLocaleString()} 字符</b>
        <small>（接口上限 {DRAFT_LIMIT.toLocaleString()}，按图片上传到微信后估算）</small>
      </p>
      {setSlim && len.slim < len.raw && (
        <label className="check">
          <input type="checkbox" checked={slim} onChange={(e) => setSlim(e.target.checked)} data-testid="slim-toggle" />
          压缩 HTML：去掉多余空格和重复样式、简化装饰图形的路径，看起来不变（约 {len.raw.toLocaleString()} → {len.slim.toLocaleString()}，少 {Math.round((1 - len.slim / len.raw) * 100)}%）
        </label>
      )}
      {compact && over && <p className="hint">超过草稿箱接口上限：复制粘贴到公众号后台不受这个限制；要推送到草稿箱，使用后可在「导出 / 发布」里压缩或拆成几篇。</p>}
      {!compact && over && (
        <ul className="length-fixes">
          <li>复制到公众号后台粘贴不受这个限制（下面的「复制到剪贴板」）。</li>
          <li>
            按章节拆成几篇（至少 {parts} 篇），每篇单独推送：
            <button className="link" disabled={busy} onClick={split} data-testid="split-doc">{busy ? '处理中…' : '拆开另存为项目'}</button>
          </li>
          <li>
            换掉最占长度的模块：
            {heavy ? (
              heavy.length ? heavy.map((h) => <span key={h.name} className="heavy" data-testid="heavy-module">「{h.name}」{h.count > 1 && ` ×${h.count}`} 约 {h.size.toLocaleString()} 字符（{Math.round(h.share * 100)}%）</span>) : <span>没有特别占长度的模块，长度来自内容本身。</span>
            ) : (
              <button className="link" onClick={() => setHeavy(heavyModules(doc))} data-testid="find-heavy">看看是哪些</button>
            )}
          </li>
        </ul>
      )}
      {!compact && !over && slim && len.raw >= DRAFT_LIMIT && <p className="ok">✓ 压缩后在上限以内，可以推送到草稿箱。</p>}
    </div>
  )
}
