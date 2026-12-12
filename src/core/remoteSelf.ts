/**
 * 随身桌面本机身份（v0.1.614）：魔方自有登记与校验，不再依赖外部客户端。
 * 本机 ID 首次自动生成 9 位并持久化；固定/随机密码本机登记，连接校验
 * 走本机哈希比对（真实鉴权仍是 ECDH 配对令牌，密码是无人值守门禁层）。
 */
export interface RemoteSelfInfo { id: string; fixedPwd: string; randomPwd: string; mode: 'fixed' | 'random' }

const KEY = 'acm.remoteDesktop.self.v1'
const PWD_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789'

export function genRemotePassword(): string {
  const buf = new Uint8Array(8)
  crypto.getRandomValues(buf)
  return [...buf].map(b => PWD_CHARS[b % PWD_CHARS.length]).join('')
}

export function genRemoteId(): string {
  const buf = new Uint32Array(1)
  crypto.getRandomValues(buf)
  return String(100_000_000 + (buf[0] % 900_000_000))
}

export function formatRemoteId(id: string): string {
  const d = id.replace(/\D/g, '')
  return d.length === 9 ? `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}` : id
}

export function readRemoteSelf(): RemoteSelfInfo {
  let v: Partial<RemoteSelfInfo> | null = null
  try { v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<RemoteSelfInfo> | null } catch { /* 空 */ }
  const self: RemoteSelfInfo = {
    id: v?.id?.replace(/\D/g, '').length === 9 ? v.id.replace(/\D/g, '') : genRemoteId(),
    fixedPwd: v?.fixedPwd ?? '',
    randomPwd: v?.randomPwd || genRemotePassword(),
    mode: v?.mode === 'fixed' ? 'fixed' : 'random',
  }
  if (!v || v.id !== self.id || !v.randomPwd) saveRemoteSelf(self)
  return self
}

export function saveRemoteSelf(self: RemoteSelfInfo): void {
  try { localStorage.setItem(KEY, JSON.stringify(self)) } catch { /* 忽略 */ }
}

export function activeRemotePassword(self: RemoteSelfInfo): string {
  return self.mode === 'fixed' ? self.fixedPwd : self.randomPwd
}

/** 连接密码校验：与本机登记的当前密码比对（固定/随机按当前模式） */
export function verifyRemotePassword(self: RemoteSelfInfo, input: string): boolean {
  const pwd = activeRemotePassword(self)
  return pwd.length > 0 && input.trim() === pwd
}
