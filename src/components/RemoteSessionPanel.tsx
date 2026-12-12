import { useRef, useState } from 'react'
import {
  ClipboardPaste, FileUp, Gamepad2, Keyboard, Monitor, MousePointer2, Network,
  RotateCw, Settings2, Volume2, Mic, EyeOff, Pin, X, ChevronDown,
} from 'lucide-react'
import { readSessionPrefs, saveSessionPrefs, type RemoteSessionPrefs } from '../core/remoteSession'

/**
 * 随身桌面连接后会话面板（v0.1.613，照 Ethan 录屏）：横屏画面区 + 悬浮按钮
 * 展开工具面板。画面与键鼠本体在官方 CrossDesk 客户端/Web 客户端真实连接；
 * 本面板管会话偏好（显示器/画面/开关）、剪贴板文本双向中转、文件选择、
 * 网络状态与断开确认，偏好只存本机。
 */
export function RemoteSessionPanel({ address, notify, onDisconnect }: {
  address: string
  notify: (m: string) => void
  onDisconnect: (lock: boolean) => void
}) {
  const [prefs, setPrefs] = useState<RemoteSessionPrefs>(() => readSessionPrefs())
  const [open, setOpen] = useState(true)
  const [sub, setSub] = useState<'none' | 'display' | 'quality' | 'network' | 'clipboard'>('none')
  const [confirm, setConfirm] = useState(false)
  const [clipText, setClipText] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const update = (patch: Partial<RemoteSessionPrefs>) => {
    const next = { ...prefs, ...patch }
    setPrefs(next)
    saveSessionPrefs(next)
  }

  const toolBtn = (label: string, icon: React.ReactNode, onClick: () => void, active = false) => (
    <button key={label} onClick={onClick} style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5,
      border: '1px solid var(--border)', borderRadius: 12, padding: '10px 4px',
      background: active ? 'rgba(124,58,237,.14)' : 'transparent',
      color: active ? 'var(--accent, #6c5ce7)' : 'inherit', fontSize: 11.5, cursor: 'pointer',
    }}>
      {icon}{label}
    </button>
  )

  const toggle = (key: keyof RemoteSessionPrefs, label: string, icon: React.ReactNode) =>
    toolBtn(label, icon, () => update({ [key]: !prefs[key] } as Partial<RemoteSessionPrefs>), prefs[key] === true)

  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 16, overflow: 'hidden', marginBottom: 14 }}>
      {/* 横屏画面区 */}
      <div style={{
        position: 'relative', aspectRatio: '16 / 9', background: '#0b0d12', color: '#e8eaee',
        display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 16,
      }}>
        <div>
          <Monitor size={30} />
          <div style={{ marginTop: 8, fontSize: 14, fontWeight: 600 }}>已连接 {address}</div>
          <div style={{ fontSize: 12, color: '#9aa1ad', marginTop: 4, lineHeight: 1.6 }}>
            桌面画面在 CrossDesk 客户端/Web 客户端窗口中（横屏观看）；<br />
            本面板管会话设置，偏好只存本机。
          </div>
        </div>
        <button aria-label="展开工具面板" onClick={() => setOpen(v => !v)} style={{
          position: 'absolute', right: 12, bottom: 12, width: 44, height: 44, borderRadius: 22,
          border: 'none', background: 'linear-gradient(135deg,#6d28d9,#9333ea)', color: '#fff', cursor: 'pointer',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          {open ? <ChevronDown size={20} /> : <Settings2 size={20} />}
        </button>
      </div>

      {open && (
        <div style={{ padding: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <span style={{ width: 8, height: 8, borderRadius: 4, background: '#16a34a', display: 'inline-block' }} />
            <b style={{ fontSize: 13.5 }}>已连接</b>
            <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{address} · {prefs.display} · {prefs.quality}画质 · {prefs.captureFps}FPS</span>
            <button className="btn sm" style={{ marginLeft: 'auto', background: '#dc2626', color: '#fff', border: 'none' }}
              onClick={() => setConfirm(true)}>
              断开连接
            </button>
          </div>

          {confirm && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 12, padding: 12, marginBottom: 12, fontSize: 13 }}>
              确认断开与 {address} 的连接？
              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <button className="btn sm" style={{ background: '#dc2626', color: '#fff', border: 'none' }}
                  onClick={() => onDisconnect(false)}>断开</button>
                <button className="btn sm" onClick={() => onDisconnect(true)}>锁屏并断开</button>
                <button className="btn sm ghost" onClick={() => setConfirm(false)}>取消</button>
              </div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 6 }}>锁屏在 CrossDesk 客户端内执行，断开后请在客户端确认已锁屏。</div>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(76px, 1fr))', gap: 8 }}>
            {toggle('viewOnly', '仅观看', <EyeOff size={17} />)}
            {toggle('absoluteMouse', '绝对鼠标', <MousePointer2 size={17} />)}
            {toggle('autoRotate', '自动旋转', <RotateCw size={17} />)}
            {toolBtn('发送文件', <FileUp size={17} />, () => fileRef.current?.click())}
            {toolBtn('键盘', <Keyboard size={17} />, () => notify('键盘在 CrossDesk 客户端窗口内调出'))}
            {toggle('gameMode', '游戏模式', <Gamepad2 size={17} />)}
            {toggle('sound', '声音', <Volume2 size={17} />)}
            {toolBtn('网络状态', <Network size={17} />, () => setSub(sub === 'network' ? 'none' : 'network'), sub === 'network')}
            {toggle('hideCursor', '收起鼠标', <MousePointer2 size={17} />)}
            {toolBtn('显示器', <Monitor size={17} />, () => setSub(sub === 'display' ? 'none' : 'display'), sub === 'display')}
            {toggle('shareMic', '共享麦克风', <Mic size={17} />)}
            {toggle('privacyScreen', '隐私屏', <EyeOff size={17} />)}
            {toggle('fixedPointer', '固定指针', <Pin size={17} />)}
            {toolBtn('画面设置', <Settings2 size={17} />, () => setSub(sub === 'quality' ? 'none' : 'quality'), sub === 'quality')}
            {toolBtn('剪贴板', <ClipboardPaste size={17} />, () => setSub(sub === 'clipboard' ? 'none' : 'clipboard'), sub === 'clipboard')}
          </div>
          <input ref={fileRef} type="file" multiple style={{ display: 'none' }} onChange={e => {
            const files = [...(e.target.files ?? [])]
            e.target.value = ''
            if (files.length) notify(`已选 ${files.length} 个文件（${files.map(f => f.name).join('、')}），在 CrossDesk 客户端文件传输里发送`)
          }} />

          {sub === 'display' && (
            <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {['显示器 1', '显示器 2', '全部显示器'].map(d => (
                <button key={d} className={`btn sm ${prefs.display === d ? 'primary' : ''}`} onClick={() => update({ display: d })}>{d}</button>
              ))}
            </div>
          )}
          {sub === 'quality' && (
            <div style={{ marginTop: 12, display: 'grid', gap: 10, fontSize: 12.5 }}>
              <label>分辨率{' '}
                <select value={prefs.resolution} onChange={e => update({ resolution: e.target.value })}>
                  {['跟随远端', '1920×1080', '2560×1440', '1280×720'].map(r => <option key={r}>{r}</option>)}
                </select>
              </label>
              <div>质量{' '}
                {(['低', '中', '高'] as const).map(q => (
                  <button key={q} className={`btn sm ${prefs.quality === q ? 'primary' : 'ghost'}`} style={{ marginRight: 6 }}
                    onClick={() => update({ quality: q })}>{q}</button>
                ))}
              </div>
              <label>采集帧率 {prefs.captureFps} FPS{' '}
                <input type="range" min={30} max={144} step={1} value={prefs.captureFps}
                  onChange={e => update({ captureFps: Number(e.target.value) })} />
              </label>
              <div>偏好{' '}
                {(['帧率优先', '画质优先', '平衡'] as const).map(p => (
                  <button key={p} className={`btn sm ${prefs.preference === p ? 'primary' : 'ghost'}`} style={{ marginRight: 6 }}
                    onClick={() => update({ preference: p })}>{p}</button>
                ))}
              </div>
            </div>
          )}
          {sub === 'network' && (
            <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, fontSize: 12.5 }}>
              {[['发送码率', '客户端内显示'], ['接收码率', '客户端内显示'], ['丢包', '客户端内显示'],
                ['帧率', `${prefs.captureFps} FPS（设置）`], ['分辨率', prefs.resolution],
                ['RTT', '客户端内显示'], ['连接方式', 'P2P 优先 / TURN 中继'],
                ['加密', 'SRTP'], ['编解码', 'H.265/H.264/AV1']].map(([k, v]) => (
                <div key={k} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '8px 10px' }}>
                  <div style={{ color: 'var(--text-3)', fontSize: 11 }}>{k}</div>
                  <div style={{ fontWeight: 600, marginTop: 2 }}>{v}</div>
                </div>
              ))}
            </div>
          )}
          {sub === 'clipboard' && (
            <div style={{ marginTop: 12 }}>
              <textarea className="input" rows={3} placeholder="粘贴要发到远端的文本，或点「读取本机剪贴板」"
                value={clipText} onChange={e => setClipText(e.target.value)}
                style={{ width: '100%', boxSizing: 'border-box' }} />
              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                <button className="btn sm" onClick={() => {
                  void navigator.clipboard.readText().then(t => { setClipText(t); notify('已读取本机剪贴板') })
                    .catch(() => notify('读取剪贴板被拒绝，请手动粘贴'))
                }}>读取本机剪贴板</button>
                <button className="btn sm primary" onClick={() => {
                  void navigator.clipboard.writeText(clipText).catch(() => {})
                  notify('文本已复制，切到 CrossDesk 客户端粘贴即同步到远端')
                }}>发送到远端（复制）</button>
              </div>
            </div>
          )}
          <button className="btn sm ghost" style={{ marginTop: 10 }} onClick={() => setOpen(false)}>
            <X size={13} /> 收起面板
          </button>
        </div>
      )}
    </div>
  )
}
