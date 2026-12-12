/**
 * 随身桌面会话设置（v0.1.613）：连接后工具面板的画面/显示器/开关偏好，
 * 只存本机。画面与键鼠本体走官方 CrossDesk 客户端/Web 客户端真实连接；
 * 本模块管魔方侧会话偏好与剪贴板文本中转，逐版把能力独立实现进自有通道。
 */
export interface RemoteSessionPrefs {
  viewOnly: boolean
  absoluteMouse: boolean
  autoRotate: boolean
  gameMode: boolean
  sound: boolean
  hideCursor: boolean
  shareMic: boolean
  privacyScreen: boolean
  fixedPointer: boolean
  display: string
  resolution: string
  quality: '低' | '中' | '高'
  captureFps: number
  preference: '帧率优先' | '画质优先' | '平衡'
}

const KEY = 'acm.remoteDesktop.session.v1'

export function defaultSessionPrefs(): RemoteSessionPrefs {
  return {
    viewOnly: false, absoluteMouse: true, autoRotate: true, gameMode: false,
    sound: true, hideCursor: false, shareMic: false, privacyScreen: false,
    fixedPointer: false, display: '显示器 1', resolution: '跟随远端',
    quality: '中', captureFps: 60, preference: '平衡',
  }
}

export function readSessionPrefs(): RemoteSessionPrefs {
  const d = defaultSessionPrefs()
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<RemoteSessionPrefs> | null
    if (v) return { ...d, ...v }
  } catch { /* 默认 */ }
  return d
}

export function saveSessionPrefs(p: RemoteSessionPrefs): void {
  try { localStorage.setItem(KEY, JSON.stringify(p)) } catch { /* 忽略 */ }
}
