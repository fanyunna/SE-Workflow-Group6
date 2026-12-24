import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { PickDirectoryRequest } from '@se-workflow/contracts'
import { ApiError } from './errors.js'

const runDialog = promisify(execFile)
type Mode = PickDirectoryRequest['mode']

// 只运行固定脚本，用户选择的路径通过 UTF-8 标准输出返回。
const dialogs = {
  directory: `
    $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
    $dialog.ShowNewFolderButton = $false
    $dialog.RootFolder = [Environment+SpecialFolder]::Desktop
    if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.SelectedPath) }
  `,
  file: `
    $dialog = New-Object System.Windows.Forms.OpenFileDialog
    $dialog.CheckFileExists = $true
    $dialog.RestoreDirectory = $true
    if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.FileName) }
  `,
}

export async function showWindowsPicker(mode: Mode, signal: AbortSignal): Promise<string | null> {
  if (process.platform !== 'win32') {
    throw new ApiError('UNSUPPORTED', '系统选择窗口仅支持 Windows，请手动输入目录路径。')
  }
  const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.Application]::EnableVisualStyles()
    ${dialogs[mode]}
  `
  try {
    const { stdout } = await runDialog(executable, ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      windowsHide: true,
      signal,
      timeout: 300_000,
    })
    return stdout || null
  } catch (error) {
    const cause = error as NodeJS.ErrnoException & { killed?: boolean }
    if (cause.killed) throw new ApiError('UNAVAILABLE', '选择窗口已超时，请重新打开。')
    if (cause.code === 'ENOENT') throw new ApiError('UNAVAILABLE', '找不到 Windows PowerShell，请手动输入目录路径。')
    throw new ApiError('UNAVAILABLE', '无法打开 Windows 选择窗口，请检查本机桌面和 Windows Forms 是否可用，或手动输入路径。')
  }
}

export async function selectedDirectory(mode: Mode, selection: string): Promise<string> {
  if (!isAbsolute(selection)) throw new ApiError('VALIDATION_ERROR', '请选择本机文件或文件夹。')
  try {
    const info = await stat(selection)
    if (mode === 'file' ? info.isFile() : info.isDirectory()) {
      return await realpath(mode === 'file' ? dirname(selection) : selection)
    }
  } catch {
    throw new ApiError('NOT_FOUND', '所选项目已移动或无法访问，请重新选择。')
  }
  throw new ApiError('VALIDATION_ERROR', mode === 'file' ? '请选择普通文件。' : '请选择文件夹。')
}
