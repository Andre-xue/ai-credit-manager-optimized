// 签到平台注册表：按「国内/国外 × 功能」分类；每平台一个自动签到开关（仅本机保存）。
// 关掉某平台后，批量签到（自动签到、菜单栏一键签到）会跳过它；逐个账号的手动签到不受影响。
// 新平台接入时在这里登记一行，签到页分组与自动签到过滤会自动跟上。

export type CheckinPlatformId =
  | 'workbuddy' | 'minimax'
  | 'doubao' | 'lingxi' | 'dumate' | 'xiaohuanxiong' | 'teleagent'
  | 'qoder-cn' | 'qoder-intl'

export interface CheckinLoginConfig {
  /** 官方登录页（内嵌窗口打开，用户自己输账号密码） */
  loginUrl: string
  /** 读 Cookie 的目标地址 */
  cookieUrl: string
  /** 额外探测地址：cookie 可能按 Path 下发（如 /teleagent），根路径读不到 */
  cookieUrls?: string[]
  /** cookie 抓不到时读 localStorage 的键（经页面内桥接回传） */
  storageKeys?: string[]
  /** value=只取目标 cookie 值；whole=整串 Cookie */
  mode: 'value' | 'whole'
  /** value 模式按序找的目标 cookie 名 */
  cookieNames?: string[]
  /** value 模式目标 cookie 名后缀（旧版带前缀的 token 名，如 <前缀>raccoon_token） */
  cookieNameSuffixes?: string[]
  /** 凭据只在当前页路径命中其一后才算抓到（防登录页游客 token 抢先关窗） */
  successPathPrefixes?: string[]
  /** whole 模式必须包含其一才算登录成功 */
  requiredAny?: string[]
  /** whole 模式必须全部包含才算登录成功（防只抓到半套 cookie 就关窗） */
  requiredAll?: string[]
  /** 内嵌窗口允许跳转的域名后缀（官方登录及必要跳转域） */
  allowedHosts: string[]
}

export interface CheckinPlatformMeta {
  id: CheckinPlatformId
  name: string
  regionLabel: '国内' | '国外'
  category: string
  /** 每日签到收益的单位文案 */
  unit: string
  /** 凭据获取与使用说明（签到页可折叠展开） */
  guide: string[]
  /** 一键登录抓凭据配置；缺省=形态不适合（如 PAT），不提供按钮 */
  login?: CheckinLoginConfig
  /** 683：免费签到核实结论。false = 每日积分只给试用/付费用户（Qoder 国内+国际
   * 2026-11-19 起免费用户不可领），不进积分自动化，只留账户池；缺省 true */
  freeCheckin?: boolean
}

const COOKIE_GUIDE_TAIL = '凭据只加密存在本机保险箱里，不上传、不云同步；失效了点「重新登录」即可。'

export const CHECKIN_PLATFORMS: CheckinPlatformMeta[] = [
  {
    id: 'workbuddy', name: 'WorkBuddy', regionLabel: '国内', category: 'AI 编程工具', unit: '积分',
    guide: [
      '账号在本页上方的「WorkBuddy 账号池」页签里添加：点添加账号会打开腾讯官方授权页，登录后自动入池，不用手动复制任何东西。',
      '每个账号每天签到 100 积分；账号多了可以在账号池里逐个添加，签到时全部一起签。',
      '令牌只加密存本机（多设备会互相顶掉登录态，所以不要在别的工具里同时用同一账号签到）。',
    ],
  },
  {
    id: 'qoder-cn', name: 'Qoder（国内版）', regionLabel: '国内', category: 'AI 编程工具', unit: 'Credits', freeCheckin: false,
    guide: [
      '点「登录获取」会打开 Qoder 官方登录页，登录并确认授权后账号自动添加，不用生成令牌。',
      '兜底：也可点「粘贴 PAT」，把在 qoder.com.cn 设置里生成的个人访问令牌（PAT）粘贴添加。',
      '每日 100 Credits 活动只对 Pro 试用与付费个人用户开放，免费账号领不了，所以不在积分自动化里，只在账户池管理账号。',
      '国内版与国际版是两套账号，令牌不能混用。',
    ],
  },
  {
    id: 'qoder-intl', name: 'Qoder（国际版）', regionLabel: '国外', category: 'AI 编程工具', unit: 'Credits', freeCheckin: false,
    guide: [
      '点「登录获取」会打开 Qoder 官方登录页，登录并确认授权后账号自动添加，不用生成令牌。',
      '兜底：也可点「粘贴 PAT」，把在 qoder.com 设置里生成的个人访问令牌（PAT）粘贴添加。',
      '每日 100 Credits 活动自 2026-11-19 起只对 Pro 试用与付费个人用户开放，免费账号领不了，所以不在积分自动化里，只在账户池管理账号。',
      '国际版与国内版是两套账号，令牌不能混用。',
    ],
  },
  {
    id: 'minimax', name: 'MiniMax', regionLabel: '国内', category: '大模型平台', unit: '积分',
    guide: [
      '点「添加账号」会给一个授权链接和设备码：在浏览器打开链接、登录 MiniMax、输入设备码确认，账号就加进来了。',
      '每日签到基础 400 积分，第 4 天和第 7 天 1000 积分，按 7 天一轮循环。',
    ],
  },
  {
    id: 'doubao', name: '豆包', regionLabel: '国内', category: 'AI 助手', unit: '额度',
    guide: [
      '每天签到 +200 体验额度（个人账号，飞书/工作版没有签到任务）。点「登录获取」在官方页登录即可，凭据自动保存。',
      COOKIE_GUIDE_TAIL,
    ],
    login: { loginUrl: 'https://www.doubao.com/chat/', cookieUrl: 'https://www.doubao.com/chat/', cookieUrls: ['https://www.doubao.com/', 'https://www.doubao.com/chat/', 'https://doubao.com/', 'https://www.doubao.com/passport/', 'https://passport.bytedance.com/', 'https://www.bytedance.com/', 'https://zijieapi.com/'], mode: 'whole', requiredAny: ['sessionid', 'sessionid_ss', 'sid_tt', 'sid_guard', 'uid_tt', 'uid_tt_ss'], allowedHosts: ['doubao.com', 'bytedance.com', 'zijieapi.com', 'feishu.cn', 'larksuite.com', 'snssdk.com'] },
  },
  {
    id: 'xiaohuanxiong', name: '商汤小浣熊', regionLabel: '国内', category: 'AI 助手', unit: '积分',
    guide: [
      '每日积分登录发放，「签到」确认到账并续期。点「登录获取」在官方页用微信扫码或手机号登录，跳回工作台后自动保存。',
      '兜底：也可 F12 复制 Cookie 里的 xhx_token / raccoon_token 粘贴添加。',
      COOKIE_GUIDE_TAIL,
    ],
    // 682：微信扫码必须直达官方登录页（product_code=work，登完回 /work/home）；
    // 首页入口会先下发游客 xhx_token，只认 cookie 存在会在扫码前抢先关窗，
    // 故等跳回 /work 工作台才抓；微信授权域放行，旧版 raccoon_token 一并认。
    login: { loginUrl: 'https://xiaohuanxiong.com/login?product_code=work&redirect_url=%2Fwork%2Fhome', cookieUrl: 'https://xiaohuanxiong.com/work/home', cookieUrls: ['https://xiaohuanxiong.com/', 'https://xiaohuanxiong.com/login?product_code=work&redirect_url=%2Fwork%2Fhome', 'https://xiaohuanxiong.com/work/home'], mode: 'value', cookieNames: ['xhx_token', 'raccoon_token'], cookieNameSuffixes: ['raccoon_token'], successPathPrefixes: ['/work'], allowedHosts: ['xiaohuanxiong.com', 'sensetime.com', 'weixin.qq.com', 'qq.com'] },
  },
  {
    id: 'teleagent', name: '天翼 AI', regionLabel: '国内', category: 'AI 助手', unit: '积分',
    guide: [
      '签到在 TeleAgent「积分福利社」，这里自动领。点「登录获取」在官方页登录即可。',
      '兜底：也可 F12 复制 Cookie 里的 operationToken 粘贴添加。',
      COOKIE_GUIDE_TAIL,
    ],
    login: { loginUrl: 'https://agent.teleai.com.cn/meter/teleagent-login/login', cookieUrl: 'https://agent.teleai.com.cn/teleagent', cookieUrls: ['https://agent.teleai.com.cn/', 'https://agent.teleai.com.cn/teleagent', 'https://agent.teleai.com.cn/meter/teleagent-login/login'], mode: 'value', cookieNames: ['operationToken', 'operToken', 'x-token', 'X-Token'], storageKeys: ['user_token', 'sso_token', 'console_token'], allowedHosts: ['teleai.com.cn', '189.cn', 'chinatelecom.com.cn'] },
  },
  {
    id: 'lingxi', name: 'WPS 灵犀', regionLabel: '国内', category: 'AI 办公', unit: '智点',
    guide: [
      '每天签到领智点。点「登录获取」在官方页登录即可。',
      '兜底：也可 F12 复制 Cookie 里的 wps_sid 粘贴添加。',
      COOKIE_GUIDE_TAIL,
    ],
    // 684：灵犀国内版入口是 lingxi.kdocs.cn，lingxi.wps.cn 是海外版，
    // 国内打开白屏/跳 kdocs 又被白名单拦。改直达国内入口并放行 kdocs.cn。
    // 686：真机登录成功仍未捕获——kdocs 登录下发的是 kso_sid 等会话 cookie，
    // wps_sid 在 .wps.cn 域、cookies_for_url 探不到就永远等不到。改整罐
    // 抓取（wps_sid/kso_sid 任一即算登录），签到请求整串 Cookie 交服务端裁决。
    // 690：真机微信扫码登录成功（余额可见）关窗仍 0 账号，可读清单无
    // kso_sid/wps_sid——会话 cookie 在父域 .kdocs.cn/.wps.cn，探测补父域
    // 地址，桌面改 cookies() 全量读（含 HttpOnly）按白名单域过滤。
    login: { loginUrl: 'https://lingxi.kdocs.cn/', cookieUrl: 'https://lingxi.kdocs.cn/', cookieUrls: ['https://lingxi.kdocs.cn/', 'https://lingxi.wps.cn/', 'https://www.wps.cn/', 'https://www.kdocs.cn/', 'https://account.wps.cn/', 'https://kdocs.cn/', 'https://wps.cn/', 'https://lingxi.kdocs.cn/api/public/v1/tasks'], mode: 'whole', requiredAny: ['wps_sid', 'kso_sid'], allowedHosts: ['kdocs.cn', 'wps.cn', 'wps.com', 'kingsoft.com'] },
  },
  {
    id: 'dumate', name: '百度 DuMate', regionLabel: '国内', category: 'AI 办公', unit: '积分',
    guide: [
      '每天签到领积分。点「登录获取」在官方页登录即可。',
      '兜底：也可 F12 复制整行 Cookie（须含 bce-sessionid 与 bce-user-info）粘贴添加。',
      COOKIE_GUIDE_TAIL,
    ],
    // 684：683 真机登录成功进控制台却不入池——bce-sessionid 在 WKWebView 的
    // cookies_for_url(console/www) 里读不到（域/Path 不匹配），requiredAll
    // 两件齐全永远等不到。改：bce-user-info 必备 + 会话标记任一
    // （bce-sessionid/bce-session/SIGNIN_UC/bce-login-display-name，CAS 登录后
    // 才下发），探测地址扩到 bce 根域、passport 与 DuMate 接口路径，整罐
    // cookie 交前端验证接口裁决，不再卡死在读不到的那一条上。
    login: { loginUrl: 'https://console.bce.baidu.com/', cookieUrl: 'https://console.bce.baidu.com/', cookieUrls: ['https://console.bce.baidu.com/', 'https://bce.baidu.com/', 'https://console.bce.baidu.com/api/dumate/points/loginBonusInfo', 'https://passport.baidu.com/', 'https://www.baidu.com/'], mode: 'whole', requiredAll: ['bce-user-info'], requiredAny: ['bce-sessionid', 'bce-session', 'SIGNIN_UC', 'bce-login-display-name'], allowedHosts: ['baidu.com'] },
  },
]

/** 走令牌池（粘贴凭据）的平台 id 列表 */
export const TOKEN_PLATFORM_IDS: CheckinPlatformId[] = [
  'doubao', 'lingxi', 'dumate', 'xiaohuanxiong', 'teleagent', 'qoder-cn', 'qoder-intl',
]

/** 积分自动化平台：只留免费可签到领积分的（683 核实，Qoder 国内/国际剔除） */
export const POINTS_PLATFORMS: CheckinPlatformMeta[] = CHECKIN_PLATFORMS.filter(p => p.freeCheckin !== false)

/** 积分自动化里的令牌类平台（自动签到/待签计数只跑这些） */
export const POINTS_TOKEN_PLATFORM_IDS: CheckinPlatformId[] =
  TOKEN_PLATFORM_IDS.filter(id => platformMeta(id).freeCheckin !== false)

export function platformMeta(id: CheckinPlatformId): CheckinPlatformMeta {
  return CHECKIN_PLATFORMS.find(p => p.id === id) ?? CHECKIN_PLATFORMS[0]
}

const KEY = 'acm.checkin.platforms.v1'

function readPrefs(): Partial<Record<CheckinPlatformId, boolean>> {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Record<CheckinPlatformId, boolean>>
    return j && typeof j === 'object' ? j : {}
  } catch { return {} }
}

/** 平台是否参与批量签到（默认开） */
export function getPlatformEnabled(id: CheckinPlatformId): boolean {
  return readPrefs()[id] !== false
}

export function setPlatformEnabled(id: CheckinPlatformId, on: boolean): void {
  try {
    const prefs = readPrefs()
    prefs[id] = on
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch { /* 忽略 */ }
}
