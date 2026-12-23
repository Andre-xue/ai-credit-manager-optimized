// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（xhx663.test.ts、xhxSync683.test.ts、xhxLogin682.test.ts、xhxManual695.test.ts、xhxManual697.test.ts、xhxBalance699.test.ts、xhxIsolation700.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import { extractCredential, extractCredentialFromString, newLoginSlot } from './checkinLogin'
import { platformMeta } from './checkinPlatforms'
import { dumateErrorText, parseXhxBalance } from './tokenCheckin'
import { extractXhxCookies, xhxFreshCredVerdict } from './xhxManualClaim'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, vi } from 'vitest'

// ===== 合并自 xhx663.test.ts（断言不变）=====
{
// v0.1.663 回归守卫：商汤小浣熊登录抓取成功 toast 已添加但账号列表 0 个。
// 修：刷新先按存储名单即时入列、单账号状态失败不拖垮整列、落盘回读确认、
// 父级汇总计数同步刷新。



const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const checkin = read('src/components/CheckinTool.tsx')

describe('663 抓取后入列刷新', () => {
  it('refresh 先即时入列再查状态，单账号异常不中断整列', () => {
    expect(checkin).toContain('setRows(prev => metas.map(m => prev.find(x => x.meta.id === m.id) ?? { meta: m, status: null }))')
    expect(checkin).toContain("error: e instanceof Error ? e.message : '状态查询失败'")
  })
  it('登录抓取落盘回读确认，没存进去不发假已添加', () => {
    expect(checkin).toContain('if (!listTokenMeta(id).some(m => m.id === r.meta.id))')
  })
  it('父级汇总计数同步：积分自动化与账户池都接 onMetaChange', () => {
    expect(read('src/components/PointsAutoTool.tsx')).toContain('onMetaChange={() => setNonce(n => n + 1)}')
    expect(read('src/components/AccountPoolTool.tsx')).toContain('onMetaChange={() => setNonce(n => n + 1)}')
    expect(checkin).toContain('onMetaChange={() => { setTokenTick(t => t + 1); onMetaChange?.() }}')
  })
})
}

// ===== 合并自 xhxSync683.test.ts（断言不变）=====
{
const read = (p: string) => readFileSync(p, 'utf8')
describe('683 小浣熊详情已签与积分主页待签同步', () => {
  it('令牌平台详情实测已签补记留痕', () => {
    const s = read('src/components/CheckinTool.tsx')
    expect(s).toContain("st.state === 'claimed' && !hideCheckin")
    expect(s).toContain('recordAlreadyClaimed(`${meta.name} · ${m.label}`, st.message, st.points)')
  })
  it('待签计数实测已签同样补记，主页进门先实测一轮', () => {
    expect(read('src/core/checkinRun.ts')).toContain("else if (st.state === 'claimed') recordAlreadyClaimed")
    expect(read('src/components/PointsAutoTool.tsx')).toContain('countPendingCheckins(sessionPwd')
  })
})
}

// ===== 合并自 xhxLogin682.test.ts（断言不变）=====
{
// v0.1.682 回归守卫：商汤小浣熊微信扫码登录不了。
// 根因：此前开官网首页、只认 xhx_token 且 cookie 一出现就关窗；登录页先下发
// 游客 token，微信还没扫完就被抓走验证不过。修复：直达官方登录页
// （product_code=work，登完回 /work/home）、放行微信授权域、认 raccoon_token
// 及带前缀旧名，且桌面/安卓都等跳回 /work 工作台才抓凭据。




const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8')

describe('682 小浣熊微信扫码登录', () => {
  const cfg = platformMeta('xiaohuanxiong').login!

  it('直达官方登录页并放行微信域，成功页为工作台', () => {
    expect(cfg.loginUrl).toBe('https://xiaohuanxiong.com/login?product_code=work&redirect_url=%2Fwork%2Fhome')
    expect(cfg.cookieUrl).toContain('/work/home')
    expect(cfg.successPathPrefixes).toEqual(['/work'])
    expect(cfg.allowedHosts).toContain('weixin.qq.com')
    expect(cfg.allowedHosts).toContain('qq.com')
  })

  it('xhx_token / raccoon_token / 带前缀旧名都认', () => {
    expect(extractCredential(cfg, [{ name: 'xhx_token', value: 'a' }])).toBe('a')
    expect(extractCredential(cfg, [{ name: 'raccoon_token', value: 'b' }])).toBe('b')
    expect(extractCredentialFromString(cfg, 'foo_raccoon_token=c; other=1')).toBe('c')
    expect(extractCredential(cfg, [{ name: 'other', value: '1' }])).toBeNull()
  })

  it('桌面 Rust 与安卓都等跳回 /work 才抓，不被游客 token 抢先关窗', () => {
    const rust = read('../../desktop/src-tauri/src/lib.rs')
    expect(rust).toContain('login?product_code=work&redirect_url=%2Fwork%2Fhome')
    expect(rust).toContain('success_path_prefixes: &["/work"]')
    expect(rust).toContain('cookie_name_suffixes: &["raccoon_token"]')
    expect(rust).toContain('cur_path.starts_with(prefix)')

    const kt = read('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt')
    expect(kt).toContain('successPathPrefixes')
    expect(kt).toContain('onSuccessPage')
    expect(kt).toContain('cookieNameSuffixes')
    // 安卓旧逻辑 10 秒后自动跳回登录入口，会打断扫码；成功页门控平台不许跳回
    expect(kt).toContain('successPathPrefixes.isEmpty() && ticks >= 10')
  })
})
}

// ===== 合并自 xhxManual695.test.ts（断言不变）=====
{
const core = readFileSync(new URL('./xhxManualClaim.ts', import.meta.url), 'utf8')
const rust = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')
const wb = readFileSync(new URL('./wbPool.ts', import.meta.url), 'utf8')
const token = readFileSync(new URL('./tokenCheckin.ts', import.meta.url), 'utf8')
const checkinTool = readFileSync(new URL('../components/CheckinTool.tsx', import.meta.url), 'utf8')
const points = readFileSync(new URL('../components/PointsAutoTool.tsx', import.meta.url), 'utf8')
const androidPlugin = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCapturePlugin.kt', import.meta.url), 'utf8')
const androidActivity = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt', import.meta.url), 'utf8')

describe('695 小浣熊一键手动领取', () => {
  it('凭据只提取 xhx_token / raccoon_token 注入', () => {
    expect(extractXhxCookies('abc123')).toEqual([{ name: 'xhx_token', value: 'abc123' }])
    expect(extractXhxCookies('xhx_token=t1; other=x; pre_raccoon_token=t2')).toEqual([
      { name: 'xhx_token', value: 't1' }, { name: 'pre_raccoon_token', value: 't2' },
    ])
    expect(extractXhxCookies('other=x')).toEqual([])
    expect(extractXhxCookies('')).toEqual([])
  })

  it('队列检测到账关窗串下一个，关窗未领不误报', () => {
    expect(core).toContain('runXhxManualClaimQueue')
    expect(core).toContain("st?.state === 'claimed'")
    expect(core).toContain('closeXhxManualClaimWindow')
    expect(core).toContain('继续下一个')
    expect(core).toContain('未检测到到账')
    expect(core).toContain('recordCheckinOutcome')
  })

  it('桌面领取窗写死域名与 cookie 名，清 cookie 逐账号隔离', () => {
    expect(rust).toContain('fn open_xhx_manual_claim')
    expect(rust).toContain('fn close_xhx_manual_claim')
    expect(rust).toContain('.domain("xiaohuanxiong.com")')
    expect(rust).toContain('clear_login_cookies(&w)')
    expect(rust).toContain('open_xhx_manual_claim, close_xhx_manual_claim')
  })

  it('安卓同口径手动领取与关窗', () => {
    expect(androidPlugin).toContain('fun manualClaim')
    expect(androidPlugin).toContain('fun closeManualClaim')
    expect(androidActivity).toContain('finishManual')
    expect(androidActivity).toContain('injectCookies')
  })

  it('详情有领取入口（696 主页仅名称，领取入口在明细）', () => {
    expect(points).toContain('nameOnly')
    expect(checkinTool).toContain('逐个领取')
    expect(checkinTool).toContain('去领取')
  })

  it('WorkBuddy 逐账号余额合并进状态，失败回落缓存明示', () => {
    expect(wb).toContain('poolCredits(pwd)')
    expect(wb).toContain('status.balance = ci.summary.totalRemain')
    expect(wb).toContain('余额为上次查询缓存')
    expect(wb).toContain('余额查询失败')
  })

  it('令牌平台 0 余额不再被吞成未查询', () => {
    expect(token).not.toContain('balance: st.total || undefined')
    expect(token).not.toContain('balance: st.totalClaimed || undefined')
    expect(token).not.toContain('balance: st.balance || undefined')
    expect(token).toContain('totalClaimedKnown')
    expect(token).toContain('balanceKnown')
  })
})

describe('695 WorkBuddy 收益与四项奖励核实', () => {
  const checkin = readFileSync(new URL('./checkin.ts', import.meta.url), 'utf8')
  const run = readFileSync(new URL('./checkinRun.ts', import.meta.url), 'utf8')
  const jobs = readFileSync(new URL('./pointsAuto.ts', import.meta.url), 'utf8')
  it('已签带服务端 dailyCredit 实际值，留痕记 points', () => {
    expect(checkin).toContain('今日已签到 +${points} 积分')
    expect(run).toContain("items.push({ label, outcome: 'already', message: st.message, points: st.points })")
    expect(points).toContain('ledger.todayPoints + checkinGain')
    expect(points).toContain("t('签到')} +{Math.round(checkinGain)}")
  })
  it('四项奖励条件明示', () => {
    expect(jobs).toContain('无直接积分：点亮连登')
    expect(jobs).toContain('任务达标后领奖')
    expect(jobs).toContain('未到档位当天 +0 属正常')
    expect(jobs).toContain('出发不给分，旅行回收时领')
    expect(jobs).toContain('未到可兑换档位，+0 属正常')
  })
  it('已记账账号详情强制已签，待签计数排除', () => {
    expect(run).toContain('export function reconcileCheckinStatus')
    expect(run).toContain('todayClaimedInRun')
    expect(checkinTool).toContain("reconcileCheckinStatus(`MiniMax · ${s.meta.label}`, s.status)")
    expect(checkinTool).toContain("reconcileCheckinStatus(`WorkBuddy · ${s.meta.label}`, s.status)")
  })
})

describe('695 DuMate 异常透原文不误判失效', () => {
  it('嵌套 message/code 都透出，无原文带字段与截断响应', async () => {
    const { dumateErrorText } = await import('./tokenCheckin')
    expect(dumateErrorText({ success: false, result: { message: '参数错误', code: 'PARAM' } }, 200)).toContain('参数错误')
    expect(dumateErrorText({ success: false, result: { message: '参数错误', code: 'PARAM' } }, 200)).not.toContain('重新登录')
    expect(dumateErrorText({ success: false, foo: 1 }, 200)).toContain('字段 success,foo')
    expect(dumateErrorText({ success: false, foo: 1 }, 200)).toContain('未判定为登录失效')
    expect(dumateErrorText({ success: false, message: '登录已过期', code: 401 }, 200)).toContain('请重新登录')
  })
})
}

// ===== 合并自 xhxManual697.test.ts（断言不变）=====
{
const core = readFileSync(new URL('./xhxManualClaim.ts', import.meta.url), 'utf8')
const rust = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')
const points = readFileSync(new URL('../components/PointsAutoTool.tsx', import.meta.url), 'utf8')
const poolPoints = readFileSync(new URL('../components/PoolPointsTool.tsx', import.meta.url), 'utf8')
const androidActivity = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt', import.meta.url), 'utf8')

describe('697 小浣熊领取窗免扫码', () => {
  it('桌面初始化脚本注入 localStorage 登录态，cookie 非 HttpOnly 回读后导航', () => {
    expect(rust).toContain('initialization_script(&init_script)')
    expect(rust).toContain('localStorage.setItem(ks[i],t)')
    expect(rust).toContain('.http_only(false)')
    expect(rust).toContain('acm_xhx_probe')
    expect(rust).toContain('"credential": fresh_cred')
  })
  it('扫码新凭据验证后回存账户池，未登录明示', () => {
    expect(core).toContain('winResult.credential')
    // 706 BUG-04：回存走 persistFreshXhxSecret，保存成功才更新内存提示
    expect(core).toContain('persistFreshXhxSecret({')
    expect(core).toContain("save: (id, secret) => updateTokenAccountSecret('xiaohuanxiong', id, secret)")
    expect(core).toContain('下次领取免扫码')
    expect(core).toContain('页面仍未登录')
  })
  it('安卓同口径注入存储并回传新凭据', () => {
    expect(androidActivity).toContain('onPageStarted')
    expect(androidActivity).toContain('localStorage.setItem(ks[i],t)')
    expect(androidActivity).toContain('freshCred')
  })
})

describe('697 DuMate redirect 判失效人话化', () => {
  it('redirect 到 login.bce 判登录失效，不糊 URL 原文', () => {
    const msg = dumateErrorText(
      { success: false, result: { redirect: 'https://login.bce.baidu.com?redirect=console.bce.baidu.com' } }, 200)
    expect(msg).toContain('登录已失效')
    expect(msg).toContain('重新登录')
    expect(msg).not.toContain('login.bce.baidu.com')
    expect(msg).not.toContain('未判定')
  })
})

describe('697 积分自动化主页清理', () => {
  it('汇总条整条清除，标题旁国内/国外胶囊清除', () => {
    expect(points).not.toContain('立即运行全部')
    expect(points).not.toContain("t('待运行')")
    expect(poolPoints).not.toContain("regionLabel === '国内').length}</span>")
    expect(points).toContain('nameOnly')
  })
})
}

// ===== 合并自 xhxBalance699.test.ts（断言不变）=====
{
// 699 回归：2126 余额显示 0（此前 3218）、领取窗未登录要扫码，
// 5420=3218、3793=6297 正常。根因：2126 凭据失效时余额接口回错误
// 形态无 available_points，旧代码 num(undefined)=0 假 0 覆盖缓存，
// 状态还判待手动领取开窗假装注入成功。修复：余额深挖字段、认不出
// undefined、user_info 验活判失效明示重登、0 不覆盖正余额缓存、
// 领取窗自动点「领取积分」直达滑块。

describe('699 小浣熊余额解析', () => {
  it('标准形态 available_points', () => {
    expect(parseXhxBalance({ code: 0, data: { available_points: 3218 } })).toBe(3218)
  })
  it('嵌套/变体字段深挖', () => {
    expect(parseXhxBalance({ data: { points: { availablePoints: '6297' } } })).toBe(6297)
    expect(parseXhxBalance({ data: { total_points: 100 } })).toBe(100)
  })
  it('错误形态认不出返回 undefined 不编造 0', () => {
    expect(parseXhxBalance({ code: 200001, message: 'token expired' })).toBeUndefined()
    expect(parseXhxBalance({ success: false, data: null })).toBeUndefined()
    expect(parseXhxBalance({})).toBeUndefined()
  })
  it('真 0 仍认', () => {
    expect(parseXhxBalance({ data: { available_points: 0 } })).toBe(0)
  })
})

describe('699 0 不覆盖正余额缓存', () => {
  it('tokenPool/mmPool/wbPool 均有守卫', () => {
    const tp = readFileSync(new URL('./tokenPool.ts', import.meta.url), 'utf8')
    const mm = readFileSync(new URL('./mmPool.ts', import.meta.url), 'utf8')
    const wb = readFileSync(new URL('./wbPool.ts', import.meta.url), 'utf8')
    expect(tp).toContain('balance === 0 && typeof entry.balance')
    expect(mm).toContain('balance === 0 && typeof entry.balance')
    expect(wb).toContain('summary.totalRemain === 0')
  })
  it('cacheTokenBalance 实测：3218 不被 0 冲掉', async () => {
    const m = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      get length() { return m.size },
      key: (i: number) => [...m.keys()][i] ?? null,
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => { m.set(k, String(v)) },
      removeItem: (k: string) => { m.delete(k) },
      clear: () => m.clear(),
    })
    ;(globalThis as any).window = {}
    vi.resetModules()
    const tp = await import('./tokenPool')
    const meta = await tp.addTokenAccount('xiaohuanxiong', '2126', 'tok-a')
    tp.cacheTokenBalance('xiaohuanxiong', meta.id, 3218)
    tp.cacheTokenBalance('xiaohuanxiong', meta.id, 0)
    expect(tp.listTokenMeta('xiaohuanxiong')[0].balance).toBe(3218)
    tp.cacheTokenBalance('xiaohuanxiong', meta.id, undefined)
    expect(tp.listTokenMeta('xiaohuanxiong')[0].balance).toBe(3218)
    tp.cacheTokenBalance('xiaohuanxiong', meta.id, 3518)
    expect(tp.listTokenMeta('xiaohuanxiong')[0].balance).toBe(3518)
  })
})

describe('699 失效判定与领取窗', () => {
  it('余额认不出+身份查不到判登录失效明示重登', () => {
    const s = readFileSync(new URL('./tokenCheckin.ts', import.meta.url), 'utf8')
    expect(s).toContain('小浣熊登录已失效（余额与身份接口都查不到）')
    expect(s).toContain('balance: undefined')
  })
  it('队列失效账号不开窗、明示、其他账号照常', () => {
    const s = readFileSync(new URL('./xhxManualClaim.ts', import.meta.url), 'utf8')
    expect(s).toContain('凭据失效（unknown）不开领取窗')
    expect(s).toContain('凭据已失效、页面未登录，扫码重新登录一次')
  })
  it('桌面+安卓领取窗自动点领取积分直达滑块', () => {
    const rs = readFileSync(new URL('../../desktop/src-tauri/src/lib.rs', import.meta.url), 'utf8')
    const kt = readFileSync(new URL('../../plugins/acm-login-capture/android/src/main/java/com/aicube/logincapture/LoginCaptureActivity.kt', import.meta.url), 'utf8')
    expect(rs).toContain("et==='领取积分'")
    expect(kt).toContain("et==='领取积分'")
  })
  it('卡片余额查不到回落缓存不明示 0', () => {
    const s = readFileSync(new URL('../components/CheckinTool.tsx', import.meta.url), 'utf8')
    expect(s).toContain('r.status?.balance ?? r.meta.balance')
    expect(s).toContain('s.status?.balance ?? s.meta.balance')
  })
})
}

// ===== 合并自 xhxIsolation700.test.ts（断言不变）=====
{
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
}
