// 720 守卫: 只读直连兜底推广到国内平台。只读(额度/余额/状态/目录/账号信息)
// 必须开 directFallback; 聊天/签到领取/登录/续期/换 token 有副作用绝不开,
// 防主路径已送达却直连重试造成重复提交。改调用点时同步改这里。
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8')

describe('720 只读直连兜底覆盖', () => {
  it('各平台只读请求已开兜底', () => {
    const checkin = read('src/core/checkin.ts')
    // MiniMax 用户信息 + minimaxApi GET + WorkBuddy 账号 + wbPost 状态查询
    expect(checkin).toContain("directFallback: method === 'GET'")
    expect(checkin).toContain("wbPost(cred, '/v2/billing/meter/checkin-activity-status', true)")
    expect(checkin).toContain("wbPost(cred, '/v2/billing/meter/checkin-status', true)")

    const catalog = read('src/core/platformModelFetch.ts')
    // 灵犀/DuMate(token+目录)/小浣熊/Qoder(目录+文档)/MiniMax(目录+文档) 全 GET 目录
    expect(catalog.match(/directFallback: true/g)?.length).toBeGreaterThanOrEqual(8)

    const token = read('src/core/tokenCheckin.ts')
    // 豆包 detail/灵犀/DuMate/小浣熊 GET/天翼状态/Qoder 活动清单
    expect(token).toContain('directFallback: readOnly')
    expect(token.match(/method === 'GET'/g)?.length).toBeGreaterThanOrEqual(3)

    expect(read('src/core/autoclaw.ts').match(/directFallback: true/g)?.length).toBeGreaterThanOrEqual(3) // 钱包+目录x2
    expect(read('src/core/wbPool.ts').match(/directFallback: true/g)?.length).toBeGreaterThanOrEqual(2) // 目录+积分查询
    expect(read('src/core/marvis.ts')).toContain('marvis_get_wallet') // 钱包走 httpFull readOnly
    expect(read('src/core/marvis.ts').match(/body, true\)/g)?.length).toBeGreaterThanOrEqual(2)
    expect(read('src/core/pointsAuto.ts')).toContain("directFallback: method === 'GET'")
    expect(read('src/core/qoderLogin.ts')).toContain('directFallback: true') // userinfo
  })

  it('副作用请求不开兜底', () => {
    // 领取/聊天/登录/续期行不得带 directFallback: true
    const files = [
      'src/core/checkin.ts', 'src/core/tokenCheckin.ts', 'src/core/autoclaw.ts',
      'src/core/marvis.ts', 'src/core/wbPool.ts', 'src/core/qoderLogin.ts',
      'src/core/extraPoolChat.ts', 'src/core/pointsAuto.ts',
    ]
    const bad = /daily-checkin|signin\/claim|chat\/completions|agent-login|agent-send-code|refresh_token|deviceToken\/refresh|jobToken\/exchange|loginBonus'/
    for (const f of files) {
      for (const line of read(f).split('\n')) {
        if (bad.test(line)) expect(line, `${f}: ${line.trim()}`).not.toContain('directFallback: true')
      }
    }
    // 天翼领取是 GET: taClaim 的 callJson 不得传 readOnly true
    const token = read('src/core/tokenCheckin.ts')
    const claim = token.slice(token.indexOf('async function taClaim'))
    expect(claim.slice(0, claim.indexOf('callJson') + 200)).not.toContain(', true)')
  })
})
