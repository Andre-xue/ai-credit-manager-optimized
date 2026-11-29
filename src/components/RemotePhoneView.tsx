// 远程模式（v0.1.543，安卓端 Agent 工作台）：配对家里 Mac 后远程派活、
// 看任务板与结果、点放行。状态三态照定版预览：已连接（显通道+延迟）/
// Mac 已睡眠或不可达（灰字明示）/ 离线（派活本地排队、恢复自动补发）。
import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Loader2, Mic, Power, RefreshCw, Send, Square, Unlink, Volume2, Wifi, WifiOff } from 'lucide-react'
import { joinDictationText, startSpeechInput, type SpeechInputSession } from '../core/speechInput'
import { speakResultAloud, stopResultAloud } from '../core/resultReadAloud'
import { wakeMac } from '../core/wol'
import {
  enqueueDispatch, loadDispatchQueue, loadRemoteHost, saveRemoteHost,
  REMOTE_DEFAULT_RELAY,
  type RemoteHostRecord,
} from '../core/remoteAccess'
import {
  flushDispatchQueue, pairViaDirect, pairViaRelay, parseRemoteAddr, probeRemoteHost, sendRemote,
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

export function RemotePhoneView() {
  const [host, setHost] = useState<RemoteHostRecord | null>(() => loadRemoteHost())
  const [probe, setProbe] = useState<RemoteProbe | null>(null)
  const [tasks, setTasks] = useState<RemoteTaskView[]>([])
  const [detail, setDetail] = useState<{ id: string; output: string; approvalReason: string } | null>(null)
  const [text, setText] = useState('')
  const [queueCount, setQueueCount] = useState(() => loadDispatchQueue().length)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [confirmFor, setConfirmFor] = useState<string | null>(null)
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

  const doWake = async () => {
    if (!host || wolState === 'sending') return
    setWolState('sending')
    try {
      const r = await wakeMac(host)
      setWolSent(r.sent)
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
    })
    if (!session) { setMicState('idle'); return }
    speechRef.current = session
  }

  const toggleReadAloud = async (t: RemoteTaskView) => {
    if (speakingId === t.id) { stopResultAloud(); setSpeakingId(null); return }
    if (detail?.id !== t.id || !detail.output) return
    const out = detail.output
    setSpeakingId(t.id)
    await speakResultAloud(out, (s, message) => {
      if (s === 'end') setSpeakingId(cur => (cur === t.id ? null : cur))
      if (s === 'error') {
        setSpeakingId(cur => (cur === t.id ? null : cur))
        setNotice(`朗读失败：${message ?? '未知原因'}`)
      }
    })
  }

  const closeDetail = (t: RemoteTaskView) => {
    if (speakingId === t.id) { stopResultAloud(); setSpeakingId(null) }
    setDetail(null)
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
      setNotice('配对成功，已连上 Mac')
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
        const r = await sendRemote('task.create', { text: t }, probe.channel ?? undefined)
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
        setNotice('现在连不上 Mac，这条已存进离线队列，连上后自动补发')
      }
    } catch (e) {
      if (e instanceof RemoteSendError && e.kind === 'unreachable') {
        enqueueDispatch(t)
        setQueueCount(loadDispatchQueue().length)
        setText('')
        setNotice('连不上 Mac，这条已存进离线队列，连上后自动补发')
      } else {
        setNotice(e instanceof Error ? e.message : String(e))
      }
    } finally { setBusy(false) }
  }

  const openDetail = async (t: RemoteTaskView) => {
    try {
      const r = await sendRemote('task.result', { taskId: t.id }, probe?.channel ?? undefined)
      if (r.ok) {
        const d = r.data as { output?: string; approvalReason?: string }
        setDetail({ id: t.id, output: d.output ?? '', approvalReason: d.approvalReason ?? '' })
      } else setNotice(r.error ?? '取结果失败')
    } catch (e) { setNotice(e instanceof Error ? e.message : String(e)) }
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
            <label className="aw-bind"><span>配对码（Mac 屏幕上的 6 位数字，5 分钟有效）</span>
              <input value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6 位数字" inputMode="numeric" />
            </label>
          </div>
          <div className="aw-field">
            <label className="aw-bind"><span>这台手机的名字（Mac 上确认时看到）</span>
              <input value={deviceName} onChange={e => setDeviceName(e.target.value)} />
            </label>
          </div>
          <button className="btn primary" disabled={pairBusy || code.length !== 6 || (channel === 'lan' ? !lanAddr.trim() : !relayBox.trim())} onClick={() => void doPair()}>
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
          <div className="aw-note" style={{ marginTop: 8 }}>全程端到端加密：任务内容只在你的手机和 Mac 上是明文，中转只转发密文。</div>
        </div>
      </div>
    )
  }

  const online = probe?.state === 'online'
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
              {wolState === 'sent' && (
                <div className="aw-note" style={{ marginTop: 6 }}>已向局域网发出唤醒信号（共 {wolSent} 个包）。Mac 醒过来要十几秒，稍等一下看上面的连接状态，连上会自动恢复。</div>
              )}
              <div className="aw-note" style={{ marginTop: 6 }}>唤醒前提：Mac 插着电，且系统设置里开着「唤醒以供网络访问」。合盖睡眠时走 Wi-Fi 唤醒不是每次都成功，没醒的话打开盖子或按一下电源键即可。</div>
            </div>
          )
        })()}
      </div>

      <ScreenRemoteView probe={probe} />

      <div className="aw-card">
        <div style={{ display: 'flex', gap: 8 }}>
          <input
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
        <div className="aw-note" style={{ marginTop: 6 }}>派给 Mac 上第一个已启用、可命令行派活的 Agent；绑付费账户的会先落「待放行」等你确认。</div>
      </div>

      <div className="aw-card">
        <b>任务板</b>
        {tasks.length === 0 && <div className="aw-note" style={{ marginTop: 6 }}>{online ? 'Mac 上还没有任务。' : '连不上 Mac，先显示不了任务板。'}</div>}
        {tasks.map(t => (
          <div key={t.id} className="aw-agent-row" style={{ marginTop: 8, alignItems: 'flex-start' }}>
            <div className="aw-agent-main">
              <b>{t.title}</b>
              <div className="aw-note">{t.agentName} · {STATUS_LABEL[t.status] ?? t.status}{t.note ? ` · ${t.note}` : ''}</div>
              {detail?.id === t.id && (
                <pre style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 12, marginTop: 6, maxHeight: 300, overflow: 'auto' }}>{detail.output || '（暂无输出）'}</pre>
              )}
              {t.status === 'waiting-approval' && detail?.id === t.id && detail.approvalReason && (
                <div className="aw-note" style={{ marginTop: 4 }}>{detail.approvalReason}</div>
              )}
            </div>
            <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
              <button className="btn sm" onClick={() => (detail?.id === t.id ? closeDetail(t) : void openDetail(t))}>{detail?.id === t.id ? '收起' : '看结果'}</button>
              {detail?.id === t.id && !!detail.output && (
                <button className="btn sm" onClick={() => void toggleReadAloud(t)}>
                  {speakingId === t.id ? <><Square size={13} /> 停止朗读</> : <><Volume2 size={13} /> 朗读</>}
                </button>
              )}
              {t.status === 'waiting-approval' && (
                confirmFor === t.id ? (
                  <>
                    <button className="btn sm primary" onClick={() => void actOnTask(t, 'task.approve')}>确认放行</button>
                    <button className="btn sm" onClick={() => setConfirmFor(null)}>再想想</button>
                  </>
                ) : (
                  <>
                    <button className="btn sm primary" onClick={() => { setConfirmFor(t.id); void openDetail(t) }}>放行…</button>
                    <button className="btn sm danger" onClick={() => void actOnTask(t, 'task.reject')}>拒绝</button>
                  </>
                )
              )}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
