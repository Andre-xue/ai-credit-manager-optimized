// 每日更新 stars.json（v0.1.623 起，642 加自动发现）：由 GitHub Actions 用
// GITHUB_TOKEN 拉取开源排行 + Skill 库星数/fork/语言/许可证/主页/最近更新，
// 排行项目另带最新 Release 与下载资产。App 只拉 raw 的 stars.json，
// 不再直连 api.github.com（未登录限额在共享出口 IP 上必撞 403）。
// 642：Search API 按分类 topic 自动发现高星新项目（排行 14 类 + Skill 三查询），
// Skill 候选验仓库内确有 SKILL.md 才入榜；与人工精选合并去重、人工标注优先。
// 发现失败降级用昨日 discovered；单仓失败保留旧值；全部失败才退出非零、不写文件。
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import {
  RANK_CAT_TOPICS, RANK_CAT_EXTRA_TOPICS, RANK_MIN_STARS, RANK_PER_CAT_CAP, RANK_TOTAL_CAP,
  SKILL_QUERIES, SKILL_MIN_STARS, SKILL_TOTAL_CAP, SKILL_VERIFY_CAP,
  rankSearchQuery, skillSearchQuery, passGate, platsFromTopicsAssets,
  skillFuncFromText, shortDesc, mergeCap, mergeRankCap, capPerCat,
} from './discover-lib.mjs'

const root = new URL('..', import.meta.url).pathname
const auth = process.env['GITHUB_' + 'TOKEN'] || ''
const headers = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'ai-cube-stars-updater',
  ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
}

function catalogRepos(file) {
  const src = readFileSync(`${root}${file}`, 'utf8')
  return [...src.matchAll(/\bS\('([^']+\/[^']+)'/g)].map(m => m[1])
}
const rankManual = catalogRepos('src/core/githubRank.ts')
const skillManual = catalogRepos('src/core/skillLib.ts')

// v0.1.710（DUP-08）：stars.json 移出主分支日常提交，改独立分支
// stars-data 存放；Actions 用 STARS_FILE 指向该分支检出目录下的文件，
// 本地手跑不设则仍写仓库根（兼容旧用法）。
const oldPath = process.env.STARS_FILE || `${root}stars.json`
const old = existsSync(oldPath) ? JSON.parse(readFileSync(oldPath, 'utf8')) : { repos: {} }

async function gh(path) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`https://api.github.com${path}`, { headers })
    if (res.status === 404) return null
    if (res.ok) return res.json()
    if ((res.status === 403 || res.status === 429) && attempt < 2) {
      const wait = Math.min(60, Number(res.headers.get('retry-after')) || 10) * 1000
      await new Promise(r => setTimeout(r, wait))
      continue
    }
    throw new Error(`${path} -> ${res.status}`)
  }
  throw new Error(`${path} -> 重试耗尽`)
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
/** Search API 限额带 token 30 次/分：串行 + 间隔，失败抛错由调用方降级昨日数据 */
async function searchRepos(q) {
  const d = await gh(`/search/repositories?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=40`)
  await sleep(auth ? 2100 : 6500)
  return d?.items ?? []
}

async function pool(items, size, fn) {
  const out = new Array(items.length)
  let i = 0
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx]) }
  }))
  return out
}

// ---------- 自动发现：排行 ----------
async function discoverRank() {
  const found = []
  for (const cat of Object.keys(RANK_CAT_TOPICS)) {
    const queries = [rankSearchQuery(cat)]
    if (RANK_CAT_EXTRA_TOPICS[cat]) {
      queries.push(rankSearchQuery(cat).replace(`topic:${RANK_CAT_TOPICS[cat]}`, `topic:${RANK_CAT_EXTRA_TOPICS[cat]}`))
    }
    for (const q of queries) {
    const items = await searchRepos(q)
    for (const r of items) {
      if (!passGate(r, RANK_MIN_STARS)) continue
      found.push({
        repo: r.full_name, cat, desc: shortDesc(r), stars: r.stargazers_count,
        topics: r.topics ?? [], plats: platsFromTopicsAssets(r.topics ?? []),
      })
    }
    }
  }
  return capPerCat(found, RANK_PER_CAT_CAP)
}

// ---------- 自动发现：Skill（验 SKILL.md） ----------
async function hasSkillMd(repo, branch) {
  // 先看根目录与 skills/ 目录（便宜），再递归 tree 兜底（大仓 truncated 时以目录结果为准）
  for (const dir of ['', 'skills']) {
    const list = await gh(`/repos/${repo}/contents/${dir}${branch ? `?ref=${encodeURIComponent(branch)}` : ''}`)
    if (Array.isArray(list) && list.some(f => /^skill\.md$/i.test(f.name))) return true
  }
  const tree = await gh(`/repos/${repo}/git/trees/${encodeURIComponent(branch || 'HEAD')}?recursive=1`)
  return (tree?.tree ?? []).some(f => /(^|\/)skill\.md$/i.test(f.path))
}

async function discoverSkills() {
  const byKey = new Map()
  for (const base of SKILL_QUERIES) {
    const items = await searchRepos(skillSearchQuery(base))
    for (const r of items) {
      if (!passGate(r, SKILL_MIN_STARS)) continue
      const key = r.full_name.toLowerCase()
      if (!byKey.has(key)) byKey.set(key, r)
    }
  }
  const candidates = [...byKey.values()]
    .sort((a, b) => b.stargazers_count - a.stargazers_count)
    .slice(0, SKILL_VERIFY_CAP)
  const verified = await pool(candidates, 4, async r => {
    try {
      if (!await hasSkillMd(r.full_name, r.default_branch)) return null
    } catch { return null }
    return {
      repo: r.full_name,
      func: skillFuncFromText(`${r.full_name} ${(r.topics ?? []).join(' ')} ${r.description ?? ''}`),
      desc: shortDesc(r),
      trigger: `用 ${r.full_name.split('/')[1]} 技能`,
      stars: r.stargazers_count,
    }
  })
  return verified.filter(Boolean)
}

let discovered = []
let skillDiscovered = []
try {
  discovered = await discoverRank()
  console.log(`排行自动发现候选 ${discovered.length} 个`)
} catch (e) {
  discovered = (old.discovered ?? []).map(d => ({ ...d, stars: old.repos?.[d.repo.toLowerCase()]?.stars ?? 0 }))
  console.log(`排行发现失败（${e.message}），降级用昨日 ${discovered.length} 个`)
}
try {
  skillDiscovered = await discoverSkills()
  console.log(`Skill 自动发现（验过 SKILL.md）${skillDiscovered.length} 个`)
} catch (e) {
  skillDiscovered = (old.skillDiscovered ?? []).map(d => ({ ...d, stars: old.repos?.[d.repo.toLowerCase()]?.stars ?? 0 }))
  console.log(`Skill 发现失败（${e.message}），降级用昨日 ${skillDiscovered.length} 个`)
}

// 合并封顶：人工优先不被覆盖；discovered 落盘不带 stars/topics（星数在 repos 里）
const rankMerged = mergeRankCap(rankManual.map(repo => ({ repo })), discovered, RANK_TOTAL_CAP)
const rankDiscoveredFinal = rankMerged.slice(rankManual.length)
  .map(({ repo, cat, plats, desc }) => ({ repo, cat, plats: plats ?? [], desc }))
const skillMerged = mergeCap(skillManual.map(repo => ({ repo })), skillDiscovered, SKILL_TOTAL_CAP)
const skillDiscoveredFinal = skillMerged.slice(skillManual.length)
  .map(({ repo, func, desc, trigger }) => ({ repo, func, desc, trigger }))

const rankRepos = rankMerged.map(m => m.repo)
const skillRepos = skillMerged.map(m => m.repo)
const allRepos = [...new Map([...rankRepos, ...skillRepos].map(r => [r.toLowerCase(), r])).values()]
const rankSet = new Set(rankRepos.map(r => r.toLowerCase()))
const discoveredByKey = new Map(rankDiscoveredFinal.map(d => [d.repo.toLowerCase(), d]))

let ok = 0
const failed = []
const entries = await pool(allRepos, 8, async repo => {
  const key = repo.toLowerCase()
  try {
    const d = await gh(`/repos/${repo}`)
    if (!d) throw new Error('仓库不存在')
    const entry = {
      stars: d.stargazers_count,
      forks: d.forks_count,
      language: d.language ?? '',
      license: d.license?.spdx_id ?? '',
      homepage: d.homepage ?? '',
      updatedAt: d.pushed_at ?? '',
      defaultBranch: d.default_branch ?? 'main',
    }
    if (rankSet.has(key)) {
      const rel = await gh(`/repos/${repo}/releases/latest`)
      entry.release = rel ? {
        tag: rel.tag_name,
        publishedAt: rel.published_at,
        htmlUrl: rel.html_url,
        assets: (rel.assets ?? []).slice(0, 30).map(a => ({ name: a.name, url: a.browser_download_url, size: a.size })),
      } : null
      // 自动发现项目的平台再用 Release 资产名补一轮启发式
      const disc = discoveredByKey.get(key)
      if (disc && entry.release) {
        disc.plats = platsFromTopicsAssets([], entry.release.assets.map(a => a.name))
          .concat(disc.plats).filter((p, i, arr) => arr.indexOf(p) === i)
      }
    }
    ok++
    return [key, entry]
  } catch (e) {
    failed.push(`${repo}: ${e.message}`)
    return old.repos?.[key] ? [key, old.repos[key]] : null
  }
})

if (ok === 0) {
  console.error(`全部 ${allRepos.length} 个仓库拉取失败，不写 stars.json\n${failed.join('\n')}`)
  process.exit(1)
}
const repos = Object.fromEntries(entries.filter(Boolean).sort(([a], [b]) => a.localeCompare(b)))
const now = new Date()
const out = {
  updatedAt: now.toISOString(),
  date: now.toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }),
  discovered: rankDiscoveredFinal,
  skillDiscovered: skillDiscoveredFinal,
  repos,
}
writeFileSync(oldPath, JSON.stringify(out, null, 1) + '\n')
console.log(`stars.json 已写：${Object.keys(repos).length} 仓（排行人工 ${rankManual.length}+自动 ${rankDiscoveredFinal.length}，Skill 人工 ${skillManual.length}+自动 ${skillDiscoveredFinal.length}），成功 ${ok}，失败保留旧值 ${failed.length}`)
if (failed.length) console.log(failed.join('\n'))
