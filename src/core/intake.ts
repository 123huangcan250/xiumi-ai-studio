// 把文章交给我：粘贴进来的是文章链接、排好版的推文（公众号 / 秀米复制的富文本）还是文字，由这里判断。
export type Intake = { kind: 'url'; url: string } | { kind: 'rich'; html: string; images: number } | { kind: 'text' }

const URL_RE = /^https?:\/\/[^\s<>"]+$/i
/** 公众号、秀米、135 等编辑器复制出来的推文 */
const EDITOR_MARK = /mp\.weixin\.qq\.com|js_content|rich_media|data-tools=|data-role=|xiumi|135editor|data-brushtype/i
/** Word、WPS 复制出来的文字：按文字处理，交给排版 */
const OFFICE_MARK = /urn:schemas-microsoft-com:office|mso-|<o:p>|ProgId|wps/i

export function classifyPaste(text: string, html: string): Intake {
  const t = text.trim()
  if (URL_RE.test(t)) return { kind: 'url', url: t }
  if (!html || OFFICE_MARK.test(html)) return { kind: 'text' }
  const images = (html.match(/<img\b/gi) ?? []).length
  const styled = (html.match(/\sstyle="[^"]*(background|border|box-shadow|display:\s*(flex|inline-block))/gi) ?? []).length
  if (EDITOR_MARK.test(html) || /<svg\b/i.test(html) || images > 0 || styled >= 3) return { kind: 'rich', html, images }
  return { kind: 'text' }
}

/** 文稿文件：按扩展名分成文稿和照片，其余不接收 */
export function sortFiles(files: File[]): { docs: File[]; images: File[]; other: File[] } {
  const docs = files.filter((f) => /\.(docx|md|markdown|txt)$/i.test(f.name))
  const images = files.filter((f) => !docs.includes(f) && (f.type.startsWith('image/') || /\.(jpe?g|png|gif|webp)$/i.test(f.name)))
  return { docs, images, other: files.filter((f) => !docs.includes(f) && !images.includes(f)) }
}
