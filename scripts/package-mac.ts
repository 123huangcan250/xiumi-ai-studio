// macOS 应用：生成 release/XIUMI-AI-Studio-<版本>-mac.zip，里面是「XIUMI AI Studio.app」（Apple 芯片和 Intel 通用）。
//
//   pnpm package:mac            先执行 pnpm package:win 生成与平台无关的程序文件，再组装 Mac 应用
//   pnpm package:mac --reuse   直接使用 release/ 里已有的便携版程序文件
//
// 可以在 Windows 上生成（不需要 Mac）。应用结构：
//   Contents/Info.plist
//   Contents/MacOS/XIUMI AI Studio     启动脚本：按 CPU 选 Node.js 运行时，后台启动服务并打开浏览器
//   Contents/Resources/icon.icns
//   Contents/Resources/node/arm64/node Node.js 官方运行时（Apple 芯片，官方签名，未改动）
//   Contents/Resources/node/x64/node   Node.js 官方运行时（Intel）
//   Contents/Resources/app/            服务端、前端、样例、许可，以及 macOS 版 sharp 原生库
//
// 没有 Apple 开发者签名：第一次打开要在“系统设置 → 隐私与安全性”里点“仍要打开”（使用说明里写明）。
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { Zip, ZipDeflate } from 'fflate'
import sharp from 'sharp'
import { copyRuntimeDependencies } from './runtimeDependencies'

const ROOT = join(import.meta.dirname, '..')
const VERSION: string = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
const NODE_VERSION = '22.19.0'
/** Node.js 官方 SHASUMS256.txt 中的校验值 */
const NODE_SHA256: Record<'arm64' | 'x64', string> = {
  arm64: 'c59006db713c770d6ec63ae16cb3edc11f49ee093b5c415d667bb4f436c6526d',
  x64: '3cfed4795cd97277559763c5f56e711852d2cc2420bda1cea30c8aa9ac77ce0c',
}
const NODE_MIRRORS = ['https://nodejs.org/dist', 'https://registry.npmmirror.com/-/binary/node']
const APP_NAME = 'XIUMI AI Studio'
const BUNDLE_ID = 'io.github.xiumi-ai-studio'
const RELEASE = join(ROOT, 'release')
const WIN_APP = join(RELEASE, `XIUMI-AI-Studio-${VERSION}-win-x64`, 'app')
const NAME = `XIUMI-AI-Studio-${VERSION}-mac`
const OUT = join(RELEASE, NAME)
const APP = join(OUT, `${APP_NAME}.app`)
const CONTENTS = join(APP, 'Contents')
const RES = join(CONTENTS, 'Resources')
const WORK = join(ROOT, '.cache', 'mac-work')
const sha256 = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`
const step = (msg: string) => console.log(`\n▶ ${msg}`)

if (!process.argv.includes('--reuse') || !existsSync(join(WIN_APP, 'server.cjs'))) {
  step('生成平台无关的程序文件（pnpm package:win）')
  execSync('pnpm package:win', { cwd: ROOT, stdio: 'inherit' })
}

rmSync(OUT, { recursive: true, force: true })
rmSync(`${OUT}.zip`, { force: true })
rmSync(WORK, { recursive: true, force: true })
mkdirSync(join(CONTENTS, 'MacOS'), { recursive: true })
mkdirSync(RES, { recursive: true })
mkdirSync(WORK, { recursive: true })

// ---------- 1. 程序文件（与 Windows 版相同的服务端、前端、样例、许可） ----------
step('复制服务端、前端、样例与许可')
for (const item of ['server.cjs', 'dist', 'samples', 'licenses', 'version.json']) cpSync(join(WIN_APP, item), join(RES, 'app', item), { recursive: true })
cpSync(join(ROOT, 'THIRD_PARTY_NOTICES.md'), join(RES, 'THIRD_PARTY_NOTICES.md'))

// ---------- 2. sharp（macOS 原生库）与 DOM 运行时 ----------
step('复制 macOS 版 sharp 与 DOM 运行时依赖')
const modules = join(RES, 'app', 'node_modules')
copyRuntimeDependencies(['sharp', 'isomorphic-dompurify'], ROOT, modules)
// sharp 的可选依赖里各平台原生库都有：只保留 macOS 两种 CPU 的
const imgDir = join(modules, 'sharp', 'node_modules', '@img')
const keep = ['sharp-darwin-arm64', 'sharp-darwin-x64', 'sharp-libvips-darwin-arm64', 'sharp-libvips-darwin-x64', 'colour']
for (const name of existsSync(imgDir) ? readdirSync(imgDir) : []) if (!keep.includes(name)) rmSync(join(imgDir, name), { recursive: true, force: true })
for (const name of keep.slice(0, 4)) if (!existsSync(join(imgDir, name, 'package.json'))) throw new Error(`缺少 @img/${name}：执行 pnpm install（需要安装各平台的 sharp 原生库）`)

// ---------- 3. Node.js 运行时（两种 CPU） ----------
for (const arch of ['arm64', 'x64'] as const) {
  step(`准备 Node.js ${NODE_VERSION} macOS ${arch} 运行时`)
  const file = `node-v${NODE_VERSION}-darwin-${arch}.tar.gz`
  const cache = join(ROOT, '.cache', file)
  let buf: Buffer | null = existsSync(cache) ? readFileSync(cache) : null
  if (buf && sha256(buf) !== NODE_SHA256[arch]) buf = null
  for (const mirror of NODE_MIRRORS) {
    if (buf) break
    const url = `${mirror}/v${NODE_VERSION}/${file}`
    try {
      console.log(`  下载 ${url}`)
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const got = Buffer.from(await res.arrayBuffer())
      if (sha256(got) !== NODE_SHA256[arch]) throw new Error('SHA-256 不一致')
      mkdirSync(join(ROOT, '.cache'), { recursive: true })
      writeFileSync(cache, got)
      buf = got
    } catch (e) {
      console.warn(`  失败：${(e as Error).message}`)
    }
  }
  if (!buf) throw new Error(`无法获取 ${file}`)
  console.log(`  SHA-256 已校验 ${NODE_SHA256[arch].slice(0, 16)}…`)
  // 只取出 node 可执行文件和许可（自己读 tar，不依赖系统的 tar 命令）
  const dir = `node-v${NODE_VERSION}-darwin-${arch}`
  const files = readTar(gunzipSync(buf), [`${dir}/bin/node`, `${dir}/LICENSE`])
  mkdirSync(join(RES, 'node', arch), { recursive: true })
  writeFileSync(join(RES, 'node', arch, 'node'), files[`${dir}/bin/node`])
  writeFileSync(join(RES, 'node', arch, 'LICENSE'), files[`${dir}/LICENSE`])
}

/** 从 tar 包里取出指定的几个普通文件（ustar 格式；不需要的条目跳过） */
function readTar(tar: Buffer, wanted: string[]): Record<string, Buffer> {
  const out: Record<string, Buffer> = {}
  const str = (from: number, len: number) => tar.toString('utf8', from, from + len).replace(/\0.*$/s, '')
  let longName = ''
  for (let at = 0; at + 512 <= tar.length; ) {
    if (tar.subarray(at, at + 512).every((b) => b === 0)) break
    const size = parseInt(str(at + 124, 12).trim() || '0', 8)
    const type = String.fromCharCode(tar[at + 156] || 48)
    const prefix = str(at + 345, 155)
    const name = longName || (prefix ? `${prefix}/${str(at, 100)}` : str(at, 100))
    longName = ''
    const data = tar.subarray(at + 512, at + 512 + size)
    if (type === 'L') longName = data.toString('utf8').replace(/\0.*$/s, '')
    else if (type === 'x') {
      const path = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1]
      if (path) longName = path
    } else if ((type === '0' || type === '7') && wanted.includes(name)) out[name] = Buffer.from(data)
    at += 512 + Math.ceil(size / 512) * 512
  }
  for (const w of wanted) if (!out[w]) throw new Error(`tar 包里缺少 ${w}`)
  return out
}

// ---------- 4. 图标 ----------
step('生成图标（icns）')
const svg = readFileSync(join(ROOT, 'packaging', 'icon.svg'))
// icns 的条目类型与像素尺寸；条目内容直接用 PNG
const icnsTypes: [string, number][] = [['ic11', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]]
const entries = await Promise.all(icnsTypes.map(async ([type, size]) => {
  const png = await sharp(svg, { density: 1024 }).resize(size, size).png().toBuffer()
  const head = Buffer.alloc(8)
  head.write(type, 0, 'latin1')
  head.writeUInt32BE(png.length + 8, 4)
  return Buffer.concat([head, png])
}))
const body = Buffer.concat(entries)
const icnsHead = Buffer.alloc(8)
icnsHead.write('icns', 0, 'latin1')
icnsHead.writeUInt32BE(body.length + 8, 4)
writeFileSync(join(RES, 'icon.icns'), Buffer.concat([icnsHead, body]))

// ---------- 5. Info.plist 与启动脚本 ----------
step('写入 Info.plist 与启动脚本')
const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${APP_NAME}</string>
  <key>CFBundleDisplayName</key><string>${APP_NAME}</string>
  <key>CFBundleIdentifier</key><string>${BUNDLE_ID}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>${APP_NAME}</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleDevelopmentRegion</key><string>zh_CN</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>Node.js ${NODE_VERSION} runtime © OpenJS Foundation and contributors (MIT)</string>
</dict>
</plist>
`
writeFileSync(join(CONTENTS, 'Info.plist'), plist)
writeFileSync(join(CONTENTS, 'PkgInfo'), 'APPL????')

// 启动脚本：服务在后台运行（关闭方式：编辑器右上角「⏻ 退出」），启动器确认启动成功后立即结束，
// 所以再次双击应用时会重新运行启动器，由程序发现已有实例并直接打开页面。启动失败时弹窗显示日志末尾。
const launcher = `#!/bin/sh
# ${APP_NAME} 启动器（打包时生成）
RES="$(cd "$(dirname "$0")/../Resources" && pwd)"
case "$(uname -m)" in
  arm64) NODE="$RES/node/arm64/node" ;;
  *) NODE="$RES/node/x64/node" ;;
esac
DATA="\${XIUMI_DATA_DIR:-$HOME/Library/Application Support/${APP_NAME}}"
mkdir -p "$DATA/logs"
OUT="$DATA/logs/launcher.log"
export XIUMI_PACKAGED=1 XIUMI_RESOURCES="$RES/app" XIUMI_NO_PAUSE=1
nohup "$NODE" "$RES/app/server.cjs" >"$OUT" 2>&1 </dev/null &
PID=$!
i=0
while [ $i -lt 120 ]; do
  if ! kill -0 $PID 2>/dev/null; then
    wait $PID
    [ $? -eq 0 ] && exit 0
    MSG=$(tail -n 8 "$OUT" | tr '"\\\\' "''")
    osascript -e "display alert \\"${APP_NAME} 启动失败\\" message \\"$MSG

完整日志：$OUT\\" as critical" >/dev/null 2>&1
    exit 1
  fi
  grep -q "已启动：" "$OUT" 2>/dev/null && exit 0
  sleep 0.5
  i=$((i + 1))
done
exit 0
`
writeFileSync(join(CONTENTS, 'MacOS', APP_NAME), launcher.replace(/\r\n/g, '\n'))

const guide = readFileSync(join(ROOT, 'packaging', '使用说明-Mac.txt'), 'utf8').replaceAll('{{VERSION}}', VERSION)
writeFileSync(join(OUT, '使用说明.txt'), guide)

// ---------- 6. zip（保留可执行权限） ----------
step('压缩为 zip')
function listFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)]))
}
const executables = new Set([join(CONTENTS, 'MacOS', APP_NAME), join(RES, 'node', 'arm64', 'node'), join(RES, 'node', 'x64', 'node')])
const zipPath = `${OUT}.zip`
await new Promise<void>((resolve, reject) => {
  const ws = createWriteStream(zipPath)
  const zip = new Zip((err, chunk, final) => {
    if (err) return reject(err)
    ws.write(chunk)
    if (final) ws.end(resolve)
  })
  for (const file of listFiles(OUT)) {
    const name = relative(OUT, file).split(sep).join('/')
    // 外部属性高 16 位是 Unix 权限；os = 3 表示 Unix，macOS 的“归档实用工具”据此恢复可执行权限
    const mode = executables.has(file) || /\.(node|dylib)$/.test(file) ? 0o100755 : 0o100644
    const f = new ZipDeflate(name, { level: 6 })
    f.os = 3
    f.attrs = (mode << 16) >>> 0
    zip.add(f)
    f.push(readFileSync(file), true)
  }
  zip.end()
})

const zipBuf = readFileSync(zipPath)
const appSize = listFiles(APP).reduce((n, f) => n + statSync(f).size, 0)
const sums = join(RELEASE, 'SHA256SUMS.txt')
const lines = (existsSync(sums) ? readFileSync(sums, 'utf8') : '').split('\n').filter((l) => l.trim() && !l.endsWith(`${NAME}.zip`))
writeFileSync(sums, [...lines, `${sha256(zipBuf)}  ${NAME}.zip`].join('\n') + '\n')
rmSync(WORK, { recursive: true, force: true })
console.log(`\n完成：
  应用 ${APP}（${mb(appSize)}）
  zip  ${zipPath}（${mb(zipBuf.length)}）`)
