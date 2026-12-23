// v0.1.714 DUP-04 大文件拆分：随身桌面 ID+密码连接（主控与被控握手）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ================= 随身桌面 ID+密码连接（v0.1.616） =================
// 桌面作主控的真正远程：输对端 9 位 ID + 连接密码即可连（未配对设备也行），
// 寻址走局域网 UDP 发现（信令服务 cube.xandr.asia 的 register/lookup 由前端
// 先查、查不到回落局域网发现）；握手密码不上线——双方以
// SHA256("acm-desktop-pwd:"+id+":"+password) 为材料、加双向随机 nonce 派生
// 会话密钥，主控回 proof=SHA256(会话密钥||"proof")，被控端校验通过才开
// 与手机共用的帧通道（screen_frame_conn，AES-GCM 逐帧密封、输入回传注入）。
// 失败 proof 计数锁定防在线爆破；本机 ID/密码由前端下发，Rust 只存哈希材料。

pub(crate) struct DesktopSelf {
    pub(crate) id: String,
    pub(crate) pwd_material: [u8; 32],
    pub(crate) has_password: bool,
    pub(crate) pending: std::collections::HashMap<String, (String, std::time::Instant)>,
    pub(crate) fails: u32,
    pub(crate) locked_until: Option<std::time::Instant>,
}

pub(crate) fn desktop_self() -> &'static std::sync::Mutex<DesktopSelf> {
    static INNER: OnceLock<std::sync::Mutex<DesktopSelf>> = OnceLock::new();
    INNER.get_or_init(|| std::sync::Mutex::new(DesktopSelf {
        id: String::new(),
        pwd_material: [0u8; 32],
        has_password: false,
        pending: std::collections::HashMap::new(),
        fails: 0,
        locked_until: None,
    }))
}

pub(crate) fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    let d = sha2::Sha256::digest(data);
    let mut out = [0u8; 32];
    out.copy_from_slice(&d);
    out
}

pub(crate) fn hex_encode(data: &[u8]) -> String {
    data.iter().map(|b| format!("{:02x}", b)).collect()
}

pub(crate) fn hex_decode(s: &str) -> Option<Vec<u8>> {
    let b = s.trim().as_bytes();
    if b.len() % 2 != 0 { return None; }
    let mut out = Vec::with_capacity(b.len() / 2);
    let val = |c: u8| -> Option<u8> {
        match c {
            b'0'..=b'9' => Some(c - b'0'),
            b'a'..=b'f' => Some(c - b'a' + 10),
            b'A'..=b'F' => Some(c - b'A' + 10),
            _ => None,
        }
    };
    let mut i = 0;
    while i < b.len() {
        out.push((val(b[i])? << 4) | val(b[i + 1])?);
        i += 2;
    }
    Some(out)
}

pub(crate) fn desktop_pwd_material(id: &str, password: &str) -> [u8; 32] {
    sha256_bytes(format!("acm-desktop-pwd:{}:{}", id, password).as_bytes())
}

pub(crate) fn desktop_session_key(material: &[u8; 32], client_nonce: &[u8], server_nonce: &[u8]) -> [u8; 32] {
    let mut buf = Vec::with_capacity(32 + client_nonce.len() + server_nonce.len());
    buf.extend_from_slice(material);
    buf.extend_from_slice(client_nonce);
    buf.extend_from_slice(server_nonce);
    sha256_bytes(&buf)
}

pub(crate) fn desktop_proof(key: &[u8; 32]) -> String {
    let mut buf = Vec::with_capacity(37);
    buf.extend_from_slice(key);
    buf.extend_from_slice(b"proof");
    hex_encode(&sha256_bytes(&buf))
}

pub(crate) fn desktop_random_hex(bytes: usize) -> String {
    // 无 rand 依赖：时间纳秒 + 进程内计数器混 SHA256 取随机外观 nonce
    // （nonce 只需不可预测到防重放，计数器保证不重复）
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let seed = format!("acm-desktop-nonce:{}:{}:{}", nanos, seq, std::process::id());
    hex_encode(&sha256_bytes(seed.as_bytes())[..bytes.min(32)])
}

/// 前端下发本机随身桌面 ID 与当前连接密码（固定/随机按当前模式）；
/// Rust 只留哈希材料，密码明文不落盘不进日志。空密码 = 不接受 ID 连接。
#[tauri::command]
pub(crate) fn remote_desktop_set_self(id: String, password: String) -> Result<(), String> {
    let mut g = desktop_self().lock().map_err(|_| "随身桌面状态锁定失败".to_string())?;
    g.id = id.trim().to_string();
    g.has_password = !password.is_empty();
    g.pwd_material = desktop_pwd_material(&g.id, &password);
    g.pending.clear();
    Ok(())
}

/// 局域网发现应答线程：只回答与本机 ID 完全匹配的查询（不广播自身存在）。
pub(crate) fn desktop_discovery_responder(port: u16, stop: std::sync::Arc<std::sync::atomic::AtomicBool>) {
    let sock = match std::net::UdpSocket::bind(("0.0.0.0", port)) {
        Ok(s) => s,
        Err(_) => return, // UDP 端口被占不影响 TCP 远程服务
    };
    let _ = sock.set_read_timeout(Some(std::time::Duration::from_millis(500)));
    let mut buf = [0u8; 256];
    while !stop.load(std::sync::atomic::Ordering::SeqCst) {
        match sock.recv_from(&mut buf) {
            Ok((n, from)) => {
                if !remote_is_private_ip(from.ip()) { continue; }
                let text = String::from_utf8_lossy(&buf[..n]).to_string();
                let mut parts = text.split_whitespace();
                if parts.next() != Some("ACM-DESKTOP-DISCOVER/1") { continue; }
                let want = parts.next().unwrap_or("");
                let (id, has_pwd) = {
                    let g = match desktop_self().lock() { Ok(g) => g, Err(_) => continue };
                    (g.id.clone(), g.has_password)
                };
                if id.is_empty() || want != id { continue; }
                let body = serde_json::json!({
                    "service": "ai-cube-desktop", "id": id, "port": port, "password": has_pwd,
                }).to_string();
                let _ = sock.send_to(body.as_bytes(), from);
            }
            Err(_) => continue,
        }
    }
}

/// 主控侧按 ID 局域网发现：广播查询、等匹配应答，返回 "ip:port"。
#[tauri::command]
pub(crate) fn remote_desktop_discover(id: String) -> Result<Option<String>, String> {
    let want: String = id.chars().filter(|c| c.is_ascii_digit()).collect();
    if want.len() != 9 { return Err("设备 ID 应为 9 位数字".to_string()); }
    let sock = std::net::UdpSocket::bind(("0.0.0.0", 0)).map_err(|e| format!("发现套接字失败：{}", e))?;
    sock.set_broadcast(true).map_err(|e| e.to_string())?;
    let _ = sock.set_read_timeout(Some(std::time::Duration::from_millis(400)));
    let query = format!("ACM-DESKTOP-DISCOVER/1 {}", want);
    for target in ["255.255.255.255:18923", "192.168.255.255:18923", "10.255.255.255:18923"] {
        let _ = sock.send_to(query.as_bytes(), target);
    }
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(2600);
    let mut buf = [0u8; 512];
    while std::time::Instant::now() < deadline {
        match sock.recv_from(&mut buf) {
            Ok((n, from)) => {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&buf[..n]) {
                    if v.get("id").and_then(|x| x.as_str()) == Some(want.as_str()) {
                        let port = v.get("port").and_then(|x| x.as_u64()).unwrap_or(18923) as u16;
                        return Ok(Some(format!("{}:{}", from.ip(), port)));
                    }
                }
            }
            Err(_) => {
                let _ = sock.send_to(query.as_bytes(), "255.255.255.255:18923");
            }
        }
    }
    Ok(None)
}

/// 被控端 hello：核对 ID、发 serverNonce 记 pending，回报画面状态。
pub(crate) fn remote_desktop_hello(mut stream: RemoteStream, json: &serde_json::Value, via_tls: bool) {
    let want_id = json.get("id").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let client_nonce = json.get("clientNonce").and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    if client_nonce.len() < 16 {
        gateway_err_json(&mut stream, 400, "Bad Request", "握手参数不完整");
        return;
    }
    let server_nonce = desktop_random_hex(16);
    let (id, has_pwd) = {
        let mut g = match desktop_self().lock() { Ok(g) => g, Err(_) => return };
        if let Some(until) = g.locked_until {
            if std::time::Instant::now() < until {
                gateway_err_json(&mut stream, 429, "Too Many Requests", "连接密码错误次数过多，已暂时锁定，请稍后再试");
                return;
            }
            g.locked_until = None;
            g.fails = 0;
        }
        if g.id.is_empty() {
            gateway_err_json(&mut stream, 403, "Forbidden", "对端还没有开启随身桌面（请在对端打开 AI 魔方 → 工坊 → 随身桌面）");
            return;
        }
        if !want_id.is_empty() && want_id != g.id {
            gateway_err_json(&mut stream, 404, "Not Found", "这个 ID 不是本机（确认对端 ID 没填错）");
            return;
        }
        g.pending.retain(|_, (_, at)| at.elapsed() < std::time::Duration::from_secs(60));
        g.pending.insert(client_nonce.clone(), (server_nonce.clone(), std::time::Instant::now()));
        (g.id.clone(), g.has_password)
    };
    if !has_pwd {
        gateway_err_json(&mut stream, 403, "Forbidden", "对端没有设置连接密码（请在对端随身桌面里设置固定密码或切到随机密码）");
        return;
    }
    let (state, width, height) = {
        let g = match screen_inner().lock() { Ok(g) => g, Err(_) => return };
        (g.state.clone(), g.width, g.height)
    };
    let tls_fp = remote_tls_identity().map(|i| i.fingerprint.clone()).unwrap_or_default();
    let body = serde_json::json!({
        "ok": true, "id": id, "serverNonce": server_nonce,
        "state": state, "width": width, "height": height,
        "tls": !tls_fp.is_empty(), "tlsFingerprint": tls_fp, "viaTls": via_tls,
    }).to_string();
    gateway_write(&mut stream, 200, "OK", "application/json", body.as_bytes());
}

/// 被控端帧通道入口：校验 proof 后进共用帧通道（画面下行 + 输入注入）。
pub(crate) fn remote_desktop_screen_conn(
    mut stream: RemoteStream,
    client_nonce: String,
    server_nonce: String,
    proof: String,
    view_only: bool,
) {
    let key = {
        let mut g = match desktop_self().lock() { Ok(g) => g, Err(_) => return };
        let pending = g.pending.remove(&client_nonce);
        let ok_pending = match &pending {
            Some((sn, at)) => *sn == server_nonce && at.elapsed() < std::time::Duration::from_secs(60),
            None => false,
        };
        if !ok_pending || !g.has_password {
            gateway_err_json(&mut stream, 401, "Unauthorized", "握手已过期，请重新连接");
            return;
        }
        let cn = hex_decode(&client_nonce).unwrap_or_default();
        let sn = hex_decode(&server_nonce).unwrap_or_default();
        let key = desktop_session_key(&g.pwd_material, &cn, &sn);
        if desktop_proof(&key) != proof.trim().to_ascii_lowercase() {
            g.fails += 1;
            if g.fails >= 5 {
                g.locked_until = Some(std::time::Instant::now() + std::time::Duration::from_secs(60));
                g.fails = 0;
            }
            gateway_err_json(&mut stream, 401, "Unauthorized", "连接密码不正确");
            return;
        }
        g.fails = 0;
        key
    };
    let (state, message) = {
        let g = match screen_inner().lock() { Ok(g) => g, Err(_) => return };
        (g.state.clone(), g.message.clone())
    };
    match state.as_str() {
        "live" => {}
        "starting" => {
            gateway_err_json(&mut stream, 503, "Service Unavailable", "对端屏幕捕获正在启动，请稍等几秒再连");
            return;
        }
        "permission-missing" => {
            gateway_err_json(&mut stream, 403, "Forbidden", "对端还没有给 AI 魔方「屏幕录制」权限");
            return;
        }
        "error" => {
            gateway_err_json(&mut stream, 500, "Internal Server Error", &format!("对端屏幕捕获出错：{}", message));
            return;
        }
        _ => {
            gateway_err_json(&mut stream, 403, "Forbidden", "对端屏幕远程没有打开（对端 Agent 工作台 → 设置 → 远程访问里打开远程与屏幕远程）");
            return;
        }
    }
    screen_frame_conn(stream, key, "desktop-id".to_string(), view_only);
}

// ---------- 主控侧客户端 ----------
pub(crate) struct DesktopClient {
    pub(crate) input_tx: Option<std::sync::mpsc::Sender<String>>,
    pub(crate) stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

pub(crate) fn desktop_client() -> &'static std::sync::Mutex<DesktopClient> {
    static INNER: OnceLock<std::sync::Mutex<DesktopClient>> = OnceLock::new();
    INNER.get_or_init(|| std::sync::Mutex::new(DesktopClient {
        input_tx: None,
        stop: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true)),
    }))
}

/// 711 主控侧传输：先 TLS（指纹钉扎/TOFU 捕获），握手失败且用户已
/// 明示确认允许明文（allow_plain）才回落明文；指纹与已钉扎不一致
/// 绝不回落（疑似中间人或对端换证，先核对再清除钉扎）。
/// 返回 (流, 捕获指纹, 是否 TLS)。
pub(crate) fn desktop_connect_transport(
    addr: &str,
    expected_fingerprint: Option<&str>,
    allow_plain: bool,
) -> Result<(RemoteStream, Option<String>, bool), String> {
    let sock_addr: std::net::SocketAddr = addr.parse().map_err(|_| format!("地址格式不对：{}", addr))?;
    let connect = |sock_addr: &std::net::SocketAddr| {
        std::net::TcpStream::connect_timeout(sock_addr, std::time::Duration::from_secs(6))
            .map_err(|e| format!("连不上 {}（{}）：确认对端魔方开着、远程访问已开启且同一网络", addr, e))
    };
    crate::mail_imap::ensure_crypto_provider();
    let captured = std::sync::Arc::new(std::sync::Mutex::new(None));
    let config = rustls::ClientConfig::builder()
        .dangerous()
        .with_custom_certificate_verifier(std::sync::Arc::new(PinVerifier {
            expected: expected_fingerprint.map(|f| f.to_ascii_lowercase()),
            captured: captured.clone(),
        }))
        .with_no_client_auth();
    let tls_attempt = (|| -> Result<RemoteStream, String> {
        let mut sock = connect(&sock_addr)?;
        let _ = sock.set_nodelay(true);
        let _ = sock.set_read_timeout(Some(std::time::Duration::from_secs(8)));
        let _ = sock.set_write_timeout(Some(std::time::Duration::from_secs(8)));
        let name = rustls::pki_types::ServerName::try_from("ai-cube.local")
            .map_err(|_| "TLS 服务器名无效".to_string())?;
        let mut conn = rustls::ClientConnection::new(std::sync::Arc::new(config), name)
            .map_err(|e| format!("TLS 客户端初始化失败：{}", e))?;
        tls_handshake(&mut conn, &mut sock)?;
        TlsDuplex::spawn(conn, sock)
            .map(RemoteStream::Tls)
            .map_err(|e| format!("TLS 流建立失败：{}", e))
    })();
    match tls_attempt {
        Ok(stream) => {
            let fp = captured.lock().ok().and_then(|g| g.clone());
            Ok((stream, fp, true))
        }
        Err(e) => {
            // 连不上（TCP 层）与指纹不一致都不回落明文
            if e.starts_with("连不上") { return Err(e); }
            let got = captured.lock().ok().and_then(|g| g.clone());
            if let (Some(want), Some(got)) = (expected_fingerprint, got.as_deref()) {
                if want.to_ascii_lowercase() != got {
                    return Err(format!(
                        "TLS_PIN_MISMATCH: 对端证书指纹与已钉扎的不一致（已钉扎 {}…，对端 {}…），已拒绝连接且不回落明文：可能是对端重装/换证，也可能是中间人，请与对端屏幕上显示的指纹核对后再清除钉扎重连",
                        &want[..want.len().min(16)], &got[..got.len().min(16)]
                    ));
                }
            }
            if !allow_plain {
                return Err(format!(
                    "TLS_FAILED: 与对端建立加密直连失败（{}）。对端可能是旧版明文服务，也可能是网络被干扰；如确认对端是旧版，可在明示风险后用明文连接",
                    e
                ));
            }
            let sock = connect(&sock_addr)?;
            let _ = sock.set_nodelay(true);
            Ok((RemoteStream::Plain(sock), None, false))
        }
    }
}

pub(crate) fn desktop_http_exchange(
    addr: &str,
    request: &str,
    expected_fingerprint: Option<&str>,
    allow_plain: bool,
) -> Result<(u16, String, RemoteStream, Option<String>, bool), String> {
    use std::io::{Read, Write};
    let (mut stream, fingerprint, via_tls) = desktop_connect_transport(addr, expected_fingerprint, allow_plain)?;
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(8)));
    stream.write_all(request.as_bytes()).map_err(|e| e.to_string())?;
    let mut buf: Vec<u8> = Vec::with_capacity(8192);
    let mut chunk = [0u8; 8192];
    let head_end;
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => return Err("对端关闭了连接".to_string()),
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
                    head_end = pos + 4;
                    break;
                }
                if buf.len() > 65536 { return Err("对端响应异常".to_string()); }
            }
            Err(e) => return Err(format!("等待对端响应失败：{}", e)),
        }
    }
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let status: u16 = head.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    // 带 Content-Length 的响应（hello/错误 JSON）读满 body；帧通道 200 无
    // body，剩余字节归帧读循环（此处不消费，握手后对端先等 proof 才推帧）
    let content_length: usize = head.lines()
        .find_map(|l| l.split_once(':').and_then(|(k, v)| {
            if k.trim().eq_ignore_ascii_case("content-length") { v.trim().parse().ok() } else { None }
        }))
        .unwrap_or(0);
    while buf.len() - head_end < content_length {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => buf.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
    }
    let rest = String::from_utf8_lossy(&buf[head_end..]).to_string();
    Ok((status, rest, stream, fingerprint, via_tls))
}

pub(crate) fn desktop_err_message(status: u16, body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(m) = v.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()) {
            return m.to_string();
        }
    }
    format!("对端返回 {}：{}", status, body.chars().take(120).collect::<String>())
}

#[derive(serde::Serialize)]
pub(crate) struct DesktopConnectResult {
    pub(crate) id: String,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) state: String,
    /// 711：本次是否 TLS 加密直连 + 对端证书指纹（前端钉扎落盘）
    pub(crate) tls: bool,
    pub(crate) fingerprint: String,
}

/// 桌面作主控连接对端：hello 握手 → proof → 帧通道；帧经事件推给前端
/// WebCodecs 解码，输入经 remote_desktop_input 密封回传。
#[tauri::command]
pub(crate) fn remote_desktop_connect(
    app: tauri::AppHandle,
    addr: String,
    id: String,
    password: String,
    view_only: bool,
    expected_fingerprint: Option<String>,
    allow_plain: Option<bool>,
) -> Result<DesktopConnectResult, String> {
    use base64::Engine;
    let _ = REMOTE_APP.set(app);
    if password.is_empty() { return Err("先填对端连接密码".to_string()); }
    let addr = if addr.contains(':') { addr.clone() } else { format!("{}:18923", addr) };
    let want_id: String = id.chars().filter(|c| c.is_ascii_digit()).collect();
    let client_nonce = desktop_random_hex(16);
    let hello_body = serde_json::json!({ "id": want_id, "clientNonce": client_nonce }).to_string();
    let hello_req = format!(
        "POST /remote/desktop/hello HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        addr, hello_body.len(), hello_body
    );
    let allow_plain = allow_plain.unwrap_or(false);
    let expected = expected_fingerprint.as_deref().filter(|f| !f.is_empty());
    let (status, body, _s, hello_fp, hello_tls) = desktop_http_exchange(&addr, &hello_req, expected, allow_plain)?;
    if status != 200 { return Err(desktop_err_message(status, &body)); }
    let hello: serde_json::Value = serde_json::from_str(&body).map_err(|_| "对端握手响应无法解析".to_string())?;
    let peer_id = hello.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let server_nonce = hello.get("serverNonce").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let width = hello.get("width").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let height = hello.get("height").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let state = hello.get("state").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if peer_id.is_empty() || server_nonce.is_empty() { return Err("对端握手响应不完整".to_string()); }
    // 711：hello 自报指纹须与 TLS 握手捕获一致（防明文 hello 冒充）
    if hello_tls {
        if let (Some(captured), Some(claimed)) = (hello_fp.as_deref(), hello.get("tlsFingerprint").and_then(|v| v.as_str())) {
            if !claimed.is_empty() && claimed.to_ascii_lowercase() != captured {
                return Err("对端握手自报的证书指纹与 TLS 握手不一致，已拒绝连接".to_string());
            }
        }
    }
    let material = desktop_pwd_material(&peer_id, &password);
    let key = desktop_session_key(
        &material,
        &hex_decode(&client_nonce).unwrap_or_default(),
        &hex_decode(&server_nonce).unwrap_or_default(),
    );
    let proof = desktop_proof(&key);
    let screen_req = format!(
        "GET /remote/desktop/screen HTTP/1.1\r\nHost: {}\r\nx-client-nonce: {}\r\nx-server-nonce: {}\r\nx-proof: {}\r\nx-view-only: {}\r\nConnection: keep-alive\r\n\r\n",
        addr, client_nonce, server_nonce, proof, if view_only { "1" } else { "0" }
    );
    // 帧通道钉住 hello 捕获的指纹（同一会话不许换证）；明文回落时
    // allow_plain 已由用户明示确认，第二条连接同口径。
    let (status, body, mut stream, _fp2, _tls2) = desktop_http_exchange(
        &addr, &screen_req, hello_fp.as_deref().or(expected), allow_plain,
    )?;
    if status != 200 { return Err(desktop_err_message(status, &body)); }

    // 停掉旧会话
    {
        let mut g = desktop_client().lock().map_err(|_| "随身桌面状态锁定失败".to_string())?;
        g.stop.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (input_tx, input_rx) = std::sync::mpsc::channel::<String>();
    {
        let mut g = desktop_client().lock().map_err(|_| "随身桌面状态锁定失败".to_string())?;
        g.stop = stop.clone();
        g.input_tx = Some(input_tx);
    }
    // 写线程：输入 JSON 密封上行（方向 'P' 与手机口径一致）
    if let Ok(mut wstream) = stream.try_clone() {
        let stop_w = stop.clone();
        std::thread::spawn(move || {
            let mut counter = screen_counter_base();
            for msg in input_rx {
                if stop_w.load(std::sync::atomic::Ordering::SeqCst) { break; }
                match screen_seal(&key, b'P', &mut counter, b'J', msg.as_bytes()) {
                    Some(rec) => {
                        use std::io::Write;
                        if wstream.write_all(&rec).is_err() || wstream.flush().is_err() { break; }
                    }
                    None => break,
                }
            }
            let _ = wstream.shutdown(std::net::Shutdown::Both);
        });
    }
    // 读线程：帧记录解封 → 事件推前端解码；状态记录同步会话状态
    let stop_r = stop.clone();
    std::thread::spawn(move || {
        let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(10)));
        let mut head4 = [0u8; 4];
        let mut frames: u64 = 0;
        loop {
            if stop_r.load(std::sync::atomic::Ordering::SeqCst) { break; }
            match screen_read_exact(&mut stream, &mut head4) {
                Ok(()) => {}
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock || e.kind() == std::io::ErrorKind::TimedOut => continue,
                Err(_) => break,
            }
            let total = u32::from_be_bytes(head4) as usize;
            if total == 0 || total > 33_554_432 { break; }
            let mut body = vec![0u8; total];
            if screen_read_exact(&mut stream, &mut body).is_err() { break; }
            let kind = body[0];
            let plain = match screen_unseal(&key, &body[1..]) { Some(p) => p, None => continue };
            if kind == b'V' && plain.len() > 9 {
                frames += 1;
                let flags = plain[0];
                let pts = u64::from_be_bytes([plain[1], plain[2], plain[3], plain[4], plain[5], plain[6], plain[7], plain[8]]);
                remote_emit("desktop-frame", serde_json::json!({
                    "key": flags & 1 == 1,
                    "ptsMs": pts,
                    "dataB64": base64::engine::general_purpose::STANDARD.encode(&plain[9..]),
                }));
            } else if kind == b'J' {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&plain) {
                    remote_emit("desktop-session", v);
                }
            }
        }
        if !stop_r.load(std::sync::atomic::Ordering::SeqCst) {
            remote_emit("desktop-session", serde_json::json!({
                "type": "status", "state": "ended",
                "message": if frames == 0 { "连接已断开（还没收到画面）" } else { "连接已断开" },
            }));
        }
    });
    Ok(DesktopConnectResult { id: peer_id, width, height, state, tls: hello_tls, fingerprint: hello_fp.unwrap_or_default() })
}

/// 主控输入回传：JSON 原样密封上行（鼠标/键盘/文本，口径同手机输入）。
#[tauri::command]
pub(crate) fn remote_desktop_input(json: String) -> Result<(), String> {
    let tx = {
        let g = desktop_client().lock().map_err(|_| "随身桌面状态锁定失败".to_string())?;
        g.input_tx.clone()
    };
    match tx {
        Some(tx) => tx.send(json).map_err(|_| "会话已断开".to_string()),
        None => Err("还没有连接对端".to_string()),
    }
}

#[tauri::command]
pub(crate) fn remote_desktop_disconnect() -> Result<(), String> {
    let mut g = desktop_client().lock().map_err(|_| "随身桌面状态锁定失败".to_string())?;
    g.stop.store(true, std::sync::atomic::Ordering::SeqCst);
    g.input_tx = None;
    Ok(())
}

#[cfg(test)]
mod desktop_handshake_tests {
    use super::*;

    #[test]
    fn proof_matches_between_sides() {
        let material = desktop_pwd_material("123456789", "abcd2345");
        let cn = hex_decode("00112233445566778899aabbccddeeff").unwrap();
        let sn = hex_decode("ffeeddccbbaa99887766554433221100").unwrap();
        let k1 = desktop_session_key(&material, &cn, &sn);
        let k2 = desktop_session_key(&desktop_pwd_material("123456789", "abcd2345"), &cn, &sn);
        assert_eq!(desktop_proof(&k1), desktop_proof(&k2));
        let wrong = desktop_session_key(&desktop_pwd_material("123456789", "wrong"), &cn, &sn);
        assert_ne!(desktop_proof(&k1), desktop_proof(&wrong));
    }

    #[test]
    fn hex_roundtrip() {
        assert_eq!(hex_decode(&hex_encode(&[0u8, 15, 255, 16])).unwrap(), vec![0, 15, 255, 16]);
        assert!(hex_decode("zz").is_none());
        assert!(hex_decode("abc").is_none());
    }
}

