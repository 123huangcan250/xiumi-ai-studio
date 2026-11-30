// 匹配预览：这篇文案要用到哪些标准名称，所选模块里各有没有。
// 缺的不再悄悄退回内置样式，而是列出来让用户决定：从模板里提取、选收藏组件，或明确用内置样式。
import type { Kit, Placement } from './assemble'
import { createBlock } from './blocks'
import { levelCounts, LEVEL_NAMES, type Copy } from './copy'
import type { PhotoUnit } from './photoPlan'
import { roleDef, type RoleId } from './roles'
import type { Block } from './types'

export interface KitNeed {
  role: RoleId
  /** 文案里哪些内容要用这个名称 */
  reason: string
  /** 没有对应模块时的退路 */
  fallback: string
}

/** 文案和照片要用到的标准名称（按在推文里出现的顺序） */
export function kitNeeds(copy: Copy, units: PhotoUnit[]): KitNeed[] {
  const out: KitNeed[] = []
  if (copy.title.trim()) out.push({ role: 'cover', reason: `推文标题「${copy.title.length > 16 ? copy.title.slice(0, 16) + '…' : copy.title}」`, fallback: '推文开头不放大标题' })
  levelCounts(copy).forEach((n, i) => {
    if (n) out.push({ role: (['h1', 'h2', 'h3'] as RoleId[])[i], reason: `${LEVEL_NAMES[i]} ${n} 个`, fallback: '改为加粗正文' })
  })
  const paras = copy.items.filter((i) => i.kind === 'para').length
  if (paras) out.push({ role: 'body', reason: `正文 ${paras} 段`, fallback: '使用普通段落' })
  const quotes = copy.items.filter((i) => i.kind === 'quote').length
  if (quotes) out.push({ role: 'quote', reason: `引言 ${quotes} 条`, fallback: '并入正文' })
  const singles = units.filter((u) => !u.grouped || u.photos.length === 1).reduce((n, u) => n + u.photos.length, 0)
  if (singles) out.push({ role: 'img1', reason: `单独的照片 ${singles} 张`, fallback: '使用普通图片' })
  if (copy.credits.length) out.push({ role: 'ending', reason: `署名 ${copy.credits.length} 行`, fallback: '使用普通段落' })
  return out
}

/** 正文可以用「正文段落」，也可以整段装进「大型容器」 */
export const needMet = (need: KitNeed, kit: Kit) => (need.role === 'body' ? !!(kit.body || kit.container) : !!kit[need.role])

/** 还没决定怎么处理的缺口：所选模块里没有，用户也没有选「不使用」 */
export function unresolvedNeeds(needs: KitNeed[], kit: Kit, off: Partial<Record<RoleId, unknown>>): KitNeed[] {
  return needs.filter((n) => !needMet(n, kit) && off[n.role] !== 'none')
}

/** 内置样式的模块（作为候选加入；只替换文字和照片） */
export function builtinBlock(role: RoleId): Block | null {
  switch (role) {
    case 'cover': return createBlock('cover', { kicker: '', meta: '' })
    case 'h1': case 'h2': case 'h3': return createBlock('heading')
    case 'body': return createBlock('paragraph')
    case 'container': return createBlock('card')
    case 'quote': return createBlock('quote')
    case 'img1': return createBlock('image', { variant: 'full' })
    case 'img2lr': return createBlock('photos', { count: 2, layout: 'even', pics: [{ caption: '' }, { caption: '' }] })
    case 'img3row': return createBlock('photos', { count: 3, layout: 'even', pics: [{ caption: '' }, { caption: '' }, { caption: '' }] })
    case 'img4': return createBlock('photos', { count: 4, layout: 'even', pics: [{ caption: '' }, { caption: '' }, { caption: '' }, { caption: '' }] })
    case 'carousel': return createBlock('carousel', { label: '' })
    case 'multi': return createBlock('gallery')
    case 'divider': return createBlock('divider')
    case 'ending': return createBlock('ending')
    default: return null
  }
}

// ---------- 生成后逐块调整 ----------

/** 生成结果里每个顶层模块的来历：用了哪个标准名称的模块、来自哪一组照片 */
export interface BlockTrace {
  /** 没有时是退回的普通段落、普通图片 */
  role?: RoleId
  /** placements 的序号 */
  placement?: number
}

/** 照片组的身份：重新安排照片时据此保留锁定的组 */
export const placementKey = (p: Placement) => `${p.after}|${p.photos.join(',')}`

/** 下一个候选（循环），用于「换一个」 */
export function nextKey(keys: string[], current: string | undefined): string | undefined {
  if (keys.length < 2) return undefined
  const i = current ? keys.indexOf(current) : -1
  return keys[(i + 1) % keys.length]
}

/** 每个版块的简短说明 */
export function traceLabel(t: BlockTrace | undefined, block: Block): string {
  if (t?.role) return roleDef(t.role).name
  if (block.type === 'image') return '普通图片'
  if (block.type === 'paragraph') return '普通段落'
  return '其他'
}
