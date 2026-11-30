// 模板体检与记住纠正：示例文字残留的识别和清除、模板上的选择记忆、模块结构指纹
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { assemble, type Kit } from '../../src/core/assemble'
import { createBlock } from '../../src/core/blocks'
import { parseCopy } from '../../src/core/copy'
import { copyTexts, findSamples, fitLevel, sampleSources, samplesToClear, scrubSamples, templatePhotosLeft } from '../../src/core/templateCheck'
import { decodeChoice, encodeChoice, structurePrint, rememberKit, sanitizeMemory } from '../../src/core/templateMemory'
import type { RoleId } from '../../src/core/roles'
import type { Block } from '../../src/core/types'

const parse = (s: string) => new JSDOM(s).window.document
const html = (h: string, label = '片段') => createBlock('html', { html: h, label })
const OLD = 'https://mmbiz.qpic.cn/old/640?wx_fmt=jpeg'
const entry = (role: RoleId, block: Block) => ({ role, block, from: '模板' })
const text = (blocks: Block[]) => blocks.map((b) => (b.type === 'html' ? b.props.html : '')).join('\n')

const MD = `# 秋季科技文化节圆满落幕

十天、四十余场活动，三千余人次参与。

## 开幕式

主楼广场的灯一盏盏亮起来。

文字：学生科协宣传部`
const copy = parseCopy(MD)

const kit: Kit = {
  topDecor: entry('topDecor', html('<section style="background-color: #123456"><p style="font-size: 20px">2025 迎新晚会特别报道</p><p style="font-size: 12px">FIELD NOTES · 实践手记</p></section>')),
  cover: entry('cover', html('<section><p style="font-size: 24px"><strong>旧封面标题旧封面标题</strong></p></section>')),
  h1: entry('h1', html('<section><span>01</span><p><strong>旧章节</strong></p></section>')),
  body: entry('body', html('<p style="text-indent: 2em">旧正文第一段，去年的开幕式在体育场举行，三千名同学参加了入场式。</p>')),
  divider: entry('divider', html(`<section><img src="${OLD}" style="width: 100%"></section>`)),
  ending: entry('ending', html('<section><p>文字｜张三</p><p>电机系学生会</p><p>欢迎关注我们</p></section>')),
}

describe('模板体检：示例文字', () => {
  const r = assemble(copy, kit, [], [], { parse })
  const samples = findSamples(r.doc.blocks, sampleSources(kit, parse), copyTexts(copy), parse)

  it('找出原样留下来的文字，按默认清掉或保留', () => {
    const by = Object.fromEntries(samples.map((s) => [s.text, s]))
    expect(Object.keys(by).sort()).toEqual(['2025 迎新晚会特别报道', 'FIELD NOTES · 实践手记', '电机系学生会'].sort())
    expect(by['2025 迎新晚会特别报道']).toMatchObject({ role: 'topDecor', keep: false })
    expect(by['FIELD NOTES · 实践手记'].keep).toBe(true)
    expect(by['电机系学生会']).toMatchObject({ role: 'ending', keep: true })
  })

  it('署名栏：标签和机构名默认保留，占位文字、旧地名默认清掉', () => {
    const ending = entry('ending', html('<section><p>带队教师</p><p>XXX 老师</p><p>慕尼黑</p><p>摄影</p><p>电机系</p><p>XXX　XXX　XXX</p></section>'))
    const k: Kit = { ...kit, ending }
    const found = findSamples(assemble(copy, k, [], [], { parse }).doc.blocks, sampleSources(k, parse), copyTexts(copy), parse)
    const keep = Object.fromEntries(found.map((s) => [s.text, s.keep]))
    expect(keep).toMatchObject({ 带队教师: true, 'XXX 老师': false, 慕尼黑: false, 电机系: true, 'XXX　XXX　XXX': false })
  })

  it('被文案替换掉的文字、关注引导不算；文案里本来就有的也不算', () => {
    const all = samples.map((s) => s.text)
    expect(all).not.toContain('旧章节')
    expect(all).not.toContain('欢迎关注我们')
    const same = parseCopy(MD + '\n\n电机系学生会')
    const again = findSamples(assemble(same, kit, [], [], { parse }).doc.blocks, sampleSources(kit, parse), copyTexts(same), parse)
    expect(again.map((s) => s.text)).not.toContain('电机系学生会')
  })

  it('按选择清掉：只删这一行，模块和其他文字不动', () => {
    const clear = samplesToClear(samples, { '电机系学生会': 'clear' })
    expect([...clear].sort()).toEqual(['2025 迎新晚会特别报道', '电机系学生会'].sort())
    const s = scrubSamples(r.doc.blocks, clear, parse)
    expect(s.cleared).toBe(2)
    expect(s.blocks).toHaveLength(r.doc.blocks.length)
    const out = text(s.blocks)
    expect(out).not.toContain('迎新晚会')
    expect(out).not.toContain('电机系学生会')
    expect(out).toContain('FIELD NOTES · 实践手记')
    expect(out).toContain('background-color: #123456')
    expect(out).toContain('学生科协宣传部')
    // 没有要清的模块原样返回
    expect(s.blocks[2]).toBe(r.doc.blocks[2])
    expect(scrubSamples(r.doc.blocks, new Set(), parse).blocks).toBe(r.doc.blocks)
  })

  it('原样复制的模块里带着模板原来的照片', () => {
    const two = parseCopy('# 标题\n## 一\n正文\n## 二\n正文')
    expect(templatePhotosLeft(assemble(two, kit, [], [], { parse }).doc.blocks, kit, { parse })).toBe(1)
  })

  it('适合度', () => {
    expect(fitLevel(7, 7)).toBe('good')
    expect(fitLevel(5, 7)).toBe('ok')
    expect(fitLevel(1, 3)).toBe('poor')
    expect(fitLevel(3, 7)).toBe('poor')
  })
})

describe('记住纠正', () => {
  it('结构指纹只看结构：换文字、换照片还是同一个，换样式就不同', () => {
    const a = structurePrint(`<section style="color: red"><p>甲</p><img src="${OLD}"></section>`, parse)
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    expect(structurePrint('<section style="color: red"><p>乙乙乙</p><img src="/media/x.jpg"></section>', parse)).toBe(a)
    expect(structurePrint(`<section style="color: blue"><p>甲</p><img src="${OLD}"></section>`, parse)).not.toBe(a)
  })

  it('候选 key 记成相对这个模板的选择，读回来一致', () => {
    expect(encodeChoice('none', 'T1')).toBe('none')
    expect(encodeChoice('b:quote', 'T1')).toBe('builtin')
    expect(encodeChoice('t:T1:blk-3', 'T1')).toBe('block:blk-3')
    expect(encodeChoice('x:quote:t:T1:blk-4', 'T1')).toBe('block:blk-4')
    expect(encodeChoice('t:T1:frame', 'T1')).toBe('frame')
    expect(encodeChoice('x:img1:t:T1:frame2', 'T1')).toBe('frame:2')
    expect(encodeChoice('x:quote:c:comp_1', 'T1')).toBe('comp:comp_1')
    expect(encodeChoice('t:T2:blk-3', 'T1')).toBeUndefined()
    expect(decodeChoice('frame:2')).toEqual({ kind: 'frame', n: 2 })
    expect(decodeChoice('block:blk-3')).toEqual({ kind: 'block', id: 'blk-3' })
    expect(decodeChoice('comp:comp_1')).toEqual({ kind: 'comp', id: 'comp_1' })
    expect(decodeChoice('evil:<script>')).toBeUndefined()
  })

  it('这次的选择覆盖旧记忆；改用其他模板的模块时删掉旧记忆', () => {
    const prev = { quote: 'builtin', h1: 'block:a', ending: 'none' }
    expect(rememberKit({ quote: 'x:quote:t:T1:b', h1: 't:T2:c' }, 'T1', prev)).toEqual({ quote: 'block:b', ending: 'none' })
  })

  it('服务端只保存合法的名称和取值', () => {
    expect(sanitizeMemory({ kit: { quote: 'builtin', nope: 'none', h1: 'block:../x' }, samples: { 旧文字: 'clear', 坏: 'delete' } })).toEqual({ kit: { quote: 'builtin' }, samples: { 旧文字: 'clear' } })
    expect(sanitizeMemory({ kit: {} })).toBeUndefined()
    expect(sanitizeMemory('x')).toBeUndefined()
  })
})
