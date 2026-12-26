import { describe, it, expect } from 'vitest'
import { friendlyNetworkError, stripUrlParams } from './networkError'

const DOUBAO_RAW = '请求失败：error sending request for url (https://www.doubao.com/alice/commerce/sale/subscription/quota/summary/?aid=582478&device_id=2697515174213273&fp=verify_2697515174213273&web_tab_id=65381c09-8a06-405d-800b-56e1c10eba41)'

describe('friendlyNetworkError 719', () => {
  it('豆包原文不带参数糊脸，给主机+代理提示', () => {
    const out = friendlyNetworkError(DOUBAO_RAW)
    expect(out).toContain('www.doubao.com')
    expect(out).toContain('规则模式')
    expect(out).not.toContain('device_id')
    expect(out).not.toContain('web_tab_id')
    expect(out).not.toContain('error sending request')
  })
  it('超时分类', () => {
    expect(friendlyNetworkError('error sending request: operation timed out', 'www.doubao.com')).toContain('超时')
  })
  it('业务错误只剥参数不吞原文', () => {
    const out = friendlyNetworkError('额度查询失败（HTTP 401）：https://x.com/a?token=secret123 未登录')
    expect(out).toContain('401')
    expect(out).not.toContain('secret123')
  })
  it('stripUrlParams 留路径去查询', () => {
    expect(stripUrlParams('见 https://a.com/b/c?x=1&y=2 好')).toBe('见 https://a.com/b/c 好')
  })
})
