import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import { copyDir } from './fsutil'

class MissingRuntimeDependencyError extends Error {}

function packageDir(name: string, from: string): string {
  let dir = from
  for (;;) {
    const candidate = join(dir, 'node_modules', ...name.split('/'))
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
    const sibling = join(dir, ...name.split('/'))
    if (dir.endsWith(`${sep}node_modules`) && existsSync(join(sibling, 'package.json'))) return realpathSync(sibling)
    const parent = dirname(dir)
    if (parent === dir) throw new MissingRuntimeDependencyError(`Missing runtime dependency: ${name}`)
    dir = parent
  }
}

/** One installed package instance, identified by its real directory (pnpm keeps one per name@version+peers). */
export interface DependencyNode {
  dir: string
  name: string
  version: string
  /** dependency name → real directory it resolves to from this package */
  dependencies: Map<string, string>
}

export interface RuntimeDependencyOptions {
  /** Return false to leave a package (and everything only it needs) out, e.g. other platforms' native binaries. */
  include?: (name: string) => boolean
}

const MAX_PACKAGES = 5000

/** Resolve the full runtime graph (dependencies + installed optionalDependencies) reachable from `names`. */
export function collectDependencyGraph(names: string[], from: string, options: RuntimeDependencyOptions = {}) {
  const include = options.include ?? (() => true)
  const nodes = new Map<string, DependencyNode>()
  const roots = new Map<string, string>()
  const visit = (dir: string): void => {
    if (nodes.has(dir)) return
    if (nodes.size >= MAX_PACKAGES) throw new Error('Runtime dependency graph exceeds safe packaging limits')
    const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      name: string; version: string; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string>
    }
    const node: DependencyNode = { dir, name: meta.name, version: meta.version, dependencies: new Map() }
    nodes.set(dir, node)
    for (const dependency of Object.keys(meta.dependencies ?? {}).sort()) {
      if (!include(dependency)) continue
      node.dependencies.set(dependency, packageDir(dependency, dir))
    }
    for (const optional of Object.keys(meta.optionalDependencies ?? {}).sort()) {
      if (!include(optional) || node.dependencies.has(optional)) continue
      try { node.dependencies.set(optional, packageDir(optional, dir)) } catch (error) {
        // Missing platform optional packages are expected; other resolution errors are not hidden.
        if (!(error instanceof MissingRuntimeDependencyError)) throw error
      }
    }
    for (const target of node.dependencies.values()) visit(target)
  }
  for (const name of names) {
    const dir = packageDir(name, from)
    roots.set(name, dir)
    visit(dir)
  }
  return { nodes, roots }
}

/** A directory in the output tree: the top-level node_modules (node = null) or a placed package. */
interface Location {
  node: string | null
  /** Folder name the package is placed under (its dependency name; may differ from package.json name for aliases). */
  name: string
  parent: Location | null
  children: Map<string, Location>
  /** Names that some package below looked up through this node_modules and found higher up, with the dir found. */
  passthrough: Map<string, string>
}

export interface Placement {
  /** Path relative to the destination node_modules, '/'-separated, e.g. `a/node_modules/b`. */
  path: string
  dir: string
  name: string
}

const pathOf = (loc: Location): string[] =>
  loc.parent ? [...pathOf(loc.parent), ...(loc.parent.parent ? ['node_modules'] : []), loc.name] : []

/**
 * Decide where every package goes, npm style: as high as possible, nested only on a version conflict.
 * Breadth-first with sorted names, so the result does not depend on discovery order.
 * A package is never placed where it would shadow a lookup an already placed package makes through that
 * folder, so Node resolves every dependency to exactly the instance it resolved to in the source tree.
 */
export function planHoistedLayout(graph: ReturnType<typeof collectDependencyGraph>): Placement[] {
  const root: Location = { node: null, name: '', parent: null, children: new Map(), passthrough: new Map() }
  const placed: Location[] = []
  const queue: Location[] = []
  const place = (at: Location, name: string, dir: string) => {
    const loc: Location = { node: dir, name, parent: at, children: new Map(), passthrough: new Map() }
    at.children.set(name, loc)
    placed.push(loc)
    queue.push(loc)
  }
  for (const [name, dir] of [...graph.roots].sort(([a], [b]) => a.localeCompare(b))) place(root, name, dir)
  while (queue.length) {
    const from = queue.shift()!
    const deps = graph.nodes.get(from.node!)!.dependencies
    for (const [name, dir] of [...deps].sort(([a], [b]) => a.localeCompare(b))) {
      const passed: Location[] = []
      let highest: Location | null = null
      let found = false
      for (let cur: Location | null = from; cur; cur = cur.parent) {
        const existing = cur.children.get(name)
        if (existing) { found = existing.node === dir; break }
        const through = cur.passthrough.get(name)
        if (through !== undefined && through !== dir) break
        highest = cur
        passed.push(cur)
      }
      if (found) {
        for (const loc of passed) loc.passthrough.set(name, dir)
        continue
      }
      if (!highest) throw new Error(`Cannot place ${name} for ${pathOf(from).join('/')} without shadowing another version`)
      for (const loc of passed) { if (loc === highest) break; loc.passthrough.set(name, dir) }
      place(highest, name, dir)
    }
  }
  verifyLayout(root, placed, graph)
  return placed.map((loc) => ({ path: pathOf(loc).join('/'), dir: loc.node!, name: loc.name }))
}

/** Simulate Node's lookup from every placed package and confirm each dependency resolves to the planned instance. */
function verifyLayout(root: Location, placed: Location[], graph: ReturnType<typeof collectDependencyGraph>) {
  for (const [name, dir] of graph.roots) if (root.children.get(name)?.node !== dir) throw new Error(`Runtime root ${name} not at top level`)
  for (const loc of placed) {
    for (const [name, dir] of graph.nodes.get(loc.node!)!.dependencies) {
      let hit: Location | undefined
      for (let cur: Location | null = loc; cur && !hit; cur = cur.parent) hit = cur.children.get(name)
      if (hit?.node !== dir) throw new Error(`Runtime layout broken: ${pathOf(loc).join('/')} would load the wrong ${name}`)
    }
  }
}

/** Copy runtime packages into `destination` (a node_modules folder), hoisted and deduplicated. Returns the package names copied. */
export function copyRuntimeDependencies(names: string[], from: string, destination: string, options: RuntimeDependencyOptions = {}): Set<string> {
  if (basename(destination) !== 'node_modules') throw new Error('Runtime destination must be a node_modules directory')
  const layout = planHoistedLayout(collectDependencyGraph(names, from, options))
  const copied = new Set<string>()
  for (const { path, dir, name } of layout) {
    const target = join(destination, ...path.split('/'))
    mkdirSync(target, { recursive: true })
    copyDir(dir, target, new Set(['node_modules', '.git']))
    copied.add(name)
  }
  return copied
}
