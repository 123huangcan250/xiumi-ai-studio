// 草稿箱长度：压缩（看起来不变）、拆成几篇，以及「把文章交给我」的粘贴判断
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { createBlock } from '../../src/core/blocks'
import { classifyPaste, sortFiles } from '../../src/core/intake'
import { shortColor, slimHtml, slimPath, slimStyle, splitDecls } from '../../src/core/slim'
import { splitBlocks } from '../../src/core/split'
import type { Block } from '../../src/core/types'

const parse = (s: string) => new JSDOM(s).window.document

/** 把（大写、小写 l）路径还原成绝对坐标点，用来核对压缩前后几何一致 */
function points(d: string): number[][] {
  const tokens = d.match(/[MLlZ]|-?(?:\d*\.\d+|\d+\.?)/g)!
  const out: number[][] = []
  let cmd = ''
  let nums: number[] = []
  let [x, y] = [0, 0]
  const flush = () => {
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const rel = cmd === 'l'
      x = rel ? x + nums[i] : nums[i]
      y = rel ? y + nums[i + 1] : nums[i + 1]
      out.push([Math.round(x * 100) / 100, Math.round(y * 100) / 100])
    }
    nums = []
  }
  for (const t of tokens) {
    if (/[A-Za-z]/.test(t)) {
      flush()
      cmd = t
    } else nums.push(Number(t))
  }
  flush()
  return out
}

const wave = (n: number, step = 1.2) => 'M0 15' + Array.from({ length: n }, (_, i) => `L${((i + 1) * step).toFixed(1)} ${(15 + 8 * Math.sin((i + 1) / 4)).toFixed(2)}`).join('')

describe('压缩行内样式', () => {
  it('分号在括号里不拆（背景图的 data URL）', () => {
    expect(splitDecls('color: red; background-image: url("data:image/svg+xml;utf8,<svg/>"); margin: 0')).toEqual(['color: red', 'background-image: url("data:image/svg+xml;utf8,<svg/>")', 'margin: 0'])
  })
  it('去掉空格和重复声明（留生效的那次，在它原来的位置），颜色写短，!important 优先', () => {
    expect(slimStyle('color: #FFFFFF; margin: 0px 0px 10px; color: rgb(0, 0, 0); font-size: 15px !important; font-size: 12px')).toBe('margin:0 0 10px;color:#000;font-size:15px!important')
    // 简写和分写的先后关系不变
    expect(slimStyle('margin-top: 5px; margin: 0; margin-top: 6px')).toBe('margin:0;margin-top:6px')
    expect(shortColor('#A0522D #aabbcc')).toBe('#a0522d #abc')
    // url 里的内容不动
    expect(slimStyle('background-image: url(/media/a.jpg?w=10px)')).toBe('background-image:url(/media/a.jpg?w=10px)')
  })
})

describe('压缩装饰图形的路径', () => {
  it('折线改写成相对坐标、去掉几乎共线的点，点的位置不变', () => {
    const d = wave(120)
    const s = slimPath(d)!
    expect(s.length).toBeLessThan(d.length * 0.7)
    // 留下的点都是原来的点（取整到 0.01）
    const orig = new Set(points(d).map((p) => p.join(',')))
    for (const p of points(s)) expect(orig.has(p.join(','))).toBe(true)
    expect(points(s)[0]).toEqual([0, 15])
    expect(points(s).at(-1)).toEqual(points(d).at(-1))
  })
  it('只保留两位小数时（容差 0）点数不变', () => {
    const d = wave(40)
    expect(points(slimPath(d, 0)!)).toHaveLength(points(d).length)
  })
  it('弧线、相对坐标的路径原样保留', () => {
    expect(slimPath('M10 10A5 5 0 011 20')).toBeNull()
    expect(slimPath('m10 10l5 5')).toBeNull()
  })
})

describe('压缩整篇', () => {
  const svg = `<svg viewBox="0 0 360 30" style="display: block; width: 100%"><path d="${wave(60)}" fill="none" stroke="#660874" stroke-dasharray="2 1.5"></path><path d="${wave(60)}" fill="none" stroke="#660874"></path><text x="10" y="10" font-family="Menlo, monospace" fill="#660874" opacity="0.6">A</text><text x="40" y="10" font-family="Menlo, monospace" fill="#660874" opacity="0.6">B</text><text x="70" y="10" font-family="Menlo, monospace" fill="#660874" opacity="0.6">C</text></svg>`
  const html = `<section style="font-size: 15px; color: #333333;"><p style="margin: 0px;">正文 <strong>重点</strong></p>${svg}</section>`
  const r = slimHtml(html, parse)
  const doc = parse(r.html)

  it('变短，文字不变', () => {
    expect(r.after).toBeLessThan(r.before)
    expect(doc.body.textContent).toBe(parse(html).body.textContent)
    expect(doc.querySelector('section')!.getAttribute('style')).toBe('font-size:15px;color:#333')
  })
  it('虚线路径不去点（花纹沿路径长度排布）', () => {
    const [dashed, solid] = Array.from(doc.querySelectorAll('path'))
    expect(points(dashed.getAttribute('d')!)).toHaveLength(61)
    expect(points(solid.getAttribute('d')!).length).toBeLessThan(61)
  })
  it('相同的可继承属性提到分组上；透明度不继承，留在各自身上', () => {
    const groups = Array.from(doc.querySelectorAll('svg > g'))
    // 两条路径一组（填充、描边相同），三个文字一组
    expect(groups.map((g) => g.children.length)).toEqual([2, 3])
    expect(groups[0].getAttribute('stroke')).toBe('#660874')
    const g = groups[1]
    expect(g.getAttribute('font-family')).toBe('Menlo, monospace')
    expect(g.querySelectorAll('text')).toHaveLength(3)
    for (const t of Array.from(g.querySelectorAll('text'))) {
      expect(t.hasAttribute('font-family')).toBe(false)
      expect(t.getAttribute('opacity')).toBe('0.6')
    }
  })
  it('再压一次不会更改，也不会变长', () => {
    const again = slimHtml(r.html, parse)
    expect(again.after).toBe(r.after)
  })
})

describe('拆成几篇', () => {
  const blocks: Block[] = Array.from({ length: 8 }, (_, i) => (i % 2 ? createBlock('paragraph') : createBlock('heading')))
  const size = new Map(blocks.map((b, i) => [b, [3000, 6000, 2000, 7000, 3000, 5000, 1000, 4000][i]]))
  it('每篇不超过上限，尽量在标题前断开', () => {
    const r = splitBlocks(blocks, (b) => size.get(b)!, 12000, (b) => b.type === 'heading')
    for (const p of r.parts) expect(p.reduce((n, b) => n + size.get(b)!, 0)).toBeLessThanOrEqual(12000)
    expect(r.parts.flat()).toEqual(blocks)
    for (const p of r.parts) expect(p[0].type).toBe('heading')
    expect(r.oversize).toEqual([])
  })
  it('单个模块就超出上限的标出来', () => {
    const r = splitBlocks(blocks, (b) => (b === blocks[3] ? 30000 : 100), 12000, () => false)
    expect(r.oversize).toEqual([4])
  })
})

describe('把文章交给我', () => {
  it('链接、排好版的推文、文字', () => {
    expect(classifyPaste(' https://mp.weixin.qq.com/s/abc ', '')).toEqual({ kind: 'url', url: 'https://mp.weixin.qq.com/s/abc' })
    expect(classifyPaste('文章', '<section data-tools="秀米"><p>文章</p></section>').kind).toBe('rich')
    expect(classifyPaste('文章', '<p>文章</p><img src="x.jpg">')).toMatchObject({ kind: 'rich', images: 1 })
    expect(classifyPaste('文章', '<p>文章</p>').kind).toBe('text')
    // Word 里复制的文字交给排版
    expect(classifyPaste('文章', '<p class=MsoNormal style="mso-margin-top-alt:auto">文章<o:p></o:p></p>').kind).toBe('text')
    // 链接后面还有文字就是文字
    expect(classifyPaste('https://a.com 看这篇', '').kind).toBe('text')
  })
  it('拖进来的文件分成文稿和照片', () => {
    const f = (name: string, type = '') => new File(['x'], name, { type })
    const r = sortFiles([f('稿子.docx'), f('a.jpg', 'image/jpeg'), f('b.PNG'), f('x.pdf', 'application/pdf')])
    expect(r.docs.map((x) => x.name)).toEqual(['稿子.docx'])
    expect(r.images.map((x) => x.name)).toEqual(['a.jpg', 'b.PNG'])
    expect(r.other.map((x) => x.name)).toEqual(['x.pdf'])
  })
})
