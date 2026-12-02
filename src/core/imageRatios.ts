// 图片高宽比的本机缓存：浏览器量过原图之后记在这里，识别模块名称时不用每处都传 ratios。
// 值为高宽比；0 表示原图太小（图标）。
const known: Record<string, number> = {}

export const knownRatios = (): Record<string, number> => known

export function rememberRatios(r: Record<string, number>) {
  Object.assign(known, r)
}
