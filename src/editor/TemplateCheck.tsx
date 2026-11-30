// 模板体检：选模板之前先看这套模板缺哪些模块、套用后会不会留下原推文的示例文字和照片、和这篇推文合不合适。
import { useMemo } from 'react'
import { assemble, autoPlace, kitLevels, layoutsFor, type Kit } from '../core/assemble'
import type { LibraryComponent } from '../core/components'
import { copyLevels, type Copy } from '../core/copy'
import { kitNeeds, needMet, unresolvedNeeds, type KitNeed } from '../core/kitMatch'
import type { PhotoUnit } from '../core/photoPlan'
import { roleDef, type RoleId } from '../core/roles'
import { copyTexts, findSamples, FIT_TEXT, fitLevel, sampleSources, templatePhotosLeft, type FitLevel, type Sample, type SampleChoice } from '../core/templateCheck'
import type { ImageRef } from '../core/types'
import type { Template } from './api'
import { chosenOf, kitCandidates, resolveKit, type Candidate, type KitChoice } from './KitPicker'
import { recallKit } from './kitRecall'
import { Modal } from './Modal'
import { themeOf } from './TemplateModules'

export interface Fit {
  met: number
  total: number
  level: FitLevel
}

export interface SoloKit {
  cands: Candidate[]
  choice: KitChoice
  kit: Kit
  recalled: RoleId[]
}

/** 只用这一套模板（加上记住的选择）时用到的候选和模块。要解析模板的每个模块，结果应缓存 */
export function soloKit(t: Template, comps: LibraryComponent[]): SoloKit {
  const own = kitCandidates([t], [t.id], [], [])
  const r = recallKit(t, own, comps)
  const cands = [...own, ...r.extra]
  return { cands, choice: r.choice, kit: resolveKit(cands, r.choice), recalled: r.roles }
}

/** 适合度（选模板前在模板旁边显示）：文案要用的模块，这套模板有几个 */
export function fitOf(solo: SoloKit, needs: KitNeed[]): Fit | null {
  if (!needs.length) return null
  const met = needs.filter((n) => needMet(n, solo.kit) || solo.choice[n.role] === 'none').length
  return { met, total: needs.length, level: fitLevel(met, needs.length) }
}

export interface TemplateReport {
  needs: KitNeed[]
  cands: Candidate[]
  choice: KitChoice
  kit: Kit
  missing: KitNeed[]
  recalled: RoleId[]
  samples: Sample[]
  photosLeft: number
  levels: { copy: number; kit: number }
  /** 没有对应版式的照片组（张数） */
  noLayout: number[]
  fit: Fit | null
}

export function checkTemplate(t: Template, ctx: { copy: Copy; units: PhotoUnit[]; images: ImageRef[]; captions: string[]; comps: LibraryComponent[]; solo?: SoloKit }): TemplateReport {
  const { cands, choice, kit, recalled } = ctx.solo ?? soloKit(t, ctx.comps)
  const needs = kitNeeds(ctx.copy, ctx.units)
  const missing = unresolvedNeeds(needs, kit, choice)
  const r = assemble(ctx.copy, kit, ctx.images, autoPlace(ctx.copy, ctx.units.map((u) => u.photos)), { captions: ctx.captions, theme: themeOf(t) })
  return {
    needs,
    cands,
    choice,
    kit,
    missing,
    recalled,
    samples: findSamples(r.doc.blocks, sampleSources(kit), copyTexts(ctx.copy, ctx.captions)),
    photosLeft: templatePhotosLeft(r.doc.blocks, kit),
    levels: { copy: copyLevels(ctx.copy), kit: kitLevels(kit) },
    noLayout: ctx.units.filter((u) => u.photos.length > 1 && !layoutsFor(kit, u.photos.length).length).map((u) => u.photos.length),
    fit: needs.length ? { met: needs.length - missing.length, total: needs.length, level: fitLevel(needs.length - missing.length, needs.length) } : null,
  }
}

/** 示例文字列表：勾选的会在套用时清掉 */
export function SampleList({ samples, choice, onToggle }: { samples: Sample[]; choice: SampleChoice; onToggle: (s: Sample, clear: boolean) => void }) {
  return (
    <ul className="sample-list" data-testid="sample-list">
      {samples.map((s) => {
        const clear = (choice[s.text] ?? (s.keep ? 'keep' : 'clear')) === 'clear'
        return (
          <li key={s.text} className={clear ? 'clear' : ''} data-testid="sample">
            <label className="check">
              <input type="checkbox" checked={clear} onChange={(e) => onToggle(s, e.target.checked)} data-testid="sample-clear" />
              <span className="sample-text">{s.text}</span>
            </label>
            <small>
              {roleDef(s.role).name}
              {s.count > 1 && ` · ${s.count} 处`} · {choice[s.text] ? (clear ? '你选了清掉' : '你选了保留') : s.why}
            </small>
          </li>
        )
      })}
    </ul>
  )
}

export function TemplateCheck(props: {
  template: Template
  copy: Copy
  units: PhotoUnit[]
  images: ImageRef[]
  captions: string[]
  comps: LibraryComponent[]
  /** 已经算好的模块（缓存） */
  solo?: SoloKit
  picked: boolean
  sampleChoice: SampleChoice
  onSample: (s: Sample, clear: boolean) => void
  onPick: () => void
  onClose: () => void
}) {
  const { template: t, copy, units, images, captions, comps, solo } = props
  const r = useMemo(() => checkTemplate(t, { copy, units, images, captions, comps, solo }), [t, copy, units, images, captions, comps, solo])
  const hasCopy = r.needs.length > 0
  return (
    <Modal title={`模板体检 · ${t.name}`} onClose={props.onClose} width={880}>
      <div className="template-check" data-testid="template-check">
        {hasCopy && r.fit ? (
          <p className={`fit-verdict fit-${r.fit.level}`} data-testid="fit-verdict">
            <b>{FIT_TEXT[r.fit.level]}</b>
            <small>文案要用 {r.fit.total} 种模块，这套模板有 {r.fit.met} 种</small>
          </p>
        ) : (
          <p className="hint">先在文本框里粘贴文案，体检才能判断这套模板和这篇推文合不合适、套用后会留下哪些示例文字。</p>
        )}
        {r.recalled.length > 0 && <p className="hint">已按你上次在这个模板上的选择计算：{r.recalled.map((x) => `「${roleDef(x).name}」`).join('')}。</p>}

        {hasCopy && (
          <>
            <h5>这篇推文要用的模块</h5>
            <table className="kit-table">
              <tbody>
                {r.needs.map((n) => {
                  const met = needMet(n, r.kit)
                  const role = n.role === 'body' && !r.kit.body ? 'container' : n.role
                  const c = met ? chosenOf(r.cands, r.choice, role) : undefined
                  const off = !met && r.choice[n.role] === 'none'
                  return (
                    <tr key={n.role} className={met || off ? '' : 'missing'} data-testid={`check-need-${n.role}`}>
                      <th>{roleDef(n.role).name}<small> · {n.reason}</small></th>
                      <td>{met && c ? <span className="ok">✓ {c.label}</span> : off ? <span className="hint">你上次选了不使用，{n.fallback}</span> : <span><b>缺少</b>，不补的话会{n.fallback}</span>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {r.levels.copy > r.levels.kit && <p className="warn">文案有 {r.levels.copy} 级标题，这套模板只有 {r.levels.kit} 级标题模块，多出的级别要改为加粗正文或补上标题模块。</p>}
            {r.noLayout.length > 0 && <p className="warn">{[...new Set(r.noLayout)].map((n) => `${n} 张一组`).join('、')}的照片在这套模板里没有对应版式，会逐张排列。</p>}

            <h5>
              模板原有的示例文字
              <small data-testid="check-samples">{r.samples.length ? `套用后还会留下 ${r.samples.length} 句，勾选的会自动清掉` : '套用后不会留下原推文的文字'}</small>
            </h5>
            {r.samples.length > 0 && (
              <>
                <SampleList samples={r.samples} choice={props.sampleChoice} onToggle={props.onSample} />
                <p className="hint">清掉只删这一行文字，模块的底色、边框和装饰不变。你的选择会记在这个模板上，下次沿用。</p>
              </>
            )}
            {r.photosLeft > 0 && <p className="warn" data-testid="check-photos">套用后还会留下 {r.photosLeft} 张模板原来的照片（在原样使用的装饰、分割模块里），生成后请换成自己的照片或删掉。</p>}
          </>
        )}
      </div>
      <div className="modal-actions">
        <button onClick={props.onClose}>关闭</button>
        {!props.picked && <button className="primary" onClick={props.onPick} data-testid="check-pick">选用这套模板</button>}
      </div>
    </Modal>
  )
}
