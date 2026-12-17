import { writePref } from './localStore'
import { encryptSecret, decryptSecret } from './crypto'
import { encryptLocalSecret, decryptStoredSecret, isLegacyCipher, migrateCipherValue } from './deviceKey'
import { TOKEN_PLATFORM_IDS } from './checkinPlatforms'

/**
 * 通用「令牌类」签到平台的多账号存储（v0.1.367）：
 * 豆包 / 灵犀 / DuMate / 小浣熊 / 天翼 AI / Qoder 等平台的凭据都是用户粘贴的
 * Cookie / Token / PAT 字符串，统一按平台分开存：每个账号一条，secret 用保险箱
 * 主密码单独加密，只存本机不云同步（与 WorkBuddy / MiniMax 池同款）。
 */

const KEY = 'acm.tokenpool.v1'

export interface TokenAccountMeta { id: string; label: string; /** 最近一次状态查询到的积分余额缓存（674 账号小窗读） */ balance?: number; balanceAt?: number }
interface TokenEntry extends TokenAccountMeta { cipher: string }
type TokenFile = Partial<Record<string, TokenEntry[]>>

function readFile(): TokenFile {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as TokenFile
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}

/** 落盘并回读校验：镜像写失败（空间不足等）此前被静默吞掉，登录成功却
 * 「账号没存进去」（686 DuMate 整罐 cookie 凭据最大，最先撞上）。 */
function writeFile(f: TokenFile): boolean {
  try {
    const text = JSON.stringify(f)
    if (!writePref(KEY, text)) return false
    return localStorage.getItem(KEY) === text
  } catch { return false }
}

export function listTokenMeta(platform: string): TokenAccountMeta[] {
  return (readFile()[platform] ?? []).map(({ id, label, balance, balanceAt }) => ({ id, label, balance, balanceAt }))
}

/** 状态查询到余额时落缓存（674）：账号选择小窗只读缓存不发请求，此前天翼余额
 *  只活在签到页内存里，小窗永远显示余额未知。 */
export function cacheTokenBalance(platform: string, id: string, balance: number | undefined): void {
  if (typeof balance !== 'number' || !Number.isFinite(balance)) return
  const f = readFile()
  const entry = (f[platform] ?? []).find(a => a.id === id)
  if (!entry || entry.balance === balance) return
  entry.balance = balance
  entry.balanceAt = Date.now()
  writeFile(f)
}

export function hasTokenAccounts(platform: string): boolean {
  return (readFile()[platform] ?? []).length > 0
}

export function hasAnyTokenAccounts(): boolean {
  return Object.values(readFile()).some(list => (list ?? []).length > 0)
}

export async function addTokenAccount(platform: string, label: string, secret: string, _pwd?: string): Promise<TokenAccountMeta> {
  const cipher = await encryptLocalSecret(secret.trim())
  // 686：加密 await 后回读最新名单再写，防整表旧快照覆盖期间的新写入；
  // 落盘回读确认账号真在列，没存进去当场抛明因，不再假成功后报没存进去。
  const f = readFile()
  const list = f[platform] ?? []
  const id = `tk-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
  const meta: TokenAccountMeta = { id, label: label.trim() || '未命名账号' }
  list.push({ ...meta, cipher })
  f[platform] = list
  if (!writeFile(f) || !listTokenMeta(platform).some(m => m.id === id)) {
    throw new Error('账号保存失败：本地存储写入未生效（可能空间不足），请清理后重试登录')
  }
  return meta
}

export async function updateTokenAccountSecret(platform: string, id: string, secret: string): Promise<boolean> {
  const cipher = await encryptLocalSecret(secret.trim())
  const f = readFile()
  const entry = (f[platform] ?? []).find(a => a.id === id)
  if (!entry) return false
  entry.cipher = cipher
  return writeFile(f)
}

/**
 * 登录获取保存（681 修多账号添加不上）：此前一律按备注名去重，小浣熊等
 * 平台登录拿不到账号名、默认名都是「商汤小浣熊账号」，第二个账号登录
 * 直接覆盖第一个，列表永远只有 1 个。改为：
 * - 指定账号 id（重新登录）→ 更新该账号；
 * - 凭据与已有账号完全相同 → 更新该账号，不重复添加；
 * - 真实账号名/用户自填备注名同名（dedupeByLabel）→ 视为同一账号更新；
 * - 其余（默认名撞名但凭据不同）→ 新增账号，备注名自动加序号区分。
 */
export async function upsertTokenAccount(
  platform: string, label: string, secret: string, existingId?: string,
  opts?: { dedupeByLabel?: boolean },
): Promise<{ meta: TokenAccountMeta; updated: boolean }> {
  const metas = listTokenMeta(platform)
  const byId = existingId ? metas.find(m => m.id === existingId) : undefined
  if (byId && await updateTokenAccountSecret(platform, byId.id, secret)) return { meta: byId, updated: true }
  for (const m of metas) {
    const old = await loadTokenSecret(platform, m.id).catch(() => null)
    if (old && old.trim() === secret.trim()) {
      await updateTokenAccountSecret(platform, m.id, secret)
      return { meta: m, updated: true }
    }
  }
  if (opts?.dedupeByLabel) {
    const byLabel = metas.find(m => m.label === label.trim())
    if (byLabel && await updateTokenAccountSecret(platform, byLabel.id, secret)) return { meta: byLabel, updated: true }
  }
  let finalLabel = label.trim() || '未命名账号'
  if (metas.some(m => m.label === finalLabel)) {
    let n = 2
    while (metas.some(m => m.label === `${finalLabel} ${n}`)) n++
    finalLabel = `${finalLabel} ${n}`
  }
  return { meta: await addTokenAccount(platform, finalLabel, secret), updated: false }
}

export function removeTokenAccount(platform: string, id: string): void {
  const f = readFile()
  f[platform] = (f[platform] ?? []).filter(a => a.id !== id)
  writeFile(f)
}

export async function loadTokenSecret(platform: string, id: string, pwd?: string): Promise<string | null> {
  const entry = (readFile()[platform] ?? []).find(a => a.id === id)
  if (!entry) return null
  try {
    const secret = await decryptStoredSecret(entry.cipher, pwd)
    if (!secret) return null
    if (isLegacyCipher(entry.cipher)) {
      const f = readFile()
      const e2 = (f[platform] ?? []).find(a => a.id === id)
      if (e2) { e2.cipher = await encryptLocalSecret(secret); writeFile(f) }
    }
    return secret
  } catch { return null }
}

/** 还有几份旧格式密文没迁（v0.1.470 迁移审计用） */
export function countLegacyTokenCreds(): number {
  return Object.values(readFile()).reduce((n, list) => n + (list ?? []).filter(a => isLegacyCipher(a.cipher)).length, 0)
}

/** 把全部平台的旧格式密文批量迁成本地密文；返回成功迁移数（幂等） */
export async function migrateTokenCreds(pwd: string): Promise<number> {
  const f = readFile()
  let n = 0
  for (const list of Object.values(f)) {
    for (const a of list ?? []) {
      if (!isLegacyCipher(a.cipher)) continue
      try {
        const next = await migrateCipherValue(a.cipher, pwd)
        if (next) { a.cipher = next; n++ }
      } catch { /* 跳过 */ }
    }
  }
  if (n) writeFile(f)
  return n
}

// ---- 凭据迁移（桌面导出 → 手机导入）：整包用主密码加密，不明文落盘 ----

export async function exportTokenCredentials(pwd: string): Promise<string> {
  // 导出文件本身用主密码加密（便携文件离开本机后的唯一保护）：没有主密码不许
  // 退化成空密码加密。v0.1.470 起凭据读取不再需要密码，这道检查只管导出文件。
  if (!pwd) throw new Error('导出凭据文件需要主密码（导出文件用主密码加密保护），请先解锁保险箱再导出')
  const items: { platform: string; label: string; secret: string }[] = []
  for (const pid of TOKEN_PLATFORM_IDS) {
    for (const m of listTokenMeta(pid)) {
      const sec = await loadTokenSecret(pid, m.id, pwd)
      if (sec) items.push({ platform: pid, label: m.label, secret: sec })
    }
  }
  if (!items.length) throw new Error('还没有可导出的凭据（先在任意令牌平台添加账号）')
  const cipher = await encryptSecret(JSON.stringify({ v: 1, items }), pwd)
  return JSON.stringify({ app: 'ai-cube', kind: 'token-credentials', cipher }, null, 2)
}

export async function importTokenCredentials(text: string, pwd: string): Promise<{ added: number; skipped: number }> {
  let outer: { kind?: string; cipher?: string }
  try { outer = JSON.parse(text) as { kind?: string; cipher?: string } } catch { throw new Error('文件格式不对：不是 AI 魔方导出的凭据文件') }
  if (outer.kind !== 'token-credentials' || !outer.cipher) throw new Error('文件格式不对：不是 AI 魔方导出的凭据文件')
  let plain: string
  try { plain = await decryptSecret(outer.cipher, pwd) } catch { throw new Error('解密失败：主密码不对，或手机与电脑不是同一套保险箱（需先同步保险箱）') }
  const payload = JSON.parse(plain) as { items?: { platform: string; label: string; secret: string }[] }
  let added = 0, skipped = 0
  for (const it of payload.items ?? []) {
    if (!(TOKEN_PLATFORM_IDS as string[]).includes(it.platform) || !it.secret) { skipped++; continue }
    const pid = it.platform
    if (listTokenMeta(pid).some(m => m.label === it.label)) { skipped++; continue }
    await addTokenAccount(pid, it.label || '导入的账号', it.secret, pwd)
    added++
  }
  return { added, skipped }
}
