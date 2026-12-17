// Skill 库（v0.1.622，预览 ai-skill-ku-yu-lan 定版）：工坊卡无简介段；
// 四级 国内/国外 → 公司(折叠) → 用途六类 → 功能两行 → 产品宽卡(折叠)；
// 64 Skill Star 九宫格分页；详情简介/地址；一键装真写入(装前审权限确认)。685 只留绿色可装产品。
import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, Star, GitFork, RefreshCw, Copy, ExternalLink, ChevronLeft, ChevronRight, Loader2, Download } from 'lucide-react'
import { SearchToggle } from './SearchToggle'
import { FoldFilterRow } from './FoldFilter'
import {
  AI_PRODUCTS, USAGES, SKILL_FUNCS, productsInScope, companiesInScope, filterSkills, skillPage,
  fetchSkillItems, loadSkillCache, isCacheToday, seedSkillItems, installCommand, installSkillDesktop, skillFitTools,
  type SkillItem, type AiProduct, type Region, type Usage, type SkillFunc, type SkillAudit,
} from '../core/skillLib'
import { isDesktopApp, openExternal } from '../core/openExternal'
import { ReadmeView } from './ReadmeView'

const fmt = (n: number) => n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)

export function SkillLibTool({ notify, onBack }: { notify: (m: string, kind?: 'ok' | 'err') => void; onBack: () => void }) {
  const [items, setItems] = useState<SkillItem[]>(() => loadSkillCache()?.items ?? seedSkillItems())
  const [updatedAt, setUpdatedAt] = useState<number | null>(() => loadSkillCache()?.dataAt ?? null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [region, setRegion] = useState<Region | '全部'>('全部')
  const [company, setCompany] = useState('全部')
  const [usage, setUsage] = useState<Usage | '全部'>('全部')
  const [func, setFunc] = useState<SkillFunc | '全部'>('全部')
  const [productId, setProductId] = useState('全部')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [detail, setDetail] = useState<SkillItem | null>(null)
  const [productOpen, setProductOpen] = useState(false)

  const refresh = async (force: boolean) => {
    const cache = loadSkillCache()
    if (!force && cache && isCacheToday(cache.at)) return
    setBusy(true); setNote('')
    try {
      const fresh = await fetchSkillItems(force)
      setItems(fresh.items); setUpdatedAt(fresh.dataAt)
    } catch {
      setNote(cache ? `暂时拉不到最新数据，显示 ${new Date(cache.dataAt).toLocaleDateString('zh-CN')} 的数据` : '暂时拉不到最新数据，显示内置数据')
    } finally { setBusy(false) }
  }
  useEffect(() => { void refresh(false) }, []) // 每日自动更新

  const scoped = useMemo(() => {
    const base = productsInScope({ region, company, usage })
    const q = query.trim().toLowerCase()
    return q ? base.filter(p => p.name.toLowerCase().includes(q) || p.company.toLowerCase().includes(q)) : base
  }, [region, company, usage, query])
  const companies = useMemo(() => companiesInScope(region), [region])
  const filtered = useMemo(() => filterSkills(items, { region, company, usage, func, productId, query }),
    [items, region, company, usage, func, productId, query])
  const { pageItems, pages, page: cur } = skillPage(filtered, page)
  const pick = (fn: () => void) => { fn(); setPage(1) }
  const selectedProduct = AI_PRODUCTS.find(p => p.id === productId) ?? null

  if (detail) return <SkillDetail item={detail} product={selectedProduct} scoped={scoped} notify={notify} onBack={() => setDetail(null)} />

  return (
    <div className="gr-page">
      <div className="gr-head">
        <button className="gr-icon-btn" disabled={busy} title="刷新星数" aria-label="刷新星数" onClick={() => void refresh(true)}>
          {busy ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}
        </button>
        <button className="btn sm ghost" onClick={onBack}><ArrowLeft size={14} /> 返回</button>
        <h3>Skill 库</h3>
        <span className="gr-updated">
          {busy ? '更新中…' : updatedAt ? `数据更新于 ${new Date(updatedAt).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}` : '内置数据'}
        </span>
        <span className="gr-head-spacer" />
        <SearchToggle value={query} placeholder="搜 Skill / 产品…" label="搜 Skill / 产品" onChange={v => pick(() => setQuery(v))} />
      </div>
      {note && <div className="gr-note">{note}</div>}

      <FoldFilterRow groups={[
        {
          id: 'region', ariaLabel: '地区', value: region,
          options: [
            { value: '全部', label: '全部地区' }, { value: '国内', label: '国内' }, { value: '国外', label: '国外' },
          ],
          onPick: v => pick(() => { setRegion(v as Region | '全部'); setCompany('全部'); setProductId('全部') }),
        },
        {
          id: 'company', ariaLabel: '公司', value: company,
          options: [
            { value: '全部', label: '全部公司' },
            ...companies.map(c => ({ value: c.name, label: c.name })),
          ],
          onPick: v => pick(() => { setCompany(v); setProductId('全部') }),
        },
        {
          id: 'usage', ariaLabel: '用途', value: usage,
          options: [
            { value: '全部', label: '全部用途' },
            ...USAGES.map(u => ({ value: u, label: u })),
          ],
          onPick: v => pick(() => { setUsage(v as Usage | '全部'); setProductId('全部') }),
        },
        {
          id: 'func', ariaLabel: '功能', value: func,
          options: [
            { value: '全部', label: '全部功能' },
            ...SKILL_FUNCS.map(f => ({ value: f, label: f })),
          ],
          onPick: v => pick(() => setFunc(v as SkillFunc | '全部')),
        },
      ]} />

      <div className="sk-row"><b>AI 产品</b>
        <button className="btn sm ghost" onClick={() => setProductOpen(v => !v)}>{productOpen ? '收起' : '展开全部'}</button>
      </div>
      <div className="sk-products">
        <button className={`sk-product ${productId === '全部' ? 'on' : ''}`} onClick={() => pick(() => setProductId('全部'))}>
          <b>全部产品</b>
        </button>
        {(productOpen ? scoped : scoped.slice(0, 4)).map(p => (
          <button key={p.id} className={`sk-product ${productId === p.id ? 'on' : ''}`}
            title={`${p.region} · ${p.company} · ${p.usage} · 原生 Skill 可一键装`}
            onClick={() => pick(() => setProductId(p.id))}>
            <b>{p.name}</b><span><i className={`sk-dot ${p.mode}`} /></span>
          </button>
        ))}
        {!productOpen && selectedProduct && !scoped.slice(0, 4).some(p => p.id === selectedProduct.id) && (
          <button className="sk-product on" onClick={() => pick(() => setProductId('全部'))}>
            <b>{selectedProduct.name}</b><span><i className={`sk-dot ${selectedProduct.mode}`} /></span>
          </button>
        )}
      </div>

      {pageItems.length === 0 ? (
        <div className="gr-empty">{busy ? '正在从 GitHub 拉取 Skill…' : '没有匹配的 Skill，换个功能看看。'}</div>
      ) : (
        <div className="gr-grid">
          {pageItems.map((it, i) => {
            const rank = (cur - 1) * 9 + i + 1
            return (
              <button key={it.repo} className="gr-card" onClick={() => setDetail(it)}>
                <span className="gr-card-top">
                  <span className={`gr-rank ${rank <= 3 ? 'top' : ''}`}>{rank}</span>
                  <b className="gr-repo">{it.repo.split('/')[1]}</b>
                  <span className="gr-catbadge">{it.func}</span>
                </span>
                <span className="gr-owner">{it.repo}</span>
                <span className="gr-desc">{it.desc}</span>
                <span className="sk-fit">
                  {skillFitTools(it).length
                    ? skillFitTools(it).map(p => <span key={p.id} className="sk-fit-chip"><i className="sk-dot native" />{p.name}</span>)
                    : <span className="sk-fit-none">适用绿色工具未核实</span>}
                </span>
                <span className="gr-meta">
                  <span><Star size={13} /> {fmt(it.stars)}</span>
                  <span><GitFork size={13} /> {fmt(it.forks)}</span>
                  {it.language && <span>{it.language}</span>}
                </span>
              </button>
            )
          })}
        </div>
      )}
      <div className="gr-pager">
        <button className="btn sm ghost" disabled={cur <= 1} onClick={() => setPage(cur - 1)}><ChevronLeft size={14} /> 上一页</button>
        <span>第 {cur} / {pages} 页 · 共 {filtered.length} 个 · 每页 9 个</span>
        <button className="btn sm ghost" disabled={cur >= pages} onClick={() => setPage(cur + 1)}>下一页 <ChevronRight size={14} /></button>
      </div>
    </div>
  )
}

function SkillDetail({ item, product, scoped, notify, onBack }: {
  item: SkillItem; product: AiProduct | null; scoped: AiProduct[]; notify: (m: string, kind?: 'ok' | 'err') => void; onBack: () => void
}) {
  const [tab, setTab] = useState<'intro' | 'addr'>('intro')
  const natives = scoped.filter(p => p.mode === 'native' && p.installDir)
  const [targetId, setTargetId] = useState(product?.installDir ? product.id : natives[0]?.id ?? '')
  const target = AI_PRODUCTS.find(p => p.id === targetId) ?? null
  const [audit, setAudit] = useState<SkillAudit | null>(null)
  const [busy, setBusy] = useState('')
  const repoUrl = `https://github.com/${item.repo}`

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); notify('已复制') } catch { notify('复制失败，请长按手动复制', 'err') }
  }
  const doAudit = async () => {
    if (!target) return
    setBusy('audit'); setAudit(null)
    try { setAudit(await installSkillDesktop(item.repo, target, true, item.defaultBranch)) }
    catch (e) { notify(e instanceof Error ? e.message : String(e), 'err') }
    finally { setBusy('') }
  }
  const doInstall = async () => {
    if (!target) return
    setBusy('install')
    try {
      const r = await installSkillDesktop(item.repo, target, false, item.defaultBranch)
      notify(`已装到 ${target.name}：${r.skills.join('、')}（${r.files} 个文件）`)
      setAudit(null)
    } catch (e) { notify(e instanceof Error ? e.message : String(e), 'err') }
    finally { setBusy('') }
  }

  return (
    <div className="gr-page">
      <div className="gr-head">
        <button className="btn sm ghost" onClick={onBack}><ArrowLeft size={14} /> 返回 Skill 库</button>
        <h3>{item.repo}</h3>
        <span className="gr-catbadge">{item.func}</span>
      </div>
      <div className="gr-detail-tabs" role="tablist" aria-label="详情">
        <button role="tab" aria-selected={tab === 'intro'} className={`gr-tab ${tab === 'intro' ? 'on' : ''}`} onClick={() => setTab('intro')}>简介</button>
        <button role="tab" aria-selected={tab === 'addr'} className={`gr-tab ${tab === 'addr' ? 'on' : ''}`} onClick={() => setTab('addr')}>地址</button>
      </div>
      {tab === 'intro' ? (
        <div className="gr-intro">
          <div className="gr-facts">
            <span><Star size={14} /> Star {item.stars.toLocaleString()}</span>
            <span><GitFork size={14} /> Fork {item.forks.toLocaleString()}</span>
            {item.language && <span>语言 {item.language}</span>}
            {item.license && <span>许可证 {item.license}</span>}
            {item.updatedAt && <span>最近更新 {item.updatedAt.slice(0, 10)}</span>}
            <span>触发词：{item.trigger}</span>
            <span>适用工具：{skillFitTools(item).length ? skillFitTools(item).map(p => p.name).join('、') : '未核实到绿色产品（不编造）'}</span>
          </div>
          <ReadmeView repo={item.repo} defaultBranch={item.defaultBranch} fallbackDesc={item.desc} />
        </div>
      ) : (
        <div className="gr-addr">
          <div className="gr-links">
            <button className="gr-link" onClick={() => void openExternal(repoUrl)}><ExternalLink size={14} /> {repoUrl}</button>
          </div>
          <div className="gr-inst">
            <b>安装</b>
            {natives.length > 0 ? (
              <>
                <div className="gr-inst-plats">
                  {natives.map(p => (
                    <button key={p.id} className={`gr-tab ${targetId === p.id ? 'on' : ''}`}
                      onClick={() => { setTargetId(p.id); setAudit(null) }}>{p.name}</button>
                  ))}
                </div>
                {target && (
                  <>
                    <div className="gr-cmd"><code>{installCommand(item, target)}</code>
                      <button className="btn sm ghost" onClick={() => void copy(installCommand(item, target))}><Copy size={13} /> 复制</button>
                    </div>
                    {isDesktopApp() ? (
                      audit ? (
                        <div className="sk-audit">
                          <p>将写入 <code>{audit.targetDir}</code>：{audit.skills.join('、')}（{audit.files} 个文件）</p>
                          <p>{audit.risks.length ? `权限提示：${audit.risks.join('；')}。确认来源可信再装。` : '未扫到脚本联网/凭据等风险字样。'}</p>
                          <div className="sk-audit-btns">
                            <button className="btn sm" disabled={busy !== ''} onClick={() => void doInstall()}>
                              {busy === 'install' ? <Loader2 size={14} className="spin" /> : <Download size={14} />} 确认装到 {target.name}
                            </button>
                            <button className="btn sm ghost" onClick={() => setAudit(null)}>取消</button>
                          </div>
                        </div>
                      ) : (
                        <button className="btn sm" disabled={busy !== ''} onClick={() => void doAudit()}>
                          {busy === 'audit' ? <Loader2 size={14} className="spin" /> : <Download size={14} />} 一键装到 {target.name}（先审权限）
                        </button>
                      )
                    ) : <span className="gr-note">一键装需桌面端；手机上复制上方命令到电脑执行。</span>}
                  </>
                )}
              </>
            ) : <span className="gr-note">当前筛选范围内没有原生 Skill 产品，换个地区/用途或选全部产品。</span>}
          </div>
        </div>
      )}
    </div>
  )
}
