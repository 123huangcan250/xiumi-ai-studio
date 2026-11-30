// 组件库的操作：画布、左侧面板和拖放共用，放在这里避免循环依赖。
import { compileBlock } from '../core/compiler'
import { componentBlock, type ComponentOrigin, type LibraryComponent } from '../core/components'
import { collectColors, docMainColors, harmonize, recolorHtml } from '../core/recolor'
import { guessRole, type RoleId } from '../core/roles'
import { resolveTheme } from '../core/themes'
import { recalledRole } from './roleMemory'
import type { Block, ContentSource } from '../core/types'
import { useStore } from './store'

export const parseDoc = (s: string) => new DOMParser().parseFromString(s, 'text/html')

/** 组件的标准名称：旧组件没有分类时，先用以前对同样结构的模块改过的名称，再按内容自动识别 */
export const componentRole = (c: Pick<LibraryComponent, 'role' | 'block' | 'name'>): RoleId => c.role || recalledRole(c.block) || guessRole(c.block, { parse: parseDoc, label: c.name })

/** 正在就地编辑的原文模块：点击插入组件时放到它的光标处，返回 false 表示没有可用的光标位置 */
let inlineTarget: ((html: string) => boolean) | null = null
export function setInlineTarget(fn: ((html: string) => boolean) | null) {
  inlineTarget = fn
  return () => {
    if (inlineTarget === fn) inlineTarget = null
  }
}

/** 把组件插入文档：重新清洗并分配新 id；开启匹配配色时统一到本文主色。正在编辑原文模块时插到光标所在段落后面 */
export function insertComponent(block: Block, opts: { index?: number; parentId?: string | null; missing?: string[] } = {}) {
  const s = useStore.getState()
  let b = componentBlock(block, parseDoc)
  if (s.matchColors && b.type === 'html') {
    const map = harmonize(collectColors(b.props.html, parseDoc), docMainColors(s.doc.blocks, resolveTheme(s.doc), parseDoc))
    b = { ...b, props: { ...b.props, html: recolorHtml(b.props.html, map, parseDoc) } }
  }
  const inline = opts.index === undefined && s.editingId && inlineTarget
  if (inline && inlineTarget!(b.type === 'html' ? b.props.html : compileBlock(b, resolveTheme(s.doc)))) s.notify('已插入到光标所在段落后面，可撤销')
  else {
    if (inline) s.notify('没找到光标位置，已作为新模块插到后面；可先在模块里点一下要插入的地方')
    s.insertBlock(b, opts.index, opts.parentId)
  }
  if (opts.missing?.length) s.notify(`这个组件有 ${opts.missing.length} 张图片已从素材库删除，显示不出来，请替换`, 'error')
}

export interface CollectRequest {
  block: Block
  /** 已在画布上选好的子结构 */
  fragment?: string
  via: ComponentOrigin['via']
  /** 模板部件等没有记录来源时的预填 */
  source?: Partial<ContentSource>
}

export const openCollect = (detail: CollectRequest) => window.dispatchEvent(new CustomEvent('open-collect', { detail }))
