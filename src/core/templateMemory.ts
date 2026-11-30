// 记住用户的纠正：
// 1. 模块结构指纹 → 标准名称：改过某个模块的名称后，其他模板、组件里同样结构的模块直接沿用，不再判错。
// 2. 模板上的选择记忆：匹配预览和逐块调整里做过的决定（用哪个模块、不使用、内置样式）和示例文字的保留/清除，下次选这个模板时沿用。
import { isRoleId, type RoleId } from './roles'
import { skeleton, type Parse } from './slots'

/** 记在模板上的选择。kit 的值：none | builtin | frame | frame:n | block:模块id | comp:组件id */
export interface TemplateMemory {
  kit?: Partial<Record<RoleId, string>>
  samples?: Record<string, 'keep' | 'clear'>
}

export const FINGERPRINT = /^[0-9a-f]{16}$/
const KIT_VALUE = /^(none|builtin|frame(:\d{1,3})?|block:[\w-]{1,64}|comp:[\w-]{1,64})$/
const MAX_SAMPLES = 400

function fnv(s: string, seed: number) {
  let h = seed >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** 模块的结构指纹：去掉文字和照片，只看标签和样式；同一个秀米组件换了文字、照片仍是同一个指纹 */
export function structurePrint(html: string, parse?: Parse): string {
  const bare = skeleton(html, parse).replace(/>\s+</g, '><').replace(/\s+/g, ' ').trim()
  return fnv(bare, 0x811c9dc5) + fnv(bare, 0x01000193)
}

/** 模板里的候选 key 对这个模板意味着什么（指向其他模板的返回 undefined） */
export function encodeChoice(key: string, tplId: string): string | undefined {
  if (key === 'none') return 'none'
  if (key.startsWith('b:')) return 'builtin'
  const comp = key.match(/^(?:x:[^:]+:)?c:([\w-]+)$/)
  if (comp) return `comp:${comp[1]}`
  const m = key.match(/^(?:x:[^:]+:)?t:([^:]+):(.+)$/)
  if (!m || m[1] !== tplId) return undefined
  if (m[2] === 'frame') return 'frame'
  const frame = m[2].match(/^frame(\d+)$/)
  if (frame) return `frame:${frame[1]}`
  return /^[\w-]{1,64}$/.test(m[2]) ? `block:${m[2]}` : undefined
}

export type Recall = { kind: 'none' } | { kind: 'builtin' } | { kind: 'frame'; n?: number } | { kind: 'block'; id: string } | { kind: 'comp'; id: string }

export function decodeChoice(value: string): Recall | undefined {
  if (!KIT_VALUE.test(value)) return undefined
  if (value === 'none' || value === 'builtin') return { kind: value }
  if (value === 'frame') return { kind: 'frame' }
  const [kind, rest] = [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)]
  if (kind === 'frame') return { kind: 'frame', n: Number(rest) }
  return kind === 'block' ? { kind: 'block', id: rest } : { kind: 'comp', id: rest }
}

/** 把这次的选择记到模板上：这次决定过的名称覆盖旧记忆，改用其他模板的模块时删掉这个模板上的旧记忆 */
export function rememberKit(choice: Partial<Record<RoleId, string>>, tplId: string, prev: TemplateMemory['kit'] = {}): TemplateMemory['kit'] {
  const out: Partial<Record<RoleId, string>> = { ...prev }
  for (const [role, key] of Object.entries(choice) as [RoleId, string | undefined][]) {
    if (!key) continue
    const v = encodeChoice(key, tplId)
    if (v) out[role] = v
    else delete out[role]
  }
  return out
}

/** 服务端保存前清洗：只留合法的名称和取值 */
export function sanitizeMemory(raw: unknown): TemplateMemory | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const out: TemplateMemory = {}
  if (r.kit && typeof r.kit === 'object') {
    const kit: Partial<Record<RoleId, string>> = {}
    for (const [k, v] of Object.entries(r.kit)) if (isRoleId(k) && typeof v === 'string' && KIT_VALUE.test(v)) kit[k] = v
    if (Object.keys(kit).length) out.kit = kit
  }
  if (r.samples && typeof r.samples === 'object') {
    const samples: Record<string, 'keep' | 'clear'> = {}
    for (const [k, v] of Object.entries(r.samples).slice(0, MAX_SAMPLES)) if (k.length <= 200 && (v === 'keep' || v === 'clear')) samples[k] = v
    if (Object.keys(samples).length) out.samples = samples
  }
  return out.kit || out.samples ? out : undefined
}
