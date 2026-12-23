// 远程访问设置卡（v0.1.543，Agent 工作台设置区）：总开关（关=彻底不监听）、
// 通道状态与一键自检、配对码、已配对设备与撤销、安全边界与审计入口。
// 状态源是 core/remoteHost 的主机快照（useSyncExternalStore 订阅）。
import { useEffect, useState, useSyncExternalStore } from 'react'
import { Lock, RefreshCw, ShieldCheck } from 'lucide-react'
import {
  beginRemotePairing, cancelRemotePairing, getRemoteSnapshot, remoteLanAddress,
  remoteSelfCheck, revokeRemoteDevice, subscribeRemoteHost, updateRemoteSettings,
} from '../core/remoteHost'
import { REMOTE_DEFAULT_RELAY, formatPairCode, formatTlsFingerprint } from '../core/remoteAccess'
import { openPermissionSettings } from '../core/translator'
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
                <span>自建中转（腾讯云）</span>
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
            <span className="aw-note" style={{ fontWeight: 600, color: 'var(--text)' }}>加密直连（TLS）</span>
            {snap.tlsFingerprint ? (
              <div className="aw-note" style={{ marginTop: 4, wordBreak: 'break-all' }}>
                本机证书指纹：<code>{formatTlsFingerprint(snap.tlsFingerprint)}</code>
                （手机首次加密直连时与此核对，配对时自动下发钉扎）
              </div>
            ) : (
              <div className="aw-note" style={{ marginTop: 4, color: '#d9534f' }}>
                TLS 证书生成失败，直连暂只有明文兼容：检查本机数据目录可写后把远程访问关掉再打开。
              </div>
            )}
            <div className="aw-agent-row" style={{ marginTop: 6 }}>
              <div className="aw-agent-main">
                <b>允许旧版明文直连</b>
                <div className="aw-note">兼容还没更新的旧手机/旧桌面。明文连接的元数据在局域网内可见（任务内容仍端到端加密）；已完成加密迁移的设备不受此开关影响、明文一律被拒。全部设备更新后请关掉，只收加密连接。</div>
              </div>
              <JellyToggle checked={s.allowPlainDirect !== false} onChange={v => void updateRemoteSettings({ ...s, allowPlainDirect: v })} />
            </div>
            {snap.plainNotice && <div className="aw-note" style={{ marginTop: 6, color: '#b7791f' }}>{snap.plainNotice}</div>}
          </div>

          <div className="aw-field">
            <div className="aw-agent-row">
              <div className="aw-agent-main">
                <b>屏幕远程</b>
                <div className="aw-note">允许已配对的手机看到并操作这台 Mac 的画面（能打开任何应用），与上面的派活通道分开开关。画面只走局域网/Tailscale 直连，中转带不动视频流。</div>
              </div>
              <JellyToggle checked={s.screenEnabled} onChange={v => void updateRemoteSettings({ ...s, screenEnabled: v })} />
            </div>
            {s.screenEnabled && (
              <div style={{ marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {dot(snap.screen.state === 'live' ? true : snap.screen.state === 'off' ? null : snap.screen.state === 'starting' ? null : false)}
                  <span>
                    {snap.screen.state === 'live' && `正在推流 · ${snap.screen.width}×${snap.screen.height}${snap.screen.viewers > 0 ? ` · ${snap.screen.viewers} 台设备正在看` : ''}`}
                    {snap.screen.state === 'starting' && '正在启动屏幕捕获…'}
                    {snap.screen.state === 'permission-missing' && '还没拿到屏幕录制权限，暂时没有画面'}
                    {snap.screen.state === 'error' && `屏幕捕获出错：${snap.screen.message || '未知原因'}`}
                    {snap.screen.state === 'off' && '屏幕捕获未启动'}
                  </span>
                </div>
                {snap.screen.state === 'permission-missing' && (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <button className="btn sm" onClick={() => void openPermissionSettings('screen')}>去系统设置授权</button>
                    <span className="aw-note">在「隐私与安全性 → 屏幕录制」里给 AI 魔方打勾；授权后若没自动开始，把屏幕远程关掉再打开一次。</span>
                  </div>
                )}
                {snap.screen.axTrusted === false && snap.screen.state === 'live' && (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span className="aw-note">辅助功能权限未就绪：画面能看，但手机的点按和打字传不进来。</span>
                    <button className="btn sm" onClick={() => void openPermissionSettings('accessibility')}>去授权辅助功能</button>
                  </div>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span>允许远程控制</span>
                  <span style={{ marginLeft: 'auto' }}>
                    <JellyToggle checked={s.screenControl} onChange={v => void updateRemoteSettings({ ...s, screenControl: v })} />
                  </span>
                </div>
                <div className="aw-note">关掉就是「仅观看」：手机能看画面，但点按、打字一律不会传回这台 Mac（在服务层拦截，不只是界面隐藏）。总开关或本开关关闭时，捕获与推流彻底停止。</div>
              </div>
            )}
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
                <span style={{ fontSize: 26, fontWeight: 800, letterSpacing: 6 }}>{formatPairCode(snap.pairCode)}</span>
                <span className="aw-note">剩余 {fmtLeft(snap.pairExpiresAt - now)} · 在手机上输入这个码</span>
                <button className="btn sm" onClick={() => cancelRemotePairing()}>取消</button>
              </div>
            )}
            {snap.pairConfirm && <div className="aw-note" style={{ marginTop: 6 }}>设备「{snap.pairConfirm.deviceName || '未命名设备'}」已输对码，请在弹窗里确认是否允许配对。</div>}
            {snap.pairNotice && <div className="aw-note" style={{ marginTop: 6 }}>{snap.pairNotice}</div>}
            <div className="aw-note" style={{ marginTop: 6 }}>手机连不上时，先检查 系统设置 → 网络 → 防火墙 → 选项，确认 AI 魔方在『允许传入连接』名单里。</div>
          </div>

          <div className="aw-field">
            <span className="aw-note" style={{ fontWeight: 600, color: 'var(--text)' }}>已配对设备（{snap.devices.length}）</span>
            {snap.devices.length === 0 && <div className="aw-note" style={{ marginTop: 4 }}>还没有设备配对。</div>}
            {snap.devices.map(d => (
              <div key={d.id} className="aw-agent-row" style={{ marginTop: 6 }}>
                <div className="aw-agent-main">
                  <b>{d.name}</b>
                  <div className="aw-note">配对于 {new Date(d.pairedAt).toLocaleString()} · {d.tlsSeen ? '已加密直连（明文已被拒）' : '尚未完成加密迁移（旧版明文兼容中）'} · 撤销后它的令牌立即失效、马上断开</div>
                </div>
                <button className="btn sm danger" onClick={() => void revokeRemoteDevice(d.id)}>撤销</button>
              </div>
            ))}
          </div>

          <div className="aw-note" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
            <ShieldCheck size={14} style={{ flex: 'none', marginTop: 1 }} />
            <span>
              安全边界：任务级远程只能派活、看任务与结果、放行/拒绝待放行项；屏幕远程只对已配对设备开放、单独开关、画面帧端到端加密；两者都不能改任何设置、不能看 Key 明文。
              直连只监听局域网/Tailscale 接口，新版设备走 TLS 加密并钉扎本机证书指纹（配对信封下发、旧设备经加密通道核对后在手机确认），完成迁移的设备明文连接一律被拒；旧版设备在上方开关开着时仍可明文直连并会明示。公共 Wi-Fi 下请关总开关或只走中转。远程的一切操作（包括屏幕连接/断开）都会记进审计日志。
              {onOpenAudit && <button className="btn sm" style={{ marginLeft: 8 }} onClick={onOpenAudit}>查看审计日志</button>}
            </span>
          </div>
        </>
      )}
    </div>
  )
}
