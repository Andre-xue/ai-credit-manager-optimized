// GitHub 开源排行（v0.1.621）：精选目录（分类/平台人工标注）+ 星数数据。
// v0.1.623 起星数不再 App 直连 api.github.com（未登录限额共享出口 IP 必撞 403，
// Ethan 真机坐实）：仓库 GitHub Actions 每日用 GITHUB_TOKEN 拉取写 stars.json 提交，
// App 只拉 raw 文件（无额度限制）；手动刷新也拉 raw；失败用缓存/种子兜底并显示数据日期。
export type RankPlat = 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'docker'
export const RANK_PLATS: { id: RankPlat | 'all'; name: string }[] = [
  { id: 'all', name: '全平台' }, { id: 'windows', name: 'Windows' }, { id: 'macos', name: 'macOS' },
  { id: 'linux', name: 'Linux' }, { id: 'android', name: '安卓' }, { id: 'ios', name: 'iOS' }, { id: 'docker', name: 'Docker' },
]
export const RANK_CATS = ['AI', '视频', '音频', '图片', '开发工具', '系统工具', '网络', '办公', '游戏', '下载工具', '安全隐私', '浏览器', '笔记知识', '影音娱乐'] as const
export type RankCat = typeof RANK_CATS[number]

export interface RankSeed { repo: string; cat: RankCat; plats: RankPlat[]; desc: string; seedStars?: number; seedForks?: number }
export interface RankItem extends RankSeed {
  stars: number; forks: number; language: string; license: string; homepage: string; updatedAt: string
  defaultBranch?: string
  /** 最新 Release（stars.json 每日带回）；null=未发 Release，undefined=种子数据未知 */
  release?: LatestRelease | null
}

// plats 代码：w=Windows m=macOS l=Linux a=安卓 i=iOS d=Docker
const P = (s: string): RankPlat[] => s.split('').map(c => ({ w: 'windows', m: 'macos', l: 'linux', a: 'android', i: 'ios', d: 'docker' } as Record<string, RankPlat>)[c])
const S = (repo: string, cat: RankCat, plats: string, desc: string, seedStars = 0, seedForks = 0): RankSeed => ({ repo, cat, plats: P(plats), desc, seedStars, seedForks })

export const RANK_CATALOG: RankSeed[] = [
  S('ollama/ollama', 'AI', 'wmld', '本地跑大模型，一条命令拉模型对话', 190043, 19586),
  S('open-webui/open-webui', 'AI', 'd', '自托管 AI 聊天界面，接 Ollama 与各类 API', 160941, 23329),
  S('AUTOMATIC1111/stable-diffusion-webui', 'AI', 'wml', 'Stable Diffusion 网页界面，生图生态最全', 165436, 30793),
  S('Comfy-Org/ComfyUI', 'AI', 'wml', '节点式 AI 生图/生视频工作流', 151114, 18149),
  S('langgenius/dify', 'AI', 'd', 'LLM 应用开发平台，工作流与知识库', 162955, 25787),
  S('ggml-org/llama.cpp', 'AI', 'wmlai', '本地大模型推理引擎，CPU 也能跑', 139064, 27111),
  S('mudler/LocalAI', 'AI', 'ld', '自托管 OpenAI 兼容本地推理服务', 50847, 4691),
  S('lobehub/lobehub', 'AI', 'd', '多模型 AI 聊天界面，可自托管', 86634, 16416),
  S('chatboxai/chatbox', 'AI', 'wmlai', '桌面与手机 AI 聊天客户端', 42737, 4414),
  S('FFmpeg/FFmpeg', '视频', 'wml', '音视频转码处理全能工具', 69349, 14968),
  S('HandBrake/HandBrake', '视频', 'wml', '视频转码压缩，预设齐全', 25360, 1785),
  S('obsproject/obs-studio', '视频', 'wml', '录屏与直播推流', 80872, 11568),
  S('mifi/lossless-cut', '视频', 'wml', '无损剪切合并视频，不重编码', 47014, 2432),
  S('streamlink/streamlink', '视频', 'wml', '把直播流喂给本地播放器', 12042, 1220),
  S('OpenShot/openshot-qt', '视频', 'wml', '跨平台视频剪辑', 6933, 874),
  S('mltframework/shotcut', '视频', 'wml', '免费视频剪辑，格式支持广', 15933, 1621),
  S('audacity/audacity', '音频', 'wml', '录音与音频编辑', 19330, 2785),
  S('strawberrymusicplayer/strawberry', '音频', 'wml', '本地音乐库播放器', 4139, 392),
  S('tenacityteam/tenacity', '音频', 'wml', 'Audacity 社区分支音频编辑', 838, 22),
  S('metabrainz/picard', '音频', 'wml', '音乐文件标签整理', 5442, 491),
  S('navidrome/navidrome', '音频', 'ld', '自托管音乐服务器，手机串流听', 25329, 1899),
  S('owncast/owncast', '音频', 'd', '自托管直播与播客平台', 11751, 1209),
  S('GNOME/gimp', '图片', 'wml', '免费图像编辑，PS 平替', 6661, 938),
  S('KDE/krita', '图片', 'wml', '数字绘画与插画', 10947, 954),
  S('darktable-org/darktable', '图片', 'wml', 'RAW 照片后期与图库管理', 13612, 1550),
  S('RawTherapee/RawTherapee', '图片', 'wml', 'RAW 照片处理', 4335, 440),
  S('upscayl/upscayl', '图片', 'wml', 'AI 图片放大增强，本地运行', 54267, 2908),
  S('immich-app/immich', '图片', 'dai', '自托管照片备份与相册', 121314, 7851),
  S('microsoft/vscode', '开发工具', 'wml', '代码编辑器，插件生态最大', 195552, 43849),
  S('neovim/neovim', '开发工具', 'wml', '终端编辑器，Vim 现代版', 104326, 7357),
  S('hoppscotch/hoppscotch', '开发工具', 'wmld', 'API 调试工具，Postman 平替', 81104, 6307),
  S('usebruno/bruno', '开发工具', 'wml', '本地优先 API 客户端', 48860, 3250),
  S('jesseduffield/lazygit', '开发工具', 'wml', '终端 Git 图形界面', 84479, 3263),
  S('alacritty/alacritty', '开发工具', 'wml', 'GPU 加速终端', 66524, 3733),
  S('microsoft/PowerToys', '系统工具', 'w', 'Windows 官方效率工具集', 142178, 8783),
  S('localsend/localsend', '系统工具', 'wmlai', '局域网跨平台传文件', 103637, 6048),
  S('syncthing/syncthing', '系统工具', 'wmla', '设备间文件同步，无云服务器', 91648, 5667),
  S('ventoy/Ventoy', '系统工具', 'wl', '多系统启动 U 盘制作', 81851, 5131),
  S('balena-io/etcher', '系统工具', 'wml', '镜像烧录到 U 盘/SD 卡', 34878, 2455),
  S('bleachbit/bleachbit', '系统工具', 'wl', '系统清理与隐私擦除', 7766, 498),
  S('MetaCubeX/mihomo', '网络', 'wmld', 'Clash 规则代理核心', 36593, 4923),
  S('SagerNet/sing-box', '网络', 'wmlaid', '通用代理平台核心', 40861, 5100),
  S('AdguardTeam/AdGuardHome', '网络', 'ld', '全网广告拦截 DNS', 39272, 2671),
  S('pi-hole/pi-hole', '网络', 'ld', '局域网广告拦截', 62709, 3425),
  S('tailscale/tailscale', '网络', 'wmlai', '组网 VPN，设备互联', 40748, 3666),
  S('caddyserver/caddy', '网络', 'wmld', '自动 HTTPS 的 Web 服务器', 80145, 5426),
  S('ONLYOFFICE/DesktopEditors', '办公', 'wml', '文档表格演示办公套件', 5921, 597),
  S('LibreOffice/core', '办公', 'wml', '老牌免费办公套件', 4779, 1050),
  S('Stirling-Tools/Stirling-PDF', '办公', 'd', '自托管 PDF 工具箱', 98729, 9261),
  S('paperless-ngx/paperless-ngx', '办公', 'd', '文档扫描归档与全文搜索', 49242, 3526),
  S('cryptpad/cryptpad', '办公', 'd', '端到端加密协作办公', 8135, 887),
  S('excalidraw/excalidraw', '办公', 'd', '手绘风白板画图', 137339, 16580),
  S('godotengine/godot', '游戏', 'wmlai', '2D/3D 游戏引擎', 122043, 27916),
  S('PCSX2/pcsx2', '游戏', 'wml', 'PS2 模拟器', 16262, 2551),
  S('dolphin-emu/dolphin', '游戏', 'wmla', 'GameCube/Wii 模拟器', 15966, 3455),
  S('Heroic-Games-Launcher/HeroicGamesLauncher', '游戏', 'wml', 'Epic/GOG 游戏启动器', 12891, 736),
  S('lutris/lutris', '游戏', 'l', 'Linux 游戏管理平台', 10460, 1112),
  S('OpenRA/OpenRA', '游戏', 'wml', '红色警戒等经典 RTS 重制', 17968, 3148),
  S('luanti-org/luanti', '游戏', 'wmla', '方块沙盒游戏引擎', 13969, 2569),
  S('yt-dlp/yt-dlp', '下载工具', 'wml', '视频站点下载，支持千站', 215104, 19132),
  S('aria2/aria2', '下载工具', 'wml', '多协议高速下载器', 43803, 3965),
  S('qbittorrent/qBittorrent', '下载工具', 'wml', 'BT 磁力下载', 42420, 5065),
  S('transmission/transmission', '下载工具', 'wml', '轻量 BT 下载', 15552, 1522),
  S('mikf/gallery-dl', '下载工具', 'wml', '图集批量下载', 20870, 1551),
  S('imputnet/cobalt', '下载工具', 'd', '媒体链接下载服务，可自托管', 47930, 4337),
  S('agalwood/Motrix', '下载工具', 'wml', '图形界面下载管理器', 59564, 5225),
  S('JunkFood02/Seal', '下载工具', 'a', '安卓视频下载，yt-dlp 内核', 31570, 1658),
  S('bitwarden/clients', '安全隐私', 'wmlai', '密码管理器全平台客户端', 14438, 2319),
  S('keepassxreboot/keepassxc', '安全隐私', 'wml', '本地密码库管理', 30558, 2142),
  S('dani-garcia/vaultwarden', '安全隐私', 'd', '自托管 Bitwarden 兼容服务', 72512, 3644),
  S('signalapp/Signal-Android', '安全隐私', 'a', '加密通讯 Signal 安卓版', 29785, 6978),
  S('simplex-chat/simplex-chat', '安全隐私', 'wmlai', '无账号标识的加密通讯', 19892, 1322),
  S('FiloSottile/age', '安全隐私', 'wml', '现代文件加密工具', 24937, 714),
  S('ente/ente', '安全隐私', 'wmlaid', '端到端加密照片与验证器', 31039, 1985),
  S('mozilla/gecko-dev', '浏览器', 'wmla', 'Firefox 浏览器引擎源码', 3680, 2143),
  S('brave/brave-browser', '浏览器', 'wmlai', '隐私优先浏览器，内置拦截', 24457, 3315),
  S('zen-browser/desktop', '浏览器', 'wml', 'Arc 风的 Firefox 系浏览器', 46307, 2091),
  S('ungoogled-software/ungoogled-chromium', '浏览器', 'wml', '去 Google 服务的 Chromium', 28493, 1315),
  S('gorhill/uBlock', '浏览器', 'wmla', '广告拦截扩展 uBlock Origin', 70194, 4484),
  S('Floorp-Projects/Floorp', '浏览器', 'wml', '可定制 Firefox 系浏览器', 8534, 289),
  S('laurent22/joplin', '笔记知识', 'wmlai', 'Markdown 笔记，可自托管同步', 57595, 6532),
  S('logseq/logseq', '笔记知识', 'wmlai', '双链大纲笔记与知识图谱', 45873, 2901),
  S('toeverything/AFFiNE', '笔记知识', 'wmlaid', '文档+白板+数据库一体', 82869, 6116),
  S('AppFlowy-IO/AppFlowy', '笔记知识', 'wmlai', 'Notion 开源平替', 80347, 6477),
  S('siyuan-note/siyuan', '笔记知识', 'wmlaid', '块级双链笔记，本地优先', 47679, 3153),
  S('TriliumNext/Trilium', '笔记知识', 'wmld', '层级笔记与知识库', 39444, 2677),
  S('outline/outline', '笔记知识', 'd', '团队知识库维基', 41553, 3711),
  S('jellyfin/jellyfin', '影音娱乐', 'dwmlai', '自托管影音媒体服务器', 60457, 5989),
  S('iina/iina', '影音娱乐', 'm', 'macOS 现代视频播放器', 47524, 3030),
  S('videolan/vlc', '影音娱乐', 'wmlai', '全格式媒体播放器', 20803, 6511),
  S('TeamNewPipe/NewPipe', '影音娱乐', 'a', '安卓轻量视频客户端', 41388, 4104),
  S('xbmc/xbmc', '影音娱乐', 'wmlai', 'Kodi 家庭影院中心', 21612, 6742),
  S('mpv-player/mpv', '影音娱乐', 'wml', '极简高画质播放器', 38571, 3737),
  S('UniversalMediaServer/UniversalMediaServer', '影音娱乐', 'wmld', 'DLNA 媒体投屏服务器', 2684, 532),
]

export function filterRank(items: RankItem[], plat: RankPlat | 'all', cat: string, query: string): RankItem[] {
  const q = query.trim().toLowerCase()
  return items
    .filter(it => (plat === 'all' || it.plats.includes(plat)) && (cat === '全部' || it.cat === cat)
      && (!q || it.repo.toLowerCase().includes(q) || it.desc.includes(q)))
    .sort((a, b) => b.stars - a.stars)
}

export const RANK_PAGE_SIZE = 9
export function rankPage<T>(items: T[], page: number): { pageItems: T[]; pages: number; page: number } {
  const pages = Math.max(1, Math.ceil(items.length / RANK_PAGE_SIZE))
  const p = Math.min(Math.max(1, page), pages)
  return { pageItems: items.slice((p - 1) * RANK_PAGE_SIZE, p * RANK_PAGE_SIZE), pages, page: p }
}

interface GhRepo { full_name: string; stargazers_count: number; forks_count: number; language: string | null; license: { spdx_id?: string } | null; homepage: string | null; pushed_at: string; description: string | null }
export function mergeGh(seed: RankSeed, gh?: GhRepo): RankItem {
  return {
    ...seed,
    stars: gh?.stargazers_count ?? seed.seedStars ?? 0, forks: gh?.forks_count ?? seed.seedForks ?? 0,
    language: gh?.language ?? '', license: gh?.license?.spdx_id ?? '',
    homepage: gh?.homepage ?? '', updatedAt: gh?.pushed_at ?? '',
  }
}

// v2：623 换数据源，旧缓存（fork 全 0、无 Release）作废重拉
const CACHE_KEY = 'acm.githubRank.v3' // v3：642 自动发现项目入榜，旧缓存无 discovered 作废重拉
export interface RankCache { at: number; dataAt: number; items: RankItem[] }
export function loadRankCache(): RankCache | null {
  try { const raw = localStorage.getItem(CACHE_KEY); return raw ? JSON.parse(raw) as RankCache : null } catch { return null }
}
export function isCacheToday(at: number, now = Date.now()): boolean {
  const a = new Date(at), b = new Date(now)
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** 内置种子数据日期（stars/fork 均为该日真值，离线兜底显示） */
export const SEED_DATE = '2026-12-13'
/** 每日星数文件：Actions 用 GITHUB_TOKEN 拉取，v0.1.710（DUP-08）起提交到
 * 独立分支 stars-data（主分支 stars.json 冻结为旧版兼容快照，不再日常更新；
 * ≤0.1.709 旧版仍读主分支快照，星数停在冻结日，升级后恢复每日更新）。
 * App 拉 raw 无额度限制。 */
export const STARS_URL = 'https://raw.githubusercontent.com/Andre-xue/ai-credit-manager-optimized/stars-data/stars.json'

export interface ReleaseAsset { name: string; url: string; size: number }
export interface LatestRelease { tag: string; publishedAt: string; htmlUrl: string; assets: ReleaseAsset[] }
export interface RepoMeta {
  stars: number; forks: number; language: string; license: string; homepage: string; updatedAt: string
  defaultBranch?: string
  release?: LatestRelease | null
}
export interface StarsFile {
  updatedAt: string; date: string; repos: Record<string, RepoMeta>
  /** 642 自动发现的排行项目（Search API 每日发现，人工精选优先不被覆盖） */
  discovered?: RankSeed[]
  /** 642 自动发现的 Skill（验过 SKILL.md；形状见 skillLib，解析在那边） */
  skillDiscovered?: unknown[]
}

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/
/** 校验自动发现条目：分类/平台/仓库名不合规直接丢，不编造 */
export function sanitizeDiscovered(raw: unknown): RankSeed[] {
  if (!Array.isArray(raw)) return []
  const plats = new Set(['windows', 'macos', 'linux', 'android', 'ios', 'docker'])
  const out: RankSeed[] = []
  for (const d of raw as Partial<RankSeed>[]) {
    if (!d || typeof d.repo !== 'string' || !REPO_RE.test(d.repo)) continue
    if (!RANK_CATS.includes(d.cat as RankCat)) continue
    out.push({
      repo: d.repo, cat: d.cat as RankCat,
      plats: Array.isArray(d.plats) ? d.plats.filter(p => plats.has(p)) : [],
      desc: typeof d.desc === 'string' && d.desc ? d.desc : d.repo.split('/')[1],
    })
  }
  return out
}

/** 合并去重封顶：人工精选优先（同 repo 自动版丢弃），自动项按星降序补入至总上限 */
export function mergeSeeds<T extends { repo: string }>(manual: T[], discovered: T[], totalCap: number, starsOf: (repo: string) => number): T[] {
  const seen = new Set(manual.map(m => m.repo.toLowerCase()))
  const extra: T[] = []
  for (const d of [...discovered].sort((a, b) => starsOf(b.repo) - starsOf(a.repo))) {
    const key = d.repo.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key); extra.push(d)
  }
  return [...manual, ...extra].slice(0, totalCap)
}
export const RANK_TOTAL_CAP = 300

/** 解析并校验 stars.json；形状不对直接抛错，由调用方走缓存/种子兜底 */
export function parseStarsFile(data: unknown): StarsFile {
  const d = data as Partial<StarsFile> | null
  if (!d || typeof d !== 'object' || !d.repos || typeof d.repos !== 'object' || !Object.keys(d.repos).length) {
    throw new Error('stars.json 形状不对')
  }
  return {
    updatedAt: d.updatedAt ?? '', date: d.date ?? '', repos: d.repos,
    discovered: sanitizeDiscovered(d.discovered),
    skillDiscovered: Array.isArray(d.skillDiscovered) ? d.skillDiscovered : [],
  }
}

/** 拉 raw stars.json（手动刷新加时间戳绕 CDN 缓存）；失败抛错由调用方兜底 */
export async function fetchStarsFile(force = false): Promise<StarsFile> {
  const res = await fetch(force ? `${STARS_URL}?t=${Date.now()}` : STARS_URL)
  if (!res.ok) throw new Error(`stars.json ${res.status}`)
  return parseStarsFile(await res.json())
}

export interface RepoMetaResult { found: Map<string, RepoMeta>; dataAt: number; date: string }
/** 从 stars.json 取星数（开源排行与 Skill 库共用，不直连 GitHub API） */
export async function fetchRepoMeta(repos: string[], force = false): Promise<RepoMetaResult> {
  const file = await fetchStarsFile(force)
  const found = new Map<string, RepoMeta>()
  for (const r of repos) {
    const m = file.repos[r.toLowerCase()]
    if (m) found.set(r.toLowerCase(), m)
  }
  const dataAt = Date.parse(file.updatedAt) || Date.now()
  return { found, dataAt, date: file.date }
}

export interface RankFetchResult { items: RankItem[]; dataAt: number; date: string }
/** 拉 stars.json 出全目录；失败由调用方用缓存/种子兜底，永不空表 */
export async function fetchRankItems(force = false): Promise<RankFetchResult> {
  const file = await fetchStarsFile(force)
  const dataAt = Date.parse(file.updatedAt) || Date.now()
  const date = file.date
  const seeds = mergeSeeds(RANK_CATALOG, file.discovered ?? [], RANK_TOTAL_CAP,
    repo => file.repos[repo.toLowerCase()]?.stars ?? 0)
  const items = seeds.map(s => {
    const m = file.repos[s.repo.toLowerCase()]
    return {
      ...s, stars: m?.stars ?? s.seedStars ?? 0, forks: m?.forks ?? s.seedForks ?? 0,
      language: m?.language ?? '', license: m?.license ?? '', homepage: m?.homepage ?? '',
      updatedAt: m?.updatedAt ?? '', defaultBranch: m?.defaultBranch, release: m ? (m.release ?? null) : undefined,
    }
  })
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), dataAt, items })) } catch { /* 缓存失败不挡展示 */ }
  return { items, dataAt, date }
}

/** 种子兜底：无缓存且拉取失败时用内置星数/fork 真值出表 */
export function seedRankItems(): RankItem[] {
  return RANK_CATALOG.map(s => mergeGh(s))
}

/** 校验/杂文件：不占下载主区，折叠到「校验文件」 */
export function isMiscAsset(name: string): boolean {
  const n = name.toLowerCase()
  return /\.(yml|yaml|blockmap|zsync|sig|asc|sha256|sha512|md5|json|txt)$/.test(n)
    || /(sha256sums|sha512sums|checksums|\.sha256|\.sha512)/.test(n)
    || n.includes('blockmap') || n.endsWith('.zsync')
}

/** 架构标注：从文件名认 arm64/x86_64 等，认不出不标 */
export function assetArch(name: string): string | null {
  const n = name.toLowerCase()
  if (/(arm64|aarch64)/.test(n)) return 'ARM64'
  if (/(x86_64|amd64|x64)/.test(n)) return 'x86_64'
  if (/(armv7|armhf|armeabi)/.test(n)) return 'ARMv7'
  if (/universal/.test(n)) return 'Universal'
  if (/(ia32|x86|win32)/.test(n)) return 'x86'
  if (/(arm64|arm)/.test(n)) return 'ARM'
  return null
}

/** 安装包按平台归类（文件名启发式，归不出的不硬塞，进折叠区） */
export function assetPlat(name: string): RankPlat | null {
  const n = name.toLowerCase()
  if (isMiscAsset(n)) return null
  if (/\.(apk|aab)$/.test(n) || n.includes('android')) return 'android'
  if (/\.ipa$/.test(n) || /(^|[-_.])ios([-_.]|$)/.test(n)) return 'ios'
  // darwin 就是 macOS（tgz/zip 命令行包也归 macOS 页，不进折叠区）
  if (/\.(dmg|pkg)$/.test(n) || n.includes('macos') || n.includes('darwin') || n.includes('osx') || /(^|[-_.])mac([-_.]|$)/.test(n)) return 'macos'
  if (/\.(exe|msi)$/.test(n) || n.includes('windows') || /(^|[-_.])win(32|64)?([-_.]|$)/.test(n)) return 'windows'
  if (/\.(appimage|deb|rpm|flatpak|snap|pacman)$/.test(n) || n.includes('linux')) return 'linux'
  return null
}

/** 平台明示名：文件名写 darwin 的标 macOS（darwin），不让用户猜 */
export function assetPlatLabel(name: string): string | null {
  const n = name.toLowerCase()
  if (n.includes('darwin')) return 'macOS（darwin）'
  const p = assetPlat(name)
  return p ? ({ windows: 'Windows', macos: 'macOS', linux: 'Linux', android: '安卓', ios: 'iOS', docker: 'Docker' } as Record<RankPlat, string>)[p] : null
}

/** 下载用途标注：一眼分清推荐安装/解压版/命令行版，不用猜扩展名 */
export function assetPurpose(name: string): string {
  const n = name.toLowerCase()
  if (isMiscAsset(n)) return '校验文件'
  if (/portable/.test(n)) return '便携版（免安装）'
  if (/\.dmg$/.test(n)) return '推荐安装（拖入应用程序）'
  if (/\.pkg$/.test(n)) return '安装包（双击安装）'
  if (/\.msi$/.test(n)) return '安装包（双击安装）'
  if (/\.exe$/.test(n)) return /(setup|installer|install)/.test(n) ? '安装程序（双击安装）' : '可执行文件（双击运行）'
  if (/\.appimage$/.test(n)) return '免安装（加执行权限直接运行）'
  if (/\.deb$/.test(n)) return 'Debian/Ubuntu 安装包'
  if (/\.rpm$/.test(n)) return 'Fedora/RHEL 安装包'
  if (/\.flatpak$/.test(n)) return 'Flatpak 安装包'
  if (/\.snap$/.test(n)) return 'Snap 安装包'
  if (/\.pacman$/.test(n)) return 'Arch 安装包'
  if (/\.apk$/.test(n)) return '安卓安装包（直装）'
  if (/\.aab$/.test(n)) return '应用商店包（不能直装）'
  if (/\.ipa$/.test(n)) return 'iOS 包（需签名/侧载）'
  if (/\.spk$/.test(n)) return '群晖套件包'
  if (/\.fpk$/.test(n)) return '飞牛套件包'
  if (/\.whl$/.test(n)) return 'Python 包（pip 安装）'
  if (/\.jar$/.test(n)) return 'Java 包（java -jar 运行）'
  if (/\.(zip|7z)$/.test(n)) return '解压版（免安装）'
  if (/\.(tar\.gz|tgz|tar\.xz|tar\.bz2)$/.test(n)) {
    return assetPlat(name) ? '命令行版（解压运行）' : '源码/压缩包'
  }
  if (!/\.[a-z0-9]+$/.test(n)) return '命令行可执行文件'
  return '下载文件'
}

/** 推荐包排前：安装包 > 免安装 > 解压/命令行版 */
function assetRank(name: string): number {
  const p = assetPurpose(name)
  if (p.startsWith('推荐') || p.startsWith('安装') || p.includes('安装包（') || p.includes('安装程序')) return 0
  if (p.startsWith('免安装') || p.startsWith('便携') || p.includes('直装')) return 1
  if (p.startsWith('解压')) return 2
  if (p.startsWith('命令行')) return 3
  return 4
}

export interface AssetGroups {
  byPlat: Record<RankPlat, ReleaseAsset[]>
  /** 校验/杂文件 + 归不出平台的文件，折叠展示 */
  misc: ReleaseAsset[]
}
/** Release 全部资产按平台分组，杂文件单独折叠 */
export function groupAssets(assets: ReleaseAsset[]): AssetGroups {
  const byPlat: Record<RankPlat, ReleaseAsset[]> = {
    windows: [], macos: [], linux: [], android: [], ios: [], docker: [],
  }
  const misc: ReleaseAsset[] = []
  for (const a of assets) {
    const plat = assetPlat(a.name)
    if (plat) byPlat[plat].push(a)
    else misc.push(a)
  }
  for (const p of Object.keys(byPlat) as RankPlat[]) byPlat[p].sort((x, y) => assetRank(x.name) - assetRank(y.name))
  return { byPlat, misc }
}

/**
 * 分平台安装说明（624：删通用 git clone 源码命令——那不是安装；
 * 命令只显示作者 README 里该平台的真安装命令，见 extractInstallCommands）。
 */
export function installSteps(item: RankItem, plat: RankPlat): { supported: boolean; steps: string[] } {
  // 自动发现项目平台判断不了时 plats 为空=未知：不冒充不支持，照常给该平台真下载/作者命令
  const supported = item.plats.length === 0 || item.plats.includes(plat)
  if (!supported) return { supported, steps: ['该项目暂无此平台官方版，不提供假下载；可看仓库 README 是否有社区移植。'] }
  switch (plat) {
    case 'docker': return { supported, steps: ['下方为作者 README 里的实际 Docker 部署命令。'] }
    case 'android': return { supported, steps: ['优先下载上方 APK 直链安装；或到应用商店搜项目名。', '安装时允许「未知来源」后打开即可。'] }
    case 'ios': return { supported, steps: ['iOS 版通常走 App Store / TestFlight，有包才可直装。', '在 App Store 搜项目名认准开发者。'] }
    case 'macos': return { supported, steps: ['优先下载上方 dmg（推荐安装），拖进应用程序；zip/tgz 为解压版/命令行版。', '首次打开被拦：右键图标选「打开」。'] }
    case 'windows': return { supported, steps: ['优先下载上方 exe/msi 安装程序双击安装；zip 为解压版免安装。'] }
    case 'linux': return { supported, steps: ['按发行版选上方 deb/rpm/AppImage；tgz 为命令行版解压运行。', 'AppImage 需先加可执行权限。'] }
  }
}
