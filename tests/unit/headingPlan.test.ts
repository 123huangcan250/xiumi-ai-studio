// 自己安排标题：逐行安排、写回文案；以及没有 # 标记的文案不再丢标题
import { describe, expect, it } from 'vitest'
import { findAnchor, parseCopy } from '../../src/core/copy'
import { clearHeading, effectiveLevels, outlineRows, planLines, planToText, setKind, setSelection, shiftKind } from '../../src/core/headingPlan'

const SAMPLE = `标题：“AI赋能社会实践”工作坊 | 用AI为实践插上双翼

背景
社会实践推文不知道怎么下笔？问卷数据整理起来费时费力？
可是，打开AI对话框，你是否也有过这些困惑：
· 让AI帮写实践推文，得到一段看似完整却空泛、不能直接用的文字
· AI生成的调研报告浮于表面

主讲内容
宣传视觉与工具自动化
演示如何整理素材、拟写推文、制作海报和短视频。

问卷分析与报告撰写
如何使用AI辅助分析问卷、生成图表。

适合对象
社会实践骨干及对AI赋能实践感兴趣的同学。

主讲人

闫海信
核能与新能源技术研究院25级直博生。

地点及报名方式
请扫码加入微信群后等待后续通知`

const kinds = (text: string) => planLines(text).map((l) => `${l.kind}:${l.text}`)

describe('没有 # 标记的文案：逐行猜，一行都不丢', () => {
  const lines = planLines(SAMPLE)

  it('第一行是推文标题，去掉“标题：”前缀', () => {
    expect(lines[0]).toEqual({ kind: 'title', text: '“AI赋能社会实践”工作坊 | 用AI为实践插上双翼' })
    expect(parseCopy(SAMPLE).title).toBe('“AI赋能社会实践”工作坊 | 用AI为实践插上双翼')
  })

  it('“主讲内容”“主讲人”这种后面直接跟着标题的小标题也保留', () => {
    const heads = lines.filter((l) => l.kind === 'h1').map((l) => l.text)
    expect(heads).toContain('主讲内容')
    expect(heads).toContain('主讲人')
    expect(heads).toContain('地点及报名方式')
    // 解析文案时同样保留（以前会被当成“没有正文的章节”丢掉）
    const parsed = parseCopy(SAMPLE).items.filter((i) => i.kind === 'heading').map((i) => i.text)
    expect(parsed).toEqual(expect.arrayContaining(['主讲内容', '主讲人', '地点及报名方式']))
  })

  it('带项目符号的行是列表项，不是标题', () => {
    expect(kinds(SAMPLE)).toContain('body:· AI生成的调研报告浮于表面')
    expect(parseCopy(SAMPLE).items.filter((i) => i.kind === 'heading').map((i) => i.text)).not.toContain('· AI生成的调研报告浮于表面')
  })

  it('照片可以放在“主讲人”这个标题后面', () => {
    const copy = parseCopy(SAMPLE)
    const id = findAnchor(copy, '主讲人')
    expect(copy.items.find((i) => i.id === id)).toMatchObject({ kind: 'heading', text: '主讲人' })
  })
})

describe('整句相同的优先作为位置', () => {
  it('短标题不会被前面碰巧包含这几个字的正文抢走', () => {
    const copy = parseCopy('# T\n\n## 背景\n\n这段正文里也有时间两个字。\n\n## 时间\n\n2026年12月12日')
    const id = findAnchor(copy, '时间')
    expect(copy.items.find((i) => i.id === id)).toMatchObject({ kind: 'heading', text: '时间' })
  })
})

describe('安排标题', () => {
  const base = planLines('# 标题\n\n## 主讲内容\n\n### 宣传视觉\n\n正文一\n\n### 问卷分析\n\n正文二')

  it('写了 # 标记的文案按标记读出来，写回后结构不变', () => {
    expect(kinds('# 标题\n\n## 主讲内容\n\n### 宣传视觉\n\n正文一')).toEqual(['title:标题', 'h1:主讲内容', 'h2:宣传视觉', 'body:正文一'])
    const again = parseCopy(planToText(base))
    expect(again.items.filter((i) => i.kind === 'heading').map((i) => [i.kind === 'heading' && i.level, i.text])).toEqual([[1, '主讲内容'], [2, '宣传视觉'], [2, '问卷分析']])
  })

  it('升级、降级、删除只动那一个标题，顺序不变', () => {
    const i = base.findIndex((l) => l.text === '问卷分析')
    expect(shiftKind(base, i, -1)[i].kind).toBe('h1')
    expect(shiftKind(base, i, 1)[i].kind).toBe('h3')
    const top = base.findIndex((l) => l.text === '主讲内容')
    expect(shiftKind(base, top, -1)).toBe(base)
    const gone = clearHeading(base, i)
    expect(gone[i]).toEqual({ kind: 'body', text: '问卷分析' })
    expect(gone.map((l) => l.text)).toEqual(base.map((l) => l.text))
  })

  it('第一行（推文标题）不能被改成别的', () => {
    expect(setKind(base, 0, 'h1')).toBe(base)
    expect(setSelection(base, 0, 0, 2, 'h2')).toBe(base)
  })

  it('选中整行就是改这一行；选中一部分会拆成三行，前后仍是正文', () => {
    const lines = planLines('# 标题\n\n欢迎大家 主讲内容 欢迎参加')
    const whole = setSelection(lines, 1, 0, lines[1].text.length, 'h1')
    expect(whole).toHaveLength(2)
    expect(whole[1]).toEqual({ kind: 'h1', text: '欢迎大家 主讲内容 欢迎参加' })
    const start = lines[1].text.indexOf('主讲内容')
    const part = setSelection(lines, 1, start, start + 4, 'h2')
    expect(part.map((l) => `${l.kind}:${l.text}`)).toEqual(['title:标题', 'body:欢迎大家', 'h2:主讲内容', 'body:欢迎参加'])
  })

  it('没有一级标题时，二级自动当作一级', () => {
    const lines = planLines('# T\n\n### 甲\n\n正文\n\n#### 乙')
    expect(effectiveLevels(lines)).toEqual([0, 1, 0, 2])
  })

  it('用户的安排：主讲内容是一级，三个环节是二级；顺序和原文一致', () => {
    let lines = planLines(SAMPLE)
    for (const name of ['宣传视觉与工具自动化', '问卷分析与报告撰写']) {
      const i = lines.findIndex((l) => l.text === name)
      lines = shiftKind(lines, i, 1)
    }
    const copy = parseCopy(planToText(lines))
    const rows = outlineRows(copy)
    const order = rows.map((r) => `${r.level}:${r.text}`)
    expect(order.indexOf('1:主讲内容')).toBeLessThan(order.indexOf('2:宣传视觉与工具自动化'))
    expect(order.indexOf('2:宣传视觉与工具自动化')).toBeLessThan(order.indexOf('2:问卷分析与报告撰写'))
    expect(order.indexOf('2:问卷分析与报告撰写')).toBeLessThan(order.indexOf('1:适合对象'))
    expect(rows.find((r) => r.text === '主讲内容')?.paras).toBe(0)
    expect(rows.find((r) => r.text === '宣传视觉与工具自动化')?.paras).toBe(1)
  })
})
