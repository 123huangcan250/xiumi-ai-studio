// 套用模板：生成前的匹配预览（缺的模块不再悄悄退回内置样式）与生成后的逐块调整（换一个、锁定、换一套）
import { expect, test, type Page } from '@playwright/test'

const h1 = (color: string, name: string) => `<section style="text-align: center"><span style="font-size: 26px; color: ${color}">01</span><p style="font-size: 18px; color: ${color}"><strong>旧章节${name}</strong></p></section>`
const html = (label: string, code: string) => ({ id: label, type: 'html', props: { label, html: code } })

async function makeTemplate(page: Page, name: string) {
  const res = await page.request.post('/api/templates', {
    data: {
      name,
      blocks: [
        html('封面标题', '<section style="background-color: #fdf3e7; padding: 20px"><p style="font-size: 24px"><strong>旧封面标题文字</strong></p></section>'),
        html('一级标题 · 甲款', h1('#a0522d', '甲')),
        html('一级标题 · 乙款', h1('#1d4e5f', '乙')),
        html('正文段落', '<p style="font-size: 15px; text-indent: 2em; color: #3b3b3b">旧正文第一段，去年的开幕式在体育场举行，三千名同学参加了入场式，场面热烈。</p>'),
      ],
    },
  })
  expect(res.ok()).toBe(true)
}

const MD = ['# 秋季科技文化节圆满落幕', '十天、四十余场活动，三千余人次参与。', '## 开幕式', '主楼广场的灯一盏盏亮起来。', '> 科学是每个愿意提问的人的冒险 —— 王老师', '## 创客市集', '四十二个摊位上摆满了作品。', '文字：学生科协宣传部'].join('\n\n')

test('匹配预览列出缺的模块并要求决定怎么补；生成后可逐块换模块、锁定、换一套', async ({ page }) => {
  await page.route('**/api/ai/status', (r) => r.fulfill({ json: { enabled: false } }))
  await page.goto('/')
  const name = `匹配预览测试-${Date.now()}`
  await makeTemplate(page, name)
  await page.getByTestId('open-import').click()
  await page.getByTestId('pick-template').filter({ hasText: name }).click()
  await page.getByTestId('load-sample').click()
  await expect(page.locator('.import-step .hint').first()).toContainText('图片 10 张')
  await page.getByTestId('import-text').fill(MD)

  // 生成前：每个要用的名称用了哪个模块，缺的标出来
  const match = page.getByTestId('kit-match')
  await expect(match).toContainText('缺 3 个模块')
  await expect(page.getByTestId('need-cover')).toContainText(`${name} · #1 封面标题`)
  await expect(page.getByTestId('need-h1')).toContainText('一级标题 2 个')
  await expect(page.getByTestId('need-quote')).toContainText('缺少')
  await expect(page.getByTestId('need-img1')).toContainText('不处理会使用普通图片')
  await expect(page.getByTestId('need-ending')).toContainText('缺少')

  // 不决定就不能继续排版
  await page.getByTestId('generate').click()
  await expect(page.getByTestId('issue-missing')).toContainText('「引言」「单图」「结尾署名」')
  await expect(page.getByTestId('plan-continue')).toBeDisabled()
  await expect(match).toHaveClass(/alert/)

  // 从模板里提取：拿正文段落那个模块当引言
  await page.getByTestId('need-extract-quote').click()
  await page.getByTestId('match-pick').filter({ hasText: '#4 正文段落' }).click()
  await expect(page.getByTestId('need-quote')).toContainText(`✓ ${name} · #4 正文段落`)
  // 用内置样式
  await page.getByTestId('need-builtin-img1').click()
  await page.getByTestId('need-builtin-ending').click()
  await expect(page.getByTestId('need-img1')).toContainText('✓ 内置样式 · 单图')
  await expect(match).toContainText('文案要用的模块都有了')
  await expect(page.getByTestId('issue-missing')).toHaveCount(0)
  await page.getByTestId('plan-continue').click()

  const card = page.locator('[data-testid^="variant-kit-"]')
  await expect(card).toHaveCount(1)
  // 都补上了：结果页不再有“退回普通样式”的提示
  await expect(card.locator('.warn')).toHaveCount(0)
  const preview = card.locator('.mini-inner')
  await expect(preview).toContainText('科学是每个愿意提问的人的冒险')
  // 模板的正文段落当引言：没有出处位，出处接在后面
  await expect(preview).toContainText('—— 王老师')
  // 一级标题用的是甲款（看序号的颜色）
  const h1Color = async () => (await preview.innerHTML()).match(/color: (#[0-9a-f]{6})">01</)?.[1]
  expect(await h1Color()).toBe('#a0522d')

  // 逐块调整：一级标题换一个，全篇两处一起换
  await page.getByTestId('tune-open').click()
  const rows = page.getByTestId('tune-row')
  const h1Rows = rows.filter({ has: page.getByTestId('tune-label').filter({ hasText: '一级标题' }) })
  await expect(h1Rows).toHaveCount(2)
  await expect(h1Rows.first()).toContainText('全篇 2 处一起换')
  await h1Rows.first().getByTestId('tune-next').click()
  for (const row of await h1Rows.all()) await expect(row.getByTestId('tune-module').locator('option:checked')).toHaveText(`${name} · #3 一级标题 · 乙款`)
  await expect.poll(h1Color).toBe('#1d4e5f')
  expect(await preview.innerHTML()).not.toContain('color: #a0522d">02<')

  // 锁定后「换一套」不动它；其他名称都只有一个模块，所以没有可换的
  await h1Rows.first().getByTestId('tune-lock').click()
  await expect(h1Rows.nth(1)).toHaveClass(/locked/)
  await expect(h1Rows.first().getByTestId('tune-module')).toBeDisabled()
  await page.getByTestId('tune-shuffle').click()
  await expect(page.locator('.toast')).toContainText('没有可换的模块')
  expect(await h1Color()).toBe('#1d4e5f')

  // 解锁后换一套：一级标题换回甲款
  await h1Rows.first().getByTestId('tune-lock').click()
  await page.getByTestId('tune-shuffle').click()
  await expect.poll(h1Color).toBe('#a0522d')

  // 照片：内置单图带着照片，可以锁定
  const photoRow = rows.filter({ has: page.getByTestId('tune-label').filter({ hasText: '单图' }) }).first()
  await photoRow.scrollIntoViewIfNeeded()
  await expect(photoRow.locator('img')).toHaveCount(1)
  await expect(photoRow.getByTestId('tune-module')).toHaveValue('b:img1')

  // 返回修改：之前选的模块（含提取的、内置的）还在
  await page.getByText('← 返回修改').click()
  await expect(page.getByTestId('need-quote')).toContainText('#4 正文段落')
  await expect(page.getByTestId('kit-choice-h1').locator('option:checked')).toHaveText(`${name} · #2 一级标题 · 甲款`)
})
