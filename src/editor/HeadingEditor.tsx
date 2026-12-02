// 自己安排标题：左边是全部文案，选中文字（或直接点一行）后在旁边的小窗里定为几级标题；
// 右边是目前的标题级别安排，可以升级、降级、删除（改回正文）。所有标题按原文顺序排列。
import { useEffect, useMemo, useRef, useState } from 'react'
import { clearHeading, effectiveLevels, isHeading, LEVEL_KINDS, planLines, planToText, setSelection, shiftKind, type LineKind, type PlanLine } from '../core/headingPlan'
import { LEVEL_NAMES } from '../core/copy'
import { Modal } from './Modal'

/** 级别压缩成实际生效的样子：没有一级标题时，二级自动当作一级 */
const compact = (lines: PlanLine[]): PlanLine[] => {
  const lv = effectiveLevels(lines)
  return lines.map((l, i) => (lv[i] ? { ...l, kind: LEVEL_KINDS[lv[i] - 1] } : l))
}

interface Pick {
  line: number
  start: number
  end: number
  /** 选中的文字（用于弹窗提示） */
  label: string
  left: number
  top: number
  /** 下面放不下时改为向上弹出 */
  above: boolean
}

/** 节点里的字符位置（选区的起止点可能落在元素上而不是文字节点上） */
function offsetIn(el: Element, node: Node, offset: number): number {
  const r = document.createRange()
  r.selectNodeContents(el)
  r.setEnd(node, offset)
  return r.toString().length
}

export function HeadingEditor({ text, onApply, onClose }: { text: string; onApply: (text: string) => void; onClose: () => void }) {
  const original = useMemo(() => compact(planLines(text)), [text])
  const [lines, setLines] = useState<PlanLine[]>(original)
  const [pick, setPick] = useState<Pick | null>(null)
  const [flash, setFlash] = useState<number | null>(null)
  const [hint, setHint] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const update = (next: PlanLine[]) => setLines(compact(next))

  const levels = effectiveLevels(lines)
  const rows = lines.flatMap((l, i) => (isHeading(l.kind) ? [{ i, level: levels[i], text: l.text, kind: l.kind }] : []))
  const counts = [1, 2, 3].map((n) => rows.filter((r) => r.level === n).length)
  const changed = planToText(lines) !== planToText(original)

  // 弹窗打开时 Esc 先关弹窗，不关整个窗口
  useEffect(() => {
    if (!pick) return
    const k = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setPick(null)
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [pick])

  /** 鼠标在左侧松开：选中了文字就用选中的部分，只是点了一下就用这一整行 */
  const onUp = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement
    if (target.closest('.he-pop')) return
    const lineEl = target.closest<HTMLElement>('[data-line]')
    const holder = box.current
    if (!lineEl || !holder) return setPick(null)
    const i = Number(lineEl.dataset.line)
    const textEl = lineEl.querySelector('[data-text]')!
    if (lines[i].kind === 'title') {
      setHint('第一行是推文标题，不用在这里安排。')
      return setPick(null)
    }
    const sel = window.getSelection()
    let start = 0
    let end = lines[i].text.length
    let rect = lineEl.getBoundingClientRect()
    if (sel && !sel.isCollapsed && sel.rangeCount) {
      const r = sel.getRangeAt(0)
      if (!textEl.contains(r.startContainer) || !textEl.contains(r.endContainer)) {
        setHint('一次只能在一行里选文字；要安排好几行，请一行一行来。')
        return setPick(null)
      }
      start = offsetIn(textEl, r.startContainer, r.startOffset)
      end = offsetIn(textEl, r.endContainer, r.endOffset)
      rect = r.getBoundingClientRect()
      if (start === end) return setPick(null)
    }
    const area = holder.getBoundingClientRect()
    // 小窗约 170 像素高：下面放不下就向上弹
    const above = rect.bottom + 170 > area.bottom && rect.top - area.top > 170
    setHint('')
    setPick({
      line: i,
      start,
      end,
      label: lines[i].text.slice(start, end),
      left: Math.max(4, Math.min(rect.left - area.left + holder.scrollLeft, holder.clientWidth - 236)),
      top: (above ? rect.top : rect.bottom) - area.top + holder.scrollTop + (above ? -6 : 6),
      above,
    })
  }

  const choose = (kind: LineKind) => {
    if (!pick) return
    update(setSelection(lines, pick.line, pick.start, pick.end, kind))
    window.getSelection()?.removeAllRanges()
    setPick(null)
  }

  const jump = (i: number) => {
    box.current?.querySelector(`[data-line="${i}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setFlash(i)
    window.setTimeout(() => setFlash((f) => (f === i ? null : f)), 1200)
  }

  return (
    <Modal title="自己安排标题" onClose={onClose} width={1120}>
      <p className="hint" data-testid="he-help">
        左边是全部文案：<b>用鼠标选中一段文字</b>（标题一般是整行，直接点一下这一行也行），旁边会弹出小窗，选择把它定为一级、二级还是三级标题；只选了一行里的一部分时，选中的文字会单独成行，其余仍是正文。
        右边是目前的标题安排，可以升级、降级，或删除（不再当标题，改回正文）。标题的顺序永远和原文一致。
      </p>
      {hint && <p className="warn" role="status">{hint}</p>}
      <div className="he-layout">
        <div className="he-left" ref={box} onMouseUp={onUp} data-testid="he-text">
          {lines.map((l, i) => (
            <p key={i} data-line={i} className={`he-line k-${l.kind}${flash === i ? ' flash' : ''}${pick?.line === i ? ' picking' : ''}`}>
              {l.kind !== 'body' && <span className="he-tag" aria-hidden="true">{l.kind === 'title' ? '推文标题' : LEVEL_NAMES[levels[i] - 1]}</span>}
              <span data-text>{l.text}</span>
            </p>
          ))}
          {pick && (
            <div className="he-pop" style={{ left: pick.left, top: pick.top, ...(pick.above && { transform: 'translateY(-100%)' }) }} role="dialog" aria-label="设为几级标题" data-esc-first data-testid="he-pop">
              <small>将「{pick.label.length > 14 ? pick.label.slice(0, 14) + '…' : pick.label}」定为</small>
              <div className="he-pop-btns">
                {LEVEL_KINDS.map((k, n) => (
                  <button key={k} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(k)} data-testid={`he-set-${k}`}>{LEVEL_NAMES[n]}</button>
                ))}
                {isHeading(lines[pick.line].kind) && (
                  <button onMouseDown={(e) => e.preventDefault()} onClick={() => choose('body')} data-testid="he-set-body">改回正文</button>
                )}
              </div>
            </div>
          )}
        </div>
        <div className="he-right" data-testid="he-outline">
          <h5>
            目前的标题安排
            <small>{rows.length ? `一级 ${counts[0]} · 二级 ${counts[1]} · 三级 ${counts[2]}` : '没有标题'}</small>
          </h5>
          <ol>
            <li className="he-row title">
              <span><b>推文标题</b> {lines[0]?.text}</span>
            </li>
            {rows.map((r) => (
              <li key={r.i} className={`he-row lv${r.level}`} style={{ paddingLeft: (r.level - 1) * 18 }} data-testid="he-row">
                <button className="he-jump" onClick={() => jump(r.i)} title="在左边找到这一行">
                  <b>{LEVEL_NAMES[r.level - 1]}</b> {r.text}
                </button>
                <span className="he-ops">
                  <button disabled={r.kind === 'h1'} onClick={() => update(shiftKind(lines, r.i, -1))} aria-label={`升级：${r.text}`} data-testid="he-up">升级</button>
                  <button disabled={r.kind === 'h3'} onClick={() => update(shiftKind(lines, r.i, 1))} aria-label={`降级：${r.text}`} data-testid="he-down">降级</button>
                  <button className="danger" onClick={() => update(clearHeading(lines, r.i))} aria-label={`删除标题：${r.text}`} title="不再当标题，改回正文" data-testid="he-del">删除</button>
                </span>
              </li>
            ))}
            {!rows.length && <li className="empty">没有标题：整篇都是正文。在左边选中文字，把它定为标题。</li>}
          </ol>
          <small className="hint">没有一级标题时，二级标题会自动当作一级。</small>
        </div>
      </div>
      <div className="modal-actions">
        <button onClick={() => update(original)} disabled={!changed} data-testid="he-reset">恢复到打开时的安排</button>
        <button onClick={onClose}>取消</button>
        <button className="primary" onClick={() => onApply(planToText(lines))} data-testid="he-apply">应用到文案</button>
      </div>
    </Modal>
  )
}
