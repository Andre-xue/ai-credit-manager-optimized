import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { allowAssetFile, allowAssetDirectory, allowAssetDirectories, assetScopeSupported } from './assetScope'

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>

function setTauriInvoke(fn: InvokeFn | null) {
  const g = globalThis as unknown as { window: Record<string, unknown> }
  if (!g.window) g.window = {}
  if (fn) g.window.__TAURI_INTERNALS__ = { invoke: fn }
  else delete g.window.__TAURI_INTERNALS__
}

describe('assetScope 运行时登记（v0.1.571）', () => {
  beforeEach(() => { setTauriInvoke(null) })
  afterEach(() => { setTauriInvoke(null) })

  it('非桌面环境（无 Tauri internals）：静默跳过、不抛错', async () => {
    expect(assetScopeSupported()).toBe(false)
    await expect(allowAssetFile('/Users/x/a.mp4')).resolves.toBeUndefined()
    await expect(allowAssetDirectory('/Users/x/photos')).resolves.toBeUndefined()
    await expect(allowAssetDirectories(['/a', '/b'])).resolves.toEqual([])
  })

  it('桌面环境：文件与目录分别以 isDir=false/true 调 asset_scope_allow', async () => {
    const calls: { cmd: string; args?: Record<string, unknown> }[] = []
    setTauriInvoke(async (cmd, args) => { calls.push({ cmd, args }); return null })
    expect(assetScopeSupported()).toBe(true)
    await allowAssetFile('/Users/x/a.mp4')
    await allowAssetDirectory('/Users/x/photos')
    expect(calls).toEqual([
      { cmd: 'asset_scope_allow', args: { path: '/Users/x/a.mp4', isDir: false } },
      { cmd: 'asset_scope_allow', args: { path: '/Users/x/photos', isDir: true } },
    ])
  })

  it('登记失败必须抛错给调用方明示，不许静默吞掉', async () => {
    setTauriInvoke(async () => { throw new Error('scope 拒绝') })
    await expect(allowAssetFile('/Users/x/a.mp4')).rejects.toThrow('scope 拒绝')
    await expect(allowAssetDirectory('/Users/x/photos')).rejects.toThrow('scope 拒绝')
  })

  it('批量登记：单个失败不拖垮整批，失败清单如实返回', async () => {
    setTauriInvoke(async (_cmd, args) => {
      if ((args?.path as string).includes('bad')) throw new Error('nope')
      return null
    })
    const failed = await allowAssetDirectories(['/ok1', '/bad-dir', '/ok2'])
    expect(failed).toEqual(['/bad-dir'])
  })
})
