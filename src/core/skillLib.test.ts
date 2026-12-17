import { describe, it, expect } from 'vitest'
import {
  AI_PRODUCTS, SKILL_CATALOG, SKILL_FUNCS, USAGES, productsInScope, companiesInScope,
  filterSkills, skillPage, seedSkillItems, installCommand, skillModeInScope, skillZipUrl, sanitizeSkillDiscovered,
} from './skillLib'
import { seedRankItems, RANK_CATALOG } from './githubRank'

describe('skillLib 622', () => {
  it('685 只留绿色可安装产品，黄标提示词类去除', () => {
    expect(AI_PRODUCTS).toHaveLength(13)
    expect(AI_PRODUCTS.every(p => p.mode === 'native')).toBe(true)
    expect(AI_PRODUCTS.filter(p => p.region === '国内')).toHaveLength(4)
    expect(AI_PRODUCTS.filter(p => p.region === '国外')).toHaveLength(9)
    for (const u of USAGES) expect(AI_PRODUCTS.some(p => p.usage === u), u).toBe(true)
    expect(AI_PRODUCTS.find(p => p.id === 'muse')?.usage).toBe('个人AI助理')
    expect(AI_PRODUCTS.find(p => p.id === 'workbuddy')?.usage).toBe('个人AI助理')
  })
  it('64 skill覆盖14功能且不重复', () => {
    expect(SKILL_CATALOG).toHaveLength(64)
    for (const f of SKILL_FUNCS) expect(SKILL_CATALOG.some(s => s.func === f), f).toBe(true)
    expect(new Set(SKILL_CATALOG.map(s => s.repo.toLowerCase())).size).toBe(64)
  })
  it('四级联动筛选', () => {
    expect(productsInScope({ region: '国内', company: '字节跳动', usage: '全部' }).map(p => p.id))
      .toEqual(['trae'])
    expect(companiesInScope('国内').every(c => c.region === '国内')).toBe(true)
    expect(companiesInScope('全部').map(c => c.name)).not.toContain('深度求索')
    expect(skillModeInScope(productsInScope({ region: '全部', company: 'Anthropic', usage: '全部' }))).toBe('native')
  })
  it('Star降序+九宫格分页+种子兜底不空', () => {
    const items = seedSkillItems()
    expect(items.every(i => i.stars > 0)).toBe(true)
    const v = filterSkills(items, { region: '全部', company: '全部', usage: '全部', func: '视频制作', productId: '全部', query: '' })
    expect(v.every(i => i.func === '视频制作')).toBe(true)
    expect([...v].sort((a, b) => b.stars - a.stars)).toEqual(v)
    expect(skillPage(items, 1).pageItems).toHaveLength(9)
    expect(seedRankItems()).toHaveLength(RANK_CATALOG.length)
    expect(seedRankItems().every(i => i.stars > 0)).toBe(true)
  })
  it('623 种子 fork 真值不为 0', () => {
    expect(seedSkillItems().every(i => i.forks > 0)).toBe(true)
  })
  it('安装命令走 skills CLI', () => {
    const item = seedSkillItems()[0]
    const cc = AI_PRODUCTS.find(p => p.id === 'claude-code')!
    expect(installCommand(item, cc)).toContain('npx skills add')
    expect(cc.installDir).toBe('.claude/skills')
  })
  it('625 一键装下载地址走默认分支，不拼 refs/heads/HEAD', () => {
    expect(skillZipUrl('obra/superpowers', 'main')).toBe('https://codeload.github.com/obra/superpowers/zip/refs/heads/main')
    expect(skillZipUrl('obra/superpowers')).toBe('https://codeload.github.com/obra/superpowers/zip/HEAD')
    expect(skillZipUrl('obra/superpowers', 'HEAD')).toBe('https://codeload.github.com/obra/superpowers/zip/HEAD')
    expect(skillZipUrl('a/b', '../x')).toBe('https://codeload.github.com/a/b/zip/HEAD')
  })
  it('642 Skill 自动发现校验：坏功能/坏仓库名丢弃', () => {
    const out = sanitizeSkillDiscovered([
      { repo: 'new/cool-skill', func: '视频制作', desc: 'd', trigger: 't' },
      { repo: 'a/b', func: '不存在', desc: 'd', trigger: 't' },
      { repo: 'bad', func: '开发编程', desc: 'd', trigger: 't' },
      { repo: 'c/d', func: '开发编程' },
      null,
    ])
    expect(out).toHaveLength(2)
    expect(out[1].desc).toBe('d')
    expect(out[1].trigger).toContain('d')
    expect(sanitizeSkillDiscovered(undefined)).toEqual([])
  })
})

describe('686 Skill 适用工具标注保真', () => {
  it('anthropics/skills 官方 README 是 Claude Code + Claude.ai，不只标 Claude', async () => {
    const { skillFitTools } = await import('./skillLib')
    expect(skillFitTools({ repo: 'anthropics/skills', desc: 'Anthropic 官方 Agent Skills 合集' }).map(p => p.id))
      .toEqual(['claude-code', 'claude'])
    expect(skillFitTools({ repo: 'ComposioHQ/awesome-claude-skills', desc: 'x' }).map(p => p.id))
      .toEqual(['claude-code', 'claude', 'codex', 'cursor', 'antigravity', 'windsurf'])
    expect(skillFitTools({ repo: 'alirezarezvani/claude-skills', desc: 'x' }).map(p => p.id))
      .toEqual(['claude-code', 'codex', 'cursor', 'windsurf', 'opencode', 'antigravity'])
    expect(skillFitTools({ repo: 'zhuyansen/awesome-claude-video-skills', desc: 'x' }).map(p => p.id))
      .toEqual(['claude-code', 'codex'])
    expect(skillFitTools({ repo: 'davepoon/buildwithclaude', desc: 'x' }).map(p => p.id)).toEqual(['claude-code'])
  })
  it('裸 claude/anthropic 不推断成 Claude 聊天版，只认明文产品名', async () => {
    const { skillFitTools } = await import('./skillLib')
    expect(skillFitTools({ repo: 'davila7/claude-code-templates', desc: 'Claude Code 组件' }).map(p => p.id)).toEqual(['claude-code'])
    expect(skillFitTools({ repo: 'someone/claude-skills', desc: 'Claude 技能合集' })).toEqual([])
    expect(skillFitTools({ repo: 'anthropics/unknown', desc: 'Anthropic 官方' })).toEqual([])
    expect(skillFitTools({ repo: 'someone/skill', desc: '在 Claude.ai 里用' }).map(p => p.id)).toEqual(['claude'])
    expect(skillFitTools({ repo: 'obra/superpowers', desc: '开发工作法' })).toEqual([])
    expect(skillFitTools({ repo: 'github/awesome-copilot', desc: 'Copilot 社区技能' })).toEqual([])
  })
})
