// 拆成几篇：草稿箱接口一篇限 2 万字符，压缩后仍超出时按模块顺序装箱，尽量在章节标题、分割装饰前断开。
import type { Block } from './types'

export interface SplitResult {
  parts: Block[][]
  /** 单个模块就超出上限的（序号从 1 开始）：拆不开，只能换成更短的模块 */
  oversize: number[]
}

/**
 * sizeOf：单个模块的长度；isBreak：适合在它前面断开的模块（章节标题、分割装饰）。
 * 一篇装满时，如果这一篇后半段有合适的断点（断开后这一篇不少于上限的 40%），就在那里断开。
 */
export function splitBlocks(blocks: Block[], sizeOf: (b: Block) => number, limit: number, isBreak: (b: Block) => boolean): SplitResult {
  const sizes = blocks.map(sizeOf)
  const parts: Block[][] = []
  const oversize: number[] = []
  let cur: number[] = []
  let used = 0
  const close = (upTo = cur.length) => {
    if (upTo) parts.push(cur.slice(0, upTo).map((i) => blocks[i]))
    cur = cur.slice(upTo)
    used = cur.reduce((n, i) => n + sizes[i], 0)
  }
  blocks.forEach((b, i) => {
    if (sizes[i] > limit) oversize.push(i + 1)
    if (cur.length && used + sizes[i] > limit) {
      // 往回找断点：在它前面断开，后面的模块挪到下一篇
      let at = -1
      let sum = 0
      for (let k = 0; k < cur.length; k++) {
        if (k > 0 && isBreak(blocks[cur[k]]) && sum >= limit * 0.4) at = k
        sum += sizes[cur[k]]
      }
      close(isBreak(b) || at < 0 ? cur.length : at)
      // 挪过去的模块加上这一个还放不下：先把它们单独成篇
      if (cur.length && used + sizes[i] > limit) close()
    }
    cur.push(i)
    used += sizes[i]
  })
  close()
  return { parts, oversize }
}
