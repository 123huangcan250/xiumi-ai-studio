import { loadIfUnchanged } from './documentNavigation'
// 导入公众号推文：链接抓取或粘贴富文本 → 保留原样式（原文片段）或重新排版 → 可保存为模板/主题
import { useEffect, useMemo, useRef, useState } from 'react'
import { createBlock, newId } from '../core/blocks'
import { compileDoc } from '../core/compiler'
import { makeDraft, SOURCE_LABEL } from '../core/components'
import { componentPieces } from '../core/fragments'
import { displayHtml, rehostUrls, rewriteImages } from '../core/images'
import { analyzeStyle, themeFromReport } from '../core/styleExtract'
import { registerTheme } from '../core/themes'
import type { Block, Doc, SourceKind } from '../core/types'
import { classifyPaste } from '../core/intake'
import { articleToHtmlBlocks, articleToMarkdown, cardContent, extractArticle, type ImportedArticle } from '../core/wxImport'
import { api, assetRef, type Asset } from './api'
import { fluidizeArticle } from './fluidize'
import { ImportWizard } from './ImportWizard'
import { Modal } from './Modal'
import { saveBeforeLeave, saveNow, useStore } from './store'

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')

export function ArticleImportModal({ onClose, initialUrl, initialHtml, initialMode, onRelayout, onImported }: {
  onClose: () => void
  /** 从「AI 一键排版」粘贴进来的链接或富文本：打开时直接抓取 / 识别 */
  initialUrl?: string
  initialHtml?: string
  initialMode?: 'keep' | 'relayout'
  /** 重新排版时把提取的内容交回调用方（已在 AI 一键排版里），不再另开一个 */
  onRelayout?: (r: { text: string; images: Asset[] }) => void
  /** 保留原样式导入完成后（新项目已打开） */
  onImported?: () => void
}) {
  const active = useRef(true)
  const importing = useRef(false)
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const { notify, refreshThemes } = useStore.getState()
  const [tab, setTab] = useState<'url' | 'paste'>(initialHtml ? 'paste' : 'url')
  const [url, setUrl] = useState(initialUrl ?? '')
  const [article, setArticle] = useState<ImportedArticle | null>(null)
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<'keep' | 'relayout'>(initialMode ?? 'keep')
  /** 粘贴的是纯文字：建议改用 AI 一键排版 */
  const [plain, setPlain] = useState('')
  const [authorized, setAuthorized] = useState(false)
  const [asTemplate, setAsTemplate] = useState(true)
  const [templateName, setTemplateName] = useState('')
  const [asTheme, setAsTheme] = useState(false)
  const [asComponents, setAsComponents] = useState(false)
  const [sourceKind, setSourceKind] = useState<SourceKind>('other')
  const [busy, setBusy] = useState('')
  const [wizard, setWizard] = useState<{ text: string; images: Asset[] } | null>(null)
  const pasteRef = useRef<HTMLDivElement>(null)

  const blocks = useMemo(() => (article ? articleToHtmlBlocks(article.root) : []), [article])
  const imageCount = article ? article.root.querySelectorAll('img').length : 0
  const previewHtml = useMemo(
    () => (article ? compileDoc({ id: 'p', title, author: '', digest: '', themeId: 'minimal-magazine', blocks, createdAt: 0, updatedAt: 0 }).html : ''),
    [article, blocks, title],
  )

  const accept = (a: ImportedArticle) => {
    if (!a.root.textContent?.trim() && !a.root.querySelector('img')) throw new Error('没有识别到正文内容')
    setArticle(a)
    setTitle(a.title)
    setSourceKind(a.source.kind)
    setTemplateName(a.title.slice(0, 20) || '导入的推文模板')
  }

  const run = async (fn: () => Promise<void>, msg: string) => {
    setBusy(msg)
    try {
      await fn()
    } catch (e: any) {
      notify(e.message, 'error')
    } finally {
      setBusy('')
    }
  }

  const fetchUrl = (target = url) =>
    run(async () => {
      const { html } = await api.fetchArticle(target.trim())
      const doc = parse(html)
      if (!doc.querySelector('#js_content') && /环境异常|请在微信客户端打开|verify/i.test(html)) {
        throw new Error('公众号返回了验证页面，无法直接抓取。请在浏览器打开文章，全选复制正文后用「粘贴富文本」导入。')
      }
      accept(extractArticle(doc, target.trim()))
    }, '抓取中…')

  const acceptHtml = (html: string) => {
    try {
      const a = extractArticle(parse(html))
      // 复制出来的尺寸是来源页面宽度下的像素值，换回百分比才能适应画布和手机
      fluidizeArticle(a.root)
      accept(a)
    } catch (err: any) {
      notify(err.message, 'error')
    }
  }

  const onPaste = (e: React.ClipboardEvent) => {
    const html = e.clipboardData.getData('text/html')
    const text = e.clipboardData.getData('text/plain')
    const kind = classifyPaste(text, html)
    e.preventDefault()
    if (kind.kind === 'url') {
      setTab('url')
      setUrl(kind.url)
      fetchUrl(kind.url)
    } else if (html) acceptHtml(html)
    else if (text.trim()) setPlain(text)
  }

  // 从「AI 一键排版」转过来：直接抓取或识别
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    if (initialUrl) fetchUrl(initialUrl)
    else if (initialHtml) acceptHtml(initialHtml)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在打开时执行一次
  }, [])

  const doImport = () => {
    if (importing.current) return
    importing.current = true
    const expected = useStore.getState().doc
    let staleReported = false
    const current = () => {
      if (active.current && useStore.getState().doc === expected) return true
      if (!staleReported) {
        staleReported = true
        notify('当前文稿未替换；已经完成的素材或模板保存仍保留。')
      }
      return false
    }
    return run(async () => {
      if (!article || !current()) return
      if (mode === 'relayout') {
        setBusy('下载图片到素材库…')
        const { markdown, images } = articleToMarkdown({ ...article, title })
        const map = images.length ? await api.fetchAssets(images) : {}
        // 图片地址替换为本地素材，便于排版引擎按章节分配与裁切
        const md = markdown.replace(/!\[\]\(([^)]+)\)/g, (m, u) => (map[u] ? `![](/media/${map[u].file})` : m))
        window.dispatchEvent(new Event('assets-changed'))
        if (!current()) return
        const got = { text: md, images: images.map((u) => map[u]).filter(Boolean) }
        if (onRelayout) onRelayout(got)
        else setWizard(got)
        return
      }
      // 记录来源；秀米图床的图片外站显示不出来，先转存到素材库
      const source = { ...article.source, kind: sourceKind, title: title || article.source.title }
      let kept: Block[] = blocks.map((b) => (b.type === 'html' ? { ...b, props: { ...b.props, source } } : b))
      const urls = [...new Set(kept.flatMap((b) => (b.type === 'html' ? rehostUrls(b.props.html, parse) : [])))]
      let rehostFailed = 0
      const map: Record<string, string> = {}
      if (urls.length) {
        setBusy(`转存 ${urls.length} 张图片…`)
        for (let i = 0; i < urls.length; i += 60) {
          const got = await api.fetchAssets(urls.slice(i, i + 60)).catch(() => ({}) as Record<string, Asset>)
          for (const [u, a] of Object.entries(got)) map[u] = `/media/${a.file}`
        }
        rehostFailed = urls.length - Object.keys(map).length
        kept = kept.map((b) => (b.type === 'html' ? { ...b, props: { ...b.props, html: rewriteImages(b.props.html, map, parse) } } : b))
        window.dispatchEvent(new Event('assets-changed'))
        if (!current()) return
      }
      // 保留原样式：封面下载到素材库（草稿箱需要本地封面）
      let cover: Doc['cover']
      if (article.cover) {
        setBusy('保存封面…')
        const r = await api.fetchAssets([article.cover]).catch(() => ({}) as Record<string, Asset>)
        if (r[article.cover]) { cover = assetRef(r[article.cover]); window.dispatchEvent(new Event('assets-changed')) }
        if (!current()) return
      }
      if (!current()) return
      const now = Date.now()
      const doc: Doc = { id: newId(), title, author: '', digest: article.digest.slice(0, 120), themeId: 'minimal-magazine', cover, blocks: kept, createdAt: now, updatedAt: now }
      if (asTheme) {
        const t = themeFromReport(analyzeStyle(article.root), `${(title || '导入').slice(0, 10)} · 风格`)
        await api.saveTheme(t)
        registerTheme(t)
        refreshThemes()
        if (!current()) return
        doc.themeId = t.id
      }
      if (asTemplate) {
        await api.saveTemplate(templateName || title || '导入的推文模板', kept, doc)
        window.dispatchEvent(new Event('templates-changed'))
        if (!current()) return
      }
      let added = 0
      let repeated = 0
      if (asComponents) {
        setBusy('加入组件库…')
        for (const [i, b] of kept.entries()) {
          if (b.type !== 'html') continue
          // 从卡片里拆出来的模块按卡片里的原始内容收藏：外壳按位置调整过边距，会让同样的结构指纹不同
          const content = cardContent.get(blocks[i])
          const html = content ? (urls.length ? rewriteImages(content, map, parse) : content) : b.props.html
          for (const piece of componentPieces(html, b.props.label, parse)) {
            const block = createBlock('html', { html: piece.html, label: piece.label, source })
            const r = await api.saveComponent(makeDraft({ name: piece.label, block, source, via: 'import', attested: authorized }, parse))
            if (!current()) { window.dispatchEvent(new Event('components-changed')); return }
            if (r.duplicate) repeated++
            else added++
          }
        }
        window.dispatchEvent(new Event('components-changed'))
      }
      if (!current() || !await saveBeforeLeave() || !current()) return
      if (!loadIfUnchanged(doc, expected)) return
      if (!await saveNow()) return
      const parts = [`已导入 ${kept.length} 个原文片段`, asTemplate && '并保存为模板', asComponents && `新增 ${added} 个组件${repeated ? `（${repeated} 个结构重复未收录）` : ''}`, rehostFailed && `${rehostFailed} 张图片转存失败，请在右侧替换`]
      notify(parts.filter(Boolean).join('，'), rehostFailed ? 'error' : 'ok')
      ;(onImported ?? onClose)()
    }, '导入中…').finally(() => { importing.current = false })
  }

  if (wizard) return <ImportWizard onClose={onClose} initialText={wizard.text} initialImages={wizard.images} />
  const hasStart = !!(initialUrl || initialHtml)

  return (
    <Modal title="导入公众号推文" onClose={onClose} width={article ? 980 : 640}>
      {!article ? (
        <>
          <nav className="seg" style={{ marginBottom: 12 }}>
            <button className={tab === 'url' ? 'on' : ''} onClick={() => setTab('url')}>文章链接</button>
            <button className={tab === 'paste' ? 'on' : ''} onClick={() => setTab('paste')}>粘贴富文本（公众号 / 秀米）</button>
          </nav>
          {tab === 'url' ? (
            <div className="row gap">
              <input className="grow" value={url} placeholder="https://mp.weixin.qq.com/s/……" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && url && fetchUrl()} aria-label="文章链接" data-testid="article-url" />
              <button className="primary" disabled={!url.trim() || !!busy} onClick={() => fetchUrl()}>{busy || '抓取'}</button>
            </div>
          ) : (
            <div
              ref={pasteRef}
              className="paste-box"
              contentEditable
              suppressContentEditableWarning
              onPaste={onPaste}
              tabIndex={0} role="textbox" aria-multiline="true" aria-label="粘贴文章富文本"
              data-testid="article-paste"
            >
              在浏览器中打开文章，全选正文（Ctrl+A）并复制；或在秀米里点对勾后复制。然后点击这里按 Ctrl+V 粘贴。
            </div>
          )}
          {hasStart && busy && <p className="hint">{busy}</p>}
          {plain && (
            <div className="intake-box" data-testid="article-plain">
              <h5>粘贴的是纯文字</h5>
              <p className="hint">这里导入的是排好版的推文。纯文字（文案、Word 里的文字）请用「AI 一键排版」：按标题和段落自动套用模板。</p>
              <div className="row gap">
                <button className="primary" onClick={() => setWizard({ text: plain, images: [] })} data-testid="article-plain-wizard">用这段文字 AI 一键排版</button>
                <button onClick={() => setPlain('')}>取消</button>
              </div>
            </div>
          )}
          <p className="hint">导入的内容仅供你本人编辑使用。请确保你对文章拥有使用权或已获授权；原文中的视频、音频、小程序卡片等组件无法导入，会以提示文字代替。</p>
        </>
      ) : (
        <div className="article-import">
          <div className="article-preview">
            <div className="mini-preview tall">
              <div className="mini-inner" dangerouslySetInnerHTML={{ __html: displayHtml(previewHtml) }} />
            </div>
          </div>
          <div className="article-options">
            <label className="field"><span>标题</span><input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
            <p className="hint">
              {article.account && <>来源公众号：{article.account} · </>}识别到 {blocks.length} 个版块、{imageCount} 张图片
              <button className="link" onClick={() => setArticle(null)}>重新选择</button>
            </p>
            <div className="field" role="group" aria-label="导入方式">
              <span>导入方式</span>
              <div className="seg">
                <button className={mode === 'keep' ? 'on' : ''} onClick={() => setMode('keep')} aria-pressed={mode === 'keep'} data-testid="mode-keep">保留原样式</button>
                <button className={mode === 'relayout' ? 'on' : ''} onClick={() => setMode('relayout')} aria-pressed={mode === 'relayout'} data-testid="mode-relayout">提取内容重新排版</button>
              </div>
            </div>
            {mode === 'keep' ? (
              <>
                <p className="hint">每个版块成为一个「原文片段」模块：可拖动排序、双击改字、在右侧替换图片，也可单独收藏为模板。原文片段不受主题切换影响。</p>
                <label className="check"><input type="checkbox" checked={asTemplate} onChange={(e) => setAsTemplate(e.target.checked)} />同时保存为模板</label>
                {asTemplate && <input value={templateName} onChange={(e) => setTemplateName(e.target.value)} placeholder="模板名称" />}
                <label className="check"><input type="checkbox" checked={asTheme} onChange={(e) => setAsTheme(e.target.checked)} />提取配色与字号，另存为主题（之后可用于 AI 排版）</label>
                <label className="check"><input type="checkbox" checked={asComponents} onChange={(e) => setAsComponents(e.target.checked)} data-testid="article-components" />同时拆分加入组件库（只存本机，不会分享给他人）</label>
                <label className="field">
                  <span>内容来源</span>
                  <div className="seg">
                    {(['wechat', 'xiumi', 'original', 'other'] as SourceKind[]).map((k) => (
                      <button key={k} className={sourceKind === k ? 'on' : ''} onClick={() => setSourceKind(k)} data-testid={`source-${k}`}>{SOURCE_LABEL[k]}</button>
                    ))}
                  </div>
                </label>
              </>
            ) : (
              <p className="hint">提取标题、段落、图片、引语与表格，图片下载到素材库，然后进入「AI 一键排版」生成新的设计方案。</p>
            )}
            <label className="check">
              <input type="checkbox" checked={authorized} onChange={(e) => setAuthorized(e.target.checked)} data-testid="article-authorized" />
              我确认对该文章拥有使用权或已获授权，并自行承担版权责任
            </label>
            <div className="modal-actions">
              <button onClick={onClose}>取消</button>
              <button className="primary" disabled={!authorized || !!busy} onClick={doImport} data-testid="article-import">{busy || (mode === 'keep' ? '导入为新项目' : '下一步：重新排版')}</button>
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}
