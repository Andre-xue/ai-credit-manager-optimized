// 外部链接打开工具：桌面端走 Rust 命令调用系统默认浏览器，Web 端走 window.open。
// 原因：Tauri WebView 中 <a target="_blank"> 常被拦截，导致"只提示不打开"。

export function isDesktopApp(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** 是否运行在 Capacitor 原生壳（安卓 App）内。
 * Capacitor 8 的全局对象只有 isNativePlatform()/getPlatform()，没有 isNative 属性——
 * v0.1.547 曾误判 .isNative 导致真机恒 false、整个手机壳不生效（无头验收走 main.tsx 的
 * preview 垫片、垫片恰好造了假 isNative 才没拦住）；此处只认真实 API 形状。 */
export function isNativeApp(): boolean {
  if (typeof window === 'undefined') return false
  const w = window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string } }
  const cap = w.Capacitor
  if (!cap || typeof cap.isNativePlatform !== 'function' || !cap.isNativePlatform()) return false
  return ['android', 'ios'].includes(cap.getPlatform?.() ?? '')
}

// v0.1.713 DUP-05 生物识别收敛：原生端只留一套 @capgo/capacitor-native-biometric
//（验证 isAvailable/verifyIdentity + 钥匙串凭据都在它，biometric.ts 同库），
// 原 @aparajita/capacitor-biometric-auth 已移除。useFallback 一律 false：
// 只认生物识别、永不回落设备 PIN/系统密码（Ethan 定案）。桌面仍走 Rust Touch ID。

/** capgo BiometryType 数值 → 中文名（纯映射，可单测） */
export function biometryLabelForType(type: number): string {
  switch (type) {
    case 2: // FACE_ID
    case 4: // FACE_AUTHENTICATION
      return '人脸'
    case 1: // TOUCH_ID
    case 3: // FINGERPRINT
      return '指纹'
    case 5: // IRIS_AUTHENTICATION
      return '虹膜'
    case 6: // MULTIPLE（指纹+人脸都已录入）
      return '指纹/人脸'
    default:
      return '生物识别'
  }
}

/** 生物识别可用的平台：桌面（Touch ID）或原生 App（指纹/人脸） */
export async function biometricAvailable(): Promise<boolean> {
  if (isDesktopApp()) {
    try {
      const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<boolean> } }
      if (!w.__TAURI_INTERNALS__?.invoke) return false
      return await w.__TAURI_INTERNALS__.invoke('biometric_available')
    } catch { return false }
  }
  if (isNativeApp()) {
    try {
      const { NativeBiometric } = await import('@capgo/capacitor-native-biometric')
      const res = await NativeBiometric.isAvailable({ useFallback: false })
      return !!res.isAvailable
    } catch { return false }
  }
  return false
}

/** 调用系统生物识别验证（桌面 Touch ID / 手机指纹或人脸），返回是否通过 */
export async function biometricAuth(reason = '验证身份以继续'): Promise<boolean> {
  if (isDesktopApp()) {
    try {
      const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<boolean> } }
      if (!w.__TAURI_INTERNALS__?.invoke) return false
      return await w.__TAURI_INTERNALS__.invoke('biometric_auth')
    } catch { return false }
  }
  if (isNativeApp()) {
    try {
      const { NativeBiometric } = await import('@capgo/capacitor-native-biometric')
      await NativeBiometric.verifyIdentity({ title: reason, negativeButtonText: '取消', useFallback: false })
      return true
    } catch { return false }
  }
  return false
}

/** 生物识别类型的中文名（用于设置页说明，如「指纹」「Face ID」） */
export async function biometricLabel(): Promise<string> {
  if (isNativeApp()) {
    try {
      const { NativeBiometric } = await import('@capgo/capacitor-native-biometric')
      const res = await NativeBiometric.isAvailable({ useFallback: false })
      return biometryLabelForType(res.biometryType)
    } catch { return '生物识别' }
  }
  return '触控 ID'
}

/** 检测本机是否安装了指定客户端（仅桌面端有效） */
export async function isAppInstalled(bundleIds: string[], exeNames: string[]): Promise<boolean> {
  if (!isDesktopApp()) return false
  try {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args: Record<string, unknown>) => Promise<boolean> } }
    if (!w.__TAURI_INTERNALS__?.invoke) return false
    return await w.__TAURI_INTERNALS__.invoke('is_app_installed', { bundleIds, exeNames })
  } catch { return false }
}

/** 唤醒本机客户端。返回是否成功发起 */
export async function openLocalApp(bundleIds: string[], exeNames: string[]): Promise<boolean> {
  if (!isDesktopApp()) return false
  try {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args: Record<string, unknown>) => Promise<boolean> } }
    if (!w.__TAURI_INTERNALS__?.invoke) return false
    return await w.__TAURI_INTERNALS__.invoke('open_local_app', { bundleIds, exeNames })
  } catch { return false }
}

/**
 * 智能打开官方工具：桌面端优先唤醒本机已安装的客户端，失败或网页端则打开官网。
 * 返回 { opened: 是否已发起跳转, via: 'local' | 'web' }。
 */
export async function openTool(
  localApp: { bundleIds: string[]; exeNames: string[] } | undefined,
  fallbackUrl: string,
): Promise<{ opened: boolean; via: 'local' | 'web' }> {
  if (isDesktopApp() && localApp) {
    const launched = await openLocalApp(localApp.bundleIds, localApp.exeNames)
    if (launched) return { opened: true, via: 'local' }
  }
  const opened = await openExternal(fallbackUrl)
  return { opened, via: 'web' }
}

/** 打开系统「麦克风隐私设置」面板（仅桌面端）。返回是否成功发起 */
export async function openMicSettings(): Promise<boolean> {
  if (!isDesktopApp()) return false
  try {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<void> } }
    if (!w.__TAURI_INTERNALS__?.invoke) return false
    await w.__TAURI_INTERNALS__.invoke('open_mic_settings')
    return true
  } catch { return false }
}

/** 打开系统「语音识别隐私设置」面板（仅桌面端）。返回是否成功发起 */
export async function openSpeechSettings(): Promise<boolean> {
  if (!isDesktopApp()) return false
  try {
    const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string) => Promise<void> } }
    if (!w.__TAURI_INTERNALS__?.invoke) return false
    await w.__TAURI_INTERNALS__.invoke('open_speech_settings')
    return true
  } catch { return false }
}

/** 在系统默认浏览器中打开官方页面。返回是否成功发起 */
export async function openExternal(url: string): Promise<boolean> {
  if (!url || !/^https?:\/\//.test(url)) return false
  try {
    if (isDesktopApp()) {
      const w = window as unknown as { __TAURI_INTERNALS__?: { invoke?: (cmd: string, args: Record<string, unknown>) => Promise<void> } }
      if (!w.__TAURI_INTERNALS__?.invoke) return false
      await w.__TAURI_INTERNALS__.invoke('open_url', { url })
      return true
    }
    // Web 端：新标签页打开； popup 被拦截时降级为当前页跳转
    const win = window.open(url, '_blank', 'noopener,noreferrer')
    if (win) return true
    window.location.href = url
    return true
  } catch {
    return false
  }
}
