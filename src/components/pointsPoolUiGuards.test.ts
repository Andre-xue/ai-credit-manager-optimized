// v0.1.713 DUP-01/06/07 测试归并：原版本号测试文件（autoRow659.test.ts、compact661.test.ts、platformEarnings658.test.ts、pointsNoLogin676.test.ts、poolNoCheckin675.test.ts、pointsHome696.test.ts、poolHome698.test.ts）
// 按功能合并到本文件，断言原样保留（行为用例测行为、界面/源码守卫归并保留）。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

// ===== 合并自 autoRow659.test.ts（断言不变）=====
{
// v0.1.659 回归守卫：658 小窗自动化行全崩（名称竖排、开关压字、时点
// select 溢出整行）。根因 redesign.css 在 styles.css 之后加载，
// .input{width:100%} 同特异性反压 .auto-hour{width:84px}。时点宽度必须
// 双类特异性 .auto-card .auto-hour，名称单行不换行。



const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const styles = read('src/styles.css')
const redesign = read('src/redesign.css')
const main = read('src/main.tsx')

describe('659 小窗自动化行不崩', () => {
  it('redesign 后加载且 .input 宽 100%（根因前提仍在）', () => {
    expect(main.indexOf('styles.css')).toBeLessThan(main.indexOf('redesign.css'))
    expect(redesign).toContain('.input, .select, input.input, select.select { width: 100%')
  })

  it('时点 select 双类特异性定宽，不被 .input 撑满', () => {
    expect(styles).toContain('.auto-card .auto-hour{width:84px;flex:0 0 84px')
    expect(styles).not.toMatch(/(^|\n)\.auto-hour\{/)
  })

  it('名称单行不竖排、行不溢出', () => {
    expect(styles).toContain('.auto-card-name{flex:1 1 auto;min-width:0')
    expect(styles).toContain('white-space:nowrap;overflow:hidden;text-overflow:ellipsis')
    expect(styles).toContain('max-width:100%;box-sizing:border-box;overflow:hidden')
  })
})

describe('659 平台设置进小窗、模型列表去除', () => {
  const acct = read('src/components/AccountSettings.tsx')
  const poolSel = read('src/components/PoolModelSelect.tsx')
  it('小窗横向排分配策略+池默认模型', () => {
    expect(acct).toContain("t('本账号设置')")
    expect(acct).toContain("t('分配策略')")
    expect(acct).toContain('PoolDefaultModelSelect')
  })
  it('平台页平台设置区与模型列表全删', () => {
    for (const f of ['src/components/AccountPoolTool.tsx', 'src/components/PointsAutoTool.tsx']) {
      expect(read(f)).not.toContain('PlatformSettingsSection')
    }
    expect(poolSel).not.toContain('model-list')
    expect(poolSel).not.toContain('刷新模型')
    expect(styles).not.toContain('.plat-set{')
    expect(styles).not.toContain('.model-list{')
  })
})
}

// ===== 合并自 compact661.test.ts（断言不变）=====
{
// v0.1.661 回归守卫：积分自动化入口账号设置小窗删备注名区与平台设置区
// （分配策略/池默认模型），只留启用+自动化+今日收益；账户池入口完整不变。



const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const acct = read('src/components/AccountSettings.tsx')
const checkin = read('src/components/CheckinTool.tsx')
const points = read('src/components/PointsAutoTool.tsx')
const pool = read('src/components/AccountPoolTool.tsx')

describe('661 积分自动化小窗精简', () => {
  it('备注名/留底/设为当前/平台设置都受 compact 守卫', () => {
    expect(acct).toContain('{!props.compact && (\n        <div className="set-row">\n          <span className="set-label">{t(\'备注名\')}')
    expect(acct).toContain('{!props.compact && reserve && (')
    expect(acct).toContain('{!props.compact && showPin && (')
    expect(acct).toContain('{!props.compact && (POOL_CATALOG_PLATFORMS as string[]).includes(platform) && (')
  })

  it('启用两入口都在；自动化+今日收益只在积分入口（675 账户池不见积分签到）', () => {
    expect(acct).toContain("t('启用')")
    expect(acct).toContain("t('自动化')")
    expect(acct).toContain("t('今日收益')")
    expect(acct).toContain('props.compact && !!automation?.length')
    expect(acct).toContain('props.compact && (() => {')
  })

  it('只有积分自动化入口传 pointsEntry，账户池入口不传', () => {
    expect(points).toContain('onlyPlatform={meta.id} pointsEntry')
    expect(pool).not.toContain('pointsEntry')
    // CheckinTool 三处账号卡（token/WorkBuddy/MiniMax）都透传
    expect(checkin.match(/compact=\{(compact|pointsEntry)\}/g)).toHaveLength(4) // 三处账号卡 + TokenPlatformSection 透传
    expect(checkin).toContain('compact={pointsEntry} hideCheckin={poolEntry} hideLogin={pointsEntry}')
  })
})

describe('661 今日收益卡日期标签', () => {
  it('每卡带上海日期标签（账本条目/签到运行时间戳）', () => {
    expect(acct).toContain('date: shanghaiDayKey(e.at).slice(5)')
    expect(acct).toContain('date: shanghaiDayKey(last?.at).slice(5)')
    expect(acct).toContain('<span className="earn-date">{c.date}</span>')
    expect(read('src/styles.css')).toContain('.earn-date{')
  })
})

describe('661 小窗顶部四列统一高度基线对齐', () => {
  const styles = read('src/styles.css')
  it('标签同高、控件区与输入/下拉/按钮同高 40px、列拉伸齐底', () => {
    expect(styles).toContain('.acct-top-grid .set-label{flex:none;height:20px;line-height:20px}')
    expect(styles).toContain('min-height:40px;align-items:center')
    expect(styles).toContain('.acct-top-grid .set-ctl textarea,.acct-top-grid .set-ctl select,.acct-top-grid .set-ctl input{flex:1;min-width:0;height:40px')
    expect(styles).toContain('.acct-top-grid .set-ctl .btn{flex:none;white-space:nowrap;height:40px')
    expect(styles).toContain('align-items:stretch}')
  })
})
}

// ===== 合并自 platformEarnings658.test.ts（断言不变）=====
{
// v0.1.658 回归守卫：平台详情页底部「今日收益」折叠区已删（657 只把
// 收益加进每账号小窗、漏删 652 模板的 EarningsFold 调用，真机仍可见）。
// 今日收益明细只在每账号设置小窗；账户池/积分自动化两入口、桌面+手机
// 共用同一套组件，源码级断言防折叠区再被加回。



const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const platformDetail = read('src/components/PlatformDetail.tsx')
const accountPool = read('src/components/AccountPoolTool.tsx')
const pointsAuto = read('src/components/PointsAutoTool.tsx')
const accountSettings = read('src/components/AccountSettings.tsx')
const styles = read('src/styles.css')

describe('658 平台详情删今日收益折叠区', () => {
  it('EarningsFold 组件与两入口调用全部删除', () => {
    for (const src of [platformDetail, accountPool, pointsAuto]) {
      expect(src).not.toContain('EarningsFold')
    }
    expect(accountPool).not.toContain('const earnings =')
  })

  it('账号小窗 portal 到壳层、限宽不溢出（不被侧边栏遮挡）', () => {
    expect(accountSettings).toContain('createPortal')
    expect(accountSettings).toContain("document.querySelector('.app-shell')")
    expect(styles).toContain('max-width:calc(100vw - 40px)')
    expect(styles).toContain('.acct-modal .set-ctl{min-width:0}')
  })

  it('小窗紧凑排：顶部等宽无空白、自动化一项一行', () => {
    expect(styles).toContain('.acct-top-grid .set-label{flex:none;height:20px;line-height:20px}')
    expect(styles).toContain('repeat(auto-fit,minmax(min(100%,150px),1fr))')
    expect(styles).toContain('.auto-card{border:1px solid var(--border);border-radius:14px;padding:8px 12px;display:flex;flex-direction:row')
    expect(accountSettings).not.toContain('auto-card-head')
    expect(accountSettings).not.toContain('auto-card-ctl')
  })

  it('每账号设置小窗内的今日收益明细保留', () => {
    expect(accountSettings).toContain("t('今日收益')")
    expect(accountSettings).toContain('earn-strip')
  })
})
}

// ===== 合并自 pointsNoLogin676.test.ts（断言不变）=====
{
// v0.1.676 回归守卫：积分自动化删添加/登录按钮全平台（含 Qoder 国际版
// 粘贴添加），账户池统一登录管理。积分侧只留签到/刷新，空态/失效引导
// 去账户池对应平台；池侧登录获取/添加/重新登录全保留。



const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const checkin = read('src/components/CheckinTool.tsx')
const points = read('src/components/PointsAutoTool.tsx')
const poolPoints = read('src/components/PoolPointsTool.tsx')
const doubao = read('src/components/DoubaoPoolPanel.tsx')

describe('676 积分自动化无添加/登录按钮', () => {
  it('令牌类平台（含 Qoder 国内/国际粘贴添加）登录/添加/粘贴表单/重新登录受 hideLogin 守卫', () => {
    expect(checkin).toContain('hideLogin={pointsEntry}')
    expect(checkin).toContain('{!hideLogin && loginSupported && (') // 679 起含 Qoder 设备登录
    expect(checkin).toContain('{!hideLogin && !loginSupported && (')
    expect(checkin).toContain('{!hideLogin && isQoderPlatform(id) && (') // 粘贴 PAT 兜底同受守卫
    expect(checkin).toContain('{!hideLogin && adding && (')
    expect(checkin).toContain('{r.error && !hideLogin && loginSupported && (')
    // Qoder 国际版走令牌类通用区块，同一守卫覆盖，不单独放行
    expect(checkin).not.toContain("id === 'qoder-intl'")
  })

  it('MiniMax 添加账号与授权面板积分侧隐藏，池侧保留', () => {
    expect(checkin).toContain('{!pointsEntry && (\n            <button className="btn sm" disabled={busy === \'mm-auth\'')
    expect(checkin).toContain('{!pointsEntry && mmAuth && (')
    expect(checkin).toContain('添加账号')
  })

  it('积分主页卡无添加账号引导，空态/失效引导去账户池对应平台', () => {
    expect(points).not.toContain('添加账号')
    expect(points).toContain("t('账号在账户池统一登录管理')")
    expect(checkin).toContain("onOpenPool('workbuddy')")
    expect(checkin).toContain("onOpenPool('minimax')")
    expect(checkin).toContain('onOpenPool(effectiveTab)')
    expect(poolPoints).toContain("pid === 'doubao' ? 'doubao' : `checkin:${pid}`")
  })

  it('账户池侧登录管理保留，豆包网页提示不再指向积分自动化粘贴', () => {
    expect(checkin).toContain("t('登录获取')")
    expect(checkin).toContain("t('重新登录')")
    expect(doubao).not.toContain('积分自动化粘贴添加')
    expect(doubao).toContain('账户池登录')
  })

  it('积分侧签到保留', () => {
    expect(checkin).toContain('全部签到（{claimable}）')
    expect(checkin).toContain('全部签到（{mmClaimable}）')
  })
})
}

// ===== 合并自 poolNoCheckin675.test.ts（断言不变）=====
{
// v0.1.675 回归守卫：积分签到不出现在账户池（Ethan 圈改 MiniMax 详情：
// 待签到/可签到 +400/签到按钮/全部签到）。只留积分自动化，全平台同口径：
// 账户池详情（CheckinTool poolEntry）+ WorkBuddy/豆包池面板 + 账户池主页卡
// + 账号小窗（自动化/今日收益只在积分入口 compact）。



const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')
const pool = read('src/components/AccountPoolTool.tsx')
const checkin = read('src/components/CheckinTool.tsx')
const points = read('src/components/PointsAutoTool.tsx')
const wb = read('src/components/WbPoolTool.tsx')
const doubao = read('src/components/DoubaoPoolPanel.tsx')
const acct = read('src/components/AccountSettings.tsx')
const detail = read('src/components/PlatformDetail.tsx')

describe('675 账户池不见积分签到', () => {
  it('账户池入口传 poolEntry，积分自动化入口传 pointsEntry 不传 poolEntry', () => {
    expect(pool).toContain('onlyPlatform={pid} poolEntry')
    expect(points).toContain('onlyPlatform={meta.id} pointsEntry')
    expect(points).not.toContain('poolEntry')
  })

  it('CheckinTool 三家全部签到/签到按钮/自动化都受 poolEntry 守卫', () => {
    expect(checkin).toContain("{!hideCheckin && claimable > 0 && (")
    expect(checkin).toContain("{!poolEntry && wbClaimable > 0 && (")
    expect(checkin).toContain("{!poolEntry && mmClaimable > 0 && (")
    expect(checkin).toContain("{!hideCheckin && r.status?.state === 'claimable' && (")
    expect(checkin).toContain("actions={!poolEntry && s.status?.state === 'claimable' ? (")
    expect(checkin.match(/automation=\{(hideCheckin|poolEntry) \? undefined/g)).toHaveLength(3)
    expect(checkin).toContain('hideCheckin={poolEntry}')
  })

  it('账户池卡面状态是可用/异常，不再待签到/可签到文案', () => {
    // poolEntry 分支状态只用可用，签到文案只在非 pool 分支
    expect(checkin.match(/t\('可用'\)/g)?.length).toBeGreaterThanOrEqual(3)
    expect(checkin).toContain("hideCheckin\n                  ? (r.error ? t('异常') : r.status ? t('可用') : '…')")
  })

  it('WorkBuddy/豆包池面板无签到按钮、无自动化、无签到状态行', () => {
    expect(wb).not.toContain('poolClaimOne')
    expect(wb).not.toContain('automation=')
    expect(wb).not.toContain("t('签到')")
    expect(wb).not.toContain('info.status.message')
    expect(doubao).not.toContain('automation=')
    expect(doubao).not.toContain('checkinAutoItem')
  })

  it('账户池主页卡无待签/已签/每日签到，只留余额真值+当前账号', () => {
    expect(pool).not.toContain('signFoot')
    expect(pool).not.toContain('signedToday')
    expect(pool).not.toContain("t('每日签到')")
    expect(pool).not.toContain("t('{n} 待签到'")
    expect(pool).toContain("unit: t('合计积分')")
    expect(pool).toContain('poolFoot(cur ? accountDisplayName(pid, cur.id, cur.label) : \'\')')
  })

  it('账号小窗自动化+今日收益只在积分入口（compact）', () => {
    expect(acct).toContain('props.compact && !!automation?.length')
    expect(acct).toContain('props.compact && (() => {')
  })

  it('SummaryRow 死签到 props 已删（pending/全部签到）', () => {
    expect(detail).not.toContain('claimLabel')
    expect(detail).not.toContain('待签到')
  })

  it('积分自动化侧签到保留：全部签到/签到按钮/待签到仍在 CheckinTool', () => {
    expect(checkin).toContain('全部签到（{claimable}）')
    expect(checkin).toContain('全部签到（{wbClaimable}）')
    expect(checkin).toContain('全部签到（{mmClaimable}）')
    expect(checkin).toContain("t('待签到')")
  })
})
}

// ===== 合并自 pointsHome696.test.ts（断言不变）=====
{
const points = readFileSync(new URL('./PointsAutoTool.tsx', import.meta.url), 'utf8')
const detail = readFileSync(new URL('./PlatformDetail.tsx', import.meta.url), 'utf8')
describe('696 积分自动化主页预览定版', () => {
  it('主页仅名称卡，汇总去今日收益失败改待手动领取', () => {
    expect(points).toContain('nameOnly')
    expect(points).toContain("t('待手动领取')")
    expect(points).not.toContain("t('今日收益')} <b>{gainText}")
    expect(detail).toContain('nameOnly?: boolean')
    // 716 国外模块删除：地区切换整段去除，两主页都不再有 keepRegion
    expect(detail).not.toContain('keepRegion')
    expect(points).not.toContain('keepRegion')
  })
})
}

// ===== 合并自 poolHome698.test.ts（断言不变）=====
{
const poolPoints = readFileSync(new URL('./PoolPointsTool.tsx', import.meta.url), 'utf8')
const accountPool = readFileSync(new URL('./AccountPoolTool.tsx', import.meta.url), 'utf8')
const platformDetail = readFileSync(new URL('./PlatformDetail.tsx', import.meta.url), 'utf8')

describe('698 账户池标题行整行去除', () => {
  it('账号/签到 国内10 国外6 标题行不再渲染，设置入口保留', () => {
    expect(poolPoints).not.toContain("{t('国内')} 10")
    expect(poolPoints).not.toContain("{t('国外')} 6")
    expect(poolPoints).toContain("isHome && tab === 'pool'")
    expect(poolPoints).toContain('settings-btn')
  })
  it('716 国外模块删除：无地区切换/国外卡，主页只显示名称+异常红点', () => {
    expect(accountPool).toContain('PlatformCardSection')
    expect(accountPool).toContain('nameOnly')
    expect(accountPool).not.toContain('keepRegion')
    expect(accountPool).not.toContain('globalCards')
    expect(accountPool).not.toContain('autoclaw-intl')
    expect(platformDetail).not.toContain('PlatformRegion')
    expect(accountPool).toContain('needsRelogin')
    expect(platformDetail).toContain('c.alert')
    expect(accountPool).toContain("t('当前使用 {name}'")
    expect(accountPool).toContain("t('合计 {n} 积分'")
  })
})
}
