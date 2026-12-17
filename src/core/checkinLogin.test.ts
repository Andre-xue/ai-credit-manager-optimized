import { describe, expect, it } from 'vitest'
import { CHECKIN_PLATFORMS, TOKEN_PLATFORM_IDS, platformMeta } from './checkinPlatforms'
import { extractCredential, extractCredentialFromString } from './checkinLogin'

describe('签到登录获取配置', () => {
  it('Cookie 类平台都有登录配置，Qoder PAT 不提供', () => {
    for (const id of TOKEN_PLATFORM_IDS) {
      const login = platformMeta(id).login
      if (id.startsWith('qoder')) expect(login).toBeUndefined()
      else {
        expect(login, id).toBeTruthy()
        expect(login!.loginUrl.startsWith('https://')).toBe(true)
        expect(login!.allowedHosts.length).toBeGreaterThan(0)
        if (login!.mode === 'value') expect(login!.cookieNames?.length).toBeGreaterThan(0)
        else expect((login!.requiredAny?.length ?? 0) + (login!.requiredAll?.length ?? 0)).toBeGreaterThan(0)
      }
    }
    const ta = CHECKIN_PLATFORMS.find(p => p.id === 'teleagent')!.login!
    // 根路径落应用广场不下发 token，必须走 TeleAgent 登录入口（643 真机根因）
    expect(ta.loginUrl).toContain('/meter/teleagent-login/login')
    expect(ta.cookieNames).toEqual(['operationToken', 'operToken', 'x-token', 'X-Token'])
    expect(ta.cookieUrls?.some(u => u.endsWith('/teleagent'))).toBe(true)
    expect(ta.storageKeys).toContain('user_token')
  })
  it('value 提取目标 cookie，缺失返回 null', () => {
    const cfg = platformMeta('teleagent').login!
    expect(extractCredential(cfg, [{ name: 'a', value: '1' }, { name: 'operationToken', value: 'tok' }])).toBe('tok')
    expect(extractCredential(cfg, [{ name: 'a', value: '1' }])).toBeNull()
    expect(extractCredentialFromString(cfg, 'a=1; operationToken=tok2')).toBe('tok2')
    expect(extractCredentialFromString(cfg, 'operToken=tok3')).toBe('tok3')
    expect(extractCredentialFromString(cfg, 'x-token=tok4')).toBe('tok4')
    // cookie 优先于 localStorage 桥接
    expect(extractCredentialFromString(cfg, 'acm_ls_capture=ls%20tok; operationToken=tok5')).toBe('tok5')
    expect(extractCredentialFromString(cfg, 'acm_ls_capture=ls%20tok')).toBe('ls tok')
  })
  it('whole 组装整串且必须含必需 cookie', () => {
    const cfg = platformMeta('dumate').login!
    expect(extractCredential(cfg, [{ name: 'x', value: '1' }])).toBeNull()
    expect(extractCredential(cfg, [{ name: 'bce-user-info', value: 'c' }, { name: 'x', value: '1' }])).toBeNull() // 684:只有 bce-user-info 无会话标记不抓
    expect(extractCredential(cfg, [{ name: 'bce-sessionid', value: 's' }, { name: 'bce-user-info', value: 'c' }])).toBe('bce-sessionid=s; bce-user-info=c')
    const db = platformMeta('doubao').login!
    expect(extractCredentialFromString(db, 'ttwid=1; sessionid=s')).toBe('ttwid=1; sessionid=s')
    expect(db.loginUrl).toContain('/chat/')
    expect(db.requiredAny).toContain('uid_tt')
    // document.cookie 桥接合并
    expect(extractCredentialFromString(db, 'acm_doc_cookie=' + encodeURIComponent('sessionid=abc; uid_tt=9')))
      .toBe('sessionid=abc; uid_tt=9')
  })
})

describe('upsert 更新而非重复添加', () => {
  it('同名/id 更新凭据', async () => {
    const store = new Map<string, string>()
    ;(globalThis as unknown as { localStorage: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v) },
      removeItem: (k: string) => { store.delete(k) },
      clear: () => store.clear(),
    }
    const { upsertTokenAccount, listTokenMeta, loadTokenSecret } = await import('./tokenPool')
    const a = await upsertTokenAccount('teleagent', 'andre', 'old')
    expect(a.updated).toBe(false)
    const b = await upsertTokenAccount('teleagent', 'andre', 'new', undefined, { dedupeByLabel: true }) // 681:真实/自填名同名才更新，默认名撞名新增
    expect(b.updated).toBe(true)
    expect(listTokenMeta('teleagent')).toHaveLength(1)
    expect(await loadTokenSecret('teleagent', a.meta.id)).toBe('new')
    const c = await upsertTokenAccount('teleagent', '改名也不新增', 'newer', a.meta.id)
    expect(c.updated).toBe(true)
    expect(listTokenMeta('teleagent')).toHaveLength(1)
  })
})
