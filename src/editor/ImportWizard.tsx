import { loadIfUnchanged } from './documentNavigation'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { buildFromDesign, normalizeDesign, outlineBrief } from '../core/aiDesign'
import { assemble, kitLevels, type Kit, type Placement } from '../core/assemble'
import { classifyPaste, sortFiles, type Intake } from '../core/intake'
import { kitNeeds, nextKey, placementKey, unresolvedNeeds, type BlockTrace } from '../core/kitMatch'
import { HEADING_ROLES, roleDef, type RoleId } from '../core/roles'
import { normalizeBlocks } from '../core/blocks'
import { compileDoc } from '../core/compiler'
import { copyLevels, copyToMarkdown, levelCounts, limitLevels, normalizeCopyText, parseCopy, type Copy } from '../core/copy'
import { checkEnriched, enrichChanges, enrichedText, enrichPhotos, keepSentences, type EnrichCheck } from '../core/enrich'
import { displayHtml } from '../core/images'
import { buildDoc, RECIPES } from '../core/layouts'
import { normalizeOutline, parseArticle, type Outline } from '../core/outline'
import { aiPlaceRequest, checkPlan, fixedPlacements, normalizeAiPlacements, rulePlacements, type Crowd, type PhotoUnit, type PlanCheck } from '../core/photoPlan'
import { extractSlots } from '../core/slots'
import { copyTexts, findSamples, sampleSources, samplesToClear, scrubSamples, type Sample, type SampleChoice } from '../core/templateCheck'
import { templateTheme } from '../core/templateFill'
import { rememberKit, type TemplateMemory } from '../core/templateMemory'
import type { Block, Doc } from '../core/types'
import { api, ApiError, assetRef, type AiStatus, type Asset, type Template } from './api'
import { BlockTuner } from './BlockTuner'
import { DraftLengthPanel } from './DraftLength'
import { builtinCandidate, KitMatch } from './KitMatch'
import { chosenOf, kitCandidates, KitPicker, layoutOptions, resolveKit, useComponents, type Candidate, type KitChoice } from './KitPicker'
import { recallKit, templateOfKey } from './kitRecall'
import { Modal } from './Modal'
import { PhotoPlanner, type PhotoGroup } from './PhotoPlanner'
import { PlanIssues } from './PlanIssues'
import { useRoleMemory } from './roleMemory'
import { saveBeforeLeave, useStore } from './store'
import { fitOf, SampleList, soloKit, TemplateCheck } from './TemplateCheck'

const Copywriter = lazy(() => import('./Copywriter').then((m) => ({ default: m.Copywriter })))
// 导入推文和这里互相引用：按需加载，避免循环导入
const ArticleImportModal = lazy(() => import('./ArticleImport').then((m) => ({ default: m.ArticleImportModal })))

/** 版式缩略预览：真实编译结果按比例缩小 */
function MiniPreview({ doc }: { doc: Doc }) {
  const html = useMemo(() => compileDoc(doc).html, [doc])
  return (
    <div className="mini-preview">
      <div className="mini-inner" dangerouslySetInnerHTML={{ __html: displayHtml(html) }} />
    </div>
  )
}

interface Variant {
  key: string
  name: string
  description: string
  doc: Doc
  ai: boolean
  /** 内置版式的配方序号（可切换主题） */
  recipe?: number
  warnings?: string[]
  /** 套用模板的结果：每个模块的来历，用于逐块调整 */
  trace?: BlockTrace[]
  /** 模板原有的示例文字（已按选择清掉或保留） */
  samples?: Sample[]
  cleared?: number
}

/** 上一次套用模板的输入：逐块调整时只换模块或版式，照片位置不变 */
interface KitRun {
  copy: Copy
  placements: Placement[]
  captions: string[]
  theme?: ReturnType<typeof templateTheme>
  ratios: Record<string, number>
  usedAi: boolean
}

/** 测量模块里图片的高宽比：新照片按原比例裁切，细长的花边图不会被当成照片位 */
async function measureRatios(blocks: Block[], known: Record<string, number> = {}): Promise<Record<string, number>> {
  const srcs = new Set<string>()
  for (const b of blocks) if (b.type === 'html') for (const s of extractSlots(b.props.html)) if (s.kind === 'image' && s.src && !(s.src in known)) srcs.add(s.src)
  const out: Record<string, number> = {}
  await Promise.all(
    [...srcs].slice(0, 120).map(
      (src) =>
        new Promise<void>((resolve) => {
          const img = new Image()
          img.referrerPolicy = 'no-referrer'
          const timer = setTimeout(resolve, 6000)
          img.onload = () => {
            // 原图很小的是图标：记为 0，不当作照片位
            if (img.naturalWidth) out[src] = img.naturalWidth < 300 ? 0 : img.naturalHeight / img.naturalWidth
            clearTimeout(timer)
            resolve()
          }
          img.onerror = () => {
            clearTimeout(timer)
            resolve()
          }
          img.src = src
        }),
    ),
  )
  return out
}

const HINTS = ['清华风格，庄重典雅', '科技感，冷静理性', '温暖人文，纸质感', '高级杂志感，大留白', '青春活泼，明快配色', '国风雅致']

export function ImportWizard({ onClose, initialText, initialImages, initialTemplates }: { onClose: () => void; initialText?: string; initialImages?: Asset[]; initialTemplates?: string[] }) {
  const themes = useStore((s) => s.themes)
  const { notify } = useStore.getState()
  const [text, setText] = useState(initialText ?? '')
  const [images, setImages] = useState<Asset[]>(initialImages ?? [])
  const [ai, setAi] = useState<AiStatus | null>(null)
  const [useAi, setUseAi] = useState(true)
  const [hint, setHint] = useState('')
  const [busy, setBusy] = useState('')
  const [outline, setOutline] = useState<Outline | null>(null)
  const [aiDocs, setAiDocs] = useState<Variant[]>([])
  const [themeFor, setThemeFor] = useState<string[]>(RECIPES.map((r) => r.defaultTheme))
  const [templates, setTemplates] = useState<Template[]>([])
  const [picked, setPicked] = useState<string[]>(initialTemplates ?? [])
  const [pickedComps, setPickedComps] = useState<string[]>([])
  const [choice, setChoice] = useState<KitChoice>({})
  /** 匹配预览里补上的模块 */
  const [extra, setExtra] = useState<Candidate[]>([])
  const comps = useComponents()
  const [tplDocs, setTplDocs] = useState<Variant[]>([])
  const kitRun = useRef<KitRun | null>(null)
  const [tuning, setTuning] = useState(false)
  /** 锁定的版块：role:标准名称、place:照片组 */
  const [locks, setLocks] = useState<Set<string>>(new Set())
  const memV = useRoleMemory()
  /** 模板原有的示例文字清掉还是保留：本次的选择，同时记在模板上 */
  const [sampleChoice, setSampleChoice] = useState<SampleChoice>({})
  const [samplesOpen, setSamplesOpen] = useState(false)
  const [checking, setChecking] = useState<Template | null>(null)
  /** 选模板时沿用的上次选择 */
  const [recalled, setRecalled] = useState<{ id: string; name: string; roles: RoleId[]; extra: string[] }[]>([])
  const recalledFor = useRef(new Set<string>())
  /** 各模板的选择记忆（保存是异步的，连续改动以这里为准） */
  const memory = useRef(new Map<string, TemplateMemory>())
  const lastKit = useRef<Kit | null>(null)
  /** 用户对照片的描述（按素材 id），用作图注，也发给 AI 帮助把照片放到对应段落 */
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [groups, setGroups] = useState<PhotoGroup[]>([])
  /** 照片或组 → 放在哪句话后面 */
  const [anchors, setAnchors] = useState<Record<string, string>>({})
  const [crowd, setCrowd] = useState<Record<string, Crowd>>({})
  const [singlesFor, setSinglesFor] = useState<Set<string>>(new Set())
  /** 排版前确认：问题随文案、模块和照片设置实时更新 */
  const [reviewing, setReviewing] = useState(false)
  const [writing, setWriting] = useState(false)
  /** 按照片补充文案：已就哪组照片描述问过（是/否都算），正在询问，改写结果待确认 */
  const [enrichAsked, setEnrichAsked] = useState('')
  const [enrichAsk, setEnrichAsk] = useState(false)
  const [enriched, setEnriched] = useState<{ before: string; changes: string[]; check: EnrichCheck } | null>(null)
  const noteOf = (a: Asset) => (notes[a.id] ?? '').trim()
  /** 把文章交给我：粘贴的是链接或排好版的推文时，问一下怎么用 */
  const [intake, setIntake] = useState<(Intake & { plain: string }) | null>(null)
  const [article, setArticle] = useState<{ url?: string; html?: string; mode?: 'keep' | 'relayout' } | null>(null)
  const [dragging, setDragging] = useState(false)
  const onPasteText = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const plain = e.clipboardData.getData('text/plain')
    const kind = classifyPaste(plain, e.clipboardData.getData('text/html'))
    if (kind.kind === 'text') return setIntake(null)
    e.preventDefault()
    setIntake({ ...kind, plain })
  }
  /** 拖进来的文件：文稿读出文字（Word 里的图片一起加入），照片加入照片列表 */
  const onDropFiles = (e: React.DragEvent<HTMLTextAreaElement>) => {
    setDragging(false)
    const files = Array.from(e.dataTransfer.files)
    if (!files.length) return
    e.preventDefault()
    const { docs, images: pics, other } = sortFiles(files)
    if (other.length) notify(`不支持的文件：${other.map((f) => f.name).join('、')}（可以拖入 Word、Markdown、TXT 和图片）`, 'error')
    if (docs.length > 1) notify('一次只能导入一篇文稿，已使用第一个', 'error')
    run(async () => {
      if (docs[0]) {
        const r = await api.importFile(docs[0])
        setText(r.text)
        if (r.assets.length) setImages((x) => [...x, ...r.assets])
      }
      if (pics.length) {
        const dt = new DataTransfer()
        pics.forEach((f) => dt.items.add(f))
        const r = await api.uploadAssets(dt.files)
        setImages((x) => [...x, ...r])
      }
      window.dispatchEvent(new Event('assets-changed'))
    }, docs.length ? '导入文稿…' : '上传图片…')
  }

  const refreshTemplates = () => api.templates().then(setTemplates).catch(() => {})
  useEffect(() => {
    api.aiStatus().then(setAi).catch(() => setAi(null))
    refreshTemplates()
    window.addEventListener('templates-changed', refreshTemplates)
    return () => window.removeEventListener('templates-changed', refreshTemplates)
  }, [])
  const aiOn = !!ai?.enabled && useAi

  // 从模板里提取的模块随模板走：取消勾选模板后不再使用
  const liveExtra = useMemo(() => extra.filter((c) => {
    const from = c.key.match(/^x:[^:]+:t:([^:]+):/)?.[1]
    return !from || picked.includes(from)
  }), [extra, picked])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 名称记忆载入后重新识别
  const cands = useMemo(() => [...kitCandidates(templates, picked, comps, pickedComps), ...liveExtra], [templates, picked, comps, pickedComps, liveExtra, memV])
  const kit = useMemo(() => resolveKit(cands, choice), [cands, choice])
  const kitMode = Object.keys(kit).length > 0
  const units = useMemo<PhotoUnit[]>(() => {
    const idx = new Map(images.map((a, i) => [a.id, i]))
    const inGroup = new Set(groups.flatMap((g) => g.photos))
    const list: PhotoUnit[] = [
      ...groups.map((g) => ({ key: g.id, photos: g.photos.map((id) => idx.get(id)).filter((i): i is number => i !== undefined), grouped: true, layout: g.layout, anchor: anchors[g.id] })),
      ...images.filter((a) => !inGroup.has(a.id)).map((a) => ({ key: a.id, photos: [idx.get(a.id)!], grouped: false, anchor: anchors[a.id] })),
    ]
    return list.filter((u) => u.photos.length).sort((a, b) => Math.min(...a.photos) - Math.min(...b.photos))
  }, [images, groups, anchors])

  // ---------- 记住的选择 ----------
  const memoryOf = (id: string) => memory.current.get(id) ?? templates.find((t) => t.id === id)?.memory ?? {}
  /** 改模板上的选择记忆；内容没变时不保存 */
  const saveMemory = (id: string, patch: (m: TemplateMemory) => TemplateMemory) => {
    const before = memoryOf(id)
    const next = patch(before)
    if (JSON.stringify(next) === JSON.stringify(before)) return
    memory.current.set(id, next)
    api
      .updateTemplate(id, { memory: next })
      // 只改了示例文字的去留时不刷新模板列表：刷新会重新解析所有模板的模块，大模板要好几秒
      .then((t) => JSON.stringify(next.kit) !== JSON.stringify(before.kit) && setTemplates((list) => list.map((x) => (x.id === id ? { ...x, memory: t.memory } : x))))
      .catch((e: Error) => notify(`没能把这次的选择记到模板上：${e.message}`, 'error'))
  }
  /** 生成或调整后：把各名称用的模块记到所选的每个模板上 */
  const rememberChoice = (c: KitChoice) => {
    for (const id of picked) saveMemory(id, (m) => ({ ...m, kit: rememberKit(c, id, m.kit) }))
  }
  // 选上模板时沿用上次在这个模板上的选择（本次已经选过的名称不动）
  useEffect(() => {
    const fresh = picked.filter((id) => !recalledFor.current.has(id) && templates.some((t) => t.id === id))
    if (!fresh.length) return
    let next = choice
    const add: Candidate[] = []
    const notes: typeof recalled = []
    let samples: SampleChoice = {}
    for (const id of fresh) {
      recalledFor.current.add(id)
      const t = { ...templates.find((x) => x.id === id)!, memory: memoryOf(id) }
      const r = recallKit(t, cands, comps, (role) => role in next)
      if (r.roles.length) {
        next = { ...next, ...r.choice }
        add.push(...r.extra)
        notes.push({ id, name: t.name, roles: r.roles, extra: r.extra.map((c) => c.key) })
      }
      samples = { ...t.memory?.samples, ...samples }
    }
    if (add.length) setExtra((x) => [...x.filter((y) => !add.some((a) => a.key === y.key)), ...add])
    if (next !== choice) setChoice(next)
    if (notes.length) setRecalled((x) => [...x.filter((n) => !fresh.includes(n.id)), ...notes])
    if (Object.keys(samples).length) setSampleChoice((s) => ({ ...samples, ...s }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在新选上模板（或模板载入）时沿用一次
  }, [picked, templates])
  /** 这次不沿用：去掉沿用来的选择，回到默认 */
  const forgetRecalled = () => {
    const roles = new Set(recalled.flatMap((n) => n.roles))
    const keys = new Set(recalled.flatMap((n) => n.extra))
    setChoice((c) => Object.fromEntries(Object.entries(c).filter(([r]) => !roles.has(r as RoleId))))
    setExtra((x) => x.filter((c) => !keys.has(c.key)))
    setRecalled([])
  }

  const builtin: Variant[] = useMemo(() => {
    if (!outline) return []
    const refs = images.map(assetRef)
    return RECIPES.map((r, i) => ({ key: r.id, name: r.name, description: r.description, doc: buildDoc(outline, refs, r, themeFor[i]), ai: false, recipe: i }))
  }, [outline, images, themeFor])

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

  const designWithAi = async (o: Outline) => {
    setBusy(`${ai?.name ?? 'AI'} 正在设计三套方案…`)
    const r = await api.aiDesign(outlineBrief(o, images.length), hint)
    const refs = images.map(assetRef)
    const list = (Array.isArray(r.designs) ? r.designs : []).slice(0, 3)
    if (!list.length) throw new Error('模型没有返回设计方案')
    setAiDocs(
      list.map((raw, i) => {
        const d = normalizeDesign(raw, o.sections.length, i)
        return { key: `ai-${i}-${Date.now()}`, name: d.name, description: d.concept, doc: buildFromDesign(o, refs, d), ai: true }
      }),
    )
  }

  /** 去掉已经处理过的问题（用户已选择处理方式） */
  const pendingOf = (c: PlanCheck): PlanCheck => ({
    ...c,
    crowded: c.crowded.filter((x) => {
      const d = crowd[x.after]
      return !(d && (d.mode === 'singles' || (d.mode === 'group' && x.layouts.includes(d.layout)) || (d.mode === 'ai' && d.request.trim())))
    }),
    noLayout: c.noLayout.filter((u) => !singlesFor.has(u.key)),
  })
  const hasIssue = (c: PlanCheck) => !!c.levels || c.unmatched.length > 0 || c.crowded.length > 0 || c.noLayout.length > 0

  /** 用上一次的照片位置和给定的模块生成结果 */
  const showKit = (k: Kit, r0: KitRun, sc: SampleChoice = sampleChoice) => {
    lastKit.current = k
    const r = assemble(r0.copy, k, images.map(assetRef), r0.placements, { ratios: r0.ratios, captions: r0.captions, theme: r0.theme })
    // 模板原有的示例文字：按选择（没选过的按默认）清掉
    const samples = findSamples(r.doc.blocks, sampleSources(k), copyTexts(r0.copy, r0.captions))
    const scrub = scrubSamples(r.doc.blocks, samplesToClear(samples, sc))
    const sources = [...new Set(Object.values(k).map((e) => e!.from))].map((n) => `「${n}」`).join('')
    setTplDocs([{ key: `kit-${Date.now()}`, name: '套用模板', description: `按文案的标题级别和段落顺序，使用${sources}里选定的模块；${r0.usedAi ? 'AI 按照片描述安排了照片位置' : '照片按指定位置和章节顺序排列'}`, doc: { ...r.doc, blocks: scrub.blocks }, ai: r0.usedAi, warnings: r.warnings, trace: r.trace, samples, cleared: scrub.cleared }])
  }
  /** 改一句示例文字的去留：结果马上更新，并记到这句文字所在的模板上 */
  const toggleSample = (s: Sample, clear: boolean, tplId?: string) => {
    const v = clear ? 'clear' : 'keep'
    const next = { ...sampleChoice, [s.text]: v } as SampleChoice
    setSampleChoice(next)
    const owner = tplId ?? templateOfKey(chosenOf(cands, choice, s.role)?.key)
    if (owner) saveMemory(owner, (m) => ({ ...m, samples: { ...m.samples, [s.text]: v } }))
    if (lastKit.current && kitRun.current) showKit(lastKit.current, kitRun.current, next)
  }

  /** 套用模块：按文案结构逐项取模块；照片先按用户的指定放，其余由 AI（按照片描述）或规则安排。keep 是锁定的照片组，原样保留 */
  const fillKit = async (copy: Copy, keep: Placement[] = []) => {
    setBusy('分析模块…')
    const ratios = await measureRatios(Object.values(kit).map((e) => e!.block))
    const opts = { ratios }
    const kept = new Set(keep.flatMap((p) => p.photos))
    const rest = units.map((u) => ({ ...u, photos: u.photos.filter((i) => !kept.has(i)) })).filter((u) => u.photos.length)
    const input = { copy, kit, units: rest, crowd, singlesFor, opts }
    const first = fixedPlacements(input)
    const { free, askAi } = first
    const fixed = [...keep, ...first.fixed]
    const captions = images.map(noteOf)
    let placements: Placement[] = []
    let usedAi = false
    // 有照片描述或用户提了要求时才请 AI 安排；都没有时按章节平均分配
    if (aiOn && (askAi.length || free.some((u) => u.photos.some((i) => captions[i])))) {
      setBusy(`${ai?.name ?? 'AI'} 正在安排照片位置…`)
      try {
        const req = aiPlaceRequest(input, free, askAi, captions)
        const raw = await api.aiPlacePhotos(req)
        placements = [...fixed, ...normalizeAiPlacements(raw, input, req, free, askAi, fixed)]
        usedAi = true
      } catch (e: any) {
        notify(`AI 安排照片失败，已按章节平均分配：${e.message}`, 'error')
      }
    }
    if (!usedAi) placements = [...fixed, ...askAi.map((a) => ({ after: a.after, photos: a.photos, layout: 'singles' as const })), ...rulePlacements(copy, free, fixed)]
    const chosen = templates.filter((t) => picked.includes(t.id)).map((t) => ({ ...t, blocks: normalizeBlocks(t.blocks) }))
    kitRun.current = { copy, placements, captions, theme: chosen.length ? templateTheme(chosen) : undefined, ratios, usedAi }
    showKit(kit, kitRun.current)
    rememberChoice(choice)
  }

  // ---------- 生成后逐块调整 ----------
  const retune = (nextCands: Candidate[], nextChoice: KitChoice, placements?: Placement[]) =>
    run(async () => {
      const r0 = kitRun.current
      if (!r0) return
      const k = resolveKit(nextCands, nextChoice)
      const ratios = { ...r0.ratios, ...(await measureRatios(Object.values(k).map((e) => e!.block), r0.ratios)) }
      kitRun.current = { ...r0, ratios, placements: placements ?? r0.placements }
      showKit(k, kitRun.current)
    }, '调整中…')
  /** 换某个标准名称的模块（全篇同名一起换）；'builtin' 表示改用内置样式 */
  const tuneRole = (role: RoleId, key: string) => {
    let nextCands = cands
    if (key === 'builtin') {
      const c = builtinCandidate(role)
      if (!c) return
      if (!cands.some((x) => x.key === c.key)) {
        setExtra((x) => [...x, c])
        nextCands = [...cands, c]
      }
      key = c.key
    }
    const next = { ...choice, [role]: key }
    setChoice(next)
    rememberChoice(next)
    retune(nextCands, next)
  }
  const tuneLayout = (at: number, layout: RoleId | 'singles') => {
    const r0 = kitRun.current
    if (!r0) return
    retune(cands, choice, r0.placements.map((p, i) => (i === at ? { ...p, layout } : p)))
  }
  /** 换一套：用到的每个名称（没锁定的）换成下一个候选 */
  const shuffle = () => {
    const used = new Set((tplDocs[0]?.trace ?? []).map((t) => t.role).filter((r): r is RoleId => !!r))
    const next = { ...choice }
    let changed = 0
    for (const role of used) {
      if (locks.has(`role:${role}`)) continue
      const key = nextKey(cands.filter((c) => c.role === role).map((c) => c.key), chosenOf(cands, choice, role)?.key)
      if (key) {
        next[role] = key
        changed++
      }
    }
    if (!changed) return notify('没有可换的模块：用到的名称都只有一个模块，或者已经锁定')
    setChoice(next)
    rememberChoice(next)
    retune(cands, next)
  }
  const toggleLock = (keys: string[], lock: boolean) =>
    setLocks((s) => {
      const n = new Set(s)
      for (const k of keys) {
        if (lock) n.add(k)
        else n.delete(k)
      }
      return n
    })
  const lockedPlacements = () => (kitRun.current?.placements ?? []).filter((p) => locks.has(`place:${placementKey(p)}`))
  /** 匹配预览里补上一个模块 */
  const addCandidate = (c: Candidate) => {
    setExtra((x) => [...x.filter((y) => y.key !== c.key), c])
    setChoice((ch) => ({ ...ch, [c.role]: c.key }))
  }

  const enrichList = useMemo(() => enrichPhotos({ images, notes, groups, anchors }), [images, notes, groups, anchors])
  const enrichKey = JSON.stringify(enrichList)

  /** 是：AI 综合原文案和照片描述改写，结果先给用户看 */
  const enrich = () =>
    run(async () => {
      const keep = keepSentences(text, anchors)
      const r = await api.aiEnrichCopy({ text, photos: enrichList, keep })
      const md = enrichedText(r, text)
      if (!md) throw new Error('模型没有返回文案')
      setEnriched({ before: text, changes: enrichChanges(r), check: checkEnriched(text, md, keep) })
      setText(md)
      setEnrichAsked(enrichKey)
      setEnrichAsk(false)
    }, `${ai?.name ?? 'AI'} 正在根据照片补充文案…`)

  const generate = (opts: { skipEnrich?: boolean } = {}) => {
    // 照片描述是文案写好之后才有的：排版前问一次要不要据此补充文案（描述变了会再问）
    if (!opts.skipEnrich && aiOn && enrichList.length && text.trim() && enrichAsked !== enrichKey) {
      setEnrichAsk(true)
      return
    }
    setEnrichAsk(false)
    setEnriched(null)
    return run(async () => {
      if (kitMode) {
        const copy = parseCopy(text)
        const check = pendingOf(checkPlan(copy, kit, units))
        if (hasIssue(check) || unresolved.length) {
          setReviewing(true)
          return
        }
        setReviewing(false)
        setAiDocs([])
        // 重新生成时照片位置会重排，之前锁定的照片组作废；锁定的模块保留
        setLocks((s) => new Set([...s].filter((k) => !k.startsWith('place:'))))
        await fillKit(copy)
        setOutline(parseArticle(text))
        return // 套用模板时不自动生成 AI 设计方案，需要时可在结果页再生成
      }
      const rule = parseArticle(text)
      let o = rule
      if (aiOn) {
        setBusy(`${ai?.name ?? 'AI'} 正在理解文稿结构…`)
        try {
          o = normalizeOutline(await api.aiOutline(text, images.map((a) => a.name), images.map(noteOf)), rule)
        } catch (e: any) {
          notify(`结构理解失败，已改用规则解析：${e.message}`, 'error')
        }
      }
      setOutline(o)
      setAiDocs([])
      setTplDocs([])
      if (aiOn) {
        try {
          await designWithAi(o)
        } catch (e: any) {
          notify(`AI 设计失败，可先使用内置版式：${e.message}`, 'error')
        }
      }
    }, '解析中…')
  }

  /** 文案标题级别多于标题模块：把多出的级别改为加粗正文 */
  const flatten = () => {
    const copy = parseCopy(text)
    setText(copyToMarkdown(limitLevels(copy, kitLevels(kit))))
  }
  const aiFlatten = () =>
    run(async () => {
      const n = kitLevels(kit)
      const r = await api.aiCopywrite({ brief: '（见上一版文案）', style: '保持上一版的文风', length: '与上一版相同', levels: n, extra: '', previous: text, revise: `只调整标题结构：改成 ${n} 级标题，把多出的下级标题并入正文或上级标题，正文内容尽量不变` })
      const md = normalizeCopyText(r)
      if (!md) throw new Error('模型没有返回文案')
      setText(md)
      const levels = copyLevels(parseCopy(md))
      if (levels > n) notify(`改写后仍有 ${levels} 级标题，可以再点“改为加粗正文”`, 'error')
    }, 'AI 改写中…')

  const choosing = useRef(false)
  const active = useRef(true)
  const persisted = useRef(new Map<string, { signature: string; doc: Doc }>())
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])
  const persistVariant = async (doc: Doc): Promise<Doc> => {
    const signature = JSON.stringify({ ...doc, revision: undefined })
    const previous = persisted.current.get(doc.id)
    if (previous?.signature === signature) {
      let current: Doc
      try {
        current = await api.project(doc.id)
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          throw new Error('已保存的方案已不存在，请关闭此窗口并在项目中核对，或重新生成方案。', { cause: error })
        }
        throw error
      }
      if (!current.revision || current.revision !== previous.doc.revision) {
        throw new Error('已保存的方案已发生变化，请关闭此窗口并在项目中核对，或重新生成方案。')
      }
      return current
    }
    const response = await api.saveProject({ ...doc, revision: previous?.doc.revision ?? doc.revision })
    const saved = { ...doc, revision: response.revision }
    persisted.current.set(doc.id, { signature, doc: saved })
    return saved
  }
  const choose = async (doc: Doc, all?: Variant[]) => {
    if (choosing.current) return
    choosing.current = true
    const expected = useStore.getState().doc
    setBusy('保存方案…')
    try {
      if (!await saveBeforeLeave()) return
      if (!active.current || useStore.getState().doc !== expected) return
      if (all) for (const v of all) if (v.doc.id !== doc.id) {
        await persistVariant(v.doc)
        if (!active.current || useStore.getState().doc !== expected) return
      }
      const saved = await persistVariant(doc)
      if (!active.current || !loadIfUnchanged(saved, expected)) return
      notify(all ? `${all.length} 套方案均已保存为项目，可在「项目」中切换` : '已打开所选方案')
      onClose()
    } catch (error) {
      if (active.current) notify((error as Error).message, 'error')
    } finally { choosing.current = false; if (active.current) setBusy('') }
  }

  const card = (v: Variant, i: number) => (
    <div className="variant" key={v.key} data-testid={`variant-${v.key}`}>
      <h4>
        {v.ai && <span className="ai-tag">AI</span>} {String.fromCharCode(65 + i)} · {v.name}
      </h4>
      <p className="hint concept">{v.description}</p>
      {v.trace && (
        <button className={tuning ? 'on' : ''} aria-expanded={tuning} onClick={() => setTuning((t) => !t)} data-testid="tune-open">
          {tuning ? '收起逐块调整' : '逐块调整：换模块、换版式、锁定'}
        </button>
      )}
      {v.recipe !== undefined && (
        <select value={themeFor[v.recipe]} onChange={(e) => setThemeFor((t) => t.map((x, j) => (j === v.recipe ? e.target.value : x)))}>
          {themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      )}
      {v.warnings?.map((w) => <p key={w} className="warn">{w}</p>)}
      {v.samples && v.samples.length > 0 && (
        <div className="samples-note" data-testid="samples-note">
          <span>
            {v.cleared ? `已清掉模板原有的示例文字 ${v.cleared} 处` : '模板原有的示例文字都保留了'}
            {v.samples.length - samplesToClear(v.samples, sampleChoice).size > 0 && `，保留 ${v.samples.length - samplesToClear(v.samples, sampleChoice).size} 句`}
          </span>
          <button className="link" aria-expanded={samplesOpen} onClick={() => setSamplesOpen((o) => !o)} data-testid="samples-open">{samplesOpen ? '收起' : '查看、改'}</button>
          {samplesOpen && <SampleList samples={v.samples} choice={sampleChoice} onToggle={(s, clear) => toggleSample(s, clear)} />}
        </div>
      )}
      <MiniPreview doc={v.doc} />
      <p className="hint">{v.doc.blocks.length} 个模块 · {compileDoc(v.doc).charCount.toLocaleString()} 字符</p>
      <DraftLengthPanel doc={v.doc} slim={false} compact />
      <button className="primary wide" disabled={!!busy} onClick={() => choose(v.doc)} data-testid={`choose-${v.key}`}>使用此方案</button>
    </div>
  )

  const copyNow = useMemo(() => parseCopy(text), [text])
  const counts = useMemo(() => levelCounts(copyNow), [copyNow])
  const live = useMemo(() => (reviewing && kitMode ? checkPlan(copyNow, kit, units) : null), [reviewing, kitMode, copyNow, kit, units])
  const needs = useMemo(() => (kitMode ? kitNeeds(copyNow, units) : []), [kitMode, copyNow, units])
  const unresolved = useMemo(() => unresolvedNeeds(needs, kit, choice), [needs, kit, choice])
  const pickedTemplates = useMemo(() => templates.filter((t) => picked.includes(t.id)), [templates, picked])
  /** 选模板前：每套模板对这篇文案的适合度。模板的模块只在模板、组件或名称记忆变化时重新解析 */
  // eslint-disable-next-line react-hooks/exhaustive-deps -- 名称记忆载入后重新计算
  const solos = useMemo(() => new Map(templates.map((t) => [t.id, soloKit(t, comps)])), [templates, comps, memV])
  const fits = useMemo(() => {
    const all = kitNeeds(copyNow, units)
    return Object.fromEntries(templates.map((t) => [t.id, fitOf(solos.get(t.id)!, all)]))
  }, [templates, solos, copyNow, units])
  const refs = useMemo(() => images.map(assetRef), [images])
  const captionsNow = useMemo(() => images.map((a) => (notes[a.id] ?? '').trim()), [images, notes])

  return (
    <Modal title="AI 一键排版" onClose={onClose} width={outline ? 1180 : 1120}>
      {!outline ? (
        <div className="import-step">
          <div className="import-layout">
            <div className="import-main">
              <div className="row gap wrap">
                {ai?.enabled && (
                  <button className="accent" onClick={() => setWriting(true)} data-testid="open-copywriter">✍ 一键生成文案</button>
                )}
                <label className="upload">
                  <input
                    type="file"
                    accept=".docx,.md,.markdown,.txt"
                    hidden
                    onChange={(e) =>
                      e.target.files?.[0] &&
                      run(async () => {
                        const r = await api.importFile(e.target.files![0])
                        setText(r.text)
                        if (r.assets.length) setImages((x) => [...x, ...r.assets])
                        window.dispatchEvent(new Event('assets-changed'))
                      }, '导入文稿…')
                    }
                    data-testid="import-file"
                  />
                  📄 导入 Word / Markdown / TXT
                </label>
                <label className="upload">
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) =>
                      e.target.files?.length &&
                      run(async () => {
                        const r = await api.uploadAssets(e.target.files!)
                        setImages((x) => [...x, ...r])
                        window.dispatchEvent(new Event('assets-changed'))
                      }, '上传图片…')
                    }
                    data-testid="import-images"
                  />
                  🖼 添加照片（可多选）
                </label>
                <button
                  onClick={() =>
                    run(async () => {
                      const r = await api.loadSample()
                      setText(r.text)
                      setImages(r.assets)
                      setGroups([])
                      setAnchors({})
                      window.dispatchEvent(new Event('assets-changed'))
                    }, '载入样例…')
                  }
                  data-testid="load-sample"
                >
                  载入验收样例
                </button>
              </div>
              <textarea
                className={`import-text${dragging ? ' dragging' : ''}`}
                rows={12}
                value={text}
                placeholder={'把文章交给我：粘贴文案，或公众号文章链接、在公众号 / 秀米里复制的推文；也可以把 Word、Markdown 文件和照片拖进来。\n\n文案的写法：第一行用「# 」写标题；一级标题用「## 」、二级标题用「### 」、三级标题用「#### 」单独成行（没有标记时，短行会被识别为一级标题）；“09:00 签到”这类行会被识别为时间轴；|分隔的行会被识别为表格'}
                onChange={(e) => setText(e.target.value)}
                onPaste={onPasteText}
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes('Files')) return
                  e.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDropFiles}
                data-testid="import-text"
              />
              {intake && intake.kind !== 'text' && (
                <div className="intake-box" data-testid="intake">
                  <h5>{intake.kind === 'url' ? '这是一个文章链接' : `粘贴的是排好版的推文${intake.images ? `（${intake.images} 张图片）` : ''}`}</h5>
                  <p className="hint">
                    {intake.kind === 'url'
                      ? '抓取这篇文章后，可以保留原样式导入为新项目，也可以提取文字和图片，在这里重新排版。'
                      : '可以保留原样式导入为新项目（能存成模板），也可以只提取文字和图片，在这里套用模板重新排版。'}
                  </p>
                  <div className="row gap wrap">
                    {intake.kind === 'url' ? (
                      <button className="primary" onClick={() => (setArticle({ url: intake.url }), setIntake(null))} data-testid="intake-fetch">抓取这篇文章</button>
                    ) : (
                      <>
                        <button className="primary" onClick={() => (setArticle({ html: intake.html, mode: 'relayout' }), setIntake(null))} data-testid="intake-relayout">提取内容，在这里重新排版</button>
                        <button onClick={() => (setArticle({ html: intake.html, mode: 'keep' }), setIntake(null))} data-testid="intake-keep">保留原样式导入</button>
                      </>
                    )}
                    <button onClick={() => (setText((t) => (t ? `${t}\n` : '') + intake.plain), setIntake(null))} data-testid="intake-text">只当作文字粘贴</button>
                  </div>
                </div>
              )}
              {article && (
                <Suspense fallback={null}>
                  <ArticleImportModal
                    initialUrl={article.url}
                    initialHtml={article.html}
                    initialMode={article.mode}
                    onClose={() => setArticle(null)}
                    onImported={onClose}
                    onRelayout={(r) => {
                      setText(r.text)
                      setImages((x) => [...x, ...r.images])
                      setArticle(null)
                      notify(`已提取文字和 ${r.images.length} 张图片，选好模板后生成`)
                    }}
                  />
                </Suspense>
              )}
              <div className="row gap wrap">
                <span className="hint">
                  正文 {text.replace(/\s/g, '').length} 字 · 图片 {images.length} 张
                  {counts.some(Boolean) && ` · ${counts.map((c, i) => (c ? `${['一', '二', '三'][i]}级标题 ${c}` : '')).filter(Boolean).join('、')}`}
                </span>
                {images.length > 0 && <button className="link" onClick={() => { setImages([]); setGroups([]); setAnchors({}) }}>清空图片</button>}
              </div>
              <KitPicker templates={templates} picked={picked} setPicked={setPicked} pickedComps={pickedComps} setPickedComps={setPickedComps} choice={choice} setChoice={setChoice} comps={comps} extra={liveExtra} fits={fits} onCheck={setChecking} />
              {recalled.length > 0 && (
                <p className="tpl-note recall-note" data-testid="recall-note">
                  已沿用你上次的选择：{recalled.map((n) => `「${n.name}」的${n.roles.map((r) => roleDef(r).name).join('、')}`).join('；')}。
                  <button className="link" onClick={forgetRecalled} data-testid="recall-forget">这次不沿用</button>
                </p>
              )}
              {checking && (
                <TemplateCheck
                  template={checking}
                  copy={copyNow}
                  units={units}
                  images={refs}
                  captions={captionsNow}
                  comps={comps}
                  solo={solos.get(checking.id)}
                  picked={picked.includes(checking.id)}
                  sampleChoice={{ ...memoryOf(checking.id).samples, ...sampleChoice }}
                  onSample={(s, clear) => toggleSample(s, clear, checking.id)}
                  onPick={() => {
                    setPicked([...picked, checking.id])
                    setChecking(null)
                  }}
                  onClose={() => setChecking(null)}
                />
              )}
              {kitMode && needs.length > 0 && (
                <KitMatch needs={needs} kit={kit} cands={cands} choice={choice} templates={pickedTemplates} comps={comps} alert={reviewing} onUse={addCandidate} onFlatten={flatten} />
              )}
              <div className="ai-box">
                <label className="check">
                  <input type="checkbox" checked={aiOn} disabled={!ai?.enabled} onChange={(e) => setUseAi(e.target.checked)} data-testid="use-ai" />
                  {ai?.enabled ? (
                    <>使用 <b>{ai.name}</b>（{ai.model}）{kitMode ? '按照片描述安排照片位置' : '理解结构并设计三套方案'}</>
                  ) : (
                    <>未配置 AI 模型，{kitMode ? '照片按指定位置和章节顺序排列' : '仅生成内置版式'}。</>
                  )}
                  <button className="link" onClick={() => window.dispatchEvent(new Event('open-ai-settings'))}>{ai?.enabled ? '切换模型' : '去配置'}</button>
                </label>
                {aiOn && !kitMode && (
                  <>
                    <input value={hint} placeholder="风格要求（可选），例如：清华紫、庄重典雅，适合校庆活动" onChange={(e) => setHint(e.target.value)} data-testid="design-hint" />
                    <div className="row gap wrap">
                      {HINTS.map((h) => <button key={h} className="chip" onClick={() => setHint(h)}>{h}</button>)}
                    </div>
                  </>
                )}
              </div>
              {live && (
                <PlanIssues
                  check={live}
                  missing={unresolved.filter((n) => !(live.levels && HEADING_ROLES.includes(n.role))).map((n) => roleDef(n.role).name)}
                  aiOn={aiOn}
                  busy={busy}
                  crowd={crowd}
                  setCrowd={setCrowd}
                  singlesFor={singlesFor}
                  setSinglesFor={setSinglesFor}
                  onFlatten={flatten}
                  onAiFlatten={aiFlatten}
                  onClearAnchor={(key) => setAnchors((a) => ({ ...a, [key]: '' }))}
                  onContinue={generate}
                  onCancel={() => setReviewing(false)}
                />
              )}
            </div>
            <PhotoPlanner images={images} setImages={setImages} notes={notes} setNotes={setNotes} groups={groups} setGroups={setGroups} anchors={anchors} setAnchors={setAnchors} layouts={kitMode ? layoutOptions(kit) : []} text={text} />
          </div>
          {enrichAsk && !enriched && (
            <div className="enrich-box" data-testid="enrich-ask">
              <h5>要根据照片补充文案吗？</h5>
              <p className="hint">
                有 {enrichList.length} 张照片写了描述。文案是照片到齐之前写的，{ai?.name ?? 'AI'} 可以把描述里的人物、地点和细节补进对应段落，让文字和照片更对得上。标题和你指定位置的句子不会改；改完先给你看，再排版。
              </p>
              <div className="row gap">
                <button disabled={!!busy} onClick={() => (setEnrichAsked(enrichKey), generate({ skipEnrich: true }))} data-testid="enrich-no">否，直接排版</button>
                <button className="primary" disabled={!!busy} onClick={enrich} data-testid="enrich-yes">{busy || '是，修改文案'}</button>
              </div>
            </div>
          )}
          {enriched && (
            <div className="enrich-box" data-testid="enrich-result">
              <h5>已根据照片补充文案{enriched.check.added > 0 ? `（正文多了 ${enriched.check.added} 字）` : ''}</h5>
              {enriched.changes.length > 0 && <ul>{enriched.changes.map((c) => <li key={c}>{c}</li>)}</ul>}
              {enriched.check.headingsChanged && <p className="warn">⚠ 标题有改动，请在文本框里核对标题级别。</p>}
              {enriched.check.lostAnchors.length > 0 && <p className="warn">⚠ 这些指定照片位置的句子被改了，对应照片可能放不到原位置：{enriched.check.lostAnchors.map((a) => `「${a}」`).join('')}</p>}
              <p className="hint">文本框里已经是修改后的文案，可以直接再改。补充的内容应只来自你的照片描述，发布前仍请核对事实。</p>
              <div className="row gap">
                <button disabled={!!busy} onClick={() => (setText(enriched.before), setEnriched(null))} data-testid="enrich-undo">撤销修改</button>
                <button className="primary" disabled={!!busy} onClick={() => generate({ skipEnrich: true })} data-testid="enrich-continue">继续排版</button>
              </div>
            </div>
          )}
          {!live && !enrichAsk && !enriched && (
            <div className="modal-actions">
              <button onClick={onClose}>取消</button>
              <button className="primary" disabled={!text.trim() || !!busy} onClick={() => generate()} data-testid="generate">
                {busy || (kitMode ? '套用模板生成' : aiOn ? 'AI 设计三套方案' : '生成三套排版')}
              </button>
            </div>
          )}
          {writing && (
            <Suspense fallback={null}>
              <Copywriter onClose={() => setWriting(false)} onImport={setText} levels={kitMode ? kitLevels(kit) : 0} hasText={!!text.trim()} />
            </Suspense>
          )}
        </div>
      ) : (
        <div className="variants">
          <p className="hint">
            {kitMode
              ? `文案有 ${counts.map((c, i) => (c ? `${['一', '二', '三'][i]}级标题 ${c} 个` : '')).filter(Boolean).join('、') || '0 个标题'}，${images.length} 张照片。`
              : `识别到 ${outline.sections.length} 个章节、${outline.sections.reduce((n, s) => n + s.timeline.length, 0)} 个时间节点、${outline.sections.reduce((n, s) => n + s.quotes.length, 0)} 条引语、${images.length} 张图片。`}
            <button className="link" onClick={() => setOutline(null)}>← 返回修改</button>
          </p>
          {kitMode && (
            <>
              <h4 className="variants-title">
                模板套用
                <button disabled={!!busy} onClick={() => run(() => fillKit(parseCopy(text), lockedPlacements()), '套用中…')} data-testid="refill">{busy || (aiOn ? '重新安排照片' : '重新套用')}{lockedPlacements().length > 0 && '（保留锁定的照片组）'}</button>
              </h4>
              {tplDocs.length > 0 ? <div className="variant-grid">{tplDocs.map(card)}</div> : <p className="empty">{busy || '没有生成结果'}</p>}
              {tuning && tplDocs[0]?.trace && kitRun.current && (
                <BlockTuner
                  doc={tplDocs[0].doc}
                  trace={tplDocs[0].trace}
                  placements={kitRun.current.placements}
                  cands={cands}
                  choice={choice}
                  kit={kit}
                  ratios={kitRun.current.ratios}
                  locks={locks}
                  busy={busy}
                  onRole={tuneRole}
                  onLayout={tuneLayout}
                  onLock={toggleLock}
                  onShuffle={shuffle}
                />
              )}
            </>
          )}
          {aiOn && (
            <>
              <h4 className="variants-title">
                AI 设计方案 · {ai?.name}
                <span className="row gap">
                  <input className="hint-input" value={hint} placeholder="风格要求" onChange={(e) => setHint(e.target.value)} />
                  <button disabled={!!busy} onClick={() => run(() => designWithAi(outline), 'AI 设计中…')} data-testid="redesign">{busy || (aiDocs.length ? '重新设计' : '生成 AI 设计方案')}</button>
                </span>
              </h4>
              {aiDocs.length > 0 ? <div className="variant-grid">{aiDocs.map(card)}</div> : <p className="empty">{busy || '套用模板时不会自动生成 AI 设计方案，需要时点击右侧按钮'}</p>}
            </>
          )}
          <h4 className="variants-title">内置版式</h4>
          <div className="variant-grid">{builtin.map(card)}</div>
          <div className="modal-actions">
            <button disabled={!!busy} onClick={() => choose((tplDocs[0] ?? aiDocs[0] ?? builtin[0]).doc, [...tplDocs, ...aiDocs, ...builtin])}>全部保存为项目，并打开第一套</button>
          </div>
        </div>
      )}
    </Modal>
  )
}
