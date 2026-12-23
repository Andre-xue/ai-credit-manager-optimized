// 远程模式（v0.1.543，安卓端 Agent 工作台）：配对家里 Mac 后远程派活、
// 看任务板与结果、点放行。状态三态照定版预览：已连接（显通道+延迟）/
// Mac 已睡眠或不可达（灰字明示）/ 离线（派活本地排队、恢复自动补发）。
import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, Bot, Check, Copy, Loader2, MessageCircle, Mic, Power, RefreshCw, Send, Square, Trash2, Unlink, Volume2, Wifi, WifiOff } from 'lucide-react'
import { joinDictationText, startSpeechInput, type SpeechCloudDeps, type SpeechInputSession } from '../core/speechInput'
import { speakResultAloud, stopResultAloud } from '../core/resultReadAloud'
import { nativeTtsAvailable, nativeTtsSpeak, nativeTtsStop } from '../core/nativeTts'
import { MarkdownText } from './MarkdownText'
import { wakeMac } from '../core/wol'
import {
  enqueueDispatch, loadDispatchQueue, loadRemoteHost, saveRemoteHost, hydrateRemoteHost,
  REMOTE_DEFAULT_RELAY, formatTlsFingerprint,
  type RemoteHostRecord,
} from '../core/remoteAccess'
import {
  flushDispatchQueue, pairViaDirect, pairViaRelay, parseRemoteAddr, probeRemoteHost, sendRemote,
  confirmTlsPin, clearTlsPin,
  PairError, RemoteSendError, type RemoteProbe,
} from '../core/remoteClient'
import { showNotification } from '../core/notifications'
import { ScreenRemoteView } from './ScreenRemoteView'

interface RemoteTaskView {
  id: string
  title: string
  status: string
  agentName: string
  createdAt: number
  endedAt: number | null
  note: string
}

const STATUS_LABEL: Record<string, string> = {
  queued: '排队中', running: '运行中', done: '已完成', failed: '失败',
  stopped: '已停止', 'waiting-approval': '待放行', unresolved: '待处理', manual: '待人工',
}

/** 已结束状态（v0.1.558）：只有这些能删，与 Mac 侧 task.delete 校验同口径 */
const FINISHED_STATUSES = ['done', 'failed', 'stopped', 'unresolved']

/** 完成时间展示（v0.1.565 结果页末尾来源行）：取任务记录既有字段 */
function fmtDoneTime(ts: number): string {
  try { return new Date(ts).toLocaleString('zh-CN', { hour12: false }) } catch { return '' }
}

/** v0.1.565：结果正文 Markdown（复用桌面 .aw-md 排版 + 结果页专属覆盖类）。
 * 表格在渲染后逐个包一层 .aw-result-tablewrap：表格全宽呈现，内容实在
 * 放不下时由表格自己横向滚动，不把整页撑出横向滚动。 */
function ResultMarkdown({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = ref.current
    if (!root) return
    root.querySelectorAll('table').forEach(tb => {
      if (tb.parentElement?.classList.contains('aw-result-tablewrap')) return
      const wrap = document.createElement('div')
      wrap.className = 'aw-result-tablewrap'
      tb.parentElement?.insertBefore(wrap, tb)
      wrap.appendChild(tb)
    })
  }, [text])
  return (
    <div ref={ref}>
      <MarkdownText text={text} className="aw-md aw-result-md" />
    </div>
  )
}

interface RemoteAgentOption {
  entryId: string
  entryLabel: string
  agentName: string
  quotaText: string
}

interface RemoteDetail {
  id: string
  /** 最终答案（Mac 侧提取，手机正文只渲染它）；提取不到时为清洗后的尾巴 */
  finalAnswer: string
  /** 原始事件流尾巴（折叠查看） */
  rawTail: string
  /** true = 没提取到最终答案、finalAnswer 是清洗回落，界面要注明 */
  answerFallback: boolean
  approvalReason: string
}

export function RemotePhoneView({ speechDeps }: { speechDeps?: SpeechCloudDeps }) {
  const [host, setHost] = useState<RemoteHostRecord | null>(() => loadRemoteHost())
  // v0.1.707（SEC-09）：配对记录加密存，挂载先解密刷新
  useEffect(() => {
    let live = true
    void hydrateRemoteHost().then(h => { if (live && h) setHost(h) }).catch(() => {})
    return () => { live = false }
  }, [])
  const [probe, setProbe] = useState<RemoteProbe | null>(null)
  const [tasks, setTasks] = useState<RemoteTaskView[]>([])
  const [detail, setDetail] = useState<RemoteDetail | null>(null)
  const [rawOpen, setRawOpen] = useState(false)
  // v0.1.565：结果独立页（任务板点「看结果」整页进入，不再在任务行内展开——
  // 行内展开时正文与操作按钮同排，手机上被挤到约 1/3 宽，根因见 565 回报）
  const [resultTaskId, setResultTaskId] = useState<string | null>(null)
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'fail'>('idle')
  const dispatchInputRef = useRef<HTMLInputElement | null>(null)
  const [text, setText] = useState('')
  const [queueCount, setQueueCount] = useState(() => loadDispatchQueue().length)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [confirmFor, setConfirmFor] = useState<string | null>(null)
  const [deleteConfirmFor, setDeleteConfirmFor] = useState<string | null>(null)
  const [clearConfirm, setClearConfirm] = useState(false)
  // 派活选 Agent（v0.1.558）：候选由 Mac 侧 task.agents 回传；'' = 自动
  const [agents, setAgents] = useState<RemoteAgentOption[]>([])
  const [selectedEntry, setSelectedEntry] = useState('')
  // 朗读实际通道（v0.1.558）：'mac' 经 Mac 合成 / 'local' 本机朗读，界面明示
  const [readChannel, setReadChannel] = useState<'mac' | 'local' | null>(null)
  const prevStatusRef = useRef<Map<string, string> | null>(null)

  // 语音派活（v0.1.555，手机端专属）：点麦克风说话 → 走 App 现成听写管线
  // （speechInput：安卓云端转写/本机识别）转成文字填进派活框，先给用户
  // 看、可改，绝不自动发送；点「派活」才发。桌面端不加（平台隔离）。
  const [micState, setMicState] = useState<'idle' | 'listening' | 'processing'>('idle')
  const speechRef = useRef<SpeechInputSession | null>(null)
  const dictBaseRef = useRef('')
  // 结果朗读（v0.1.555）：点「朗读」才播（Edge 免费音色），再点停，播完自动复位
  const [speakingId, setSpeakingId] = useState<string | null>(null)

  // 唤醒 Mac（v0.1.556，手机端专属）：Mac 睡着时向局域网广播 magic packet。
  // 发送状态三态：idle/sending/sent（sent 带实际发出的包数，作明确反馈）
  const [wolState, setWolState] = useState<'idle' | 'sending' | 'sent'>('idle')
  const [wolSent, setWolSent] = useState(0)
  const [wolDiag, setWolDiag] = useState('')

  const doWake = async () => {
    if (!host || wolState === 'sending') return
    setWolState('sending')
    try {
      const r = await wakeMac(host)
      setWolSent(r.sent)
      setWolDiag(`诊断：MAC ${r.mac} · 目标 ${(r.targets ?? []).join(' / ') || '—'} · 端口 9/7 · 手机Wi-Fi ${r.wifiIp || '未读到'}${r.boundWifi ? '（已绑Wi-Fi发送）' : '（未绑Wi-Fi，可能走VPN/移动数据）'}${r.errors ? ` · 失败路：${r.errors}` : ''}`)
      setWolState('sent')
    } catch (e) {
      setWolState('idle')
      setNotice(e instanceof Error ? e.message : String(e))
    }
  }

  useEffect(() => () => {
    speechRef.current?.stop()
    stopResultAloud()
  }, [])

  const toggleMic = async () => {
    if (micState !== 'idle') { speechRef.current?.stop(); return }
    dictBaseRef.current = text
    setMicState('listening')
    const session = await startSpeechInput({
      onText: (t) => setText(joinDictationText(dictBaseRef.current, t)),
      onError: (m) => { setNotice(m); setMicState('idle') },
      onEnd: () => { speechRef.current = null; setMicState('idle') },
      onProcessing: () => setMicState('processing'),
    }, speechDeps)
    if (!session) { setMicState('idle'); return }
    speechRef.current = session
  }

  const toggleReadAloud = async (t: RemoteTaskView) => {
    if (speakingId === t.id) { stopResultAloud(); setSpeakingId(null); setReadChannel(null); return }
    if (detail?.id !== t.id || !detail.finalAnswer) return
    // 只读最终答案（v0.1.558 ④）：原始事件流尾巴不进朗读
    const out = detail.finalAnswer
    setSpeakingId(t.id)
    setReadChannel(null)
    // v0.1.558（⑤）朗读换路：优先经已配对 Mac 合成（Mac 侧 Rust 通道已
    // 验通），手机本地播放；合成不可用时明示回落本机 TTS（原生插件）。
    const channel = probe?.channel ?? undefined
    const remoteSynth = async (chunkText: string, voice: string): Promise<ArrayBuffer> => {
      const r = await sendRemote('tts.synthesize', { text: chunkText, voice }, channel)
      if (!r.ok) throw new Error(r.error ?? 'Mac 朗读合成失败')
      const b64 = (r.data as { audioB64?: string })?.audioB64 ?? ''
      if (!b64) throw new Error('Mac 没有返回音频')
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return bytes.buffer
    }
    const localOk = await nativeTtsAvailable()
    await speakResultAloud(out, (s, message) => {
      if (s === 'end') { setSpeakingId(cur => (cur === t.id ? null : cur)); setReadChannel(null) }
      if (s === 'error') {
        setSpeakingId(cur => (cur === t.id ? null : cur))
        setReadChannel(null)
        setNotice(`朗读失败：${message ?? '未知原因'}`)
      }
    }, {
      synthesize: remoteSynth,
      localSpeak: localOk ? nativeTtsSpeak : undefined,
      localStop: () => { void nativeTtsStop() },
      onChannel: (ch, reason) => {
        setReadChannel(ch)
        if (ch === 'local') setNotice(`Mac 朗读合成用不了（${reason ?? '未知原因'}），已改用手机本机朗读`)
      },
    })
  }

  // v0.1.565：关结果页回任务板（停朗读、清结果与两处确认态）
  const closeResultPage = (taskId?: string) => {
    if (taskId && speakingId === taskId) { stopResultAloud(); setSpeakingId(null); setReadChannel(null) }
    setResultTaskId(null)
    setDetail(null)
    setRawOpen(false)
    setDeleteConfirmFor(null)
    setConfirmFor(null)
  }

  // 配对表单
  const [channel, setChannel] = useState<'lan' | 'relay'>('lan')
  const [lanAddr, setLanAddr] = useState('')
  const [relayBox, setRelayBox] = useState('')
  const [code, setCode] = useState('')
  const [deviceName, setDeviceName] = useState('我的安卓手机')
  const [pairStatus, setPairStatus] = useState('')
  const [pairBusy, setPairBusy] = useState(false)
  // 配对失败的结构化呈现（v0.1.554）：人话主文案 + 传输层原文收进可展开详情
  const [pairError, setPairError] = useState<{ message: string; detail: string } | null>(null)
  const [pairDetailOpen, setPairDetailOpen] = useState(false)

  const refresh = useCallback(async (h: RemoteHostRecord) => {
    const p = await probeRemoteHost(h)
    setProbe(p)
    // v0.1.556：探测顺手带回的网卡地址同步进本地状态（probeRemoteHost 已落盘），
    // 唤醒按钮的可用性跟着它走，不用等下次进页面
    if (p.macAddr && p.macAddr !== h.macAddr) setHost({ ...h, macAddr: p.macAddr })
    if (p.state !== 'online') return
    try {
      const r = await sendRemote('task.list', undefined, p.channel ?? undefined)
      if (r.ok) {
        const list = (r.data as { tasks?: RemoteTaskView[] })?.tasks ?? []
        // 完成/待放行变化 → 本地通知（首轮只建基线不打扰）
        const prev = prevStatusRef.current
        if (prev) {
          for (const t of list) {
            const before = prev.get(t.id)
            if (before && before !== t.status) {
              if (t.status === 'done') void showNotification('任务完成了', `${t.agentName}：${t.title}`)
              if (t.status === 'waiting-approval') void showNotification('有任务等你放行', `${t.agentName}：${t.title}`)
            }
          }
        }
        prevStatusRef.current = new Map(list.map(t => [t.id, t.status]))
        setTasks(list)
      }
      // 派活候选（v0.1.558）：老版本 Mac 不认这个动作时静默降级为只有
      // 「自动」（选择器不出现），不打扰用户
      try {
        const ra = await sendRemote('task.agents', undefined, p.channel ?? undefined)
        if (ra.ok) {
          const opts = (ra.data as { agents?: RemoteAgentOption[] })?.agents ?? []
          setAgents(opts)
          setSelectedEntry(cur => (cur && !opts.some(o => o.entryId === cur) ? '' : cur))
        }
      } catch { /* 候选拉取失败不影响任务板 */ }
      // 连上就自动补发离线排队的派活
      if (loadDispatchQueue().length > 0) {
        const sent = await flushDispatchQueue()
        if (sent > 0) {
          setQueueCount(loadDispatchQueue().length)
          setNotice(`已自动补发 ${sent} 条离线排队的派活`)
          const r2 = await sendRemote('task.list', undefined, p.channel ?? undefined)
          if (r2.ok) setTasks((r2.data as { tasks?: RemoteTaskView[] })?.tasks ?? [])
        }
      }
    } catch (e) {
      if (e instanceof RemoteSendError && e.kind === 'revoked') {
        setNotice('Mac 已撤销这台设备的配对，请重新配对')
        saveRemoteHost(null)
        setHost(null)
      }
    }
  }, [])

  useEffect(() => {
    if (!host) return
    void refresh(host)
    const t = window.setInterval(() => { void refresh(host) }, 10_000)
    return () => window.clearInterval(t)
  }, [host, refresh])

  const doPair = async () => {
    // v0.1.549：先把地址输入归一化（容忍 IP / IP:端口 / 带 http:// / 带路径写法），
    // 解析不了就地给人话提示、不发请求。此前把输入原文当 host 再拼默认端口，
    // 拼出双端口非法 URL、原生层 Java 异常直达界面，配对无从进行（真机实证）。
    let direct: { host: string; port: number } | null = null
    if (channel === 'lan') {
      direct = parseRemoteAddr(lanAddr)
      if (!direct) {
        setPairError({ message: '地址格式不对：照 Mac 远程设置里显示的原样填（例如 192.168.1.20:18932），不用自己加 http://、也不要改端口', detail: '' })
        return
      }
    }
    // 点下按钮立刻进进行中态（v0.1.554）：先清旧错误、按钮转圈禁用、
    // 状态行马上显示「正在连接 Mac…」，不许再出现点了没反应的空窗。
    setPairError(null)
    setPairDetailOpen(false)
    setPairBusy(true)
    setPairStatus('正在连接 Mac…')
    try {
      const ui = {
        onStatus: (st: 'connecting' | 'sent' | 'awaiting-confirm' | 'bad-code') => {
          if (st === 'connecting') setPairStatus('正在连接 Mac…')
          if (st === 'sent') setPairStatus('已发给 Mac，等它核对配对码…')
          if (st === 'awaiting-confirm') setPairStatus('码对了！请在 Mac 上点「允许配对」完成配对')
        },
      }
      const rec = channel === 'lan'
        ? await pairViaDirect(direct!.host, direct!.port, code.trim(), deviceName.trim() || '安卓手机', ui)
        : await pairViaRelay(REMOTE_DEFAULT_RELAY, relayBox.trim(), code.trim(), deviceName.trim() || '安卓手机', ui)
      setHost(rec)
      setPairStatus('')
      setNotice(rec.tlsFingerprint ? '配对成功，已连上 Mac（加密直连已钉扎证书指纹）' : '配对成功，已连上 Mac。注意：这台 Mac 是旧版、直连仍是明文（任务内容仍端到端加密），请把 Mac 魔方更新到新版后重新确认加密直连')
    } catch (e) {
      setPairStatus('')
      if (e instanceof PairError) setPairError({ message: e.message, detail: e.detail })
      else setPairError({ message: e instanceof Error ? e.message : String(e), detail: '' })
    } finally { setPairBusy(false) }
  }

  const doDispatch = async () => {
    const t = text.trim()
    if (!t || !host) return
    setBusy(true)
    try {
      if (probe?.state === 'online') {
        const r = await sendRemote('task.create', selectedEntry ? { text: t, entryId: selectedEntry } : { text: t }, probe.channel ?? undefined)
        if (r.ok) {
          setText('')
          setNotice(`已派给 ${(r.data as { agentName?: string })?.agentName ?? 'Mac 上的 Agent'}${(r.data as { status?: string })?.status === 'waiting-approval' ? '（待放行）' : ''}`)
          void refresh(host)
        } else {
          setNotice(r.error ?? '派活失败')
        }
      } else {
        enqueueDispatch(t)
        setQueueCount(loadDispatchQueue().length)
        setText('')
        setNotice(`现在连不上 Mac，这条已存进离线队列，连上后自动补发${selectedEntry ? '（离线补发不带指定 Agent，会按自动选择派）' : ''}`)
      }
    } catch (e) {
      if (e instanceof RemoteSendError && e.kind === 'unreachable') {
        enqueueDispatch(t)
        setQueueCount(loadDispatchQueue().length)
        setText('')
        setNotice(`连不上 Mac，这条已存进离线队列，连上后自动补发${selectedEntry ? '（离线补发不带指定 Agent，会按自动选择派）' : ''}`)
      } else {
        setNotice(e instanceof Error ? e.message : String(e))
      }
    } finally { setBusy(false) }
  }

  const openDetail = async (t: RemoteTaskView) => {
    try {
      const r = await sendRemote('task.result', { taskId: t.id }, probe?.channel ?? undefined)
      if (r.ok) {
        // v0.1.558（④）：正文只用 finalAnswer；老版本 Mac 只回 output 时
        // 按旧字段回落（answerFallback 置 true 注明是原始输出清洗回落）
        const d = r.data as { output?: string; finalAnswer?: string; rawTail?: string; answerFallback?: boolean; approvalReason?: string }
        const legacy = d.finalAnswer === undefined
        setDetail({
          id: t.id,
          finalAnswer: d.finalAnswer ?? d.output ?? '',
          rawTail: d.rawTail ?? d.output ?? '',
          answerFallback: legacy ? !!d.output : !!d.answerFallback,
          approvalReason: d.approvalReason ?? '',
        })
        setRawOpen(false)
      } else setNotice(r.error ?? '取结果失败')
    } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) }
  }

  // v0.1.565：进结果独立页（先占位页、结果异步填入；取结果失败走 notice 人话，
  // 结果页加载态会把 notice 显示出来，不让用户对着「正在取结果」干等）
  const openResultPage = (t: RemoteTaskView) => {
    setNotice('')
    setResultTaskId(t.id)
    setRawOpen(false)
    void openDetail(t)
  }

  // 结果页「复制」：复制最终答案原文，反馈就地变字（1.6 秒后复位）
  const copyResult = async () => {
    const s = detail?.finalAnswer ?? ''
    if (!s) return
    let ok = false
    try { await navigator.clipboard.writeText(s); ok = true } catch {
      const ta = document.createElement('textarea')
      ta.value = s
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      try { ok = document.execCommand('copy') } catch { ok = false }
      ta.remove()
    }
    if (ok) { setCopyState('ok'); window.setTimeout(() => setCopyState('idle'), 1600) }
    else { setCopyState('fail'); window.setTimeout(() => setCopyState('idle'), 2200) }
  }

  // 结果页「追问」：回任务板、派活框预填引用该任务的追问句并聚焦——只落框、
  // 不自动发送（与 555 语音派活同一口径，用户看过改好再派）
  const followUp = (t: RemoteTaskView) => {
    const prefix = `就「${t.title}」的结果追问：`
    setText(prev => (prev.trim() ? `${prefix}\n${prev}` : prefix))
    closeResultPage(t.id)
    window.setTimeout(() => { dispatchInputRef.current?.focus(); window.scrollTo(0, 0) }, 60)
  }

  // 删除任务（v0.1.558 ⑥）：仅已结束可删（Mac 侧再校验一遍），二次确认
  const doDelete = async (t: RemoteTaskView) => {
    try {
      const r = await sendRemote('task.delete', { taskId: t.id }, probe?.channel ?? undefined)
      if (r.ok) {
        setNotice('任务已删除')
        setDeleteConfirmFor(null)
        if (resultTaskId === t.id) closeResultPage(t.id)
        setTasks(prev => prev.filter(x => x.id !== t.id))
        if (host) void refresh(host)
      } else setNotice(r.error ?? '删除失败')
    } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) }
  }

  const doClearFinished = async () => {
    const finished = tasks.filter(t => FINISHED_STATUSES.includes(t.status))
    let okCount = 0
    for (const t of finished) {
      try {
        const r = await sendRemote('task.delete', { taskId: t.id }, probe?.channel ?? undefined)
        if (r.ok) okCount++
      } catch { /* 单个失败不中断其余，末尾如实报数 */ }
    }
    setClearConfirm(false)
    setNotice(okCount === finished.length ? `已清空 ${okCount} 个已结束任务` : `清了 ${okCount}/${finished.length} 个，剩下的没删掉，刷新后再试`)
    if (host) void refresh(host)
  }

  const actOnTask = async (t: RemoteTaskView, action: 'task.approve' | 'task.reject') => {
    try {
      const r = await sendRemote(action, { taskId: t.id }, probe?.channel ?? undefined)
      if (r.ok) {
        setNotice(action === 'task.approve' ? '已放行，任务开始跑' : '已拒绝，任务取消')
        setConfirmFor(null)
        if (host) void refresh(host)
      } else setNotice(r.error ?? '操作失败')
    } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) }
  }

  if (!host) {
    return (
      <div className="aw-wrap">
        <div className="aw-card">
          <h3 style={{ display: 'flex', gap: 8, alignItems: 'center' }}><Bot size={20} /> 远程连家里 Mac</h3>
          <p className="aw-note">先在 Mac 上打开 Agent 工作台 → 设置 → 远程访问：打开总开关、点「生成配对码」，再回到这里填。</p>
          <div className="aw-field">
            <label className="aw-bind"><span>连接方式</span>
              <select value={channel} onChange={e => setChannel(e.target.value as 'lan' | 'relay')}>
                <option value="lan">局域网直连（在家，和 Mac 同一个 Wi-Fi）</option>
                <option value="relay">自建中转（在外面，经自建服务器加密转发）</option>
              </select>
            </label>
          </div>
          {channel === 'lan' ? (
            <div className="aw-field">
              <label className="aw-bind"><span>Mac 的局域网地址（在 Mac 远程设置里看）</span>
                <input value={lanAddr} onChange={e => setLanAddr(e.target.value)} placeholder="照 Mac 远程设置原样填，如 192.168.1.20:18932" inputMode="decimal" />
              </label>
            </div>
          ) : (
            <div className="aw-field">
              <label className="aw-bind"><span>中转盒子 ID（在 Mac 远程设置里看）</span>
                <input value={relayBox} onChange={e => setRelayBox(e.target.value)} placeholder="32 位十六进制" />
              </label>
            </div>
          )}
          <div className="aw-field">
            <label className="aw-bind"><span>配对码（Mac 屏幕上的 8 位字母数字，5 分钟有效；旧版 Mac 的 6 位数字也可）</span>
              <input value={code} onChange={e => setCode(e.target.value.replace(/[^A-Za-z0-9-]/g, '').toUpperCase().slice(0, 9))} placeholder="如 ABCD-EFGH" autoCapitalize="characters" autoCorrect="off" />
            </label>
          </div>
          <div className="aw-field">
            <label className="aw-bind"><span>这台手机的名字（Mac 上确认时看到）</span>
              <input value={deviceName} onChange={e => setDeviceName(e.target.value)} />
            </label>
          </div>
          <button className="btn primary" disabled={pairBusy || ![6, 8, 9].includes(code.replace(/-/g, '').length) || (channel === 'lan' ? !lanAddr.trim() : !relayBox.trim())} onClick={() => void doPair()}>
            {pairBusy ? <><Loader2 size={14} className="spin" /> 配对中…</> : '开始配对'}
          </button>
          {pairStatus && (
            <div className="aw-note" style={{ marginTop: 8, display: 'flex', gap: 6, alignItems: 'center' }}>
              {pairBusy && <Loader2 size={13} className="spin" style={{ flex: 'none' }} />}
              <span>{pairStatus}</span>
            </div>
          )}
          {pairError && (
            <div className="aw-note" style={{ marginTop: 8, color: '#d9534f' }}>
              <span>{pairError.message}</span>
              {pairError.detail && (
                <button className="btn sm" style={{ marginLeft: 8 }} onClick={() => setPairDetailOpen(v => !v)}>
                  {pairDetailOpen ? '收起详情' : '详情'}
                </button>
              )}
              {pairError.detail && pairDetailOpen && (
                <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, marginTop: 6, color: 'var(--text)' }}>{pairError.detail}</pre>
              )}
            </div>
          )}
          <div className="aw-note" style={{ marginTop: 8 }}>任务内容端到端加密，中转只转发密文；新版 Mac 直连走 TLS 加密并钉扎证书指纹（配对时自动核对），旧版 Mac 只能明文直连、配对后会明示。</div>
        </div>
      </div>
    )
  }

  const online = probe?.state === 'online'

  // v0.1.565：任务结果独立页——任务板点「看结果」整页打开。原先结果在任务行
  // 内展开：正文所在的 .aw-agent-main 与行内操作按钮（收起/朗读/删除，约
  // 190px）同排 flex，390px 屏上正文只剩约 122px（约 1/3）——整页化后正文
  // 回到全宽。任务被删/清空后 tasks 里找不到它，自动落回任务板。
  const resultTask = resultTaskId ? tasks.find(t => t.id === resultTaskId) ?? null : null
  if (resultTask) {
    const t = resultTask
    const d = detail?.id === t.id ? detail : null
    const finished = FINISHED_STATUSES.includes(t.status)
    return (
      <div className="aw-wrap">
        <div className="aw-result-topbar">
          <button className="btn sm" onClick={() => closeResultPage(t.id)}><ArrowLeft size={14} /> 返回</button>
          <div style={{ minWidth: 0 }}>
            <div className="aw-result-title">{t.title}</div>
            <div className="aw-note">{t.agentName} · {STATUS_LABEL[t.status] ?? t.status}</div>
          </div>
        </div>

        {t.status === 'waiting-approval' && (
          <div className="aw-approval">
            <div>这个任务在等你放行。{d?.approvalReason ? `原因：${d.approvalReason}` : ''}</div>
            <div className="aw-approval-btns">
              {confirmFor === t.id ? (
                <>
                  <button className="btn sm primary" onClick={() => { void actOnTask(t, 'task.approve'); closeResultPage(t.id) }}>确认放行</button>
                  <button className="btn sm" onClick={() => setConfirmFor(null)}>再想想</button>
                </>
              ) : (
                <>
                  <button className="btn sm primary" onClick={() => setConfirmFor(t.id)}>放行</button>
                  <button className="btn sm danger" onClick={() => { void actOnTask(t, 'task.reject'); closeResultPage(t.id) }}>拒绝</button>
                </>
              )}
            </div>
          </div>
        )}

        {!d ? (
          <div className="aw-card">
            {notice
              ? <div className="aw-note" style={{ color: '#d9534f' }}>{notice}</div>
              : <div className="aw-note">正在从 Mac 取结果…</div>}
          </div>
        ) : (
          <>
            {/* 紫色结论卡先行：最终答案全文渲染在卡内，数字与表格全宽呈现 */}
            <div className="aw-result-hero">
              <span className="aw-result-hero-label">结论</span>
              {d.finalAnswer
                ? <ResultMarkdown text={d.finalAnswer} />
                : <div className="aw-note">（暂无输出）</div>}
              {d.answerFallback && !!d.finalAnswer && (
                <div className="aw-note" style={{ marginTop: 6 }}>没能提取出最终答案，下面是原始输出清洗后的尾巴。</div>
              )}
              {speakingId === t.id && readChannel && (
                <div className="aw-note" style={{ marginTop: 6 }}>
                  {readChannel === 'mac' ? '朗读通道：经 Mac 合成（Edge 音色）' : '朗读通道：手机本机朗读（Mac 合成不可用，已自动切换）'}
                </div>
              )}
            </div>

            {/* 执行过程/原始输出：默认折叠，与 558 的 rawTail 口径同一套 */}
            {!!d.rawTail && d.rawTail !== d.finalAnswer && (
              <div className="aw-card">
                <button className="btn sm" onClick={() => setRawOpen(v => !v)}>{rawOpen ? '收起原始输出' : '原始输出（执行过程）'}</button>
                {rawOpen && (
                  <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, marginTop: 8, maxHeight: 300, overflow: 'auto' }}>{d.rawTail}</pre>
                )}
              </div>
            )}

            <div className="aw-result-source">
              {t.agentName} 执行{t.endedAt ? ` · 完成于 ${fmtDoneTime(t.endedAt)}` : ''}
            </div>
          </>
        )}

        {/* 底部固定拇指区：朗读/复制/追问/删除（全是既有能力，只调入口位置） */}
        <div className="aw-result-actions">
          {!!d?.finalAnswer && (
            <button className="btn" onClick={() => void toggleReadAloud(t)}>
              {speakingId === t.id ? <><Square size={14} /> 停止朗读</> : <><Volume2 size={14} /> 朗读</>}
            </button>
          )}
          {!!d?.finalAnswer && (
            <button className="btn" onClick={() => void copyResult()}>
              {copyState === 'ok' ? <><Check size={14} /> 已复制</> : copyState === 'fail' ? '没复制成·请长按文字手动复制' : <><Copy size={14} /> 复制</>}
            </button>
          )}
          <button className="btn" onClick={() => followUp(t)}><MessageCircle size={14} /> 追问</button>
          {finished && (
            deleteConfirmFor === t.id ? (
              <>
                <button className="btn danger" onClick={() => void doDelete(t)}>确认删除</button>
                <button className="btn" onClick={() => setDeleteConfirmFor(null)}>再想想</button>
              </>
            ) : (
              <button className="btn" onClick={() => setDeleteConfirmFor(t.id)}><Trash2 size={14} /> 删除</button>
            )
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="aw-wrap">
      <div className="aw-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {online ? <Wifi size={16} /> : <WifiOff size={16} />}
          <b>{host.macName}</b>
          {probe === null && <span className="aw-note">正在探测连接…</span>}
          {online && (
            <span className="aw-note">
              已连接 · {probe.channel === 'lan' ? '局域网直连' : probe.channel === 'tailscale' ? 'Tailscale 直连' : '自建中转'}
              {probe.latencyMs !== null ? ` · ${probe.latencyMs}ms` : ''}
            </span>
          )}
          {probe?.state === 'unreachable' && <span className="aw-note">Mac 已睡眠或不可达（灰字状态，连上后会自动恢复）</span>}
          {probe?.state === 'offline' && <span className="aw-note">手机离线（派活会先排队）</span>}
          <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
            <button className="btn sm" onClick={() => host && void refresh(host)}><RefreshCw size={13} /> 刷新</button>
            <button className="btn sm" onClick={() => { stopResultAloud(); setSpeakingId(null); speechRef.current?.stop(); saveRemoteHost(null); setHost(null); setTasks([]) }}><Unlink size={13} /> 解除配对</button>
          </span>
        </div>
        {queueCount > 0 && <div className="aw-note" style={{ marginTop: 6 }}>离线队列里还有 {queueCount} 条派活，连上 Mac 后自动补发。</div>}
        {notice && <div className="aw-note" style={{ marginTop: 6 }}>{notice}</div>}
        {/* 711 加密直连状态/迁移确认：待确认时直连暂停（走中转），
            指纹已由 E2E 通道核对或明示未核对，用户一键钉扎 */}
        {probe?.tlsState === 'pending-confirm' && probe.tlsFingerprint && (
          <div style={{ marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <b>Mac 已升级加密直连（TLS），请确认证书指纹</b>
            <div className="aw-note" style={{ marginTop: 4, wordBreak: 'break-all' }}>
              指纹：<code>{formatTlsFingerprint(probe.tlsFingerprint)}</code>
            </div>
            <div className="aw-note" style={{ marginTop: 4 }}>
              {probe.tlsVerified
                ? '已通过配对加密通道与 Mac 核对一致（只有真 Mac 能答对）。确认后直连只走加密通道，明文将被拒绝；确认前直连暂停、暂走中转。'
                : '这次没能通过配对加密通道核对（中转不通）：请与 Mac 远程设置里显示的指纹逐段比对一致后再确认。确认前直连暂停、暂走中转。'}
            </div>
            <button className="btn sm primary" style={{ marginTop: 8 }} onClick={() => {
              const next = confirmTlsPin(probe.tlsFingerprint!)
              if (next) { setHost(next); setNotice('加密直连已启用（证书指纹已钉扎）'); void refresh(next) }
            }}>指纹无误，启用加密直连</button>
          </div>
        )}
        {probe?.tlsState === 'mismatch' && (
          <div style={{ marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <b style={{ color: '#d9534f' }}>证书指纹不一致，直连已禁用</b>
            <div className="aw-note" style={{ marginTop: 4 }}>
              握手到的指纹与{host.tlsFingerprint ? '已钉扎的' : 'Mac 经加密通道下发的'}不一致，可能是 Mac 重装换证，也可能是中间人。已拒绝直连且不回落明文（中转不受影响）。请与 Mac 远程设置里显示的指纹核对{probe.tlsFingerprint ? <>：当前握手到 <code style={{ wordBreak: 'break-all' }}>{formatTlsFingerprint(probe.tlsFingerprint)}</code></> : ''}。
            </div>
            {host.tlsFingerprint && (
              <button className="btn sm" style={{ marginTop: 8 }} onClick={() => {
                const next = clearTlsPin()
                if (next) { setHost(next); setNotice('已清除指纹钉扎，将重新走加密直连确认'); void refresh(next) }
              }}>已与 Mac 核对是换证，清除钉扎重新确认</button>
            )}
          </div>
        )}
        {probe?.tlsState === 'plain-old-mac' && (
          <div className="aw-note" style={{ marginTop: 8, color: '#b7791f' }}>
            这台 Mac 是旧版，直连仍是明文 HTTP（任务内容仍端到端加密、令牌不走明文，但连接元数据在局域网内可见）。把 Mac 魔方更新到新版后，这里会提示确认加密直连。
          </div>
        )}
        {probe?.tlsState === 'pinned' && probe.channel !== 'relay' && online && (
          <div className="aw-note" style={{ marginTop: 8 }}>直连已加密（TLS，证书指纹已钉扎）。</div>
        )}
        {/* 唤醒 Mac（v0.1.556）：直连在线时 Mac 本来就醒着、不显示；其余状态
            （不可达/手机离线/经中转连着）都显示，置灰时把原因写在按钮下面 */}
        {(probe === null || probe.state !== 'online' || probe.channel === 'relay') && (() => {
          const noMac = !host.macAddr
          const relayOnline = probe?.state === 'online' && probe.channel === 'relay'
          const phoneOffline = probe?.state === 'offline'
          const canWake = !noMac && !relayOnline && !phoneOffline && wolState !== 'sending'
          return (
            <div style={{ marginTop: 10, borderTop: '1px solid var(--border)', paddingTop: 10 }}>
              <button className="btn" disabled={!canWake} onClick={() => void doWake()}>
                {wolState === 'sending'
                  ? <><Loader2 size={14} className="spin" /> 正在发送…</>
                  : <><Power size={14} /> {wolState === 'sent' ? '再发一次唤醒信号' : '唤醒 Mac'}</>}
              </button>
              {noMac && (
                <div className="aw-note" style={{ marginTop: 6 }}>还没存下这台 Mac 的网卡地址，暂时用不了唤醒：在家和 Mac 连同一个 Wi-Fi 时打开这个页面，地址会自动补上；要是还没有，重新配对一次就好。</div>
              )}
              {relayOnline && (
                <div className="aw-note" style={{ marginTop: 6 }}>现在是经自建中转连着 Mac（不在同一个局域网），唤醒信号只能在家里同一个 Wi-Fi 下发，这里先置灰。</div>
              )}
              {phoneOffline && !noMac && (
                <div className="aw-note" style={{ marginTop: 6 }}>手机现在没联网，连上家里 Wi-Fi 后再唤醒。</div>
              )}
              {wolState === 'sent' && (<>
                <div className="aw-note" style={{ marginTop: 6 }}>已向局域网发出唤醒信号（共 {wolSent} 个包）。Mac 醒过来要十几秒，稍等一下看上面的连接状态，连上会自动恢复。</div>
                {wolDiag && <div className="aw-note" style={{ marginTop: 6 }}>{wolDiag}</div>}
              </>)}
              <div className="aw-note" style={{ marginTop: 6 }}>唤醒前提：Mac 插着电，且系统设置里开着「唤醒以供网络访问」。合盖睡眠时走 Wi-Fi 唤醒不是每次都成功，没醒的话打开盖子或按一下电源键即可。</div>
            </div>
          )
        })()}
      </div>

      <ScreenRemoteView probe={probe} />

      <div className="aw-card">
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            ref={dispatchInputRef}
            value={text} onChange={e => setText(e.target.value)} placeholder="给 Mac 上的 Agent 派个活…"
            onKeyDown={e => { if (e.key === 'Enter') void doDispatch() }}
            style={{ flex: 1, minWidth: 0 }}
          />
          <button
            className="btn" aria-label="语音输入" disabled={busy || micState === 'processing'}
            onClick={() => void toggleMic()}
            style={micState === 'listening' ? { color: '#d9534f', borderColor: '#d9534f' } : undefined}
          >
            {micState === 'processing'
              ? <><Loader2 size={14} className="spin" /> 转写中</>
              : micState === 'listening'
                ? <><Square size={14} /> 录音中·点停</>
                : <><Mic size={14} /> 语音</>}
          </button>
          <button className="btn primary" disabled={busy || !text.trim()} onClick={() => void doDispatch()}>
            <Send size={14} /> {online ? '派活' : '排队派活'}
          </button>
        </div>
        {micState === 'listening' && <div className="aw-note" style={{ marginTop: 6 }}>正在录音，说完点「录音中·点停」结束；转成文字后会先填进输入框，你看过、改好再点派活。</div>}
        {micState === 'processing' && <div className="aw-note" style={{ marginTop: 6 }}>录音结束，正在转写成文字…</div>}
        {agents.length > 0 && (
          <div className="aw-field" style={{ marginTop: 8 }}>
            <label className="aw-bind"><span>派给哪个 Agent</span>
              <select value={selectedEntry} onChange={e => setSelectedEntry(e.target.value)}>
                <option value="">自动（Mac 上第一个可用的）</option>
                {agents.map(a => (
                  <option key={a.entryId} value={a.entryId}>
                    {a.entryLabel}（{a.agentName}）{a.quotaText ? ` · ${a.quotaText}` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <div className="aw-note" style={{ marginTop: 6 }}>{selectedEntry ? '派给上面选中的 Agent；' : '自动 = 派给 Mac 上第一个已启用、可命令行派活的 Agent；'}绑付费账户的会先落「待放行」等你确认。</div>
      </div>

      <div className="aw-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <b>任务板</b>
          {tasks.some(t => FINISHED_STATUSES.includes(t.status)) && (
            clearConfirm ? (
              <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                <button className="btn sm danger" onClick={() => void doClearFinished()}>确认清空已结束</button>
                <button className="btn sm" onClick={() => setClearConfirm(false)}>再想想</button>
              </span>
            ) : (
              <button className="btn sm" style={{ marginLeft: 'auto' }} onClick={() => setClearConfirm(true)}>
                <Trash2 size={13} /> 清空已结束
              </button>
            )
          )}
        </div>
        {tasks.length === 0 && <div className="aw-note" style={{ marginTop: 6 }}>{online ? 'Mac 上还没有任务。' : '连不上 Mac，先显示不了任务板。'}</div>}
        {tasks.map(t => (
          <div key={t.id} className="aw-agent-row" style={{ marginTop: 8, alignItems: 'flex-start' }}>
            <div className="aw-agent-main">
              <b>{t.title}</b>
              <div className="aw-note">{t.agentName} · {STATUS_LABEL[t.status] ?? t.status}{t.note ? ` · ${t.note}` : ''}</div>
              {/* v0.1.565：结果不再行内展开（行内与按钮同排把正文挤成窄列），
                  统一进独立结果页；放行也先进结果页看原因再决定 */}
            </div>
            <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
              <button className="btn sm" onClick={() => openResultPage(t)}>看结果</button>
              {FINISHED_STATUSES.includes(t.status) && (
                deleteConfirmFor === t.id ? (
                  <>
                    <button className="btn sm danger" onClick={() => void doDelete(t)}>确认删除</button>
                    <button className="btn sm" onClick={() => setDeleteConfirmFor(null)}>再想想</button>
                  </>
                ) : (
                  <button className="btn sm" onClick={() => setDeleteConfirmFor(t.id)}><Trash2 size={13} /> 删除</button>
                )
              )}
              {t.status === 'waiting-approval' && (
                <>
                  <button className="btn sm primary" onClick={() => openResultPage(t)}>放行…</button>
                  <button className="btn sm danger" onClick={() => void actOnTask(t, 'task.reject')}>拒绝</button>
                </>
              )}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
