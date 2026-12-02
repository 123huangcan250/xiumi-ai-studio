// 公众号里 PNG 格式的照片：不能因为地址像 PNG 就被当成花边、识别成“分割装饰”
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { createBlock } from '../../src/core/blocks'
import { knownRatios, rememberRatios } from '../../src/core/imageRatios'
import { guessRole } from '../../src/core/roles'
import { extractSlots, isPhotoSlot, type ImageSlot } from '../../src/core/slots'

const parse = (s: string) => new JSDOM(s).window.document
const PNG = 'https://mmbiz.qpic.cn/mmbiz_png/abc/640?wx_fmt=png&from=appmsg'
const JPG = 'https://mmbiz.qpic.cn/mmbiz_jpg/abc/640?wx_fmt=jpeg'
const GIF = 'https://mmbiz.qpic.cn/mmbiz_gif/abc/640?wx_fmt=gif'

/** 公众号里普通的一张图：外层居中，图片框占六成宽，没有用图片框样式 */
const single = (src: string, width = 60) =>
  createBlock('html', {
    label: '原文图片',
    html: `<section style="text-align: center; margin-top: 10px; line-height: 0"><section style="max-width: 100%; display: inline-block; line-height: 0; width: ${width}%; height: auto"><img style="vertical-align: middle; max-width: 100%; width: 100%" src="${src}"></section></section>`,
  })

const slotOf = (src: string) => extractSlots(`<section><img src="${src}" style="width: 100%"></section>`, parse).find((s): s is ImageSlot => s.kind === 'image')!

describe('PNG 格式的单图', () => {
  it('占六成宽的 PNG 单图识别为单图，不是分割装饰（JPG 同样）', () => {
    expect(guessRole(single(PNG), { parse, ratios: {} })).toBe('img1')
    expect(guessRole(single(JPG), { parse, ratios: {} })).toBe('img1')
  })

  it('量过原图比例：是照片的比例就是单图，哪怕通栏', () => {
    expect(guessRole(single(PNG, 100), { parse, ratios: { [PNG]: 1.32 } })).toBe('img1')
  })

  it('细长的 PNG 花边仍是分割装饰；很小的图标也是', () => {
    expect(guessRole(single(PNG, 100), { parse, ratios: { [PNG]: 0.08 } })).toBe('divider')
    expect(guessRole(single(PNG, 100), { parse, ratios: { [PNG]: 0 } })).toBe('divider')
  })

  it('没量过比例的通栏 PNG 保持原来的判断（可能是花边、标题字图）', () => {
    expect(guessRole(single(PNG, 100), { parse, ratios: {} })).toBe('divider')
  })

  it('量过的比例会记在缓存里，不传 ratios 时也能用', () => {
    const src = `${PNG}&cache=1`
    expect(guessRole(single(src, 100), { parse })).toBe('divider')
    rememberRatios({ [src]: 1.2 })
    expect(knownRatios()[src]).toBe(1.2)
    expect(guessRole(single(src, 100), { parse })).toBe('img1')
  })
})

describe('照片位判断', () => {
  it('动图、内嵌小图、很窄的图标一定是装饰，比例也改不了', () => {
    expect(isPhotoSlot(slotOf(GIF), { [GIF]: 1 })).toBe(false)
    const tiny = extractSlots(`<section style="width: 60px"><img src="${JPG}"></section>`, parse).find((s): s is ImageSlot => s.kind === 'image')!
    expect(isPhotoSlot(tiny, { [JPG]: 1 })).toBe(false)
  })

  it('PNG 只在量过比例且比例合适时才算照片位', () => {
    const s = slotOf(PNG)
    expect(s.decor && s.soft).toBe(true)
    expect(isPhotoSlot(s)).toBe(false)
    expect(isPhotoSlot(s, { [PNG]: 1.3 })).toBe(true)
    expect(isPhotoSlot(s, { [PNG]: 0.1 })).toBe(false)
  })
})
