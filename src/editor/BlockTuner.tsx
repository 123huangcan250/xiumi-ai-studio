// 生成后逐块调整：每个版块可以在同名的其他模块里「换一个」，照片组可以换版式；满意的版块可以锁定，
// 之后「换一套模块」「重新安排照片」都不会动它。只替换文字和照片的规则不变，同名模块全篇统一。
import type { Kit, Placement } from '../core/assemble'
import { layoutsFor } from '../core/assemble'
import { placementKey, traceLabel, type BlockTrace } from '../core/kitMatch'
import { roleDef, type RoleId } from '../core/roles'
import type { Doc } from '../core/types'
import { LazyPreview } from './ComponentLibrary'
import { chosenOf, type Candidate, type KitChoice } from './KitPicker'

/** 一个版块的锁定键：标准名称和照片组都要记 */
export function lockKeys(t: BlockTrace | undefined, placements: Placement[]): string[] {
  const keys: string[] = []
  if (t?.role) keys.push(`role:${t.role}`)
  if (t?.placement !== undefined && placements[t.placement]) keys.push(`place:${placementKey(placements[t.placement])}`)
  return keys
}

export function BlockTuner(props: {
  doc: Doc
  trace: BlockTrace[]
  placements: Placement[]
  cands: Candidate[]
  choice: KitChoice
  kit: Kit
  ratios: Record<string, number>
  locks: Set<string>
  busy: string
  /** key 为 'builtin' 时改用内置样式 */
  onRole: (role: RoleId, key: string) => void
  onLayout: (placement: number, layout: RoleId | 'singles') => void
  onLock: (keys: string[], lock: boolean) => void
  onShuffle: () => void
}) {
  const { doc, trace, placements, cands, choice, kit, locks, busy } = props
  const uses = new Map<RoleId, number>()
  for (const t of trace) if (t.role) uses.set(t.role, (uses.get(t.role) ?? 0) + 1)
  const lockedCount = doc.blocks.filter((_, i) => lockKeys(trace[i], placements).some((k) => locks.has(k))).length
  return (
    <div className="block-tuner" data-testid="block-tuner">
      <div className="row gap wrap tuner-head">
        <span className="hint">
          点「换一个」在同名的模块里轮换（同名模块全篇一起换，保持风格统一）；照片组可以换版式。满意的版块点 🔒 锁定，「换一套模块」和「重新安排照片」都不会动它。
          {lockedCount > 0 && ` 已锁定 ${lockedCount} 个版块。`}
        </span>
        <button disabled={!!busy} onClick={props.onShuffle} data-testid="tune-shuffle">换一套模块（跳过锁定的）</button>
      </div>
      <ol className="tuner-list">
        {doc.blocks.map((b, i) => {
          const t = trace[i]
          const keys = lockKeys(t, placements)
          const locked = keys.some((k) => locks.has(k))
          const role = t?.role
          const list = role ? cands.filter((c) => c.role === role) : []
          const cur = role ? chosenOf(cands, choice, role) : undefined
          const p = t?.placement !== undefined ? placements[t.placement] : undefined
          const n = p?.photos.length ?? 0
          const layouts = p && n > 1 ? layoutsFor(kit, n, { ratios: props.ratios }) : []
          const layoutNow = p && n > 1 ? (p.layout ?? (role && layouts.includes(role) ? role : layouts[0])) : undefined
          const roleLocked = !!role && locks.has(`role:${role}`)
          const nextRole = list.length > 1 && cur ? list[(list.indexOf(cur) + 1) % list.length] : undefined
          return (
            // 按位置做 key：换模块后模块 id 全变，按 id 会整列重建，列表滚回顶部
            <li key={i} className={`tuner-row${locked ? ' locked' : ''}`} data-testid="tune-row">
              <div className="tuner-preview">
                <LazyPreview block={b} doc={doc} />
              </div>
              <div className="tuner-ctrl">
                <b data-testid="tune-label">{i + 1}. {traceLabel(t, b)}</b>
                {role && cur && (
                  <label className="field">
                    <span>模块{(uses.get(role) ?? 0) > 1 && `（全篇 ${uses.get(role)} 处一起换）`}</span>
                    <select value={cur.key} disabled={roleLocked || !!busy} onChange={(e) => props.onRole(role, e.target.value)} data-testid="tune-module">
                      {list.map((c) => <option key={c.key} value={c.key}>{c.from} · {c.label}</option>)}
                      {!list.some((c) => c.key === `b:${role}`) && <option value="builtin">内置样式</option>}
                    </select>
                  </label>
                )}
                {p && n > 1 && (
                  <label className="field">
                    <span>这 {n} 张照片的版式</span>
                    <select value={layoutNow ?? 'singles'} disabled={locked || !!busy} onChange={(e) => props.onLayout(t!.placement!, e.target.value as RoleId | 'singles')} data-testid="tune-layout">
                      {layouts.map((r) => <option key={r} value={r}>{roleDef(r).name}</option>)}
                      <option value="singles">逐张单图</option>
                    </select>
                  </label>
                )}
                {!role && !p && <span className="hint">所选模块里没有对应的名称，用的是普通样式。</span>}
                <div className="row gap">
                  {role && <button disabled={roleLocked || !!busy || !nextRole} title={nextRole ? `换成：${nextRole.from} · ${nextRole.label}` : '同名模块只有这一个，可以在下拉框里改用内置样式'} onClick={() => nextRole && props.onRole(role, nextRole.key)} data-testid="tune-next">换一个</button>}
                  {keys.length > 0 && (
                    <button
                      className={locked ? 'on' : ''}
                      aria-pressed={locked}
                      disabled={!!busy}
                      title={[role && `全篇的「${roleDef(role).name}」模块一起锁定`, p && '这组照片的位置和版式保持不变'].filter(Boolean).join('；')}
                      onClick={() => props.onLock(keys, !locked)}
                      data-testid="tune-lock"
                    >
                      {locked ? '🔒 已锁定' : '🔓 锁定'}
                    </button>
                  )}
                </div>
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
