// @vitest-environment jsdom
// 照片位置：标题（例如“主讲人”）也能当位置，不再要求只能放在正文后面
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { PhotoPlanner, type PhotoGroup } from '../../src/editor/PhotoPlanner'
import type { Asset } from '../../src/editor/api'

let host: HTMLDivElement
let root: Root
const TEXT = '# 标题\n\n## 主讲内容\n\n这段里也提到了主讲人的安排。\n\n## 主讲人\n\n闫海信，博士生。'
const image: Asset = { id: 'a1', file: 'a1.jpg', name: '人像.jpg', width: 800, height: 1000, size: 1, createdAt: 0 }

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function Harness({ anchorsRef }: { anchorsRef: { current: Record<string, string> } }) {
  const [images, setImages] = useState([image])
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [groups, setGroups] = useState<PhotoGroup[]>([])
  const [anchors, setAnchors] = useState<Record<string, string>>({})
  anchorsRef.current = anchors
  return createElement(PhotoPlanner, { images, setImages, notes, setNotes, groups, setGroups, anchors, setAnchors, layouts: [], text: TEXT })
}

const change = (el: HTMLSelectElement | HTMLInputElement, value: string) =>
  act(() => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })

it('下拉里列出全部标题和段落（标题带级别），选“主讲人”后提示在标题后面', () => {
  const anchors = { current: {} as Record<string, string> }
  act(() => root.render(createElement(Harness, { anchorsRef: anchors })))
  const pick = document.querySelector<HTMLSelectElement>('[data-testid="photo-anchor-1-pick"]')!
  const labels = [...pick.options].map((o) => o.textContent)
  expect(labels).toContain('【一级标题】主讲内容')
  expect(labels).toContain('【一级标题】主讲人')
  const id = [...pick.options].find((o) => o.textContent === '【一级标题】主讲人')!.value
  change(pick, id)
  expect(anchors.current['a1']).toBe('主讲人')
  expect(host.textContent).toContain('✓ 在标题「主讲人」后面')
})

it('手写“主讲人”也能找到这个标题，而不是前面碰巧提到这三个字的正文', () => {
  const anchors = { current: {} as Record<string, string> }
  act(() => root.render(createElement(Harness, { anchorsRef: anchors })))
  change(document.querySelector<HTMLInputElement>('[data-testid="photo-anchor-1"]')!, '主讲人')
  expect(host.textContent).toContain('✓ 在标题「主讲人」后面')
})

it('找不到时提示里写明标题也可以填', () => {
  const anchors = { current: {} as Record<string, string> }
  act(() => root.render(createElement(Harness, { anchorsRef: anchors })))
  change(document.querySelector<HTMLInputElement>('[data-testid="photo-anchor-1"]')!, '根本没有这句话')
  expect(host.textContent).toContain('✗ 文案里找不到这句话（标题也可以填）')
})
