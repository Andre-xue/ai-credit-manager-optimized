// v0.1.713 DUP-06/07 watch 测试拆分：WatchTool 界面结构/样式源码守卫
// 从 src/core/watch.test.ts（逻辑行为用例）拆出归并到本文件，断言不变。
// 无 DOM 组件测试库，界面结构只能靠源码守卫钉住（页签/海报墙/体检/TVBox/
// 悬浮播放器等结构回归）；纯逻辑断言留在 core/watch.test.ts。
import { describe, it, expect } from 'vitest'

describe('watch 短剧专区已移除（v0.1.390）', () => {
  it('WatchTool.tsx 里不再有 SHORT_PLATFORMS 与“短剧专区”', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./WatchTool.tsx', import.meta.url), 'utf8')
    expect(src).not.toContain('SHORT_PLATFORMS')
    expect(src).not.toContain('短剧专区')
    expect(src).not.toContain('hongguoduanju.com')
    expect(src).not.toContain('microsite/wetheater')
    // 删的是专区不是全部短剧：AI 找剧仍可搜短剧、片单仍有短剧类型、央视 iframe 入口还在
    expect(src).toContain('tv.cctv.com/live/')
    expect(src).toContain("option value=\"short\"")
  })
})

describe('watch 看剧横向标题（v0.1.394）', () => {
  it('WatchTool.tsx：七个页签在、AI 找剧收进搜索图标、设置输入框只在设置页签', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./WatchTool.tsx', import.meta.url), 'utf8')
    // 页签：七个标题 + 切换入口都在
    const tabs: [string, string][] = [
      ['trending', '热门推荐'], ['continue', '继续观看'], ['live', '直播'],
      ['vod', '点播'], ['calendar', '追剧日历'], ['watchlist', '我的片单'], ['settings', '设置'],
    ]
    for (const [id, title] of tabs) {
      expect(src).toContain(`setActiveTab('${id}')`)
      expect(src).toContain(`>${title}`)
    }
    expect(src).toContain("activeTab === 'settings'")
    // AI 找剧不再是分区标题：无 Section id="ai"，搜索图标 + 面板 + Esc 收起
    expect(src).not.toContain('id="ai"')
    expect(src).toContain("title=\"AI 找剧\"")
    expect(src).toContain("key === 'Escape'")
    // 热门页签不再放 TMDB Key 输入框，只有去设置页签的链接按钮
    expect(src).toContain('去「设置」页签填 Key')
    // 设置页签四段齐全
    for (const s of ['自定义直播源', '自定义点播源', 'TMDB API Key', '推荐设置']) {
      expect(src).toContain(s)
    }
    // 推荐设置三组控件齐全
    for (const s of ['本周热门', '今日热门', '高分精选', '剧集 + 电影', '只看剧集', '只看电影', '找剧模型']) {
      expect(src).toContain(s)
    }
  })
  it('styles.css：--accent 已定义（否则 .wt-chip.on 选中态白字透明底、看不见选中项）', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    expect(css).toMatch(/--accent:\s*#[0-9a-f]{6}/i)
  })
})

describe('watch 海报墙结构（v0.1.395：WatchTool.tsx + styles.css）', () => {
  it('点播页签是海报墙：四排筛选 + 计数行 + 12 部一页 + 详情弹层（选集/线路/加片单/播放）', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./WatchTool.tsx', import.meta.url), 'utf8')
    for (const s of ['wt-wall-filters', 'wt-wall', 'wt-countbar', 'wt-sortbox', 'WALL_GENRES', 'WALL_YEARS', 'WALL_REGIONS', 'WALL_STATUS_FILTERS']) {
      expect(src).toContain(s)
    }
    // v0.1.408：墙网格抽成 WallGrid（点播与 18+ 共用），12 部一页的行为不变
    expect(src).toContain('pageSlice(items, page, 12)')
    expect(src).toContain('pageCount(items.length, 12)')
    // v0.1.424：点播墙分页栏贴底——stickyPager 只在点播墙用，18+ 墙不贴底
    expect(src).toContain('<WallGrid items={wallShown} page={vodPage} onPage={setVodPage} stickyPager />')
    expect(src).toContain('stickyPager?: boolean')
    expect(src).toContain('wt-pager-sticky')
    const css424 = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    expect(css424).toContain('.wt-pager-sticky { position: sticky; bottom: 14px;')
    expect(src).toContain('<WallGrid items={adultWallItems} page={adultWallPage} onPage={setAdultWallPage} />')
    for (const s of ['VodDetailSheet', 'wt-sheet-backdrop', 'wt-eps', 'wt-src-chips', 'wt-playbar', '暂无片源 · 仅展示', '＋ 加入片单']) {
      expect(src).toContain(s)
    }
    // 详情里选线路：播放用选中的集与线路
    expect(src).toContain('openVod(v, vodDetailEp, 0, vodDetailLine)')
    // 热门推荐带名次、继续观看带海报
    expect(src).toContain('wt-rank')
    expect(src).toContain('wt-cont-thumb')
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    for (const s of ['.wt-wall {', '.wt-wall-card', '.wt-wall-poster', '.wt-wall-badge', '.wt-wall-rate', '.wt-wall-veil', '.wt-sheet {', '.wt-play-btn', '.wt-rank']) {
      expect(css).toContain(s)
    }
    expect(css).toMatch(/\.wt-wall \{[^}]*grid-template-columns: repeat\(6, 1fr\)/s)
  })
})

describe('watch 源体检结构（v0.1.391：WatchTool.tsx + styles.css）', () => {
  it('直播页签有体检入口、状态行、过滤/排序开关；频道卡片按结果打角标', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./WatchTool.tsx', import.meta.url), 'utf8')
    for (const s of ['开始体检', '体检中', '停止', '上次体检', '显示已测不通的台', '快的排前面', '重新体检', 'startHealth', 'probeChannels', 'applyHealthView', 'healthCounts', 'loadHealthCache', 'wt-health-bar', 'wt-health-ok', 'wt-health-bad', 'wt-channel-dead', '仅测连通']) {
      expect(src).toContain(s)
    }
    // 死台变淡、不通角标；通的角标带耗时
    expect(src).toContain('✗ 不通')
    expect(src).toContain('✓ {h.ms}ms')
    // 体检不自动跑：没有在打开直播/切换国家时自动调用 startHealth
    expect(src).not.toMatch(/useEffect\(\(\) => \{[^}]*startHealth/s)
    // 394 横向页签与 395 海报墙未动
    expect(src).toContain("activeTab === 'live'")
    expect(src).toContain('wt-wall')
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    for (const s of ['.wt-health-ok {', '.wt-health-bad {', '.wt-channel-dead {', '.wt-health-bar {']) {
      expect(css).toContain(s)
    }
  })
})

describe('watch v0.1.418 结构（WatchTool.tsx）', () => {
  it('测站点入口、死站 ✗ 与默认隐藏、体检按钮常驻都在', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./WatchTool.tsx', import.meta.url), 'utf8')
    for (const s of [
      '测站点', '测站中', 'startSiteHealth', 'stopSiteHealth', 'siteHealthCountsNow',
      '上次测站', '死的站已默认隐藏', 'probeTvboxSites', 'siteHealthOf', 'siteHealthCounts',
      'visibleTvboxSites', '显示已测不通的站点', 'loadShowDeadSites', 'saveShowDeadSites', 'showDeadSites',
      'site: 前缀',
      // v0.1.418 ②：体检按钮不再包在 allVodTitles.length > 0 里，灰掉 + 写清原因
      '墙上没片子，先选一个能拉出片单的站', '拉取失败，墙上没片子可测', '正在拉取片单…',
    ]) {
      expect(src).toContain(s)
    }
    // 点播体检按钮行不再整个被 allVodTitles.length > 0 包住：该条件只剩健康栏一处
    const gated = src.match(/\{allVodTitles\.length > 0 && \(/g) ?? []
    expect(gated).toHaveLength(1)
  })
})

describe('watch v0.1.407 结构（WatchTool.tsx + styles.css）', () => {
  it('播放器失败态在视频区内、加载态、FLV、点播体检、死台隐藏开关都在', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./WatchTool.tsx', import.meta.url), 'utf8')
    for (const s of [
      'wt-vload', 'wt-vfail', '正在加载…', '再试一次',
      'FlvJs', 'isFlvUrl', 'flv.js',
      'startVodHealth', 'stopVodHealth', 'vodHealthCountsNow', '只看能播的',
      '显示已测不通的台', 'loadShowDead', 'saveShowDead', 'hideDead',
      // v0.1.416：点播默认隐藏 + 开关 + 计数行 + TVBox 同样进体检
      '显示已测不通的点播', 'loadShowDeadVod', 'saveShowDeadVod', 'showDeadVod',
      '已隐藏', '点播体检', 'allVodTitles',
      // v0.1.417：点播页两处可折叠——TVBox 资源站 chips 行 + 筛选区
      'loadVodTvboxCollapsed', 'saveVodTvboxCollapsed', 'loadVodFiltersCollapsed', 'saveVodFiltersCollapsed',
      'tvboxSitesCollapsed', 'vodFiltersCollapsed', 'wt-filters-toggle',
      'wt-wall-card-dead', '✓ {vh.ms}ms', '✗ 不通',
    ]) {
      expect(src).toContain(s)
    }
    // v0.1.410：播放器改悬浮后 407 的 scrollIntoView 已无用——fixed 面板本来就在视口内
    expect(src).not.toContain('scrollIntoView')
    expect(src).not.toContain('playerWrapRef')
    // （BlockedPlayer 的有意提示仍用 wt-player-fail，不算在内）
    expect(src).not.toContain('<div className="wt-player-fail">\n          <CircleAlert size={18} />\n          <div>这个台试了')
    expect(src).not.toContain('<div className="wt-player-fail">\n          <CircleAlert size={18} />\n          <div>这集试了')
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    for (const s of ['.wt-vload {', '.wt-vfail {', '.wt-wall-card-dead {', 'min-width: 0;']) {
      expect(css).toContain(s)
    }
    // 视频区定高在 wrap 上（16:9），video 本身绝对定位铺满，不再靠自身撑高
    expect(css).toContain('.wt-video-wrap { position: relative; background: #000; aspect-ratio: 16 / 9; }')
    expect(css).toContain('.wt-video { position: absolute; inset: 0; width: 100%; height: 100%;')
  })
})

describe('watch v0.1.408 结构（WatchTool.tsx）', () => {
  it('TVBox 输入、18+ 页签与开关、爬虫站跳过说明都在', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./WatchTool.tsx', import.meta.url), 'utf8')
    for (const s of [
      'TVBox 点播源', 'fetchTvboxConfig', 'isTvboxConfigText', 'fetchCmsVodList', 'mergeVodTitles',
      'isAdultTvboxSite', 'loadTvboxConfigs', 'saveTvboxConfigs',
      "'adult'", '18+', 'loadShowAdult', 'saveShowAdult', '显示 18+ 页签',
      '爬虫站', '跳过', 'TVBox 资源站',
      'WallGrid', 'adultTitles', 'adultWallItems',
    ]) {
      expect(src).toContain(s)
    }
    // 18+ 页签只在开关开着时出现；关了正在看的 18+ 页签要落回点播
    expect(src).toContain("showAdult &&")
    expect(src).toContain("setActiveTab('vod')")
  })
})

describe('watch v0.1.410 结构（WatchTool.tsx）', () => {
  it('悬浮容器、拖动手柄、最小化/关闭、切页签不卸载都在', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./WatchTool.tsx', import.meta.url), 'utf8')
    for (const s of [
      'wt-float', 'wt-float-bar', 'wt-float-body', 'onFloatPointerDown', 'onFloatWindowMove', 'onFloatWindowUp',
      'loadPlayerFloat', 'savePlayerFloat', 'clampPlayerFloat', 'toggleFloatMin', 'closeFloat',
      '拖动移动',
    ]) {
      expect(src).toContain(s)
    }
    // 播放器仍挂在页签栏之外（切页签不卸载）；最小化只藏 body，video 元素不卸载
    expect(src).toContain("floatMin ? ' min' : ''")
    expect(src).toContain('role="dialog"')
    // CSS：fixed 挂视口、默认右下角、最小化藏 body
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
    expect(css).toContain('.wt-float { position: fixed;')
    expect(css).toContain('right: 16px; bottom: 16px;')
    expect(css).toContain('.wt-float.min .wt-float-body { display: none; }')
  })
})
