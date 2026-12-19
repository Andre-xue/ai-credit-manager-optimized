import { writePref, readPref, writePrefDurable, localStorageUsage } from './localStore'
import { slimWholeJarCredential } from './credentialSlim'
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

export interface TokenAccountMeta { id: string; label: string; /** 最近一次状态查询到的积分余额缓存（674 账号小窗读） */ balance?: number; balanceAt?: number; /** 700 桌面每账号独立 data store 槽位（新账号登录时生成、捕获后绑定；缺省用账号 id） */ storeSlot?: string }
interface TokenEntry extends TokenAccountMeta { cipher: string }
type TokenFile = Partial<Record<string, TokenEntry[]>>

function readFile(): TokenFile {
  try {
    // 691：读溢出层优先的 readPref——镜像配额满时最新凭据表只在溢出层/文件层，
    // 直读镜像会读到旧表，刚存的账号当场消失（690 灵犀真机形态）
    const v = JSON.parse(readPref(KEY) ?? '{}') as TokenFile
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}

/** 落盘并回读校验（同步版，删号/余额缓存等用）：回读走 readPref，
 * 镜像写不下但溢出层+文件层接住时同样算写成。 */
function writeFile(f: TokenFile): boolean {
  try {
    const text = JSON.stringify(f)
    writePref(KEY, text)
    return readPref(KEY) === text
  } catch { return false }
}

/** 691 耐久落盘（添加/更新凭据用）：等文件层确认，镜像配额满不再误杀保存；
 * 失败返回可透出的明因（键名/体积/镜像异常原文/文件层状态/镜像占用）。 */
async function writeFileDurable(f: TokenFile): Promise<{ ok: boolean; detail: string }> {
  const text = JSON.stringify(f)
  const r = await writePrefDurable(KEY, text)
  const ok = r.ok && readPref(KEY) === text
  if (ok) return { ok, detail: '' }
  const usage = localStorageUsage()
  const top = usage.top.map(e => `${e.key} ${(e.bytes / 1024).toFixed(0)}KB`).join('、')
  const fileState = r.file === true ? '文件层已落盘' : r.file === false ? '文件层写入失败' : '无文件层（安卓/网页）'
  const detail = `键 ${KEY}，凭据表 ${(text.length / 1024).toFixed(1)}KB，镜像${r.mirror ? '已写' : `写入失败（${r.mirrorError ?? '异常未留痕'}）`}，${fileState}，本地存储已用约 ${(usage.totalBytes / 1024).toFixed(0)}KB（最大：${top || '无'}）`
  return { ok, detail }
}

export function listTokenMeta(platform: string): TokenAccountMeta[] {
  return (readFile()[platform] ?? []).map(({ id, label, balance, balanceAt, storeSlot }) => ({ id, label, balance, balanceAt, storeSlot }))
}

/** 状态查询到余额时落缓存（674）：账号选择小窗只读缓存不发请求，此前天翼余额
 *  只活在签到页内存里，小窗永远显示余额未知。 */
export function cacheTokenBalance(platform: string, id: string, balance: number | undefined): void {
  if (typeof balance !== 'number' || !Number.isFinite(balance)) return
  const f = readFile()
  const entry = (f[platform] ?? []).find(a => a.id === id)
  if (!entry || entry.balance === balance) return
  // 699：0 不覆盖已有正余额缓存——接口字段解析不到时假 0 曾把 3218 冲掉；
  // 真花到 0 的极端情况宁可保留上次缓存，也不让解析失败冒充真余额
  if (balance === 0 && typeof entry.balance === 'number' && entry.balance > 0) return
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

export async function addTokenAccount(platform: string, label: string, secret: string, _pwd?: string, storeSlot?: string): Promise<TokenAccountMeta> {
  // 691：整罐平台保存侧再瘦身一层（粘贴添加同样生效），减小整表体积
  const cipher = await encryptLocalSecret(slimWholeJarCredential(platform, secret.trim()))
  // 686：加密 await 后回读最新名单再写，防整表旧快照覆盖期间的新写入；
  // 691：耐久落盘等文件层确认，镜像配额满不再误杀；失败抛明因原文。
  const f = readFile()
  const list = f[platform] ?? []
  const id = `tk-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
  const meta: TokenAccountMeta = { id, label: label.trim() || '未命名账号', ...(storeSlot ? { storeSlot } : {}) }
  list.push({ ...meta, cipher })
  f[platform] = list
  const w = await writeFileDurable(f)
  if (!w.ok || !listTokenMeta(platform).some(m => m.id === id)) {
    throw new Error(`账号保存失败：本地存储写入未生效（${w.detail}）`)
  }
  return meta
}

export async function updateTokenAccountSecret(platform: string, id: string, secret: string): Promise<boolean> {
  const cipher = await encryptLocalSecret(slimWholeJarCredential(platform, secret.trim()))
  const f = readFile()
  const entry = (f[platform] ?? []).find(a => a.id === id)
  if (!entry) return false
  entry.cipher = cipher
  return (await writeFileDurable(f)).ok
}

/** 700 绑定桌面每账号 data store 槽位（同步读-改-写最新表，不带旧快照） */
export function setTokenStoreSlot(platform: string, id: string, slot: string): void {
  if (!slot) return
  const f = readFile()
  const entry = (f[platform] ?? []).find(a => a.id === id)
  if (!entry || entry.storeSlot === slot) return
  entry.storeSlot = slot
  writeFile(f)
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
  opts?: { dedupeByLabel?: boolean; storeSlot?: string },
): Promise<{ meta: TokenAccountMeta; updated: boolean }> {
  const metas = listTokenMeta(platform)
  const byId = existingId ? metas.find(m => m.id === existingId) : undefined
  // 700 回存串号守卫：指定账号重新登录时，新凭据的服务端用户 id 与该
  // 账号现有凭据都查得到且不一致 = 扫错了账号，明示拒绝、不覆盖；
  // 现有凭据已失效查不到身份时放行（失效账号重登正是要换新凭据）。
  if (byId && platform === 'xiaohuanxiong') {
    try {
      const { xhxUserId } = await import('./tokenCheckin')
      const old = await loadTokenSecret(platform, byId.id).catch(() => null)
      const [oldUid, newUid] = await Promise.all([
        old ? xhxUserId(old) : Promise.resolve(''),
        xhxUserId(secret),
      ])
      if (oldUid && newUid && oldUid !== newUid) {
        throw new Error(`扫码登录的是另一个小浣熊账号，与「${byId.label}」不是同一账号，未覆盖原凭据；请用该账号本人扫码，或点「登录获取」添加为新账号`)
      }
    } catch (e) {
      if (e instanceof Error && e.message.includes('未覆盖原凭据')) throw e
      /* 身份查不到不阻断重登 */
    }
  }
  if (byId && await updateTokenAccountSecret(platform, byId.id, secret)) {
    if (opts?.storeSlot) setTokenStoreSlot(platform, byId.id, opts.storeSlot)
    return { meta: { ...byId, storeSlot: opts?.storeSlot ?? byId.storeSlot }, updated: true }
  }
  for (const m of metas) {
    const old = await loadTokenSecret(platform, m.id).catch(() => null)
    if (old && old.trim() === secret.trim()) {
      await updateTokenAccountSecret(platform, m.id, secret)
      if (opts?.storeSlot) setTokenStoreSlot(platform, m.id, opts.storeSlot)
      return { meta: m, updated: true }
    }
  }
  // 694：小浣熊按服务端用户 id 去重（同号重登新 token 不再重复添加）
  if (platform === 'xiaohuanxiong' && metas.length) {
    try {
      const { xhxUserId } = await import('./tokenCheckin')
      const uid = await xhxUserId(secret)
      if (uid) {
        for (const m of metas) {
          const old = await loadTokenSecret(platform, m.id).catch(() => null)
          if (old && await xhxUserId(old) === uid) {
            await updateTokenAccountSecret(platform, m.id, secret)
            if (opts?.storeSlot) setTokenStoreSlot(platform, m.id, opts.storeSlot)
            return { meta: m, updated: true }
          }
        }
      }
    } catch { /* 身份查不到照常添加，不阻断 */ }
  }
  if (opts?.dedupeByLabel) {
    const byLabel = metas.find(m => m.label === label.trim())
    if (byLabel && await updateTokenAccountSecret(platform, byLabel.id, secret)) {
      if (opts?.storeSlot) setTokenStoreSlot(platform, byLabel.id, opts.storeSlot)
      return { meta: byLabel, updated: true }
    }
  }
  let finalLabel = label.trim() || '未命名账号'
  if (metas.some(m => m.label === finalLabel)) {
    let n = 2
    while (metas.some(m => m.label === `${finalLabel} ${n}`)) n++
    finalLabel = `${finalLabel} ${n}`
  }
  return { meta: await addTokenAccount(platform, finalLabel, secret, undefined, opts?.storeSlot), updated: false }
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
      // 700：加密 await 后回读最新表再写，防整表旧快照回滚其他账号
      const cipher = await encryptLocalSecret(secret)
      const f = readFile()
      const e2 = (f[platform] ?? []).find(a => a.id === id)
      if (e2 && isLegacyCipher(e2.cipher)) { e2.cipher = cipher; writeFile(f) }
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
  const migrated = new Map<string, string>()
  for (const [platform, list] of Object.entries(f)) {
    for (const a of list ?? []) {
      if (!isLegacyCipher(a.cipher)) continue
      try {
        const next = await migrateCipherValue(a.cipher, pwd)
        if (next) migrated.set(`${platform}:${a.id}`, next)
      } catch { /* 跳过 */ }
    }
  }
  if (!migrated.size) return 0
  // 700：批量迁移 await 期间可能有新账号写入，合并进最新表再落盘，
  // 不用迁移开始时的整表旧快照覆盖（防其他账号被回滚消失）
  const fresh = readFile()
  let n = 0
  for (const [platform, list] of Object.entries(fresh)) {
    for (const a of list ?? []) {
      const next = migrated.get(`${platform}:${a.id}`)
      if (next && isLegacyCipher(a.cipher)) { a.cipher = next; n++ }
    }
  }
  if (n) writeFile(fresh)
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
