// 打包版的默认数据目录：Windows 在 %LOCALAPPDATA%，macOS 在 ~/Library/Application Support（应用包只读）
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { defaultUserDataDir } from '../../server/paths'

it('Windows：%LOCALAPPDATA%\\XIUMI AI Studio', () => {
  expect(defaultUserDataDir({ LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, 'win32')).toBe(join('C:\\Users\\u\\AppData\\Local', 'XIUMI AI Studio'))
})

it('macOS：~/Library/Application Support/XIUMI AI Studio', () => {
  expect(defaultUserDataDir({ HOME: '/Users/u' }, 'darwin')).toBe(join('/Users/u', 'Library', 'Application Support', 'XIUMI AI Studio'))
})
