// 模板体检（缺的模块、示例文字残留、适合度）与记住纠正（模板上的选择、改过的标准名称）
import { expect, test, type Page } from '@playwright/test'

const html = (label: string, code: string) => ({ id: `m-${Math.random().toString(36).slice(2, 8)}`, type: 'html', props: { label, html: code } })

async function makeTemplate(page: Page, name: string, blocks: ReturnType<typeof html>[]) {
  const res = await page.request.post('/api/templates', { data: { name, blocks } })
  expect(res.ok()).toBe(true)
  return (await res.json()).id as string
}

const MD = ['# 秋季科技文化节圆满落幕', '十天、四十余场活动，三千余人次参与。', '## 开幕式', '主楼广场的灯一盏盏亮起来。', '> 科学是每个愿意提问的人的冒险 —— 王老师', '## 创客市集', '四十二个摊位上摆满了作品。', '文字：学生科协宣传部'].join('\n\n')

async function openWizard(page: Page) {
  await page.getByTestId('open-import').click()
  await page.getByTestId('load-sample').click()
  // 第二次载入样例时服务端可能还在为上一次的结果生成缩略图，处理照片要排队
  await expect(page.locator('.import-step .hint').first()).toContainText('图片 10 张', { timeout: 20000 })
  await page.getByTestId('import-text').fill(MD)
}

test('模板体检列出缺的模块和示例文字；清掉、保留的选择和补模块的方式记在模板上，下次沿用', async ({ page }) => {
  await page.route('**/api/ai/status', (r) => r.fulfill({ json: { enabled: false } }))
  await page.goto('/')
  const name = `体检测试-${Date.now()}`
  const id = await makeTemplate(page, name, [
    html('顶部装饰', '<section style="background-color: #123456; padding: 12px"><p style="font-size: 20px; color: #ffffff">2025 迎新晚会特别报道</p></section>'),
    html('封面标题', '<section style="background-color: #fdf3e7; padding: 20px"><p style="font-size: 24px"><strong>旧封面标题文字</strong></p></section>'),
    html('一级标题', '<section style="text-align: center"><span style="font-size: 26px">01</span><p style="font-size: 18px"><strong>旧章节</strong></p></section>'),
    html('正文段落', '<p style="font-size: 15px; text-indent: 2em">旧正文第一段，去年的开幕式在体育场举行，三千名同学参加了入场式，场面热烈。</p>'),
    html('结尾署名', '<section style="border-top: 1px solid #cccccc"><p>文字｜张三</p><p>电机系学生会</p><p>慕尼黑</p></section>'),
  ])
  await openWizard(page)

  // 选模板前：模板旁边显示适合度
  const chip = page.getByTestId('template-chip').filter({ hasText: name })
  await expect(chip.getByTestId('fit-badge')).toHaveText('满足 4/6')

  // 体检：缺引言、单图；套用后会留下的示例文字，默认清掉原推文的内容、保留机构名
  await chip.getByTestId('check-template').click()
  const check = page.getByTestId('template-check')
  await expect(page.getByTestId('fit-verdict')).toContainText('基本适合')
  await expect(page.getByTestId('check-need-quote')).toContainText('缺少')
  await expect(page.getByTestId('check-need-img1')).toContainText('缺少')
  await expect(page.getByTestId('check-need-cover')).toContainText('✓')
  const sample = (text: string) => check.getByTestId('sample').filter({ hasText: text }).getByTestId('sample-clear')
  await expect(sample('2025 迎新晚会特别报道')).toBeChecked()
  await expect(sample('电机系学生会')).not.toBeChecked()
  await expect(sample('慕尼黑')).toBeChecked()
  // 旧地名这次要保留
  await sample('慕尼黑').uncheck()
  await page.getByTestId('check-pick').click()
  await expect(check).toHaveCount(0)
  await expect(chip).toHaveClass(/on/)

  // 补上缺的模块后生成：示例文字按选择清掉
  await page.getByTestId('need-builtin-quote').click()
  await page.getByTestId('need-builtin-img1').click()
  await page.getByTestId('generate').click()
  const card = page.locator('[data-testid^="variant-kit-"]')
  await expect(card).toHaveCount(1)
  const preview = card.locator('.mini-inner')
  await expect(preview).toContainText('学生科协宣传部')
  await expect(preview).not.toContainText('迎新晚会')
  await expect(preview).toContainText('慕尼黑')
  await expect(preview).toContainText('电机系学生会')
  await expect(card.getByTestId('samples-note')).toContainText('已清掉模板原有的示例文字 1 处')
  // 结果页也能改：这句也保留
  await card.getByTestId('samples-open').click()
  await card.getByTestId('sample').filter({ hasText: '迎新晚会' }).getByTestId('sample-clear').uncheck()
  await expect(preview).toContainText('2025 迎新晚会特别报道')
  await expect(card.getByTestId('samples-note')).toContainText('模板原有的示例文字都保留了')

  // 选择记在模板上
  await expect.poll(async () => ((await (await page.request.get('/api/templates')).json()) as any[]).find((t) => t.id === id)?.memory).toEqual({
    kit: { quote: 'builtin', img1: 'builtin' },
    samples: { 慕尼黑: 'keep', '2025 迎新晚会特别报道': 'keep' },
  })

  // 下次选这个模板：沿用上次补模块的方式和示例文字的选择
  await page.getByRole('dialog').getByRole('button', { name: '关闭' }).click()
  await openWizard(page)
  await page.getByTestId('template-chip').filter({ hasText: name }).getByTestId('pick-template').click()
  await expect(page.getByTestId('recall-note')).toContainText(`「${name}」的引言、单图`)
  await expect(page.getByTestId('need-quote')).toContainText('✓ 内置样式')
  await expect(page.getByTestId('kit-match')).toContainText('文案要用的模块都有了')
  await page.getByTestId('generate').click()
  await expect(page.locator('[data-testid^="variant-kit-"] .mini-inner')).toContainText('2025 迎新晚会特别报道')

  // 这次不沿用：回到缺模块的状态
  await page.getByText('← 返回修改').click()
  await page.getByTestId('recall-forget').click()
  await expect(page.getByTestId('recall-note')).toHaveCount(0)
  await expect(page.getByTestId('need-quote')).toContainText('缺少')
})

test('改过的标准名称按模块结构记住：其他模板里同样的模块直接沿用', async ({ page }) => {
  await page.route('**/api/ai/status', (r) => r.fulfill({ json: { enabled: false } }))
  await page.goto('/')
  // 名称记忆是全局的：每次用不同的圆角，结构指纹不会和上一次运行的重复
  const stamp = Date.now()
  const box = `<section style="border: 1px solid #a0522d; border-radius: ${stamp % 997}px; padding: 10px 14px"><p style="font-size: 15px; color: #a0522d">旧金句：每个愿意提问的人都值得被认真对待，这是去年的话。</p></section>`
  const body = '<p style="font-size: 15px; text-indent: 2em; color: #333333">旧正文第一段，去年的开幕式在体育场举行，三千名同学参加了入场式，场面热烈。</p>'
  await makeTemplate(page, `名称甲-${stamp}`, [html('正文段落', body), html('片段', box)])
  await makeTemplate(page, `名称乙-${stamp}`, [html('正文段落', body), html('另一篇的片段', box.replace('旧金句：', '另一句：'))])
  await page.getByTestId('open-import').click()

  const modules = async (name: string) => {
    await page.getByTestId('template-chip').filter({ hasText: name }).getByTestId('view-modules').click()
    return page.getByTestId('template-modules')
  }
  // 甲：自动识别成大型容器，改成引言并保存
  let grid = await modules(`名称甲-${stamp}`)
  await expect(page.getByTestId('module-role-1')).toHaveValue('container')
  await page.getByTestId('module-role-1').selectOption('quote')
  await page.getByTestId('save-module-roles').click()
  await expect(page.locator('.toast')).toContainText('已记住')
  await expect(grid).toHaveCount(0)

  // 乙：同样结构的模块（文字不同）直接是引言，并说明来自以前的修改
  grid = await modules(`名称乙-${stamp}`)
  await expect(page.getByTestId('module-role-1')).toHaveValue('quote')
  await expect(grid.getByTestId('template-module').nth(1).getByTestId('role-recalled')).toBeVisible()
  // 只有结构相同才沿用：正文段落还是自动识别的
  await expect(page.getByTestId('module-role-0')).toHaveValue('body')
  expect(Object.values(await (await page.request.get('/api/role-memory')).json())).toContain('quote')
})
