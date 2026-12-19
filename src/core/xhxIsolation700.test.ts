import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { xhxFreshCredVerdict } from './xhxManualClaim'
import { newLoginSlot } from './checkinLogin'

// 700 小浣熊只能登录一个账号领取（Ethan 真机）：692 每平台一个持久
// data store 只清 cookie、不清 localStorage，页面登录态在
// localStorage（697 实证）——第二账号开登录窗被上个账号自动登录
// 带入；领取窗同 store 残留旧 token 被当新凭据回存串号（两账号变
// 同号）。安卓 CookieManager/WebStorage 全局共享且 removeAllCookies
// 传 null 回调异步竞态、localStorage 从不清，同病。
// 修复：桌面每账号独立持久 store（平台+账号槽位哈希，灵犀保 692
// 平台 store 防钥匙串窗、靠清 localStorage 隔离）；安卓等回调清
// cookie+按 origin 清 WebStorage+注入；回存按服务端用户 id 校验。
const rust = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')
const core = readFileSync(new URL('./xhxManualClaim.ts', import.meta.url), 'utf8')
const login = readFileSync(new URL('./checkinLogin.ts', import.meta.url), 'utf8')
const pool = readFileSync(new URL('./tokenPool.ts', import.meta.url), 'utf8')
const tool = readFileSync(new URL('../components/CheckinTool.tsx', import.meta.url), 'utf8')
const android = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt', import.meta.url), 'utf8')

describe('700 回存串号守卫（纯判定）', () => {
  it('同号回存、串号拒绝、查不到身份不覆盖', () => {
    expect(xhxFreshCredVerdict({ targetUid: 'a', freshUid: 'a', otherUids: ['b'] })).toBe('save')
    expect(xhxFreshCredVerdict({ targetUid: 'a', freshUid: 'b', otherUids: [] })).toBe('reject-other-account')
    expect(xhxFreshCredVerdict({ targetUid: 'a', freshUid: '', otherUids: [] })).toBe('reject-unknown')
  })
  it('目标凭据失效（身份未知）：残留的其他账号 token 拒绝，扫回本人/新号放行', () => {
    expect(xhxFreshCredVerdict({ targetUid: '', freshUid: 'b', otherUids: ['b', 'c'] })).toBe('reject-other-account')
    expect(xhxFreshCredVerdict({ targetUid: '', freshUid: 'a', otherUids: ['b', 'c'] })).toBe('save')
    expect(xhxFreshCredVerdict({ targetUid: '', freshUid: '', otherUids: ['b'] })).toBe('reject-unknown')
  })
  it('新账号登录槽位逐次不同（两账号先后登录不共用 store）', () => {
    const slots = new Set(Array.from({ length: 50 }, () => newLoginSlot()))
    expect(slots.size).toBe(50)
  })
})

describe('700 桌面每账号独立 data store', () => {
  it('标识由平台+账号槽位确定性哈希，逐账号不同', () => {
    expect(rust).toContain('fn account_data_store_id(platform: &str, slot: &str) -> [u8; 16]')
    expect(rust).toContain('format!("acm-acct:{platform}:{slot}")')
    expect(rust).toContain('account_data_store_id(&platform, slot)')
    expect(rust).toContain('account_data_store_id("xiaohuanxiong", slot)')
  })
  it('登录窗/领取窗收账号槽位（JS 驼峰 accountSlot）', () => {
    expect(rust).toContain('fn open_checkin_login(app: tauri::AppHandle, platform: String, account_slot: Option<String>)')
    expect(rust).toContain('account_slot: Option<String>) -> Result<String, String> {')
    expect(login).toContain("invoke('open_checkin_login', { platform: id, accountSlot: accountSlot ?? null })")
    expect(core).toContain("invoke('open_xhx_manual_claim', { label, cookies, accountSlot: accountSlot ?? null })")
  })
  it('灵犀保留 692 平台 store 防钥匙串窗，清存储只清 LS/SS 不碰 IndexedDB', () => {
    expect(rust).toContain('Some(slot) if platform != "lingxi"')
    expect(rust).toContain('LOGIN_CLEAR_STORAGE_SCRIPT')
    expect(rust).toContain('localStorage.clear()')
    expect(rust).not.toContain('clear_all_browsing_data')
    expect(rust).not.toContain('indexedDB.open')
    expect(rust).not.toContain('delete window.indexedDB')
  })
  it('前端槽位绑定：重登用原槽位、新账号新槽位捕获后绑定、领取用账号槽位', () => {
    expect(tool).toContain('existing?.meta.storeSlot ?? existing?.meta.id ?? newLoginSlot()')
    expect(tool).toContain('storeSlot: slot')
    expect(pool).toContain('storeSlot?: string')
    expect(pool).toContain('export function setTokenStoreSlot')
    expect(core).toContain('slot: m.storeSlot ?? m.id')
  })
})

describe('700 安卓等价隔离', () => {
  it('清 cookie 等回调完成才注入/加载（无 null 回调竞态）', () => {
    expect(android).toContain('removeAllCookies {')
    expect(android).not.toContain('removeAllCookies(null)')
    expect(android).toContain('beginLoad')
  })
  it('按 origin 清 WebStorage（只清目标平台，不动 App 自身存储）', () => {
    expect(android).toContain('WebStorage.getInstance().deleteOrigin("https://$host")')
    expect(android).not.toContain('deleteAllData')
  })
})

describe('700 凭据回存与整表写守卫', () => {
  it('领取回存按 user id 校验，串号明示不覆盖', () => {
    expect(core).toContain('xhxFreshCredVerdict({ targetUid, freshUid, otherUids })')
    expect(core).toContain('未覆盖该账号凭据')
  })
  it('指定账号重登扫错账号拒绝覆盖（upsert 身份守卫）', () => {
    expect(pool).toContain('扫码登录的是另一个小浣熊账号')
    expect(pool).toContain('未覆盖原凭据')
  })
  it('整表写合并最新列表，旧快照不回滚其他账号', () => {
    expect(pool).toContain('合并进最新表再落盘')
    expect(pool).toContain('加密 await 后回读最新表再写')
  })
})
