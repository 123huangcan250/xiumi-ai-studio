// 草稿箱长度（超出上限的提示、压缩、拆成几篇）与「把文章交给我」（粘贴链接、推文、文字，拖入文件）
import { expect, test, type Page } from '@playwright/test'

const paste = (page: Page, testId: string, text: string, html = '') =>
  page.getByTestId(testId).evaluate((el, [t, h]) => {
    const dt = new DataTransfer()
    dt.setData('text/plain', t)
    if (h) dt.setData('text/html', h)
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
  }, [text, html])

test('超出草稿箱上限：提示长度、可压缩，并能按章节拆成几篇另存为项目', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('canvas')).toBeVisible()
  const stamp = Date.now()
  const title = `长文测试-${stamp}`
  const para = (n: number) => `第${n}章的正文。` + '这一段很长的正文用来把文章撑到草稿箱接口的上限以上。'.repeat(400)
  const blocks = [1, 2, 3].flatMap((n) => [
    { id: `h${n}`, type: 'heading', props: { title: `第${n}章` } },
    { id: `p${n}`, type: 'paragraph', props: { content: para(n) } },
  ])
  const now = Date.now()
  const res = await page.request.put(`/api/projects/long${stamp}`, { data: { id: `long${stamp}`, title, author: '', digest: '', themeId: 'minimal-magazine', blocks, createdAt: now, updatedAt: now } })
  expect(res.ok()).toBe(true)
  await page.getByTestId('tab-projects').click()
  await page.locator('.list-row button.grow', { hasText: title }).click()
  await expect(page.getByLabel('文章标题', { exact: true })).toHaveValue(title)

  await page.getByTestId('open-export').click()
  const panel = page.getByTestId('draft-length')
  await expect(panel).toHaveClass(/over/)
  await expect(panel).toContainText('草稿箱长度约')
  await expect(panel).toContainText('复制到公众号后台粘贴不受这个限制')
  // 长度来自正文本身，压缩后仍超出：拆开
  page.once('dialog', (d) => d.accept())
  await page.getByTestId('split-doc').click()
  await expect(page.locator('.toast')).toContainText('已拆成')
  const projects = (await (await page.request.get('/api/projects')).json()) as { title: string; blockCount: number }[]
  const parts = projects.filter((p) => p.title.startsWith(`${title}（`)).sort((a, b) => a.title.localeCompare(b.title))
  expect(parts.length).toBeGreaterThanOrEqual(2)
  expect(parts.reduce((n, p) => n + p.blockCount, 0)).toBe(6)
  // 当前项目没有改动
  await expect(page.getByLabel('文章标题', { exact: true })).toHaveValue(title)
})

test('把文章交给我：粘贴链接、排好版的推文时问怎么用；文字照常粘贴；能拖入文稿', async ({ page }) => {
  await page.route('**/api/ai/status', (r) => r.fulfill({ json: { enabled: false } }))
  await page.goto('/')
  await page.getByTestId('open-import').click()

  // 链接：提示抓取（这里不真的去抓），也可以只当作文字
  await paste(page, 'import-text', 'https://mp.weixin.qq.com/s/example')
  await expect(page.getByTestId('intake')).toContainText('这是一个文章链接')
  await expect(page.getByTestId('intake-fetch')).toBeVisible()
  await page.getByTestId('intake-text').click()
  await expect(page.getByTestId('import-text')).toHaveValue('https://mp.weixin.qq.com/s/example')
  await page.getByTestId('import-text').fill('')

  // 公众号 / 秀米复制的推文：提取内容，在这里重新排版
  const rich = '<section style="background-color: #fdf3e7; padding: 12px"><p style="font-size: 20px"><strong>新学期开学典礼</strong></p></section><section style="border: 1px solid #cccccc"><p>九月一日上午，学校在体育馆举行开学典礼，全体新生参加。</p></section><section style="border-left: 3px solid #aa0000"><h2>校长致辞</h2><p>校长勉励同学们珍惜时光。</p></section>'
  await paste(page, 'import-text', '新学期开学典礼', rich)
  await expect(page.getByTestId('intake')).toContainText('粘贴的是排好版的推文')
  await page.getByTestId('intake-relayout').click()
  await expect(page.getByRole('dialog', { name: '导入公众号推文' })).toBeVisible()
  await expect(page.getByTestId('mode-relayout')).toHaveAttribute('aria-pressed', 'true')
  await page.getByTestId('article-authorized').check()
  await page.getByTestId('article-import').click()
  await expect(page.getByRole('dialog', { name: '导入公众号推文' })).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'AI 一键排版' })).toBeVisible()
  await expect(page.getByTestId('import-text')).toHaveValue(/## 校长致辞/)
  await expect(page.getByTestId('import-text')).toHaveValue(/九月一日上午/)

  // 普通文字不拦
  await paste(page, 'import-text', '一段文字', '<p>一段文字</p>')
  await expect(page.getByTestId('intake')).toHaveCount(0)

  // 拖入 Markdown 文稿
  await page.getByTestId('import-text').evaluate((el) => {
    const dt = new DataTransfer()
    dt.items.add(new File(['# 拖进来的稿子\n\n## 第一部分\n\n拖进来的正文。'], '稿子.md', { type: 'text/markdown' }))
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
  })
  await expect(page.getByTestId('import-text')).toHaveValue(/拖进来的稿子/)
})

test('导入推文里粘贴纯文字：改用 AI 一键排版', async ({ page }) => {
  await page.route('**/api/ai/status', (r) => r.fulfill({ json: { enabled: false } }))
  await page.goto('/')
  await page.getByTestId('open-article-import').click()
  await page.getByRole('button', { name: '粘贴富文本（公众号 / 秀米）' }).click()
  await paste(page, 'article-paste', '# 一篇文案\n\n## 开头\n\n正文。')
  await expect(page.getByTestId('article-plain')).toContainText('粘贴的是纯文字')
  await page.getByTestId('article-plain-wizard').click()
  await expect(page.getByRole('dialog', { name: 'AI 一键排版' })).toBeVisible()
  await expect(page.getByTestId('import-text')).toHaveValue(/## 开头/)
})
