// 平台账户跨端同步（v0.1.664）：账户池/签到平台账号（WorkBuddy、Marvis、AutoClaw、
// 豆包、MiniMax、签到 token 平台等）原本只存本机 localStorage、凭据以本机设备密钥
// 加密，换设备要逐个重登。本模块把这些存储整包搬进同步载荷：
// - 收集时逐个解开本机设备密钥密文（L1.），明文只在内存里短暂存在；
// - 整包用保险箱主密码派生密钥加密（与 API Key 同口径 PBKDF2+AES-GCM），
//   服务器/WebDAV 上只有密文，主密码永不离开本机；
// - 接收端用同一主密码解包后，以本机设备密钥逐个重加密落盘，
//   落盘形态与本机登录添加完全一致，后续调用/签到无差别。
// 同步口径与整份数据一致：静默覆盖、新盖旧；包里没有的存储键在接收端删除，
// 让「删账号」也能跨端传播。未解锁（无主密码）时不打包不解包，远端包原样保留。

import { encryptSecret, decryptSecret } from './crypto'
import { encryptLocalSecret, decryptStoredSecret, isLocalCipher, isLegacyCipher } from './deviceKey'
import { writePref, PREFS_KEYS } from './localStore'

/** 纳入平台账户同步的本机存储键（账号凭据 + 账号级设置；运行时账本/冷却不带） */
export const POOL_SYNC_KEYS = [
  'acm.wbpool.v1', // WorkBuddy 池账号
  'acm.marvispool.v1', // Marvis 池账号
  'acm.autoclawpool.v1', // AutoClaw 池账号
  'acm.autoclaw.phoneHistory.v1', // AutoClaw 历史手机号（设备密钥加密）
  'acm.mmpool.v1', // MiniMax 池账号
  'acm.tokenpool.v1', // 签到 token 平台账号（含豆包/小浣熊/天翼/灵犀/DuMate/Qoder）
  'acm.checkin.creds.v1', // 旧签到凭据存储
  'acm.accountSettings.v1', // 每账号设置（自动化开关/时点/留底/启用）
  'acm.pool.remarkName.v1', // 备注名
  'acm.pool.pinnedCurrent.v1', // 固定当前账号
  'acm.pool.strategyOverride.v1', // 每账号分配策略
  'acm.pool.defaultModel.v1', // 池默认模型
  'acm.wbpool.strategy.v1', // 全局分配策略
  'acm.pointsAuto.v1', // 积分自动化设置
] as const

export interface PoolSyncBundle {
  /** 主密码加密的整包密文 */
  cipher: string
  /** 打包时间戳，用于接收端判断是否已应用过这一包 */
  updatedAt: string
}

const PLAIN_MARK = '$plain'

/** 递归把 JSON 里的本机密文字段换成明文标记（仅内存）；解不开的字段原样保留并计数 */
async function unwrapCiphers(value: unknown, masterPwd: string, failed: { n: number }): Promise<unknown> {
  if (typeof value === 'string') {
    if (isLocalCipher(value) || isLegacyCipher(value)) {
      try {
        return { [PLAIN_MARK]: await decryptStoredSecret(value, masterPwd) }
      } catch {
        failed.n++
        return value
      }
    }
    return value
  }
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const v of value) out.push(await unwrapCiphers(v, masterPwd, failed))
    return out
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = await unwrapCiphers(v, masterPwd, failed)
    }
    return out
  }
  return value
}

/** 递归把明文标记换回本机设备密钥密文 */
async function wrapCiphers(value: unknown): Promise<unknown> {
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const v of value) out.push(await wrapCiphers(v))
    return out
  }
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>
    if (typeof o[PLAIN_MARK] === 'string' && Object.keys(o).length === 1) {
      return encryptLocalSecret(o[PLAIN_MARK] as string)
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(o)) out[k] = await wrapCiphers(v)
    return out
  }
  return value
}

/** 本机平台账户存储内容指纹：任一账号增删改都会变，用于触发推送 */
export function poolSyncStamp(): string {
  let text = ''
  for (const k of POOL_SYNC_KEYS) {
    try { text += k + '=' + (localStorage.getItem(k) ?? '') + '|' } catch { /* 忽略 */ }
  }
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

/**
 * 把本机平台账户整包加密。任一凭据解不开（旧密文且主密码不对等）时抛错，
 * 调用方应放弃本轮打包并保留远端旧包，绝不把解不开的密文当明文同步出去。
 */
export async function buildPoolSyncBundle(masterPwd: string): Promise<PoolSyncBundle> {
  const stores: Record<string, unknown> = {}
  const failed = { n: 0 }
  for (const k of POOL_SYNC_KEYS) {
    let raw: string | null = null
    try { raw = localStorage.getItem(k) } catch { /* 忽略 */ }
    if (raw == null) continue
    try {
      stores[k] = await unwrapCiphers(JSON.parse(raw) as unknown, masterPwd, failed)
    } catch {
      stores[k] = raw // 非 JSON 原样带（理论上不存在）
    }
  }
  if (failed.n > 0) throw new Error(`有 ${failed.n} 个平台账户凭据在本机解不开，已跳过平台账户同步`)
  const cipher = await encryptSecret(JSON.stringify({ v: 1, stores }), masterPwd)
  return { cipher, updatedAt: new Date().toISOString() }
}

/**
 * 应用远端平台账户包：主密码解包 → 本机设备密钥重加密 → 整包覆盖落盘。
 * 包里没有的键删除（删账号跨端传播）。解包失败抛错，本地存储不动。
 */
export async function applyPoolSyncBundle(bundle: PoolSyncBundle, masterPwd: string): Promise<void> {
  const plain = await decryptSecret(bundle.cipher, masterPwd)
  const parsed = JSON.parse(plain) as { v?: number; stores?: Record<string, unknown> }
  if (!parsed || typeof parsed.stores !== 'object' || parsed.stores == null) {
    throw new Error('平台账户同步包格式不对')
  }
  // 先全部重加密好再落盘，避免中途失败写一半
  const writes: [string, string][] = []
  for (const k of POOL_SYNC_KEYS) {
    if (!(k in parsed.stores)) continue
    const v = parsed.stores[k]
    writes.push([k, typeof v === 'string' ? v : JSON.stringify(await wrapCiphers(v))])
  }
  for (const k of POOL_SYNC_KEYS) {
    try {
      const w = writes.find(([key]) => key === k)
      // 674：纳入文件层备份的键必须经 writePref 落盘，只写 localStorage 镜像
      // 会让重启 hydrate 时文件里的旧 token/旧失效标记把同步来的新凭据盖回去
      if ((PREFS_KEYS as readonly string[]).includes(k)) writePref(k, w ? w[1] : null)
      else if (w) localStorage.setItem(k, w[1])
      else localStorage.removeItem(k)
    } catch { /* 忽略单键失败 */ }
  }
}
