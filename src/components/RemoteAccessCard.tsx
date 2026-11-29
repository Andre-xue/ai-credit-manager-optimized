// 远程访问设置卡（v0.1.543，Agent 工作台设置区）：总开关（关=彻底不监听）、
// 通道状态与一键自检、配对码、已配对设备与撤销、安全边界与审计入口。
// 状态源是 core/remoteHost 的主机快照（useSyncExternalStore 订阅）。
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Lock, RefreshCw, ShieldCheck } from 'lucide-react'
import {
  beginRemotePairing, cancelRemotePairing, getRemoteSnapshot, remoteLanAddress,
  remoteSelfCheck, revokeRemoteDevice, subscribeRemoteHost, updateRemoteSettings,
} from '../core/remoteHost'
import { REMOTE_DEFAULT_RELAY } from '../core/remoteAccess'
import { JellyToggle } from './agentUi'

function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function RemoteAccessCard({ onOpenAudit }: { onOpenAudit?: () => void }) {
  const snap = useSyncExternalStore(subscribeRemoteHost, getRemoteSnapshot)
  const s = snap.settings
  const [check, setCheck] = useState<{ lan: boolean; relay: boolean; tailscale: boolean } | null>(null)
  const [checking, setChecking] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [tsAddr, setTsAddr] = useState(s.tailscaleAddr)

  useEffect(() => { setTsAddr(s.tailscaleAddr) }, [s.tailscaleAddr])
  useEffect(() => {
    if (!snap.pairCode) return
    const t = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(t)
  }, [snap.pairCode])

  const runCheck = async () => {
    setChecking(true)
    try { setCheck(await remoteSelfCheck()) } finally { setChecking(false) }
  }

  const dot = (ok: boolean | null) => (
    <span style={{
      display: 'inline-block', width: 9, height: 9, borderRadius: '50%', flex: 'none',
      background: ok === null ? 'var(--line-strong, #c9ced6)' : ok ? '#22a06b' : '#d9534f',
    }} />
  )

  return (
    <div className="aw-card">
      <div className="aw-agent-row">
        <div className="aw-agent-main">
          <b>远程访问（手机连这台 Mac）</b>
          <div className="aw-note">安卓版魔方配对后可远程派活、看任务结果、点放行。全程端到端加密，中转只转发密文；远程不能改设置、不能看 Key 明文。</div>
        </div>
        <JellyToggle checked={s.enabled} onChange={v => void updateRemoteSettings({ ...s, enabled: v })} />
      </div>

      {!s.enabled && (
        <div className="aw-note">现在是关着的：这台 Mac 不监听任何端口，手机连不上来（开关即权威）。</div>
      )}

      {s.enabled && (
        <>
          <div className="aw-field">
            <span className="aw-note" style={{ fontWeight: 600, color: 'var(--text)' }}>通道（智能通道：回家自动局域网、出门自动中转）</span>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {dot(check ? check.lan : snap.running)}
                <span>局域网直连</span>
                <span className="aw-note">{remoteLanAddress() || `端口 ${s.port}`}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {dot(check ? check.relay : null)}
                <span>自建中转（Nodaroo）</span>
                <Lock size={12} />
                <span className="aw-note">{REMOTE_DEFAULT_RELAY}（预置，只转发密文）</span>
                <span style={{ marginLeft: 'auto' }}>
                  <JellyToggle checked={s.relayEnabled} onChange={v => void updateRemoteSettings({ ...s, relayEnabled: v })} />
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {dot(check ? check.tailscale : null)}
                <span>Tailscale 直连</span>
                <input
                  value={tsAddr} placeholder="填这台 Mac 的 Tailscale 地址，如 100.x.x.x"
                  onChange={e => setTsAddr(e.target.value)}
                  onBlur={() => { if (tsAddr !== s.tailscaleAddr) void updateRemoteSettings({ ...s, tailscaleAddr: tsAddr.trim() }) }}
                  style={{ flex: 1, minWidth: 0 }}
                />
              </div>
            </div>
            <div style={{ marginTop: 8, display: 'flex', gap: 8, alignItems: 'center' }}>
              <button className="btn sm" disabled={checking} onClick={() => void runCheck()}>
                <RefreshCw size={13} /> {checking ? '自检中…' : '一键自检'}
              </button>
              {check && <span className="aw-note">局域网 {check.lan ? '通' : '不通'} · 中转 {check.relay ? '通' : '不通'} · Tailscale {check.tailscale ? '已填地址' : '未填'}</span>}
            </div>
            <div className="aw-note" style={{ marginTop: 6 }}>
              中转盒子 ID：<code>{s.relayBox}</code>（用中转配对时手机上要填这个；局域网配对不用）
            </div>
          </div>

          <div className="aw-field">
            <span className="aw-note" style={{ fontWeight: 600, color: 'var(--text)' }}>配对新设备</span>
            {!snap.pairCode ? (
              <div style={{ marginTop: 6 }}>
                <button className="btn sm primary" onClick={() => void beginRemotePairing()}>生成配对码</button>
                <span className="aw-note" style={{ marginLeft: 8 }}>码 5 分钟有效、输错 5 次锁定；码对了还要你在这里点「允许」才算配对成功。</span>
              </div>
            ) : (
              <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 26, fontWeight: 800, letterSpacing: 6 }}>{snap.pairCode}</span>
                <span className="aw-note">剩余 {fmtLeft(snap.pairExpiresAt - now)} · 在手机上输入这个码</span>
                <button className="btn sm" onClick={() => cancelRemotePairing()}>取消</button>
              </div>
            )}
            {snap.pairConfirm && <div className="aw-note" style={{ marginTop: 6 }}>设备「{snap.pairConfirm.deviceName || '未命名设备'}」已输对码，请在弹窗里确认是否允许配对。</div>}
            {snap.pairNotice && <div className="aw-note" style={{ marginTop: 6 }}>{snap.pairNotice}</div>}
          </div>

          <div className="aw-field">
            <span className="aw-note" style={{ fontWeight: 600, color: 'var(--text)' }}>已配对设备（{snap.devices.length}）</span>
            {snap.devices.length === 0 && <div className="aw-note" style={{ marginTop: 4 }}>还没有设备配对。</div>}
            {snap.devices.map(d => (
              <div key={d.id} className="aw-agent-row" style={{ marginTop: 6 }}>
                <div className="aw-agent-main">
                  <b>{d.name}</b>
                  <div className="aw-note">配对于 {new Date(d.pairedAt).toLocaleString()} · 撤销后它的令牌立即失效、马上断开</div>
                </div>
                <button className="btn sm danger" onClick={() => void revokeRemoteDevice(d.id)}>撤销</button>
              </div>
            ))}
          </div>

          <div className="aw-note" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
            <ShieldCheck size={14} style={{ flex: 'none', marginTop: 1 }} />
            <span>
              安全边界：远程只能派活、看任务与结果、放行/拒绝待放行项；不能改任何设置、不能看 Key 明文。
              远程的一切操作都会记进审计日志。
              {onOpenAudit && <button className="btn sm" style={{ marginLeft: 8 }} onClick={onOpenAudit}>查看审计日志</button>}
            </span>
          </div>
        </>
      )}
    </div>
  )
}
