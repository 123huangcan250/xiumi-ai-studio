// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HeadingEditor } from '../../src/editor/HeadingEditor'

let host: HTMLDivElement
let root: Root
// 行号：0 推文标题，1 背景，2 正文，3 主讲内容，4 宣传视觉与工具自动化，5 正文，6 主讲人，7 闫海信
const TEXT = '标题：工作坊\n\n背景\n社会实践推文不知道怎么下笔？问卷整理费时费力。\n\n主讲内容\n宣传视觉与工具自动化\n演示如何整理素材、拟写推文。\n\n主讲人\n闫海信'

beforeEach(() => {
  // jsdom 的 Range 没有量位置的方法（浏览器里有）：补一个，弹窗位置在这里不重要
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(0, 0, 0, 0)
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  window.getSelection()?.removeAllRanges()
})

const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)!
const rows = () => [...document.querySelectorAll('[data-testid="he-row"]')].map((r) => r.textContent!.replace(/升级|降级|删除/g, '').replace(/\s+/g, ' ').trim())
const lineText = (i: number) => document.querySelector(`[data-line="${i}"] [data-text]`)!
const up = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })))
const click = (el: Element) => act(() => (el as HTMLElement).click())
const select = (from: Node, a: number, to: Node, b: number) => {
  const range = document.createRange()
  range.setStart(from, a)
  range.setEnd(to, b)
  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)
}
const open = (onApply = vi.fn(), onClose = vi.fn()) => {
  act(() => root.render(createElement(HeadingEditor, { text: TEXT, onApply, onClose })))
  return { onApply, onClose }
}

it('左边列出全部文案，右边是目前的标题安排（按原文顺序）', () => {
  open()
  expect(document.querySelectorAll('[data-line]')).toHaveLength(8)
  expect(rows().map((r) => r.replace(/^.*?标题 /, ''))).toEqual(['背景', '主讲内容', '宣传视觉与工具自动化', '主讲人', '闫海信'])
  expect(rows()[0]).toContain('一级标题 背景')
})

it('点一行弹出小窗，把整行定为二级标题；再点可以改回正文', () => {
  open()
  up(lineText(4))
  expect(q('[data-testid="he-pop"]').textContent).toContain('宣传视觉与工具自动化')
  click(q('[data-testid="he-set-h2"]'))
  expect(document.querySelector('[data-testid="he-pop"]')).toBeNull()
  expect(rows()).toContain('二级标题 宣传视觉与工具自动化')
  up(lineText(4))
  click(q('[data-testid="he-set-body"]'))
  expect(rows().join('|')).not.toContain('宣传视觉')
})

it('只选了一行里的一部分：选中的文字单独成为标题，其余仍是正文', () => {
  open()
  const node = lineText(5).firstChild!
  select(node, 0, node, 6)
  up(lineText(5))
  expect(q('[data-testid="he-pop"]').textContent).toContain('演示如何整理')
  click(q('[data-testid="he-set-h3"]'))
  expect(document.querySelectorAll('[data-line]')).toHaveLength(9)
  expect(lineText(5).textContent).toBe('演示如何整理')
  expect(lineText(6).textContent).toBe('素材、拟写推文。')
  expect(q('[data-line="6"]').className).toContain('k-body')
})

it('跨两行选择时不弹窗，并提示一次只能选一行', () => {
  open()
  select(lineText(1).firstChild!, 0, lineText(2).firstChild!, 2)
  up(lineText(2))
  expect(document.querySelector('[data-testid="he-pop"]')).toBeNull()
  expect(document.body.textContent).toContain('一次只能在一行里选文字')
})

it('升级、降级、删除；推文标题（第一行）不弹窗', () => {
  open()
  up(lineText(0))
  expect(document.querySelector('[data-testid="he-pop"]')).toBeNull()
  const row = (name: string) => [...document.querySelectorAll('[data-testid="he-row"]')].find((r) => r.textContent!.includes(name))!
  click(row('宣传视觉与工具自动化').querySelector('[data-testid="he-down"]')!)
  expect(rows()).toContain('二级标题 宣传视觉与工具自动化')
  click(row('宣传视觉与工具自动化').querySelector('[data-testid="he-up"]')!)
  expect(rows()).toContain('一级标题 宣传视觉与工具自动化')
  click(row('闫海信').querySelector('[data-testid="he-del"]')!)
  expect(rows().join('|')).not.toContain('闫海信')
  expect(row('主讲人').querySelector<HTMLButtonElement>('[data-testid="he-up"]')!.disabled).toBe(true)
})

it('应用时写回带 # 标记的文案，顺序和原文一致；取消不改动', () => {
  const { onApply, onClose } = open()
  up(lineText(4))
  click(q('[data-testid="he-set-h2"]'))
  click(q('[data-testid="he-apply"]'))
  expect((onApply.mock.calls[0][0] as string).split('\n\n')).toEqual([
    '# 工作坊',
    '## 背景',
    '社会实践推文不知道怎么下笔？问卷整理费时费力。',
    '## 主讲内容',
    '### 宣传视觉与工具自动化',
    '演示如何整理素材、拟写推文。',
    '## 主讲人',
    '## 闫海信',
  ])
  click([...document.querySelectorAll('button')].find((b) => b.textContent === '取消')!)
  expect(onClose).toHaveBeenCalledTimes(1)
})
