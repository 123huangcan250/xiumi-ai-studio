// 记住改过的标准名称：本机缓存一份「模块结构指纹 → 标准名称」，识别模块名称时先查它。
import { useEffect, useState } from 'react'
import { isRoleId, type RoleId } from '../core/roles'
import { structurePrint } from '../core/templateMemory'
import type { Block } from '../core/types'
import { api } from './api'

const parse = (s: string) => new DOMParser().parseFromString(s, 'text/html')
let memory = new Map<string, RoleId>()
const prints = new Map<string, string>()
const changed = () => window.dispatchEvent(new Event('role-memory-changed'))

/** 模块的结构指纹（只有原文模块有） */
export function printOf(block: Block): string | undefined {
  if (block.type !== 'html') return undefined
  const html = block.props.html
  let fp = prints.get(html)
  if (!fp) {
    fp = structurePrint(html, parse)
    if (prints.size > 3000) prints.clear()
    prints.set(html, fp)
  }
  return fp
}

/** 用户以前给同样结构的模块定过的名称 */
export function recalledRole(block: Block): RoleId | undefined {
  if (!memory.size) return undefined
  const fp = printOf(block)
  return fp ? memory.get(fp) : undefined
}

let loading: Promise<void> | null = null
export function loadRoleMemory() {
  loading ??= api
    .roleMemory()
    .then((m) => {
      memory = new Map(Object.entries(m).filter((e): e is [string, RoleId] => isRoleId(e[1])))
      changed()
    })
    .catch(() => {
      loading = null
    })
  return loading
}

/**
 * 记下用户定的名称：和自动识别不同时记住；改回自动识别的结果时忘掉。
 * 返回记住了几个模块。
 */
export async function rememberRoles(list: { block: Block; role: RoleId; guess: RoleId }[]): Promise<number> {
  const set: Record<string, RoleId> = {}
  const remove: string[] = []
  // 同样结构的模块被定成了不同的名称（例如同一种标题样式既当一级又当二级）：说明不能只看结构，不记
  const rolesOf = new Map<string, Set<RoleId>>()
  for (const { block, role } of list) {
    const fp = printOf(block)
    if (fp) rolesOf.set(fp, (rolesOf.get(fp) ?? new Set()).add(role))
  }
  for (const { block, role, guess } of list) {
    const fp = printOf(block)
    if (!fp || rolesOf.get(fp)!.size > 1) continue
    if (role !== guess) set[fp] = role
    else if (memory.has(fp)) remove.push(fp)
  }
  const forget = [...new Set(remove)].filter((fp) => !(fp in set))
  if (!Object.keys(set).length && !forget.length) return 0
  const m = await api.saveRoleMemory({ set, remove: forget })
  memory = new Map(Object.entries(m).filter((e): e is [string, RoleId] => isRoleId(e[1])))
  changed()
  return Object.keys(set).length
}

/** 名称记忆变化时重新计算（返回一个递增的版本号，放进 useMemo 的依赖里） */
export function useRoleMemory() {
  const [v, setV] = useState(0)
  useEffect(() => {
    const f = () => setV((x) => x + 1)
    window.addEventListener('role-memory-changed', f)
    loadRoleMemory()
    return () => window.removeEventListener('role-memory-changed', f)
  }, [])
  return v
}
