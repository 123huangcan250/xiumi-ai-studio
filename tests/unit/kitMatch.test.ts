// 匹配预览与逐块调整：文案要用哪些标准名称、缺的怎么补、生成结果里每个模块的来历
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { assemble, type Kit, type Placement } from '../../src/core/assemble'
import { createBlock } from '../../src/core/blocks'
import { parseCopy } from '../../src/core/copy'
import { builtinBlock, kitNeeds, needMet, nextKey, placementKey, traceLabel, unresolvedNeeds } from '../../src/core/kitMatch'
import type { PhotoUnit } from '../../src/core/photoPlan'
import { ROLES, type RoleId } from '../../src/core/roles'
import type { Block, ImageRef } from '../../src/core/types'

const parse = (s: string) => new JSDOM(s).window.document
const html = (h: string, label = '片段') => createBlock('html', { html: h, label })
const OLD = 'https://mmbiz.qpic.cn/old/640?wx_fmt=jpeg'
const photos: ImageRef[] = Array.from({ length: 4 }, (_, i) => ({ src: `/media/photo-${i + 1}.jpg`, width: 1600, height: 1067 }))

const MD = `# 2026 秋季科技文化节圆满落幕

十天、四十余场活动，三千余人次参与。

## 开幕式

主楼广场的灯一盏盏亮起来。

### 光的接力

五个院系的同学完成了光的接力。

> 科学是每个愿意提问的人的冒险 —— 王老师

文字：学生科协宣传部`

const copy = parseCopy(MD)
const single = (key: string, i: number): PhotoUnit => ({ key, photos: [i], grouped: false })
const units: PhotoUnit[] = [single('a', 0), { key: 'g', photos: [1, 2], grouped: true }]

const entry = (role: RoleId, block: Block = html('<p>x</p>')) => ({ role, block, from: '模板' })

describe('匹配预览：文案要用的标准名称', () => {
  it('按推文顺序列出封面、各级标题、正文、引言、单图、署名，并说明数量', () => {
    const needs = kitNeeds(copy, units)
    expect(needs.map((n) => n.role)).toEqual(['cover', 'h1', 'h2', 'body', 'quote', 'img1', 'ending'])
    expect(needs.find((n) => n.role === 'h2')!.reason).toBe('二级标题 1 个')
    expect(needs.find((n) => n.role === 'body')!.reason).toBe('正文 3 段')
    // 组里的照片由多图版式处理，不算单图
    expect(needs.find((n) => n.role === 'img1')!.reason).toBe('单独的照片 1 张')
    expect(needs.find((n) => n.role === 'h1')!.fallback).toBe('改为加粗正文')
  })

  it('没有照片、没有引言、没有署名时不要求对应模块', () => {
    const needs = kitNeeds(parseCopy('# 标题\n## 一\n正文'), [])
    expect(needs.map((n) => n.role)).toEqual(['cover', 'h1', 'body'])
  })

  it('正文可以由大型容器承担；选了「不使用」的缺口算已决定', () => {
    const needs = kitNeeds(copy, units)
    const body = needs.find((n) => n.role === 'body')!
    expect(needMet(body, { container: entry('container') })).toBe(true)
    expect(needMet(body, {})).toBe(false)
    const kit: Kit = { cover: entry('cover'), h1: entry('h1'), body: entry('body') }
    expect(unresolvedNeeds(needs, kit, {}).map((n) => n.role)).toEqual(['h2', 'quote', 'img1', 'ending'])
    expect(unresolvedNeeds(needs, kit, { quote: 'none', ending: 'none' }).map((n) => n.role)).toEqual(['h2', 'img1'])
  })

  it('每个可能缺的名称都有内置样式；「其他」没有', () => {
    for (const n of kitNeeds(copy, units)) expect(builtinBlock(n.role), n.role).not.toBeNull()
    expect(builtinBlock('other')).toBeNull()
    expect(builtinBlock('img1')!.type).toBe('image')
    expect(builtinBlock('carousel')!.props).toMatchObject({ label: '' })
  })

  it('全部用内置样式也能生成，且不再出现“退回普通样式”的提示', () => {
    const kit: Kit = {}
    for (const r of ['cover', 'h1', 'h2', 'body', 'quote', 'img1', 'ending'] as RoleId[]) kit[r] = { role: r, block: builtinBlock(r)!, from: '内置样式' }
    const placements: Placement[] = [{ after: copy.items[0].id, photos: [0] }]
    const { doc, warnings } = assemble(copy, kit, photos, placements, { parse })
    expect(doc.blocks.map((b) => b.type)).toEqual(['cover', 'paragraph', 'image', 'heading', 'paragraph', 'heading', 'paragraph', 'quote', 'ending'])
    expect(warnings.filter((w) => w.includes('所选模块里没有'))).toEqual([])
    const cover = doc.blocks[0] as ReturnType<typeof createBlock<'cover'>>
    expect(cover.props.title).toBe('2026 秋季科技文化节圆满落幕')
  })
})

describe('逐块调整：生成结果里每个模块的来历', () => {
  const kit: Kit = {
    cover: entry('cover', html('<section style="background-color: #fdf3e7"><p style="font-size: 24px"><strong>旧标题旧标题旧标题</strong></p></section>')),
    h1: entry('h1', html('<section><span>01</span><p><strong>旧章节</strong></p></section>')),
    body: entry('body', html('<p style="text-indent: 2em">旧正文第一段，去年的开幕式在体育场举行，三千名同学参加了入场式。</p>')),
    img1: entry('img1', html(`<section style="padding: 8px"><img src="${OLD}" style="width: 100%"><p style="font-size: 12px">▲图｜旧图注</p></section>`)),
    img2lr: entry('img2lr', html(`<section style="display: flex"><section style="width: 50%"><img src="${OLD}"></section><section style="width: 50%"><img src="${OLD}"></section></section>`)),
    ending: entry('ending', html('<section><p>END</p><p style="font-size: 12px">文字｜张三</p></section>')),
  }
  const p0 = copy.items[0].id
  const p1 = copy.items.find((i) => i.kind === 'para' && i.text.startsWith('主楼'))!.id
  const placements: Placement[] = [{ after: p0, photos: [0] }, { after: p1, photos: [1, 2], layout: 'img2lr' }]
  const r = assemble(copy, kit, photos, placements, { parse })

  it('与模块一一对应，记下标准名称和照片组', () => {
    expect(r.trace).toHaveLength(r.doc.blocks.length)
    // 缺二级标题和引言：并进后面的正文段落
    expect(r.trace.map((t) => t.role ?? '-')).toEqual(['cover', 'body', 'img1', 'h1', 'body', 'img2lr', 'body', 'ending'])
    expect(r.trace[2].placement).toBe(0)
    expect(r.trace[5].placement).toBe(1)
  })

  it('退回的普通段落、普通图片没有标准名称', () => {
    const { body: _b, img1: _i, ...bare } = kit
    const r2 = assemble(copy, bare, photos, placements, { parse })
    const plain = r2.trace.map((t, i) => [t.role ?? '-', traceLabel(t, r2.doc.blocks[i])])
    expect(plain).toContainEqual(['-', '普通段落'])
    expect(plain).toContainEqual(['-', '普通图片'])
    expect(r2.trace.find((_t, i) => r2.doc.blocks[i].type === 'image')!.placement).toBe(0)
  })

  it('改照片组的版式只影响这一组：逐张单图时每张都记在同一组下', () => {
    const singles = assemble(copy, kit, photos, [placements[0], { ...placements[1], layout: 'singles' }], { parse })
    const rows = singles.trace.filter((t) => t.placement === 1)
    expect(rows.map((t) => t.role)).toEqual(['img1', 'img1'])
  })

  it('只有大型容器时，导语和每一章各装进一个容器，记为「大型容器」', () => {
    const box = createBlock('box')
    const r2 = assemble(parseCopy('# 标题\n导语\n## 一\n正文'), { container: { role: 'container', block: box, from: '模板' } }, [], [], { parse })
    expect(r2.trace.map((t) => t.role)).toEqual(['container', 'container'])
    expect(r2.doc.blocks.map((b) => b.type)).toEqual(['box', 'box'])
  })

  it('拿没有出处位的正文模块当引言：出处接在正文后面，不丢', () => {
    const r2 = assemble(copy, { ...kit, quote: entry('quote', kit.body!.block) }, photos, [], { parse })
    const quote = r2.doc.blocks[r2.trace.findIndex((t) => t.role === 'quote')] as ReturnType<typeof createBlock<'html'>>
    expect(quote.props.html).toContain('“科学是每个愿意提问的人的冒险”')
    expect(quote.props.html).toContain('—— 王老师')
  })

  it('照片组的身份与「换一个」的轮换', () => {
    expect(placementKey({ after: 'P3', photos: [1, 2], layout: 'img2lr' })).toBe('P3|1,2')
    expect(nextKey(['a', 'b', 'c'], 'b')).toBe('c')
    expect(nextKey(['a', 'b', 'c'], 'c')).toBe('a')
    expect(nextKey(['a', 'b'], undefined)).toBe('a')
    expect(nextKey(['a'], 'a')).toBeUndefined()
  })

  it('每个标准名称都有说明文字', () => {
    for (const role of ROLES) expect(traceLabel({ role: role.id }, createBlock('paragraph'))).toBe(role.name)
  })
})
