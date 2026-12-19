import { writePref, readPref } from './localStore'
import { encryptLocalSecret, decryptStoredSecret, isLegacyCipher, migrateCipherValue } from './deviceKey'
import {
  hasCheckinCred, loadCheckinCred, clearCheckinCred,
  getMinimaxStatus, claimMinimax,
  type CheckinCred, type CheckinStatus, type CredBox,
} from './checkin'

/**
 * MiniMax 签到多账号（v0.1.363）：和 WorkBuddy 账号池同款存储——
 * 每个账号的 token 用保险箱主密码单独加密、只存本机。
 * MiniMax 池只用于签到（不做模型池），管理就在每日签到页里。
 */

const MM_KEY = 'acm.mmpool.v1'

export interface MmAccountMeta { id: string; label: string; uid: string; /** 最近一次状态查询到的积分余额缓存（674 账号小窗读） */ balance?: number; balanceAt?: number }
interface MmEntry extends MmAccountMeta { cipher: string }
interface MmFile { accounts: MmEntry[] }

function readFile(): MmFile {
  try {
    const v = JSON.parse(readPref(MM_KEY) ?? '{}') as MmFile
    return { accounts: Array.isArray(v.accounts) ? v.accounts : [] }
  } catch { return { accounts: [] } }
}

function writeFile(f: MmFile): void {
  try { writePref(MM_KEY, JSON.stringify(f)) } catch { /* 忽略 */ }
}

export function listMmMeta(): MmAccountMeta[] {
  return readFile().accounts.map(({ id, label, uid, balance, balanceAt }) => ({ id, label, uid, balance, balanceAt }))
}

export async function addMmAccount(cred: CheckinCred, _pwd?: string): Promise<MmAccountMeta> {
  const f = readFile()
  const id = cred.uid || `mm-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
  const meta: MmAccountMeta = { id, label: cred.label || 'MiniMax 账号', uid: cred.uid }
  const cipher = await encryptLocalSecret(JSON.stringify(cred))
  const existing = f.accounts.findIndex(a => a.id === id)
  if (existing >= 0) f.accounts[existing] = { ...meta, balance: f.accounts[existing].balance, balanceAt: f.accounts[existing].balanceAt, cipher }
  else f.accounts.push({ ...meta, cipher })
  writeFile(f)
  return meta
}

export function removeMmAccount(id: string): void {
  const f = readFile()
  f.accounts = f.accounts.filter(a => a.id !== id)
  writeFile(f)
}

export function mmCredBox(id: string, pwd?: string): CredBox {
  return {
    load: async () => {
      const entry = readFile().accounts.find(a => a.id === id)
      if (!entry) return null
      try {
        const cred = JSON.parse(await decryptStoredSecret(entry.cipher, pwd)) as CheckinCred
        if (!cred || !cred.accessToken) return null
        if (isLegacyCipher(entry.cipher)) {
          const f = readFile()
          const e2 = f.accounts.find(a => a.id === id)
          if (e2) { e2.cipher = await encryptLocalSecret(JSON.stringify(cred)); writeFile(f) }
        }
        return cred
      } catch { return null }
    },
    save: async cred => {
      const f = readFile()
      const entry = f.accounts.find(a => a.id === id)
      if (!entry) return
      entry.cipher = await encryptLocalSecret(JSON.stringify(cred))
      if (cred.label) entry.label = cred.label
      if (cred.uid) entry.uid = cred.uid
      writeFile(f)
    },
  }
}

/** 把签到页时代的单个 MiniMax 凭据迁进多账号存储（只迁一次） */
export async function migrateLegacyMinimaxCred(pwd?: string): Promise<boolean> {
  if (listMmMeta().length || !hasCheckinCred('minimax')) return false
  const cred = await loadCheckinCred('minimax', pwd)
  if (!cred) return false
  await addMmAccount(cred, pwd)
  clearCheckinCred('minimax')
  return true
}

export interface MmAccountStatus { meta: MmAccountMeta; status?: CheckinStatus; error?: string }

/** 状态查询到余额时落缓存（674，账号小窗读；此前 MiniMax 余额只活在内存） */
export function cacheMmBalance(id: string, balance: number | undefined): void {
  if (typeof balance !== 'number' || !Number.isFinite(balance)) return
  const f = readFile()
  const entry = f.accounts.find(a => a.id === id)
  if (!entry || entry.balance === balance) return
  // 699：同 tokenPool，0 不覆盖已有正余额缓存（解析失败的假 0 不冲真余额）
  if (balance === 0 && typeof entry.balance === 'number' && entry.balance > 0) return
  entry.balance = balance
  entry.balanceAt = Date.now()
  writeFile(f)
}

export async function mmAccountStatuses(pwd?: string): Promise<MmAccountStatus[]> {
  const out: MmAccountStatus[] = []
  for (const meta of listMmMeta()) {
    try {
      const status = await getMinimaxStatus(mmCredBox(meta.id, pwd))
      cacheMmBalance(meta.id, status.balance)
      out.push({ meta: { ...meta, balance: status.balance ?? meta.balance }, status })
    } catch (e) {
      out.push({ meta, error: e instanceof Error ? e.message : '查询失败' })
    }
  }
  return out
}

export async function mmClaimOne(pwd: string | undefined, id: string): Promise<{ message: string; points: number }> {
  return claimMinimax(mmCredBox(id, pwd))
}

/** 池里还有几份旧格式密文没迁（v0.1.470 迁移审计用） */
export function countLegacyMmCreds(): number {
  return readFile().accounts.filter(a => isLegacyCipher(a.cipher)).length
}

/** 把池里旧格式密文批量迁成本地密文；返回成功迁移数（幂等） */
export async function migrateMmCreds(pwd: string): Promise<number> {
  const f = readFile()
  let n = 0
  for (const a of f.accounts) {
    if (!isLegacyCipher(a.cipher)) continue
    try {
      const next = await migrateCipherValue(a.cipher, pwd)
      if (next) { a.cipher = next; n++ }
    } catch { /* 跳过 */ }
  }
  if (n) writeFile(f)
  return n
}
