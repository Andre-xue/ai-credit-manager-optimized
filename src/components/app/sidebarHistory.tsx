// v0.1.715 DUP-04 大文件拆分：侧边栏历史会话区。
// 原 App.tsx 对应段落整块移入，逻辑与 JSX 原样保留，行为不变。
import { useEffect, useRef, useState } from 'react'
import { SESSIONS_EVENT, loadSessionList, loadArchivedList, setSessionArchived, requestOpenSession, requestNewSession, updateSessionTitle, deleteStoredSession } from '../../core/chatSessions'
import { saveArchivedSessionToFolder } from '../../core/archiveExport'
import { t } from '../../core/i18n'
import { Plus, Trash2, Pencil, History, ChevronDown, ChevronRight, Archive, ArchiveRestore } from 'lucide-react'

export function SidebarHistory({ open, onToggle, onNavigate }: { open: boolean; onToggle: () => void; onNavigate: () => void }) {
  const [list, setList] = useState(loadSessionList)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameText, setRenameText] = useState('')
  // 左滑删除（手机端）：swipe=已滑开的会话 id；drag=拖动中的实时位移
  const [swipe, setSwipe] = useState<string | null>(null)
  const [drag, setDrag] = useState<{ id: string; dx: number } | null>(null)
  const touchRef = useRef<{ id: string; startX: number; base: number; moved: boolean } | null>(null)
  const suppressClickRef = useRef<string | null>(null)
  const swipeOffset = (id: string) => (drag?.id === id ? drag.dx : swipe === id ? -64 : 0)
  const onSwipeStart = (e: React.TouchEvent, id: string) => {
    if (swipe && swipe !== id) setSwipe(null)
    touchRef.current = { id, startX: e.touches[0].clientX, base: swipe === id ? -64 : 0, moved: false }
  }
  const onSwipeMove = (e: React.TouchEvent, id: string) => {
    const t = touchRef.current
    if (!t || t.id !== id) return
    const delta = e.touches[0].clientX - t.startX
    if (Math.abs(delta) > 6) t.moved = true
    setDrag({ id, dx: Math.max(-64, Math.min(0, t.base + delta)) })
  }
  const onSwipeEnd = (id: string) => {
    const t = touchRef.current
    touchRef.current = null
    if (!t) return
    const cur = drag?.id === id ? drag.dx : t.base
    setDrag(null)
    setSwipe(cur < -32 ? id : null)
    if (t.moved) suppressClickRef.current = id
  }
  const [archivedList, setArchivedList] = useState(loadArchivedList)
  const [archOpen, setArchOpen] = useState(false)
  useEffect(() => {
    const refresh = () => { setList(loadSessionList()); setArchivedList(loadArchivedList()) }
    window.addEventListener(SESSIONS_EVENT, refresh)
    window.addEventListener('storage', refresh)
    return () => { window.removeEventListener(SESSIONS_EVENT, refresh); window.removeEventListener('storage', refresh) }
  }, [])
  useEffect(() => { if (open) { setList(loadSessionList()); setArchivedList(loadArchivedList()) } }, [open ])
  // 只剩一个空会话时视为「暂无历史」：删掉最后一个空会话后存储会自动补一个空会话占位，列表里不再假装它还在
  const visibleSessions = list.sessions.filter(s => !(list.sessions.length === 1 && s.count === 0))
  // 历史会话分页：每页 5 条，避免长列表全量堆在小滚动框里
  const HIST_PAGE_SIZE = 5
  const [histPage, setHistPage] = useState(1)
  const histPages = Math.max(1, Math.ceil(visibleSessions.length / HIST_PAGE_SIZE))
  const histCur = Math.min(histPage, histPages)
  const pageSessions = visibleSessions.slice((histCur - 1) * HIST_PAGE_SIZE, histCur * HIST_PAGE_SIZE)
  const fmtTime = (ts: number) => {
    const d = new Date(ts)
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
  }
  return (
    <div className="side-history">
      <button className="side-history-head" onClick={onToggle} title={t('AI 助手的历史会话')}>
        <History size={13} />
        <span>{t('历史会话')}</span>
        <span className="side-history-more">{open ? t('收起') : t('展示更多')}</span>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {open && (
        <div className="side-history-list">
          <button className="side-history-new" onClick={() => { onNavigate(); requestNewSession() }}>
            <Plus size={13} /> {t('新建会话')}
          </button>
          {visibleSessions.length === 0 && <div className="side-history-empty">{t('暂无历史会话')}</div>}
          {pageSessions.map(s => (
            <div key={s.id} className="side-history-swipe">
              <button className="side-history-del" tabIndex={swipe === s.id ? 0 : -1} onClick={() => { setSwipe(null); deleteStoredSession(s.id) }}>{t('删除')}</button>
              <div className={`side-history-item ${s.id === list.activeId ? 'active' : ''} ${drag?.id === s.id ? 'dragging' : ''}`}
                style={{ transform: `translateX(${swipeOffset(s.id)}px)` }}
                onTouchStart={e => onSwipeStart(e, s.id)} onTouchMove={e => onSwipeMove(e, s.id)} onTouchEnd={() => onSwipeEnd(s.id)} onTouchCancel={() => onSwipeEnd(s.id)}>
                {renaming === s.id ? (
                  <input className="input side-history-rename" autoFocus value={renameText} onChange={e => setRenameText(e.target.value)}
                    onBlur={() => { if (renameText.trim()) updateSessionTitle(s.id, renameText.trim()); setRenaming(null) }}
                    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setRenaming(null) }} />
                ) : (
                  <button className="side-history-main" title={s.title} onClick={() => {
                    if (suppressClickRef.current === s.id) { suppressClickRef.current = null; return }
                    if (swipe === s.id) { setSwipe(null); return }
                    onNavigate(); requestOpenSession(s.id)
                  }}>
                    <b>{s.title}</b>
                    <span>{t('{count} 条 · {time}', { count: s.count, time: fmtTime(s.updatedAt) })}</span>
                  </button>
                )}
                <button className="icon-btn side-history-act" title={t('重命名')} onClick={() => { setRenaming(s.id); setRenameText(s.title) }}><Pencil size={12} /></button>
                <button className="icon-btn side-history-act" title={t('归档')} onClick={() => { setSessionArchived(s.id, true); void saveArchivedSessionToFolder(s.id) }}><Archive size={12} /></button>
                <button className="icon-btn side-history-act" title={t('删除会话')} onClick={() => deleteStoredSession(s.id)}><Trash2 size={12} /></button>
              </div>
            </div>
          ))}
          {histPages > 1 && (
            <div className="side-history-pager">
              <button disabled={histCur <= 1} onClick={() => setHistPage(histCur - 1)}>{t('上一页')}</button>
              <span>{t('第 {cur}/{pages} 页 · 共 {total} 条', { cur: histCur, pages: histPages, total: visibleSessions.length })}</span>
              <button disabled={histCur >= histPages} onClick={() => setHistPage(histCur + 1)}>{t('下一页')}</button>
            </div>
          )}
          {archivedList.length > 0 && (
            <>
              <button className="side-history-arch-head" onClick={() => setArchOpen(o => !o)} title={t('已归档的会话')}>
                <Archive size={12} />
                <span>{t('已归档')}</span>
                <span className="side-history-arch-count">{archivedList.length}</span>
                {archOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
              </button>
              {archOpen && archivedList.map(s => (
                <div key={s.id} className="side-history-item archived">
                  <button className="side-history-main" title={t('{title}（点击恢复并打开）', { title: s.title })} onClick={() => { setSessionArchived(s.id, false); onNavigate(); requestOpenSession(s.id) }}>
                    <b>{s.title}</b>
                    <span>{t('{count} 条 · {time}', { count: s.count, time: fmtTime(s.updatedAt) })}</span>
                  </button>
                  <button className="icon-btn side-history-act" title={t('恢复')} onClick={() => setSessionArchived(s.id, false)}><ArchiveRestore size={12} /></button>
                  <button className="icon-btn side-history-act" title={t('删除会话')} onClick={() => deleteStoredSession(s.id)}><Trash2 size={12} /></button>
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}

