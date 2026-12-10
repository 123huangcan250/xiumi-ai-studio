// XIUMI AI Studio 安装程序（打包成 XIUMI-AI-Studio-<版本>-Setup.exe，见 scripts/package-win-installer.ts）。
// 程序文件全部内嵌在安装程序里（SEA 资源 payload.zip），安装时不联网、不需要管理员权限：
//   - 安装到 %LOCALAPPDATA%\Programs\XIUMI AI Studio（只装给当前用户）
//   - 开始菜单和桌面快捷方式
//   - 在“设置 → 应用”里登记，可以从那里卸载（卸载不删除用户数据）
// 界面用系统自带的对话框（PowerShell + Windows Forms），没有控制台窗口。
//
// 命令行参数（测试、静默安装用）：--dir <目录>  --quiet（不弹窗、不启动）  --no-shortcuts  --no-register
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, normalize, sep } from 'node:path'
import { getAsset } from 'node:sea'
import { unzipSync } from 'fflate'

declare const __XIUMI_VERSION__: string
const VERSION = __XIUMI_VERSION__
const APP = 'XIUMI AI Studio'
const EXE_NAME = `${APP}.exe`
const REG_KEY = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${APP}`
const LOG = join(tmpdir(), 'XIUMI-AI-Studio-setup.log')

const args = process.argv.slice(2)
const flag = (n: string) => args.includes(n)
const opt = (n: string) => {
  const i = args.indexOf(n)
  return i >= 0 ? args[i + 1] : undefined
}
const QUIET = flag('--quiet')
const log = (msg: string) => {
  try {
    appendFileSync(LOG, `[${new Date().toISOString()}] ${msg}\r\n`)
  } catch {
    /* 日志写不了不影响安装 */
  }
}

// ---------- 对话框 ----------

/** 运行一段 PowerShell（中文通过环境变量传入，避免引号转义问题），返回它的输出 */
function ps(script: string, env: Record<string, string> = {}): string {
  const encoded = Buffer.from(`$ProgressPreference='SilentlyContinue'\n${script}`, 'utf16le').toString('base64')
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    windowsHide: true,
  }).trim()
}

type Buttons = 'OK' | 'YesNo' | 'RetryCancel' | 'OKCancel'
type Icon = 'Information' | 'Question' | 'Warning' | 'Error'
function dialog(text: string, buttons: Buttons = 'OK', icon: Icon = 'Information'): string {
  if (QUIET) return buttons === 'YesNo' ? 'Yes' : buttons === 'RetryCancel' ? 'Cancel' : 'OK'
  return ps(
    `Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$r = [System.Windows.Forms.MessageBox]::Show($env:XIUMI_MSG, $env:XIUMI_TITLE, '${buttons}', '${icon}')
[Console]::Out.Write([string]$r)`,
    { XIUMI_MSG: text, XIUMI_TITLE: `${APP} ${VERSION} 安装` },
  )
}

/** 安装过程中显示的“正在安装”小窗（不阻塞，装完后关掉） */
function busyWindow(text: string): ChildProcess | null {
  if (QUIET) return null
  const script = `Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$f = New-Object System.Windows.Forms.Form
$f.Text = $env:XIUMI_TITLE; $f.Width = 420; $f.Height = 140; $f.StartPosition = 'CenterScreen'
$f.FormBorderStyle = 'FixedDialog'; $f.ControlBox = $false; $f.TopMost = $true
$l = New-Object System.Windows.Forms.Label; $l.Text = $env:XIUMI_MSG; $l.AutoSize = $true; $l.Top = 18; $l.Left = 20
$p = New-Object System.Windows.Forms.ProgressBar; $p.Style = 'Marquee'; $p.Top = 50; $p.Left = 20; $p.Width = 360
$f.Controls.Add($l); $f.Controls.Add($p); [void]$f.ShowDialog()`
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    env: { ...process.env, XIUMI_MSG: text, XIUMI_TITLE: `${APP} ${VERSION} 安装` },
    stdio: 'ignore',
    windowsHide: true,
  })
  child.on('error', () => {})
  return child
}

// ---------- 安装 ----------

function defaultDir(): string {
  const base = process.env.LOCALAPPDATA || join(process.env.USERPROFILE ?? tmpdir(), 'AppData', 'Local')
  return join(base, 'Programs', APP)
}

/** 程序正在运行时 exe 被占用，改名会失败 */
function exeBusy(dir: string): boolean {
  const exe = join(dir, EXE_NAME)
  if (!existsSync(exe)) return false
  const probe = `${exe}.update-check`
  try {
    renameSync(exe, probe)
    renameSync(probe, exe)
    return false
  } catch {
    return true
  }
}

function dirSizeKb(dir: string): number {
  let n = 0
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else n += statSync(p).size
    }
  }
  walk(dir)
  return Math.round(n / 1024)
}

function extract(zip: Uint8Array, dir: string) {
  const files = unzipSync(zip)
  const names = Object.keys(files)
  // 压缩包里最外层是 XIUMI-AI-Studio-<版本>-win-x64/ 文件夹，安装时去掉这一层
  const top = names[0]?.split('/')[0] ?? ''
  const strip = names.every((n) => n.startsWith(`${top}/`)) ? top.length + 1 : 0
  const root = normalize(dir) + sep
  for (const name of names) {
    const rel = name.slice(strip)
    if (!rel || rel.endsWith('/')) continue
    const target = normalize(join(dir, rel))
    if (!target.startsWith(root)) throw new Error(`安装包里有不安全的路径：${name}`)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, files[name])
  }
  return names.length
}

/** 卸载脚本：删除快捷方式、登记信息和程序文件夹；用户数据（项目、素材、设置）保留 */
function uninstallScript(dir: string): string {
  return `${String.fromCharCode(0xfeff)}# ${APP} 卸载程序（安装时生成）。不会删除用户数据：%LOCALAPPDATA%\\${APP}
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
$dir = '${dir.replace(/'/g, "''")}'
$title = '${APP} 卸载'
$r = [System.Windows.Forms.MessageBox]::Show("确定要卸载 ${APP} 吗？\`n\`n你的项目、素材和设置保存在 %LOCALAPPDATA%\\${APP}，卸载后仍会保留。", $title, 'YesNo', 'Question')
if ($r -ne 'Yes') { exit 0 }
$exe = Join-Path $dir '${EXE_NAME}'
Get-Process | Where-Object { $_.Path -eq $exe } | ForEach-Object {
  [void][System.Windows.Forms.MessageBox]::Show('${APP} 正在运行，请先关闭它的黑色窗口，然后再卸载。', $title, 'OK', 'Warning')
  exit 1
}
$lnk = '${APP}.lnk'
Remove-Item (Join-Path ([Environment]::GetFolderPath('Programs')) $lnk) -Force
Remove-Item (Join-Path ([Environment]::GetFolderPath('Desktop')) $lnk) -Force
Remove-Item 'Registry::HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${APP}' -Recurse -Force
Set-Location $env:TEMP
# 依赖目录层级很深，可能超过 260 字符：用带 \\\\?\\ 前缀的 rd 删除，不受路径长度限制
cmd.exe /d /c "rd /s /q \`"\\\\?\\$dir\`""
[void][System.Windows.Forms.MessageBox]::Show('${APP} 已卸载。你的数据仍保存在 %LOCALAPPDATA%\\${APP}，不需要时可以手动删除这个文件夹。', $title, 'OK', 'Information')
`
}

function shortcuts(dir: string) {
  const exe = join(dir, EXE_NAME)
  ps(
    `$s = New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  if (-not $folder) { continue }
  $l = $s.CreateShortcut((Join-Path $folder ($env:XIUMI_APP + '.lnk')))
  $l.TargetPath = $env:XIUMI_EXE
  $l.WorkingDirectory = $env:XIUMI_DIR
  $l.IconLocation = $env:XIUMI_EXE + ',0'
  $l.Description = '可视化微信公众号图文编辑器 + AI 自动排版'
  $l.Save()
}`,
    { XIUMI_APP: APP, XIUMI_EXE: exe, XIUMI_DIR: dir },
  )
}

function register(dir: string) {
  const exe = join(dir, EXE_NAME)
  const set = (name: string, value: string, type = 'REG_SZ') => execFileSync('reg.exe', ['add', REG_KEY, '/v', name, '/t', type, '/d', value, '/f'], { windowsHide: true, stdio: 'ignore' })
  set('DisplayName', APP)
  set('DisplayVersion', VERSION)
  set('Publisher', APP)
  set('DisplayIcon', `${exe},0`)
  set('InstallLocation', dir)
  set('UninstallString', `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${join(dir, 'uninstall.ps1')}"`)
  set('NoModify', '1', 'REG_DWORD')
  set('NoRepair', '1', 'REG_DWORD')
  set('EstimatedSize', String(dirSizeKb(dir)), 'REG_DWORD')
}

async function main() {
  log(`安装程序 ${VERSION} 启动，参数：${args.join(' ')}`)
  const dir = normalize(opt('--dir') ?? defaultDir())
  const upgrading = existsSync(join(dir, EXE_NAME))
  const go = dialog(
    `${upgrading ? '将更新' : '将安装'} ${APP} ${VERSION}。\n\n安装位置：\n${dir}\n\n会在开始菜单和桌面创建快捷方式。不需要联网，也不需要管理员权限。\n你的项目和设置保存在 %LOCALAPPDATA%\\${APP}，${upgrading ? '更新' : '安装'}不会影响它们。\n\n继续吗？`,
    'YesNo',
    'Question',
  )
  if (go !== 'Yes') return log('用户取消')

  while (exeBusy(dir)) {
    if (dialog(`${APP} 正在运行。\n请先关闭它的黑色窗口（或点编辑器右上角「⏻ 退出」），然后点「重试」。`, 'RetryCancel', 'Warning') !== 'Retry') {
      if (QUIET) throw new Error('程序正在运行，无法覆盖')
      return log('程序在运行，用户取消')
    }
  }

  const busy = busyWindow(`正在安装 ${APP} ${VERSION}，请稍候…`)
  try {

    const zip = new Uint8Array(getAsset('payload.zip'))
    // 先装到临时文件夹，成功后再替换旧版本：中途出错不会留下装了一半的程序
    const staging = `${dir}.installing`
    rmSync(staging, { recursive: true, force: true })
    mkdirSync(staging, { recursive: true })
    const count = extract(zip, staging)
    writeFileSync(join(staging, 'uninstall.ps1'), uninstallScript(dir), 'utf8')
    if (!existsSync(join(staging, EXE_NAME))) throw new Error('安装包不完整：缺少主程序')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dirname(dir), { recursive: true })
    renameSync(staging, dir)
    log(`已解压 ${count} 个文件到 ${dir}`)
    if (!flag('--no-shortcuts')) shortcuts(dir)
    if (!flag('--no-register')) register(dir)
    log('快捷方式与登记完成')
  } finally {
    busy?.kill()
  }

  if (QUIET) return
  const launch = dialog(`${APP} ${VERSION} 安装完成。\n\n以后从开始菜单或桌面的「${APP}」打开。\n卸载：Windows“设置 → 应用 → 已安装的应用”。\n\n现在就启动吗？`, 'YesNo', 'Information')
  if (launch === 'Yes') spawn(join(dir, EXE_NAME), [], { cwd: dir, detached: true, stdio: 'ignore' }).unref()
}

main().catch((e: Error) => {
  log(`失败：${e.stack ?? e.message}`)
  try {
    dialog(`安装没有完成：${e.message}\n\n详细信息在 ${LOG}`, 'OK', 'Error')
  } catch {
    /* 对话框也打不开时只能写日志 */
  }
  process.exitCode = 1
})
