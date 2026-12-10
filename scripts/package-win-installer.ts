// Windows 安装程序：把便携版整个嵌进一个 exe，双击即可安装（不联网、不需要管理员权限）。
//
//   pnpm package:installer            先执行 pnpm package:win，再生成安装程序
//   pnpm package:installer --reuse   直接使用 release/ 里已有的便携版 zip
//
// 产物：release/XIUMI-AI-Studio-<版本>-Setup.exe
// 安装程序本身也是 Node 单文件应用（SEA）：入口 packaging/installer/main.ts，便携版 zip 作为 SEA 资源内嵌；
// 子系统改为 Windows 图形界面，运行时没有控制台窗口，界面用系统对话框。
import { execFileSync, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { build } from 'esbuild'
import { unzipSync } from 'fflate'
import { rcedit } from 'rcedit'
import sharp from 'sharp'

const require = createRequire(import.meta.url)
const ROOT = join(import.meta.dirname, '..')
const VERSION: string = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
const NODE_VERSION = '22.19.0'
const SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'
const NAME = `XIUMI-AI-Studio-${VERSION}-win-x64`
const RELEASE = join(ROOT, 'release')
const PORTABLE_ZIP = join(RELEASE, `${NAME}.zip`)
const SETUP = join(RELEASE, `XIUMI-AI-Studio-${VERSION}-Setup.exe`)
const WORK = join(ROOT, '.cache', 'installer-work')
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`
const step = (msg: string) => console.log(`\n▶ ${msg}`)

if (process.platform !== 'win32' || process.arch !== 'x64') {
  console.error('请在 Windows x64 上生成安装程序')
  process.exit(1)
}

if (!process.argv.includes('--reuse') || !existsSync(PORTABLE_ZIP)) {
  step('生成便携版（pnpm package:win）')
  execSync('pnpm package:win', { cwd: ROOT, stdio: 'inherit' })
}
if (!existsSync(PORTABLE_ZIP)) throw new Error(`找不到便携版：${PORTABLE_ZIP}`)

rmSync(WORK, { recursive: true, force: true })
mkdirSync(WORK, { recursive: true })

step('打包安装程序脚本（esbuild）')
const result = await build({
  entryPoints: [join(ROOT, 'packaging', 'installer', 'main.ts')],
  outfile: join(WORK, 'installer.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  define: { __XIUMI_VERSION__: JSON.stringify(VERSION) },
  legalComments: 'none',
  logLevel: 'warning',
})
if (result.errors.length) process.exit(1)

step('生成 SEA 资源（便携版 zip 内嵌）')
copyFileSync(PORTABLE_ZIP, join(WORK, 'payload.zip'))
writeFileSync(
  join(WORK, 'sea-config.json'),
  JSON.stringify({ main: 'installer.cjs', output: 'sea-prep.blob', disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false, assets: { 'payload.zip': 'payload.zip' } }),
)
// 与便携版使用同一个、已校验过 SHA-256 的 Node.js 运行时（pnpm package:win 下载到 .cache/）
const nodeZip = join(ROOT, '.cache', `node-v${NODE_VERSION}-win-x64.zip`)
if (!existsSync(nodeZip)) throw new Error(`缺少 ${nodeZip}：先执行一次 pnpm package:win`)
const prefix = `node-v${NODE_VERSION}-win-x64/`
const nodeExe = join(WORK, 'node.exe')
writeFileSync(nodeExe, unzipSync(readFileSync(nodeZip), { filter: (f) => f.name === `${prefix}node.exe` })[`${prefix}node.exe`])
execFileSync(nodeExe, ['--experimental-sea-config', 'sea-config.json'], { cwd: WORK, stdio: 'inherit' })

step('生成安装程序 exe')
// 图标与便携版一致
const svg = readFileSync(join(ROOT, 'packaging', 'icon.svg'))
const sizes = [16, 24, 32, 48, 64, 256]
const pngs = await Promise.all(sizes.map((s) => sharp(svg, { density: 384 }).resize(s, s).png().toBuffer()))
const head = Buffer.alloc(6 + 16 * sizes.length)
head.writeUInt16LE(0, 0)
head.writeUInt16LE(1, 2)
head.writeUInt16LE(sizes.length, 4)
let offset = head.length
sizes.forEach((s, i) => {
  const e = 6 + 16 * i
  head.writeUInt8(s >= 256 ? 0 : s, e)
  head.writeUInt8(s >= 256 ? 0 : s, e + 1)
  head.writeUInt16LE(1, e + 4)
  head.writeUInt16LE(32, e + 6)
  head.writeUInt32LE(pngs[i].length, e + 8)
  head.writeUInt32LE(offset, e + 12)
  offset += pngs[i].length
})
const ico = join(WORK, 'icon.ico')
writeFileSync(ico, Buffer.concat([head, ...pngs]))

rmSync(SETUP, { force: true })
copyFileSync(nodeExe, SETUP)
const winVersion = `${VERSION.replace(/[^\d.]/g, '')}.0`.split('.').slice(0, 4).join('.')
await rcedit(SETUP, {
  icon: ico,
  'file-version': winVersion,
  'product-version': winVersion,
  'version-string': {
    ProductName: 'XIUMI AI Studio',
    FileDescription: 'XIUMI AI Studio 安装程序',
    CompanyName: 'XIUMI AI Studio',
    InternalFilename: 'XIUMI AI Studio Setup',
    OriginalFilename: `XIUMI-AI-Studio-${VERSION}-Setup.exe`,
    LegalCopyright: `Node.js ${NODE_VERSION} runtime © OpenJS Foundation and contributors (MIT)`,
  },
})
const { inject } = require('postject') as { inject: (file: string, name: string, data: Buffer, opts: { sentinelFuse: string }) => Promise<void> }
await inject(SETUP, 'NODE_SEA_BLOB', readFileSync(join(WORK, 'sea-prep.blob')), { sentinelFuse: SEA_FUSE })

// 子系统改为 Windows 图形界面（2）：双击时不出现黑色控制台窗口
const exe = readFileSync(SETUP)
const pe = exe.readUInt32LE(0x3c)
if (exe.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('不是有效的 PE 文件')
const subsystem = pe + 4 + 20 + 68
if (exe.readUInt16LE(subsystem) !== 3) throw new Error(`意外的子系统值 ${exe.readUInt16LE(subsystem)}`)
exe.writeUInt16LE(2, subsystem)
writeFileSync(SETUP, exe)

rmSync(WORK, { recursive: true, force: true })
const sum = createHash('sha256').update(readFileSync(SETUP)).digest('hex')
const sums = join(RELEASE, 'SHA256SUMS.txt')
const lines = (existsSync(sums) ? readFileSync(sums, 'utf8') : '').split('\n').filter((l) => l.trim() && !l.endsWith('-Setup.exe'))
writeFileSync(sums, [...lines, `${sum}  XIUMI-AI-Studio-${VERSION}-Setup.exe`].join('\n') + '\n')
console.log(`\n完成：${SETUP}（${mb(statSync(SETUP).size)}）\n${sum}`)
