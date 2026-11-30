// 选模板时沿用上次的选择：把模板上记住的决定（用哪个模块、不使用、内置样式、收藏组件）还原成本次的候选和选择。
import type { LibraryComponent } from '../core/components'
import { isRoleId, type RoleId } from '../core/roles'
import { decodeChoice } from '../core/templateMemory'
import type { Template } from './api'
import type { Candidate, KitChoice } from './KitPicker'
import { builtinCandidate, componentCandidate, templateModuleCandidates } from './KitMatch'

export interface Recalled {
  choice: KitChoice
  extra: Candidate[]
  roles: RoleId[]
}

/**
 * cands 是当前已有的候选（模板自己的模块、选中的组件）；decided 为 true 的名称本次已经选过，不覆盖。
 * 记住的模块已经不在了（模板改过、组件删了）就跳过。
 */
export function recallKit(t: Template, cands: Candidate[], comps: LibraryComponent[], decided: (role: RoleId) => boolean = () => false): Recalled {
  const out: Recalled = { choice: {}, extra: [], roles: [] }
  const modules = new Map<RoleId, Candidate[]>()
  const modulesFor = (role: RoleId) => {
    if (!modules.has(role)) modules.set(role, templateModuleCandidates(t, role))
    return modules.get(role)!
  }
  const take = (role: RoleId, c: Candidate | undefined, own = false) => {
    if (!c) return
    if (!own) out.extra.push(c)
    out.choice[role] = c.key
    out.roles.push(role)
  }
  for (const [role, value] of Object.entries(t.memory?.kit ?? {})) {
    if (!isRoleId(role) || !value || decided(role)) continue
    const d = decodeChoice(value)
    if (!d) continue
    if (d.kind === 'none') {
      out.choice[role] = 'none'
      out.roles.push(role)
    } else if (d.kind === 'builtin') take(role, builtinCandidate(role) ?? undefined)
    else if (d.kind === 'block') {
      const own = cands.find((c) => c.key === `t:${t.id}:${d.id}` && c.role === role)
      if (own) take(role, own, true)
      else take(role, modulesFor(role).find((c) => c.key === `x:${role}:t:${t.id}:${d.id}`))
    } else if (d.kind === 'frame') {
      if (d.n === undefined) take(role, cands.find((c) => c.key === `t:${t.id}:frame` && c.role === role), true)
      else take(role, modulesFor(role).find((c) => c.key === `x:${role}:t:${t.id}:frame${d.n}`))
    } else {
      const own = cands.find((c) => c.key === `c:${d.id}` && c.role === role)
      const comp = comps.find((c) => c.id === d.id)
      if (own) take(role, own, true)
      else if (comp) take(role, componentCandidate(comp, role))
    }
  }
  return out
}

/** 候选来自哪个模板（组件、内置样式返回 undefined） */
export const templateOfKey = (key: string | undefined) => key?.match(/^(?:x:[^:]+:)?t:([^:]+):/)?.[1]
