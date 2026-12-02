// 匹配预览：生成前列出文案要用的每个标准名称用了哪个模块；缺的直接标出来，由用户决定怎么补。
import { useMemo, useState } from 'react'
import { createBlock, normalizeBlocks } from '../core/blocks'
import type { LibraryComponent } from '../core/components'
import type { Kit } from '../core/assemble'
import { LEVEL_NAMES, type Copy } from '../core/copy'
import { outlineRows } from '../core/headingPlan'
import { builtinBlock, needMet, type KitNeed } from '../core/kitMatch'
import { roleDef, type RoleId } from '../core/roles'
import { extractSingleFrames } from '../core/slots'
import type { Template } from './api'
import { LazyPreview } from './ComponentLibrary'
import { componentRole } from './componentActions'
import { chosenOf, PLAIN_THEME, type Candidate, type KitChoice } from './KitPicker'
import { Modal } from './Modal'
import { templateRoles, themeOf } from './TemplateModules'

/** 内置样式的候选 */
export function builtinCandidate(role: RoleId): Candidate | null {
  const block = builtinBlock(role)
  return block ? { key: `b:${role}`, role, block, from: '内置样式', label: roleDef(role).name, theme: PLAIN_THEME } : null
}

type Pickable = Candidate & { now: string }

/** 把模板里的任意模块当作某个名称使用的候选；单图还包括模块里藏着的相框 */
export function templateModuleCandidates(t: Template, role: RoleId): Pickable[] {
  const out: Pickable[] = []
  const blocks = normalizeBlocks(t.blocks)
  const { roles } = templateRoles(t, blocks)
  // 单图：模板里藏在轮播、文本框里面的相框也能提出来
  if (role === 'img1') {
    const seen = new Set<string>()
    for (const b of blocks) {
      if (b.type !== 'html') continue
      for (const html of extractSingleFrames(b.props.html)) {
        if (seen.has(html)) continue
        seen.add(html)
        out.push({ key: `x:${role}:t:${t.id}:frame${seen.size}`, role, block: createBlock('html', { html, label: '单图' }), from: t.name, label: `图片框 ${seen.size}（从模块里提取）`, theme: themeOf(t), now: '模块里的图片框' })
      }
    }
  }
  blocks.forEach((b, i) => out.push({ key: `x:${role}:t:${t.id}:${b.id}`, role, block: b, from: t.name, label: `#${i + 1} ${b.type === 'html' ? b.props.label : roleDef(roles[i]).name}`, theme: themeOf(t), now: roleDef(roles[i]).name }))
  return out
}

/** 把收藏组件当作某个名称使用的候选 */
export const componentCandidate = (c: LibraryComponent, role: RoleId): Pickable => ({ key: `x:${role}:c:${c.id}`, role, block: c.block, from: '组件库', label: c.name, theme: PLAIN_THEME, now: roleDef(componentRole(c)).name })

/** 从模板或收藏组件里挑一个模块，当作某个标准名称使用 */
function ModulePicker({ role, source, templates, comps, onClose, onPick }: {
  role: RoleId
  source: 'template' | 'component'
  templates: Template[]
  comps: LibraryComponent[]
  onClose: () => void
  onPick: (c: Candidate) => void
}) {
  const list = useMemo<Pickable[]>(() => {
    if (source === 'template') return templates.flatMap((t) => templateModuleCandidates(t, role))
    // 同名的组件排在前面
    return [...comps].sort((a, b) => Number(componentRole(b) === role) - Number(componentRole(a) === role)).map((c) => componentCandidate(c, role))
  }, [role, source, templates, comps])
  const name = roleDef(role).name
  return (
    <Modal title={`选一个模块当作「${name}」`} onClose={onClose} width={1000}>
      <p className="hint">{source === 'template' ? `下面是所选模板里的全部模块，点一个就当作「${name}」使用（不改模板本身；生成后这个选择会记在模板上，下次选这个模板时沿用）。` : `点一个收藏组件当作「${name}」使用；同名的组件排在前面。`}</p>
      <div className="tm-grid">
        {list.map((c) => (
          <button key={c.key} className="tm-card pick" onClick={() => onPick(c)} data-testid="match-pick">
            <LazyPreview block={c.block} doc={c.theme} tall />
            <div className="tm-info">
              <b>{c.label}</b>
              <small>{c.from} · 现在是：{c.now}</small>
            </div>
          </button>
        ))}
        {!list.length && <p className="empty">{source === 'template' ? '所选模板里没有模块' : '还没有收藏组件'}</p>}
      </div>
      <div className="modal-actions">
        <button onClick={onClose}>取消</button>
      </div>
    </Modal>
  )
}

export function KitMatch(props: {
  /** 按目前的安排生成时，各级标题分别是什么 */
  copy: Copy
  onArrange: () => void
  needs: KitNeed[]
  kit: Kit
  cands: Candidate[]
  choice: KitChoice
  templates: Template[]
  comps: LibraryComponent[]
  /** 排版前检查发现缺口时高亮 */
  alert: boolean
  onUse: (c: Candidate) => void
  onFlatten: () => void
}) {
  const { needs, kit, cands, choice, templates, comps } = props
  const [picking, setPicking] = useState<{ role: RoleId; source: 'template' | 'component' } | null>(null)
  const rows = useMemo(() => outlineRows(props.copy), [props.copy])
  const missing = needs.filter((n) => !needMet(n, kit) && choice[n.role] !== 'none').length
  return (
    <div className={`kit-match${props.alert && missing ? ' alert' : ''}`} data-testid="kit-match">
      <h5>
        匹配预览
        <small>{missing ? `缺 ${missing} 个模块，生成前请决定怎么补` : '文案要用的模块都有了'}</small>
      </h5>
      <div className="kit-outline" data-testid="kit-outline">
        <div className="ko-head">
          <b>按目前的安排生成，标题是这样的：</b>
          <button className="link" onClick={props.onArrange} data-testid="arrange-open">标题级别不对？自己安排标题</button>
        </div>
        <ul>
          <li className="ko-title"><span className="ko-lv">推文标题</span>{props.copy.title}</li>
          {rows.map((r, i) => (
            <li key={i} className={`ko-lv${r.level}`} style={{ paddingLeft: r.level * 16 }} data-testid="kit-outline-row">
              <span className="ko-lv">{LEVEL_NAMES[r.level - 1]}</span>
              {r.text}
              <small>{r.paras ? `（下面 ${r.paras} 段正文）` : '（下面没有正文）'}</small>
            </li>
          ))}
          {!rows.length && <li className="ko-none">没有识别到标题，整篇都当作正文。</li>}
        </ul>
      </div>
      <table className="kit-table">
        <tbody>
          {needs.map((n) => {
            const met = needMet(n, kit)
            const off = !met && choice[n.role] === 'none'
            const role = n.role === 'body' && !kit.body ? 'container' : n.role
            const c = met ? chosenOf(cands, choice, role) : undefined
            const heading = ['h1', 'h2', 'h3'].includes(n.role)
            return (
              <tr key={n.role} className={met ? '' : off ? 'off' : 'missing'} data-testid={`need-${n.role}`}>
                <th>{roleDef(n.role).name}<small> · {n.reason}</small></th>
                <td>
                  {met && c && <span className="ok">✓ {c.from} · {c.label}{role !== n.role && '（整段装进大型容器）'}</span>}
                  {off && <span className="hint">不使用，{n.fallback}</span>}
                  {!met && !off && (
                    <span className="need-fix">
                      <b>缺少</b>，不处理会{n.fallback}。
                      {templates.length > 0 && <button className="link" onClick={() => setPicking({ role: n.role, source: 'template' })} data-testid={`need-extract-${n.role}`}>从模板里提取</button>}
                      {comps.length > 0 && <button className="link" onClick={() => setPicking({ role: n.role, source: 'component' })} data-testid={`need-comp-${n.role}`}>选收藏组件</button>}
                      {builtinBlock(n.role) && <button className="link" onClick={() => props.onUse(builtinCandidate(n.role)!)} data-testid={`need-builtin-${n.role}`}>用内置样式</button>}
                      {heading && <button className="link" onClick={props.onFlatten} data-testid={`need-flatten-${n.role}`}>改为加粗正文</button>}
                    </span>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {picking && (
        <ModulePicker
          role={picking.role}
          source={picking.source}
          templates={templates}
          comps={comps}
          onClose={() => setPicking(null)}
          onPick={(c) => {
            props.onUse(c)
            setPicking(null)
          }}
        />
      )}
    </div>
  )
}
