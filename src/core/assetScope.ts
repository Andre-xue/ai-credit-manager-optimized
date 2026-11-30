// v0.1.571：asset 协议运行时 scope 登记入口（安全审计修复 3/4）。
// tauri.conf.json 的 assetProtocol 静态 scope 已从 $HOME/** 收窄为空——
// WebView 经 asset: 能读到的本地文件，只剩经本模块向 Rust 命令
// asset_scope_allow 登记过的：图库来源目录 / 文件管理根目录（目录级）
// 与单个待预览、待播放文件（文件级）。登记失败必须抛错给调用方明示，
// 不许静默回落成裂图/白屏。

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>

function tauriInvoke(): InvokeFn | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: InvokeFn } }
  return w.__TAURI_INTERNALS__?.invoke ?? null
}

/** 是否桌面 Tauri 环境（非桌面端没有 asset 协议，登记无意义、静默跳过） */
export function assetScopeSupported(): boolean {
  return tauriInvoke() !== null
}

/** 登记单个文件进 asset 可读范围；非桌面端直接返回，桌面端失败抛错 */
export async function allowAssetFile(path: string): Promise<void> {
  const invoke = tauriInvoke()
  if (!invoke) return
  await invoke('asset_scope_allow', { path, isDir: false })
}

/** 登记整个目录（递归）进 asset 可读范围；非桌面端直接返回，桌面端失败抛错 */
export async function allowAssetDirectory(path: string): Promise<void> {
  const invoke = tauriInvoke()
  if (!invoke) return
  await invoke('asset_scope_allow', { path, isDir: true })
}

/** 批量登记目录：单个失败不拖垮整批，返回失败的目录清单供调用方明示 */
export async function allowAssetDirectories(paths: string[]): Promise<string[]> {
  const failed: string[] = []
  for (const p of paths) {
    try { await allowAssetDirectory(p) } catch { failed.push(p) }
  }
  return failed
}
