// v0.1.714 DUP-04 大文件拆分：屏幕远程（画面流与帧通道封帧）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ================= 屏幕远程（v0.1.546，一期） =================
// 在 543 任务级远程之上加一条「屏幕流」通道：手机看 Mac 实时画面并控制，
// 与任务级远程并存分工。分工与口径：
// - 捕获/编码/注入全在 Swift 小助手 acm-screencast（ScreenCaptureKit +
//   VideoToolbox 硬编 H.264 + CGEvent 注入），经回环 TCP 帧协议连回 Rust；
//   助手不在/权限没有都如实上报状态，绝不假装推流。
// - Rust 只做：设备令牌哈希校验（与 /remote/msg 同口径）、帧通道封帧转发、
//   输入解封后转交小助手。帧通道用 543 配对派生的同一把 AES-256 共享密钥
//   逐帧 AES-GCM 密封；密钥由前端在内存中下发（remote_screen_set_keys），
//   永不落盘、不进日志。543 消息通道「Rust 不接触密钥」的口径不变——那条
//   通道的密钥仍只在前端；本通道是经 Ethan 定版的独立设计（视频帧不可能
//   绕经 WebView 逐帧加解密）。
// - 视频只走直连（局域网/Tailscale 共用 remote 监听）：中转在消息层的
//   screen.request 就被明确拒绝（remoteAccess 的决策函数），到不了这里。
// - 「仅观看」档在 Rust 强制：control_allowed=false 时输入帧一律丢弃，
//   不转交小助手（前端隐藏控件只是第一层，这里是权威层）。

pub(crate) struct ScreenInner {
    pub(crate) state: String, // off / starting / live / permission-missing / error
    pub(crate) message: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) screen_recording: Option<bool>,
    pub(crate) ax_trusted: Option<bool>,
    pub(crate) control_allowed: bool,
    pub(crate) keys: std::collections::HashMap<String, [u8; 32]>,
    pub(crate) viewers: Vec<(String, u64, std::sync::mpsc::SyncSender<std::sync::Arc<Vec<u8>>>)>,
    pub(crate) input_tx: Option<std::sync::mpsc::Sender<String>>,
    pub(crate) stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub(crate) child_alive: bool,
    pub(crate) stderr_tail: String,
    /// 本轮（自上次手动开启起）已自动重启次数与最近一次退出原因（v0.1.554）
    pub(crate) restart_count: u32,
    pub(crate) last_exit: String,
    pub(crate) seq: u64,
    pub(crate) generation: u64,
}

pub(crate) fn screen_inner() -> &'static std::sync::Mutex<ScreenInner> {
    static INNER: OnceLock<std::sync::Mutex<ScreenInner>> = OnceLock::new();
    INNER.get_or_init(|| std::sync::Mutex::new(ScreenInner {
        state: "off".to_string(),
        message: String::new(),
        width: 0,
        height: 0,
        screen_recording: None,
        ax_trusted: None,
        control_allowed: true,
        keys: std::collections::HashMap::new(),
        viewers: Vec::new(),
        input_tx: None,
        stop: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
        child_alive: false,
        stderr_tail: String::new(),
        restart_count: 0,
        last_exit: String::new(),
        seq: 0,
        generation: 0,
    }))
}

pub(crate) fn screen_child() -> &'static std::sync::Mutex<Option<std::sync::Arc<std::sync::Mutex<std::process::Child>>>> {
    static CHILD: OnceLock<std::sync::Mutex<Option<std::sync::Arc<std::sync::Mutex<std::process::Child>>>>> = OnceLock::new();
    CHILD.get_or_init(|| std::sync::Mutex::new(None))
}

#[derive(serde::Serialize)]
pub(crate) struct ScreenCastStatus {
    pub(crate) state: String,
    pub(crate) message: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) screen_recording: Option<bool>,
    pub(crate) ax_trusted: Option<bool>,
    pub(crate) viewers: usize,
}

pub(crate) fn screen_status_snapshot() -> ScreenCastStatus {
    match screen_inner().lock() {
        Ok(g) => ScreenCastStatus {
            state: g.state.clone(),
            message: g.message.clone(),
            width: g.width,
            height: g.height,
            screen_recording: g.screen_recording,
            ax_trusted: g.ax_trusted,
            viewers: g.viewers.len(),
        },
        Err(_) => ScreenCastStatus {
            state: "error".to_string(), message: "屏幕远程状态锁定失败".to_string(),
            width: 0, height: 0, screen_recording: None, ax_trusted: None, viewers: 0,
        },
    }
}

pub(crate) fn screen_emit_status() {
    let s = screen_status_snapshot();
    remote_emit("screen-cast-status", serde_json::json!({
        "state": s.state, "message": s.message, "width": s.width, "height": s.height,
        "screenRecording": s.screen_recording, "axTrusted": s.ax_trusted, "viewers": s.viewers,
    }));
}

/// 定位屏幕捕获小助手 acm-screencast（定位口径与 biometric_helper_path 一致）
pub(crate) fn screencast_helper_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join("binaries").join("acm-screencast-aarch64-apple-darwin");
        if p.exists() { return Some(p) }
        let p2 = dir.join("acm-screencast-aarch64-apple-darwin");
        if p2.exists() { return Some(p2) }
    }
    #[cfg(debug_assertions)]
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent();
        while let Some(d) = dir {
            let p = d.join("binaries").join("acm-screencast-aarch64-apple-darwin");
            if p.exists() { return Some(p) }
            dir = d.parent();
        }
    }
    None
}

pub(crate) fn screen_write_frame(stream: &mut impl std::io::Write, kind: u8, payload: &[u8]) -> bool {
    use std::io::Write;
    let total = (payload.len() + 1) as u32;
    let mut head = [0u8; 5];
    head[..4].copy_from_slice(&total.to_be_bytes());
    head[4] = kind;
    stream.write_all(&head).is_ok() && stream.write_all(payload).is_ok() && stream.flush().is_ok()
}

pub(crate) fn screen_read_exact(stream: &mut impl std::io::Read, buf: &mut [u8]) -> std::io::Result<()> {
    use std::io::Read;
    let mut got = 0;
    while got < buf.len() {
        match stream.read(&mut buf[got..]) {
            Ok(0) => return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "eof")),
            Ok(n) => got += n,
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// 小助手连接处理：读帧（视频扇出给观看者 / JSON 状态更新），写线程转发输入。
/// generation 用于隔离上一代助手的迟到连接，避免它覆盖新一代状态。
pub(crate) fn screen_helper_conn(stream: std::net::TcpStream, generation: u64) {
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    {
        let mut g = match screen_inner().lock() { Ok(g) => g, Err(_) => return };
        if g.generation != generation { return; }
        g.input_tx = Some(tx);
    }
    if let Ok(mut wstream) = stream.try_clone() {
        std::thread::spawn(move || {
            for msg in rx {
                if !screen_write_frame(&mut wstream, b'J', msg.as_bytes()) { break; }
            }
        });
    }
    let mut rstream = stream;
    let mut head = [0u8; 4];
    loop {
        if screen_read_exact(&mut rstream, &mut head).is_err() { break; }
        let total = u32::from_be_bytes(head) as usize;
        if total == 0 || total > 33_554_432 { break; }
        let mut body = vec![0u8; total];
        if screen_read_exact(&mut rstream, &mut body).is_err() { break; }
        let kind = body[0];
        if kind == b'V' {
            let frame = std::sync::Arc::new(body[1..].to_vec());
            if let Ok(mut g) = screen_inner().lock() {
                if g.generation == generation {
                    g.viewers.retain(|(_, _, tx)| match tx.try_send(frame.clone()) {
                        Ok(()) => true,
                        // 慢消费者丢这一帧（不拆连接）：关键帧每 2 秒一只，
                        // 解码端会在下个关键帧自愈，远好于幻灯片式积压。
                        Err(std::sync::mpsc::TrySendError::Full(_)) => true,
                        Err(std::sync::mpsc::TrySendError::Disconnected(_)) => false,
                    });
                }
            }
        } else if kind == b'J' {
            if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&body[1..]) {
                if v.get("type").and_then(|t| t.as_str()) == Some("status") {
                    let mut changed = false;
                    if let Ok(mut g) = screen_inner().lock() {
                        if g.generation == generation {
                            if let Some(s) = v.get("state").and_then(|x| x.as_str()) { g.state = s.to_string(); }
                            if let Some(m) = v.get("message").and_then(|x| x.as_str()) { g.message = m.to_string(); }
                            if let Some(w) = v.get("width").and_then(|x| x.as_u64()) { g.width = w as u32; }
                            if let Some(h) = v.get("height").and_then(|x| x.as_u64()) { g.height = h as u32; }
                            if let Some(b) = v.get("screenRecording").and_then(|x| x.as_bool()) { g.screen_recording = Some(b); }
                            if let Some(b) = v.get("axTrusted").and_then(|x| x.as_bool()) { g.ax_trusted = Some(b); }
                            changed = true;
                        }
                    }
                    if changed { screen_emit_status(); }
                }
            }
        }
    }
    // 助手连接断开：进程还活着只是连接断了 → 这里置 error 并带 stderr 尾巴；
    // 进程已退出 → wait 线程的 screen_handle_unexpected_exit 会带退出码与
    // 自动重启安排统一收尾，这里不许抢先写一句没原因的「已退出」（v0.1.554）。
    let stopped = {
        let g = match screen_inner().lock() { Ok(g) => g, Err(_) => return };
        g.stop.load(std::sync::atomic::Ordering::SeqCst) || g.generation != generation
    };
    if !stopped {
        if let Ok(mut g) = screen_inner().lock() {
            g.input_tx = None;
            g.viewers.clear();
            if g.state != "off" && g.child_alive {
                g.state = "error".to_string();
                if g.message.is_empty() {
                    g.message = if g.stderr_tail.is_empty() {
                        "屏幕捕获助手连接已断开".to_string()
                    } else {
                        format!("屏幕捕获助手连接已断开：{}", g.stderr_tail)
                    };
                }
            }
        }
        screen_emit_status();
    }
}

/// 屏幕助手自动重启上限（v0.1.554）：异常退出后最多自动拉起 3 次，退避 2s → 5s → 15s。
pub(crate) const SCREEN_RESTART_MAX: u32 = 3;

/// 自动重启策略（纯函数，可单测）：已自动重启 restarts_done 次后再次异常
/// 退出，还要不要重启、等多久。超过上限返回 None——不无限拉活一个必然
/// 崩溃的助手，转而把退出原因留在错误文案里让用户处理。
pub(crate) fn screen_restart_decision(restarts_done: u32) -> Option<std::time::Duration> {
    match restarts_done {
        0 => Some(std::time::Duration::from_secs(2)),
        1 => Some(std::time::Duration::from_secs(5)),
        2 => Some(std::time::Duration::from_secs(15)),
        _ => None,
    }
}

/// 助手异常退出的统一收尾：拼退出原因（退出码/信号 + stderr 尾巴）→ 按
/// 策略安排自动重启或落终局错误，错误文案必须带原因，不许只剩「已退出」。
/// generation 不匹配（已有新一代助手）或已关停（state=off）时直接返回，
/// 不许迟到的旧 wait 线程覆盖新状态。
pub(crate) fn screen_handle_unexpected_exit(generation: u64, status: std::process::ExitStatus) {
    let exit_info = match status.code() {
        Some(c) => format!("退出码 {}", c),
        None => format!("{}", status),
    };
    let delay = {
        let mut g = match screen_inner().lock() { Ok(g) => g, Err(_) => return };
        if g.generation != generation || g.state == "off" { return; }
        g.viewers.clear();
        g.input_tx = None;
        let detail = if g.stderr_tail.is_empty() {
            exit_info.clone()
        } else {
            format!("{}；{}", exit_info, g.stderr_tail)
        };
        g.last_exit = detail.clone();
        match screen_restart_decision(g.restart_count) {
            Some(d) => {
                g.restart_count += 1;
                g.state = "error".to_string();
                g.message = format!(
                    "屏幕捕获助手退出（{}），{} 秒后自动重启（第 {}/{} 次）",
                    detail, d.as_secs(), g.restart_count, SCREEN_RESTART_MAX
                );
                Some(d)
            }
            None => {
                g.state = "error".to_string();
                g.message = format!(
                    "屏幕捕获助手已退出（{}）；已自动重启 {} 次仍失败，请把屏幕远程关掉再打开一次",
                    detail, SCREEN_RESTART_MAX
                );
                None
            }
        }
    };
    screen_emit_status();
    if let Some(d) = delay {
        std::thread::spawn(move || {
            std::thread::sleep(d);
            // 退避期间用户可能已关停或手动重开：逐项核对，不满足就放弃这一轮，
            // 不许把用户刚关掉的捕获又拉起来（开关即权威）。
            let go = match screen_inner().lock() {
                Ok(g) => g.generation == generation
                    && g.state != "off"
                    && !g.child_alive
                    && !g.stop.load(std::sync::atomic::Ordering::SeqCst),
                Err(_) => false,
            };
            if !go { return; }
            if let Some(app) = REMOTE_APP.get() {
                if let Err(e) = screen_spawn_helper(app) {
                    if let Ok(mut g) = screen_inner().lock() {
                        if g.generation == generation && g.state != "off" {
                            g.state = "error".to_string();
                            g.message = format!("屏幕捕获助手自动重启失败：{}", e);
                        }
                    }
                    screen_emit_status();
                }
            }
        });
    }
}

#[tauri::command]
pub(crate) fn screen_cast_start(app: tauri::AppHandle) -> Result<String, String> {
    let _ = REMOTE_APP.set(app.clone());
    {
        let mut g = screen_inner().lock().map_err(|_| "屏幕远程状态锁定失败".to_string())?;
        if g.child_alive { return Ok("屏幕捕获已在运行".to_string()); }
        // 手动开启 = 新一轮：自动重启计数清零、旧退出原因清掉
        g.restart_count = 0;
        g.last_exit = String::new();
    }
    screen_spawn_helper(&app)
}

#[cfg(test)]
mod screen_restart_tests {
    use super::*;

    #[test]
    fn restart_backoff_within_cap() {
        assert_eq!(screen_restart_decision(0), Some(std::time::Duration::from_secs(2)));
        assert_eq!(screen_restart_decision(1), Some(std::time::Duration::from_secs(5)));
        assert_eq!(screen_restart_decision(2), Some(std::time::Duration::from_secs(15)));
    }

    #[test]
    fn restart_gives_up_after_cap() {
        assert_eq!(screen_restart_decision(SCREEN_RESTART_MAX), None);
        assert_eq!(screen_restart_decision(3), None);
        assert_eq!(screen_restart_decision(100), None);
    }
}

/// 拉起一轮屏幕捕获助手（手动开启与自动重启共用同一条路径，不变量一致：
/// generation 递增隔离旧连接、stderr 尾巴持续收集、wait 线程守异常退出）。
pub(crate) fn screen_spawn_helper(app: &tauri::AppHandle) -> Result<String, String> {
    {
        let g = screen_inner().lock().map_err(|_| "屏幕远程状态锁定失败".to_string())?;
        if g.child_alive { return Ok("屏幕捕获已在运行".to_string()); }
    }
    let path = screencast_helper_path(app).ok_or_else(|| "未找到屏幕捕获组件（acm-screencast）".to_string())?;
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))
        .map_err(|e| format!("回环监听绑定失败：{}", e))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let generation;
    {
        let mut g = screen_inner().lock().map_err(|_| "屏幕远程状态锁定失败".to_string())?;
        g.stop = stop.clone();
        g.state = "starting".to_string();
        g.message = String::new();
        g.stderr_tail = String::new();
        g.generation += 1;
        generation = g.generation;
    }
    let mut cmd = std::process::Command::new(&path);
    cmd.arg("--connect-port").arg(port.to_string())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("屏幕捕获助手启动失败：{}", e))?;
    let stderr = child.stderr.take();
    let child_arc = std::sync::Arc::new(std::sync::Mutex::new(child));
    {
        let mut slot = screen_child().lock().map_err(|_| "屏幕远程状态锁定失败".to_string())?;
        *slot = Some(child_arc.clone());
    }
    {
        let mut g = screen_inner().lock().map_err(|_| "屏幕远程状态锁定失败".to_string())?;
        g.child_alive = true;
    }
    if let Some(se) = stderr {
        std::thread::spawn(move || {
            use std::io::BufRead;
            let reader = std::io::BufReader::new(se);
            for line in reader.lines() {
                match line {
                    Ok(l) => {
                        if let Ok(mut g) = screen_inner().lock() {
                            g.stderr_tail = l.chars().take(300).collect();
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }
    let stop_accept = stop.clone();
    std::thread::spawn(move || {
        while !stop_accept.load(std::sync::atomic::Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nodelay(true);
                    // v0.1.560 根因修复：监听 socket 设了 O_NONBLOCK 后，macOS 上
                    // accept 出的连接会继承非阻塞属性，screen_helper_conn 的阻塞读
                    // 第一次 read 就拿到 WouldBlock 立即断开、助手收到 EOF 按协议
                    // exit(0)——真机「助手一启动就退出（退出码 0、无 stderr）、
                    // 关开屏幕远程开关无效」即此。交给读循环前必须恢复阻塞模式；
                    // 恢复失败不带病硬撑：记进状态走统一错误呈现，助手随后会因
                    // 连不上/被断开退出，wait 线程的自动重启按既有策略处理。
                    match stream.set_nonblocking(false) {
                        Ok(()) => screen_helper_conn(stream, generation),
                        Err(e) => {
                            if let Ok(mut g) = screen_inner().lock() {
                                if g.generation == generation && g.state != "off" {
                                    g.state = "error".to_string();
                                    g.message = format!("屏幕捕获助手连接建立失败：{}", e);
                                }
                            }
                            screen_emit_status();
                        }
                    }
                    break;
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(120));
                }
                Err(_) => break,
            }
        }
    });
    let stop_wait = stop.clone();
    std::thread::spawn(move || {
        loop {
            let exited = {
                match child_arc.lock() {
                    Ok(mut c) => match c.try_wait() {
                        Ok(Some(status)) => Some(status),
                        Ok(None) => None,
                        Err(_) => None,
                    },
                    Err(_) => None,
                }
            };
            if let Some(status) = exited {
                if let Ok(mut g) = screen_inner().lock() {
                    g.child_alive = false;
                }
                // 主动关停（stop 置位）不算异常退出：状态由 screen_stop_internal
                // 收尾；其余一律走统一收尾（带退出原因 + 自动重启策略）。
                if !stop_wait.load(std::sync::atomic::Ordering::SeqCst) {
                    screen_handle_unexpected_exit(generation, status);
                }
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(700));
        }
    });
    screen_emit_status();
    Ok(format!("屏幕捕获已启动（回环端口 {}）", port))
}

pub(crate) fn screen_stop_internal() {
    {
        if let Ok(g) = screen_inner().lock() {
            g.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }
    if let Ok(mut slot) = screen_child().lock() {
        if let Some(arc) = slot.take() {
            if let Ok(mut c) = arc.lock() {
                let _ = c.kill();
                let _ = c.wait();
            }
        }
    }
    if let Ok(mut g) = screen_inner().lock() {
        g.state = "off".to_string();
        g.message = String::new();
        g.viewers.clear();
        g.input_tx = None;
        g.keys.clear();
        g.child_alive = false;
        g.restart_count = 0;
        g.last_exit = String::new();
    }
    screen_emit_status();
}

#[tauri::command]
pub(crate) fn screen_cast_stop() -> Result<(), String> {
    screen_stop_internal();
    Ok(())
}

#[tauri::command]
pub(crate) fn screen_cast_status() -> ScreenCastStatus {
    screen_status_snapshot()
}

#[derive(serde::Deserialize)]
pub(crate) struct ScreenKeyIn {
    #[serde(rename = "deviceId")]
    pub(crate) device_id: String,
    #[serde(rename = "keyB64")]
    pub(crate) key_b64: String,
}

/// 前端把已配对设备的共享密钥（raw base64）下发到 Rust 内存，供帧通道封帧。
/// 密钥只活在内存里：关屏幕远程即清（screen_stop_internal），永不落盘/进日志。
#[tauri::command]
pub(crate) fn remote_screen_set_keys(keys: Vec<ScreenKeyIn>) -> Result<usize, String> {
    use base64::Engine;
    let mut map: std::collections::HashMap<String, [u8; 32]> = std::collections::HashMap::new();
    for k in keys {
        if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(k.key_b64.trim()) {
            if raw.len() == 32 {
                let mut arr = [0u8; 32];
                arr.copy_from_slice(&raw);
                map.insert(k.device_id, arr);
            }
        }
    }
    let mut g = screen_inner().lock().map_err(|_| "屏幕远程状态锁定失败".to_string())?;
    // 设备被撤销/密钥被撤下 → 它的观看连接立即断开
    g.viewers.retain(|(device_id, _, _)| map.contains_key(device_id));
    let n = map.len();
    g.keys = map;
    Ok(n)
}

/// 「允许控制 / 仅观看」权威开关：false 时手机发来的输入帧在 Rust 一律丢弃
#[tauri::command]
pub(crate) fn remote_screen_set_control(allowed: bool) -> Result<(), String> {
    let mut g = screen_inner().lock().map_err(|_| "屏幕远程状态锁定失败".to_string())?;
    g.control_allowed = allowed;
    Ok(())
}

// ---------- 帧通道 AES-GCM 封帧 ----------
// 记录格式：[u32 BE 总长][u8 kind][12B IV][密文]；IV = [方向字节][u64 BE 计数][3B 0]，
// 方向 M=Mac→手机 / P=手机→Mac，两方向计数空间隔离，计数基数取会话随机起点。
pub(crate) fn screen_seal(key: &[u8; 32], dir: u8, counter: &mut u64, kind: u8, plaintext: &[u8]) -> Option<Vec<u8>> {
    use aes_gcm::aead::{Aead, Payload};
    use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    let mut iv = [0u8; 12];
    iv[0] = dir;
    iv[1..9].copy_from_slice(&counter.to_be_bytes());
    *counter = counter.wrapping_add(1);
    let ct = cipher.encrypt(Nonce::from_slice(&iv), Payload { msg: plaintext, aad: &[] }).ok()?;
    let mut rec = Vec::with_capacity(5 + 12 + ct.len());
    rec.extend_from_slice(&((1 + 12 + ct.len()) as u32).to_be_bytes());
    rec.push(kind);
    rec.extend_from_slice(&iv);
    rec.extend_from_slice(&ct);
    Some(rec)
}

pub(crate) fn screen_unseal(key: &[u8; 32], payload: &[u8]) -> Option<Vec<u8>> {
    use aes_gcm::aead::{Aead, Payload};
    use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
    if payload.len() < 12 + 16 { return None; }
    let (iv, ct) = payload.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    cipher.decrypt(Nonce::from_slice(iv), Payload { msg: ct, aad: &[] }).ok()
}

pub(crate) fn screen_counter_base() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0x9e3779b97f4a7c15)
}

/// 屏幕长连接：鉴权（令牌哈希）→ 状态/密钥检查 → 转帧通道。
/// 下行：小助手的视频帧逐帧密封后写给手机；上行：手机的输入 JSON 解封后
/// 转交小助手（仅观看档丢弃）。连接全程有真实状态回执（status 记录）。
pub(crate) fn remote_screen_conn(mut stream: RemoteStream, device_id: String, token: String, proof: String, ts_ms: i64, via_tls: bool) {
    use std::io::Write;
    // 704：屏幕握手 HMAC 证明（绑定 'screen'）优先，令牌头仅旧客户端兼容
    match remote_device_auth(&device_id, &token, &proof, ts_ms, &remote_sha256_hex("screen"), via_tls) {
        RemoteAuth::Ok => {}
        RemoteAuth::PlainLatched => {
            gateway_err_json(&mut stream, 426, "Upgrade Required", "这台设备已升级加密直连，明文屏幕连接被拒绝：请更新魔方后重试");
            return;
        }
        RemoteAuth::Bad => {
            gateway_err_json(&mut stream, 401, "Unauthorized", "设备令牌无效或已撤销");
            return;
        }
    }
    let (state, message, key) = {
        let g = match screen_inner().lock() { Ok(g) => g, Err(_) => return };
        (g.state.clone(), g.message.clone(), g.keys.get(&device_id).copied())
    };
    match state.as_str() {
        "live" => {}
        "starting" => {
            gateway_err_json(&mut stream, 503, "Service Unavailable", "屏幕捕获正在启动，请稍等几秒再连");
            return;
        }
        "permission-missing" => {
            gateway_err_json(&mut stream, 403, "Forbidden", "Mac 还没有给 AI 魔方「屏幕录制」权限：请在 Mac 的系统设置 → 隐私与安全性 → 屏幕录制里开启，然后重试");
            return;
        }
        "error" => {
            gateway_err_json(&mut stream, 500, "Internal Server Error", &format!("Mac 的屏幕捕获出错：{}", message));
            return;
        }
        _ => {
            gateway_err_json(&mut stream, 403, "Forbidden", "Mac 上屏幕远程没有打开（在 Mac 的 Agent 工作台 → 设置 → 远程访问里打开）");
            return;
        }
    }
    let key = match key {
        Some(k) => k,
        None => {
            gateway_err_json(&mut stream, 403, "Forbidden", "屏幕会话密钥未就绪，请在 Mac 上把屏幕远程关掉再打开");
            return;
        }
    };
    screen_frame_conn(stream, key, device_id, false);
}

/// 帧通道本体（手机配对连接与随身桌面 ID+密码连接共用）：下行视频逐帧
/// 密封、上行输入解封转交小助手；view_only 或本机仅观看档时输入一律丢弃。
pub(crate) fn chrono_like_stamp() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    format!("{}", secs)
}

pub(crate) fn screen_frame_conn(mut stream: RemoteStream, key: [u8; 32], device_id: String, view_only_init: bool) {
    // 仅观看可会话中切换（617 工具面板）：control set-view-only 改此标志，
    // 输入/剪贴板写/文件三处权威拦截读最新值
    let view_only_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(view_only_init));
    use std::io::Write;
    let key = std::sync::Arc::new(key);
    let head = "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nCache-Control: no-store\r\nConnection: keep-alive\r\n\r\n";
    if stream.write_all(head.as_bytes()).is_err() { return; }
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(10)));

    let (hub_tx, hub_rx) = std::sync::mpsc::sync_channel::<std::sync::Arc<Vec<u8>>>(10);
    let conn_seq;
    {
        let mut g = match screen_inner().lock() { Ok(g) => g, Err(_) => return };
        g.seq += 1;
        conn_seq = g.seq;
        g.viewers.push((device_id.clone(), conn_seq, hub_tx));
    }
    remote_emit("remote-screen-connected", serde_json::json!({ "deviceId": device_id }));
    screen_emit_status();

    // 写线程：把已密封的记录写进 socket
    let (out_tx, out_rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(16);
    let write_half = match stream.try_clone() { Ok(s) => s, Err(_) => return };
    let writer = std::thread::spawn(move || {
        let mut w = write_half;
        for rec in out_rx {
            if w.write_all(&rec).is_err() || w.flush().is_err() { break; }
        }
    });
    // 泵线程：观看队列 → 逐帧密封 → 写线程；队列关闭时发 ended 状态
    let pump_key = key.clone();
    let pump_out = out_tx.clone();
    let pump = std::thread::spawn(move || {
        let mut counter = screen_counter_base();
        for frame in hub_rx {
            match screen_seal(&pump_key, b'M', &mut counter, b'V', &frame) {
                Some(rec) => { if pump_out.send(rec).is_err() { return; } }
                None => return,
            }
        }
        let ended = serde_json::json!({ "type": "status", "state": "ended", "message": "Mac 的屏幕捕获已停止" }).to_string();
        if let Some(rec) = screen_seal(&pump_key, b'M', &mut counter, b'J', ended.as_bytes()) {
            let _ = pump_out.send(rec);
        }
    });
    // 读循环（本线程）：上行记录（输入 / ping / 画质 / 剪贴板 / 文件，617）
    let mut head4 = [0u8; 4];
    let mut reply_counter = screen_counter_base();
    // 文件分片重组：name -> (size, total, 已收分片)
    let mut file_parts: std::collections::HashMap<String, (u64, u64, std::collections::HashMap<u64, Vec<u8>>)> =
        std::collections::HashMap::new();
    loop {
        match screen_read_exact(&mut stream, &mut head4) {
            Ok(()) => {}
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => {
                // 空闲超时：连接还在册就继续等，不在册（被撤销/已关停）就收尾
                let alive = {
                    let g = match screen_inner().lock() { Ok(g) => g, Err(_) => break };
                    g.viewers.iter().any(|(_, seq, _)| *seq == conn_seq)
                };
                if !alive { break; }
                continue;
            }
            Err(_) => break,
        }
        let total = u32::from_be_bytes(head4) as usize;
        if total == 0 || total > 4_194_304 { break; }
        let mut body = vec![0u8; total];
        if screen_read_exact(&mut stream, &mut body).is_err() { break; }
        if body[0] != b'J' { continue; }
        let plain = match screen_unseal(&key, &body[1..]) { Some(p) => p, None => continue };
        let v: serde_json::Value = match serde_json::from_slice(&plain) { Ok(v) => v, Err(_) => continue };
        match v.get("type").and_then(|t| t.as_str()) {
            Some("ping") => {
                let t = v.get("t").cloned().unwrap_or(serde_json::Value::Null);
                let pong = serde_json::json!({ "type": "pong", "t": t }).to_string();
                // pong 在读线程直封：用独立方向字节 'S' 与视频泵的 'M' 隔离
                // nonce 计数空间（手机解封只认记录内自带的 IV，不校验方向字节）
                let mut c = screen_counter_base();
                if let Some(rec) = screen_seal(&key, b'S', &mut c, b'J', pong.as_bytes()) {
                    if out_tx.send(rec).is_err() { break; }
                }
            }
            Some("control") => {
                if v.get("action").and_then(|a| a.as_str()) == Some("set-view-only") {
                    view_only_flag.store(
                        v.get("viewOnly").and_then(|x| x.as_bool()).unwrap_or(false),
                        std::sync::atomic::Ordering::SeqCst,
                    );
                    continue;
                }
                // 画质自适应/关键帧请求：转发小助手（观看者偏好，不受仅观看限制）
                let tx = {
                    let g = match screen_inner().lock() { Ok(g) => g, Err(_) => continue };
                    g.input_tx.clone()
                };
                if let Some(tx) = tx {
                    let _ = tx.send(String::from_utf8_lossy(&plain).to_string());
                }
            }
            Some("clipboard") => {
                let allowed = !view_only_flag.load(std::sync::atomic::Ordering::SeqCst) && {
                    let g = match screen_inner().lock() { Ok(g) => g, Err(_) => continue };
                    g.control_allowed
                };
                let text = v.get("text").and_then(|x| x.as_str()).unwrap_or("").to_string();
                let ok = allowed && !text.is_empty() && text.chars().count() <= 200_000
                    && crate::translator::translator_clipboard_write(text).is_ok();
                let ack = serde_json::json!({ "type": "clipboard-ack", "ok": ok }).to_string();
                if let Some(rec) = screen_seal(&key, b'S', &mut reply_counter, b'J', ack.as_bytes()) {
                    if out_tx.send(rec).is_err() { break; }
                }
            }
            Some("clipboard-get") => {
                let text = crate::translator::translator_clipboard_read().unwrap_or_default();
                let msg = serde_json::json!({ "type": "clipboard", "text": text.chars().take(200_000).collect::<String>() }).to_string();
                if let Some(rec) = screen_seal(&key, b'S', &mut reply_counter, b'J', msg.as_bytes()) {
                    if out_tx.send(rec).is_err() { break; }
                }
            }
            Some("file") => {
                use base64::Engine;
                let allowed = !view_only_flag.load(std::sync::atomic::Ordering::SeqCst) && {
                    let g = match screen_inner().lock() { Ok(g) => g, Err(_) => continue };
                    g.control_allowed
                };
                let name_raw = v.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string();
                // 文件名净化：只取末段、去路径分隔与控制字符，防目录穿越
                let name: String = name_raw.rsplit(['/', '\\']).next().unwrap_or("")
                    .chars().filter(|c| !c.is_control()).collect();
                let size = v.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
                let seq = v.get("seq").and_then(|x| x.as_u64()).unwrap_or(0);
                let total = v.get("total").and_then(|x| x.as_u64()).unwrap_or(0);
                let data_b64 = v.get("dataB64").and_then(|x| x.as_str()).unwrap_or("");
                let mut ack: Option<(bool, String)> = None;
                if !allowed {
                    ack = Some((false, "对端仅观看/未允许控制，拒收文件".to_string()));
                } else if name.is_empty() || name.starts_with('.') || total == 0 || total > 512
                    || size > 50 * 1024 * 1024 || seq >= total {
                    ack = Some((false, "文件参数不合法".to_string()));
                } else if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data_b64) {
                    let entry = file_parts.entry(name.clone()).or_insert((size, total, std::collections::HashMap::new()));
                    entry.2.insert(seq, bytes);
                    if entry.2.len() as u64 >= total {
                        let (sz, tot, parts) = file_parts.remove(&name).unwrap();
                        let mut all: Vec<u8> = Vec::with_capacity(sz as usize);
                        let mut complete = true;
                        for i in 0..tot {
                            match parts.get(&i) { Some(b) => all.extend_from_slice(b), None => { complete = false; break; } }
                        }
                        if !complete || all.len() as u64 != sz {
                            ack = Some((false, "文件分片不完整".to_string()));
                        } else {
                            let home = std::env::var("HOME").unwrap_or_default();
                            let dir = std::path::Path::new(&home).join("Downloads").join("AI魔方随身桌面");
                            let saved = std::fs::create_dir_all(&dir).and_then(|_| {
                                let mut dest = dir.join(&name);
                                if dest.exists() {
                                    let stem = dest.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
                                    let ext = dest.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
                                    dest = dir.join(format!("{}-{}{}", stem, chrono_like_stamp(), ext));
                                }
                                std::fs::write(&dest, &all).map(|_| dest)
                            });
                            match saved {
                                Ok(dest) => {
                                    remote_emit("remote-desktop-file", serde_json::json!({
                                        "name": name, "path": dest.to_string_lossy(),
                                    }));
                                    ack = Some((true, String::new()));
                                }
                                Err(e) => ack = Some((false, format!("落盘失败：{}", e))),
                            }
                        }
                    }
                } else {
                    ack = Some((false, "文件分片解码失败".to_string()));
                }
                if let Some((ok, message)) = ack {
                    let msg = serde_json::json!({ "type": "file-ack", "ok": ok, "name": name, "message": message }).to_string();
                    if let Some(rec) = screen_seal(&key, b'S', &mut reply_counter, b'J', msg.as_bytes()) {
                        if out_tx.send(rec).is_err() { break; }
                    }
                }
            }
            Some("input") => {
                let allowed = !view_only_flag.load(std::sync::atomic::Ordering::SeqCst) && {
                    let g = match screen_inner().lock() { Ok(g) => g, Err(_) => continue };
                    g.control_allowed
                };
                if allowed {
                    let tx = {
                        let g = match screen_inner().lock() { Ok(g) => g, Err(_) => continue };
                        g.input_tx.clone()
                    };
                    if let Some(tx) = tx {
                        let _ = tx.send(String::from_utf8_lossy(&plain).to_string());
                    }
                }
                // 仅观看：直接丢弃（权威拦截点；手机端界面也会同步禁用）
            }
            _ => {}
        }
    }
    // 收尾：摘掉观看登记（泵线程随之结束并尝试发 ended）、关 socket、通知前端
    {
        if let Ok(mut g) = screen_inner().lock() {
            g.viewers.retain(|(_, seq, _)| *seq != conn_seq);
        }
    }
    drop(out_tx);
    let _ = stream.shutdown(std::net::Shutdown::Both);
    let _ = writer.join();
    // 泵线程不 join：它随观看队列关闭自行结束（写端断开时 send 立即失败退出），
    // 在这里等它只会在极端断连时把连接线程挂住。detach 即可。
    drop(pump);
    remote_emit("remote-screen-disconnected", serde_json::json!({ "deviceId": device_id }));
    screen_emit_status();
}

