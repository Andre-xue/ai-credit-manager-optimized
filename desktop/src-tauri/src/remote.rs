// v0.1.714 DUP-04 大文件拆分：远程访问服务（手机远程连 Mac）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ================= 远程访问服务（v0.1.543） =================
// 手机（安卓端）远程连 Mac 的 Agent 工作台。安全口径：
// - 只有前端打开总开关后调 remote_start 才绑定端口监听；remote_stop 后
//   监听线程退出、不再接受任何连接（开关即权威，关 = 彻底不监听）。
// - Rust 侧只做三件事：配对请求挂起与决议转发、设备令牌哈希校验、密文
//   信封转发给前端。业务明文与 E2E 共享密钥只在前端（WebCrypto）出现，
//   Rust 不接触明文、不接触密钥、不读系统钥匙串、不弹任何系统密码窗。
// - 远程权限面（派活/看任务/看结果/放行/拒绝）在前端 remoteAuthorize
//   白名单判定，Rust 不放行任何其他路径（未知路径一律 404）。

#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub(crate) struct RemoteDeviceIn {
    pub(crate) id: String,
    #[serde(rename = "tokenHash")]
    pub(crate) token_hash: String,
    /// 711：该设备已完成 TLS 迁移（经 TLS 鉴权成功过）——明文闩锁
    #[serde(rename = "tlsSeen", default)]
    pub(crate) tls_seen: bool,
}

#[derive(Clone)]
pub(crate) struct RemoteDeviceState {
    pub(crate) token_hash: String,
    pub(crate) tls_seen: bool,
}

#[derive(Clone)]
pub(crate) struct RemotePairSlot {
    pub(crate) status: String,
    pub(crate) result: String,
    /// 704 SEC-04：发起方一次性状态密钥的 sha256（旧手机为空 = 不校验，
    /// 结果信封化后旧路径也只对旧手机明文兼容）
    pub(crate) secret_hash: String,
    pub(crate) created: std::time::Instant,
    /// paired 结果首次被取走时刻：60 秒宽限后清结果（防重复轮询取令牌）
    pub(crate) delivered: Option<std::time::Instant>,
}

pub(crate) struct RemoteInner {
    pub(crate) running: bool,
    pub(crate) port: u16,
    pub(crate) stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    pub(crate) devices: std::collections::HashMap<String, RemoteDeviceState>,
    /// 711：是否允许旧版明文直连（前端设置下发；关 = 只收 TLS）
    pub(crate) allow_plain: bool,
    /// 711：本轮运行明文连接计数（设置卡明示旧设备还在明文连）
    pub(crate) plain_connections: u64,
    pub(crate) pairs: std::collections::HashMap<String, RemotePairSlot>,
    pub(crate) responders: std::collections::HashMap<String, std::sync::mpsc::Sender<String>>,
    pub(crate) seq: u64,
    /// 704 SEC-23：配对请求按来源 IP 限速的时间戳表
    pub(crate) pair_attempts: std::collections::HashMap<std::net::IpAddr, Vec<std::time::Instant>>,
}

pub(crate) fn remote_inner() -> &'static std::sync::Mutex<RemoteInner> {
    static INNER: OnceLock<std::sync::Mutex<RemoteInner>> = OnceLock::new();
    INNER.get_or_init(|| std::sync::Mutex::new(RemoteInner {
        running: false,
        port: 0,
        stop: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
        devices: std::collections::HashMap::new(),
        allow_plain: true,
        plain_connections: 0,
        pairs: std::collections::HashMap::new(),
        responders: std::collections::HashMap::new(),
        seq: 0,
        pair_attempts: std::collections::HashMap::new(),
    }))
}

pub(crate) static REMOTE_APP: OnceLock<tauri::AppHandle> = OnceLock::new();

pub(crate) fn remote_emit(event: &str, payload: serde_json::Value) {
    if let Some(app) = REMOTE_APP.get() {
        let _ = app.emit(event, payload);
    }
}

pub(crate) fn remote_sha256_hex(text: &str) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(text.as_bytes());
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

/// 704 SEC-03：远程监听只收私网来源（RFC1918 / Tailscale CGNAT 100.64/10 /
/// 回环 / 链路本地 / IPv6 ULA·链路本地·回环）。公网来源连接直接丢弃，
/// 即使端口被路由暴露也不提供服务。198.18/15（Clash TUN）不在内。
pub(crate) fn remote_is_private_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let o = v4.octets();
            o[0] == 10
                || (o[0] == 172 && (16..=31).contains(&o[1]))
                || (o[0] == 192 && o[1] == 168)
                || (o[0] == 100 && (64..=127).contains(&o[1]))
                || o[0] == 127
                || (o[0] == 169 && o[1] == 254)
        }
        std::net::IpAddr::V6(v6) => {
            v6.is_loopback()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

pub(crate) fn remote_hex_bytes(hex: &str) -> Option<Vec<u8>> {
    if hex.len() % 2 != 0 { return None; }
    (0..hex.len()).step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
        .collect()
}

/// 704：HMAC-SHA256 设备证明校验。密钥 = 存量 tokenHash 字节（Mac 不存
/// 令牌本体也能验），消息绑定 deviceId|时间戳|载荷哈希，±120 秒窗防重放。
pub(crate) fn remote_verify_proof(token_hash: &str, device_id: &str, payload_hash: &str, ts_ms: i64, proof: &str) -> bool {
    use sha2::Digest;
    if proof.is_empty() || ts_ms <= 0 { return false; }
    let now_ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    if (now_ms - ts_ms).abs() > 120_000 { return false; }
    let key = match remote_hex_bytes(token_hash) { Some(k) if k.len() == 32 => k, _ => return false };
    let msg = format!("acm-remote-proof:{}:{}:{}", device_id, ts_ms, payload_hash);
    let mut block = [0u8; 64];
    block[..key.len()].copy_from_slice(&key);
    let ipad: Vec<u8> = block.iter().map(|b| b ^ 0x36).collect();
    let opad: Vec<u8> = block.iter().map(|b| b ^ 0x5c).collect();
    let mut inner = sha2::Sha256::new();
    inner.update(&ipad);
    inner.update(msg.as_bytes());
    let inner_hash = inner.finalize();
    let mut outer = sha2::Sha256::new();
    outer.update(&opad);
    outer.update(inner_hash);
    let expected: String = outer.finalize().iter().map(|b| format!("{:02x}", b)).collect();
    // 常量时间比较
    if expected.len() != proof.len() { return false; }
    expected.bytes().zip(proof.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

/// 设备鉴权结果：PlainLatched 单独区分，好让调用方回 426 明示
/// 「已升级加密直连、明文被拒」而不是误报令牌撤销。
#[derive(PartialEq)]
pub(crate) enum RemoteAuth { Ok, Bad, PlainLatched }

/// 设备鉴权统一口径：新客户端 HMAC 证明优先；旧客户端令牌本体兼容
/// （升级过渡）。payload_hash 为本次载荷的 sha256 hex。
/// 711 闩锁：设备经 TLS 鉴权成功即记 tls_seen（事件通知前端落盘），
/// 之后明文鉴权一律 PlainLatched 拒绝；明文鉴权成功发事件供设置卡
/// 明示「旧设备还在明文连」并记审计（前端节流）。
pub(crate) fn remote_device_auth(device_id: &str, token: &str, proof: &str, ts_ms: i64, payload_hash: &str, via_tls: bool) -> RemoteAuth {
    let (state, allow_plain) = {
        let g = match remote_inner().lock() { Ok(g) => g, Err(_) => return RemoteAuth::Bad };
        (g.devices.get(device_id).cloned(), g.allow_plain)
    };
    let state = match state { Some(st) => st, None => return RemoteAuth::Bad };
    let ok = if !proof.is_empty() {
        remote_verify_proof(&state.token_hash, device_id, payload_hash, ts_ms, proof)
    } else {
        !token.is_empty() && state.token_hash == remote_sha256_hex(token)
    };
    if !ok { return RemoteAuth::Bad; }
    if !remote_plain_allowed(allow_plain, state.tls_seen, via_tls) {
        return RemoteAuth::PlainLatched;
    }
    if via_tls && !state.tls_seen {
        if let Ok(mut g) = remote_inner().lock() {
            if let Some(st) = g.devices.get_mut(device_id) { st.tls_seen = true; }
        }
        remote_emit("remote-device-tls", serde_json::json!({ "deviceId": device_id }));
    }
    if !via_tls {
        if let Ok(mut g) = remote_inner().lock() { g.plain_connections += 1; }
        remote_emit("remote-plain-connection", serde_json::json!({ "deviceId": device_id }));
    }
    RemoteAuth::Ok
}

#[derive(serde::Serialize)]
pub(crate) struct RemoteStatus {
    pub(crate) running: bool,
    pub(crate) port: u16,
    pub(crate) device_count: usize,
    /// 711：本机 TLS 证书指纹（空 = 证书生成失败，设置卡明示）
    pub(crate) tls_fingerprint: String,
    pub(crate) allow_plain: bool,
    pub(crate) plain_connections: u64,
}

/// 704 SEC-03 绑定收敛：只绑回环 + 私网/Tailscale 接口地址，不再 0.0.0.0
/// 全网卡。接口枚举不到（非 unix）时回落 0.0.0.0，但 accept 层仍按
/// remote_is_private_ip 过滤来源，公网来源一律丢弃。
pub(crate) fn remote_bind_addrs(port: u16) -> Vec<std::net::SocketAddr> {
    let mut out: Vec<std::net::SocketAddr> = vec![std::net::SocketAddr::from(([127, 0, 0, 1], port))];
    #[cfg(unix)]
    {
        for ip in remote_interface_ips() {
            if remote_is_private_ip(std::net::IpAddr::V4(ip)) && ip.octets()[0] != 127 {
                let addr = std::net::SocketAddr::from((ip, port));
                if !out.contains(&addr) { out.push(addr); }
            }
        }
    }
    #[cfg(not(unix))]
    {
        out = vec![std::net::SocketAddr::from(([0, 0, 0, 0], port))];
    }
    out
}

pub(crate) fn remote_spawn_listener(listener: std::net::TcpListener, stop: std::sync::Arc<std::sync::atomic::AtomicBool>) {
    std::thread::spawn(move || {
        while !stop.load(std::sync::atomic::Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, peer)) => {
                    // 704：公网来源直接丢弃（绑定收敛的第二道）
                    if !remote_is_private_ip(peer.ip()) { continue; }
                    // v0.1.560：macOS accept 继承 O_NONBLOCK，恢复阻塞失败丢弃
                    if stream.set_nonblocking(false).is_ok() {
                        let peer_ip = peer.ip();
                        std::thread::spawn(move || remote_conn_entry(stream, peer_ip));
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(120));
                }
                Err(_) => break,
            }
        }
    });
}

/// 711 连接入口：首字节嗅探分流——0x16（TLS ClientHello）走 TLS
/// 握手，其余按明文 HTTP（旧版兼容，受 allow_plain 开关约束：关时
/// 回 426 明文 JSON 让旧客户端能读到人话原因，而不是无声断开）。
pub(crate) fn remote_conn_entry(mut stream: std::net::TcpStream, peer_ip: std::net::IpAddr) {
    use std::io::Write;
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(15)));
    let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(15)));
    let mut first = [0u8; 1];
    match stream.peek(&mut first) {
        Ok(0) | Err(_) => return,
        Ok(_) => {}
    }
    if first[0] == 0x16 {
        let identity = match remote_tls_identity() {
            Ok(id) => id,
            Err(_) => return, // 证书不可用：TLS 连接无声关闭，设置卡明示指纹为空
        };
        let mut conn = match rustls::ServerConnection::new(identity.server_config.clone()) {
            Ok(c) => c,
            Err(_) => return,
        };
        if tls_handshake(&mut conn, &mut stream).is_err() { return; }
        match TlsDuplex::spawn(conn, stream) {
            Ok(duplex) => remote_handle_conn(RemoteStream::Tls(duplex), peer_ip, true),
            Err(_) => {}
        }
        return;
    }
    let allow_plain = remote_inner().lock().map(|g| g.allow_plain).unwrap_or(false);
    if !allow_plain {
        let body = serde_json::json!({ "error": { "message": "这台 Mac 已关闭明文直连，只接受加密连接（TLS）：请把手机/对端魔方更新到新版后重新连接", "type": "tls_required" } }).to_string();
        let head = format!("HTTP/1.1 426 Upgrade Required\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
        let _ = stream.write_all(head.as_bytes());
        let _ = stream.write_all(body.as_bytes());
        let _ = stream.flush();
        return;
    }
    remote_handle_conn(RemoteStream::Plain(stream), peer_ip, false);
}

#[tauri::command]
pub(crate) fn remote_start(app: tauri::AppHandle, port: u16, allow_plain: Option<bool>) -> Result<String, String> {
    let _ = REMOTE_APP.set(app);
    let stop;
    {
        let mut g = remote_inner().lock().map_err(|_| "远程服务状态锁定失败".to_string())?;
        if g.running && g.port == port {
            g.allow_plain = allow_plain.unwrap_or(true);
            return Ok(format!("远程访问已在运行：端口 {}", port));
        }
        if g.running {
            g.stop.store(true, std::sync::atomic::Ordering::SeqCst);
            g.running = false;
        }
        stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        g.stop = stop.clone();
        g.port = port;
        // 711：明文兼容开关随启动下发（缺省允许，旧前端兼容）
        g.allow_plain = allow_plain.unwrap_or(true);
        g.plain_connections = 0;
    }
    // 711：启动即确保 TLS 身份就绪（首次生成证书落盘 0600）；
    // 失败不阻断服务（中转/明文兼容仍可用），指纹为空由设置卡明示。
    let tls_note = match remote_tls_identity() {
        Ok(_) => "加密直连（TLS）已就绪",
        Err(e) => {
            eprintln!("远程 TLS 证书不可用：{}", e);
            "TLS 证书生成失败，直连暂只有明文兼容"
        }
    };
    // 首轮绑定：至少一个地址绑上才算开启（全失败如实报错）
    let mut bound: std::collections::HashSet<std::net::SocketAddr> = std::collections::HashSet::new();
    let mut last_err = String::new();
    for addr in remote_bind_addrs(port) {
        match std::net::TcpListener::bind(addr) {
            Ok(listener) => {
                if listener.set_nonblocking(true).is_ok() {
                    bound.insert(addr);
                    remote_spawn_listener(listener, stop.clone());
                }
            }
            Err(e) => last_err = format!("{}: {}", addr, e),
        }
    }
    if bound.is_empty() {
        return Err(format!("端口 {} 绑定失败：{}", port, last_err));
    }
    {
        let mut g = remote_inner().lock().map_err(|_| "远程服务状态锁定失败".to_string())?;
        g.running = true;
    }
    // 接口重扫：Wi-Fi 换网 / Tailscale 后上线时新地址自动补绑（15 秒一轮，
    // stop 即停）。已绑地址不重复绑；消失的接口监听自然失效。
    let stop_scan = stop.clone();
    std::thread::spawn(move || {
        let mut bound = bound;
        while !stop_scan.load(std::sync::atomic::Ordering::SeqCst) {
            std::thread::sleep(std::time::Duration::from_secs(15));
            if stop_scan.load(std::sync::atomic::Ordering::SeqCst) { break; }
            for addr in remote_bind_addrs(port) {
                if bound.contains(&addr) { continue; }
                if let Ok(listener) = std::net::TcpListener::bind(addr) {
                    if listener.set_nonblocking(true).is_ok() {
                        bound.insert(addr);
                        remote_spawn_listener(listener, stop_scan.clone());
                    }
                }
            }
        }
    });
    let stop_udp = stop.clone();
    std::thread::spawn(move || desktop_discovery_responder(port, stop_udp));
    Ok(format!("远程访问已开启：端口 {}（仅局域网/Tailscale 接口，{}）", port, tls_note))
}

#[tauri::command]
pub(crate) fn remote_stop() -> Result<(), String> {
    {
        let mut g = remote_inner().lock().map_err(|_| "远程服务状态锁定失败".to_string())?;
        g.stop.store(true, std::sync::atomic::Ordering::SeqCst);
        g.running = false;
        g.devices.clear();
        g.pairs.clear();
        g.pair_attempts.clear();
    }
    // 远程总开关关 = 屏幕捕获与推流一起彻底停（开关即权威，不留孤儿助手）
    screen_stop_internal();
    Ok(())
}

#[tauri::command]
pub(crate) fn remote_status() -> RemoteStatus {
    let tls_fingerprint = remote_tls_identity().map(|id| id.fingerprint.clone()).unwrap_or_default();
    match remote_inner().lock() {
        Ok(g) => RemoteStatus {
            running: g.running, port: g.port, device_count: g.devices.len(),
            tls_fingerprint, allow_plain: g.allow_plain, plain_connections: g.plain_connections,
        },
        Err(_) => RemoteStatus {
            running: false, port: 0, device_count: 0,
            tls_fingerprint, allow_plain: true, plain_connections: 0,
        },
    }
}

/** 前端把已配对设备表（id → 令牌 sha256）推给 Rust 做连接层校验；撤销设备后重推即失效 */
#[tauri::command]
pub(crate) fn remote_set_devices(devices: Vec<RemoteDeviceIn>) -> Result<usize, String> {
    let mut g = remote_inner().lock().map_err(|_| "远程服务状态锁定失败".to_string())?;
    g.devices = devices.into_iter().map(|d| (d.id, RemoteDeviceState { token_hash: d.token_hash, tls_seen: d.tls_seen })).collect();
    Ok(g.devices.len())
}

/** 前端对配对请求的决议（awaiting-confirm / paired+result / rejected / locked / bad-code / expired） */
#[tauri::command]
pub(crate) fn remote_pair_resolve(pairing_id: String, status: String, result: String) -> Result<bool, String> {
    let mut g = remote_inner().lock().map_err(|_| "远程服务状态锁定失败".to_string())?;
    match g.pairs.get_mut(&pairing_id) {
        Some(slot) => { slot.status = status; slot.result = result; Ok(true) }
        None => Ok(false),
    }
}

/** 前端处理完一条远程密文消息后回填响应（信封 JSON 原样回给手机） */
#[tauri::command]
pub(crate) fn remote_respond(req_id: String, envelope: String) -> Result<bool, String> {
    let sender = {
        let mut g = remote_inner().lock().map_err(|_| "远程服务状态锁定失败".to_string())?;
        g.responders.remove(&req_id)
    };
    match sender {
        Some(tx) => { let _ = tx.send(envelope); Ok(true) }
        None => Ok(false),
    }
}

/** 从候选 IPv4 列表里挑要展示给用户的局域网地址（纯函数，选取口径单测覆盖）：
 * 只接受 RFC1918 私有地址（192.168.0.0/16、10.0.0.0/8、172.16.0.0/12），
 * 天然排除 198.18.0.0/15（Clash 等 TUN 虚拟段）、回环、链路本地与公网地址；
 * 优先级 192.168 > 10 > 172.16/12（家用 Wi-Fi 最常见的段在前）。 */
pub(crate) fn remote_pick_lan_ip(candidates: &[std::net::Ipv4Addr]) -> Option<std::net::Ipv4Addr> {
    fn rank(ip: &std::net::Ipv4Addr) -> Option<u8> {
        let o = ip.octets();
        if o[0] == 192 && o[1] == 168 { Some(0) }
        else if o[0] == 10 { Some(1) }
        else if o[0] == 172 && (16..=31).contains(&o[1]) { Some(2) }
        else { None }
    }
    candidates.iter()
        .filter_map(|ip| rank(ip).map(|r| (r, *ip)))
        .min_by_key(|(r, _)| *r)
        .map(|(_, ip)| ip)
}

/** 枚举本机网卡 IPv4 地址（getifaddrs）：跳过未启用与回环接口；
 * 只负责取地址，选哪个展示由 remote_pick_lan_ip 决定。 */
#[cfg(unix)]
pub(crate) fn remote_interface_ips() -> Vec<std::net::Ipv4Addr> {
    let mut out = Vec::new();
    unsafe {
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ifap) != 0 || ifap.is_null() { return out; }
        let mut cur = ifap;
        while !cur.is_null() {
            let ifa = &*cur;
            let flags = ifa.ifa_flags as u32;
            if flags & (libc::IFF_UP as u32) != 0 && flags & (libc::IFF_LOOPBACK as u32) == 0 && !ifa.ifa_addr.is_null() {
                let family = (*ifa.ifa_addr).sa_family as i32;
                if family == libc::AF_INET {
                    let sin = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                    out.push(std::net::Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr)));
                }
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(ifap);
    }
    out
}

/** 本机局域网 IP（供设置卡展示给用户填到手机上）；取不到返回空串。
 * v0.1.549：旧实现用 UDP connect 8.8.8.8 取 local_addr——开 Clash TUN 时
 * 默认路由走虚拟网卡，会取到 198.18.0.0/15 的 TUN 地址，手机在 Wi-Fi 上
 * 永远连不到（543 真机配对实证）。改成枚举网卡 + remote_pick_lan_ip 挑
 * 物理网卡上的 RFC1918 私有地址；枚举不到再回落旧 UDP 法。 */
#[tauri::command]
pub(crate) fn remote_local_ip() -> String {
    #[cfg(unix)]
    {
        let candidates = remote_interface_ips();
        if let Some(ip) = remote_pick_lan_ip(&candidates) {
            return ip.to_string();
        }
    }
    let socket = match std::net::UdpSocket::bind("0.0.0.0:0") {
        Ok(s) => s,
        Err(_) => return String::new(),
    };
    if socket.connect("8.8.8.8:80").is_err() { return String::new(); }
    match socket.local_addr() {
        Ok(addr) => addr.ip().to_string(),
        Err(_) => String::new(),
    }
}

/** 网卡信息（名称 + IPv4 + 硬件地址），供挑局域网唤醒（WoL）用的 MAC 地址 */
pub(crate) struct RemoteIface {
    pub(crate) name: String,
    pub(crate) ipv4: Option<std::net::Ipv4Addr>,
    pub(crate) mac: Option<[u8; 6]>,
}

/** 枚举本机网卡（getifaddrs 一次遍历，AF_INET 与链路层条目按接口名合并）：
 * 链路层地址 macOS/BSD 走 AF_LINK（sockaddr_dl，sdl_data 前 nlen 字节是
 * 接口名、其后 alen 字节是地址），Linux 走 AF_PACKET（sockaddr_ll）。
 * 跳过回环接口的硬件地址（lo 的伪地址唤不醒任何东西）。 */
#[cfg(unix)]
pub(crate) fn remote_interface_list() -> Vec<RemoteIface> {
    let mut out: Vec<RemoteIface> = Vec::new();
    unsafe {
        let mut ifap: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut ifap) != 0 || ifap.is_null() { return out; }
        let mut cur = ifap;
        while !cur.is_null() {
            let ifa = &*cur;
            if !ifa.ifa_name.is_null() && !ifa.ifa_addr.is_null() {
                let name = std::ffi::CStr::from_ptr(ifa.ifa_name).to_string_lossy().into_owned();
                let flags = ifa.ifa_flags as u32;
                let is_loopback = flags & (libc::IFF_LOOPBACK as u32) != 0;
                let family = (*ifa.ifa_addr).sa_family as i32;
                let idx = match out.iter().position(|i| i.name == name) {
                    Some(p) => p,
                    None => {
                        out.push(RemoteIface { name: name.clone(), ipv4: None, mac: None });
                        out.len() - 1
                    }
                };
                let slot = &mut out[idx];
                if family == libc::AF_INET {
                    let sin = &*(ifa.ifa_addr as *const libc::sockaddr_in);
                    slot.ipv4 = Some(std::net::Ipv4Addr::from(u32::from_be(sin.sin_addr.s_addr)));
                } else if !is_loopback {
                    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "freebsd", target_os = "openbsd", target_os = "netbsd"))]
                    if family == libc::AF_LINK {
                        let sdl = &*(ifa.ifa_addr as *const libc::sockaddr_dl);
                        if sdl.sdl_alen == 6 {
                            let base = sdl.sdl_data.as_ptr() as *const u8;
                            let off = sdl.sdl_nlen as usize;
                            let mut mac = [0u8; 6];
                            for (i, b) in mac.iter_mut().enumerate() { *b = *base.add(off + i); }
                            slot.mac = Some(mac);
                        }
                    }
                    #[cfg(target_os = "linux")]
                    if family == libc::AF_PACKET {
                        let sll = &*(ifa.ifa_addr as *const libc::sockaddr_ll);
                        if sll.sll_halen == 6 {
                            let mut mac = [0u8; 6];
                            mac.copy_from_slice(&sll.sll_addr[..6]);
                            slot.mac = Some(mac);
                        }
                    }
                }
            }
            cur = ifa.ifa_next;
        }
        libc::freeifaddrs(ifap);
    }
    out
}

/** 从网卡列表里挑唤醒用的硬件地址（纯函数，选取口径单测覆盖）：跳过全零与
 * 组播地址；优先承载局域网 IP 的那块网卡（手机连的就是它、睡眠唤醒也归它
 * 管）；其次 en0（Mac 的 Wi-Fi）；再其次其它 en*（有线/扩展坞）；最后任一
 * 可用。返回小写冒号格式，挑不到返回 None。 */
pub(crate) fn remote_pick_mac(ifaces: &[RemoteIface], lan_ip: Option<std::net::Ipv4Addr>) -> Option<String> {
    fn usable(mac: &[u8; 6]) -> bool {
        mac.iter().any(|b| *b != 0) && mac[0] & 1 == 0
    }
    fn fmt(mac: &[u8; 6]) -> String {
        mac.iter().map(|b| format!("{:02x}", b)).collect::<Vec<_>>().join(":")
    }
    let with_mac: Vec<&RemoteIface> = ifaces.iter().filter(|i| i.mac.map(|m| usable(&m)).unwrap_or(false)).collect();
    if let Some(lan) = lan_ip {
        if let Some(i) = with_mac.iter().find(|i| i.ipv4 == Some(lan)) {
            return i.mac.map(|m| fmt(&m));
        }
    }
    if let Some(i) = with_mac.iter().find(|i| i.name == "en0") {
        return i.mac.map(|m| fmt(&m));
    }
    if let Some(i) = with_mac.iter().filter(|i| i.name.starts_with("en")).min_by(|a, b| a.name.cmp(&b.name)) {
        return i.mac.map(|m| fmt(&m));
    }
    with_mac.first().and_then(|i| i.mac.map(|m| fmt(&m)))
}

/** 本机唤醒用硬件地址；取不到返回空串（ping 就不带 macAddr 字段） */
pub(crate) fn remote_local_mac() -> String {
    #[cfg(unix)]
    {
        let ifaces = remote_interface_list();
        let lan = remote_pick_lan_ip(&remote_interface_ips());
        if let Some(m) = remote_pick_mac(&ifaces, lan) { return m; }
    }
    String::new()
}

pub(crate) fn remote_handle_conn(mut stream: RemoteStream, peer_ip: std::net::IpAddr, via_tls: bool) {
    use std::io::Read;
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(150)));
    let mut buf: Vec<u8> = Vec::with_capacity(8192);
    let mut chunk = [0u8; 8192];
    let head_end;
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => return,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
                    head_end = pos + 4;
                    break;
                }
                if buf.len() > 65536 { return; }
            }
            Err(_) => return,
        }
    }
    let head_text = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head_text.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();
    let mut content_length: usize = 0;
    let mut screen_device_id = String::new();
    let mut proof_hdr = String::new();
    let mut ts_hdr: i64 = 0;
    let mut desktop_client_nonce = String::new();
    let mut desktop_server_nonce = String::new();
    let mut desktop_proof_hdr = String::new();
    let mut desktop_view_only = false;
    let mut screen_device_token = String::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse().unwrap_or(0);
            } else if k.trim().eq_ignore_ascii_case("x-device-id") {
                screen_device_id = v.trim().to_string();
            } else if k.trim().eq_ignore_ascii_case("x-device-token") {
                screen_device_token = v.trim().to_string();
            } else if k.trim().eq_ignore_ascii_case("x-proof") {
                proof_hdr = v.trim().to_string();
                desktop_proof_hdr = v.trim().to_string();
            } else if k.trim().eq_ignore_ascii_case("x-ts") {
                ts_hdr = v.trim().parse().unwrap_or(0);
            } else if k.trim().eq_ignore_ascii_case("x-client-nonce") {
                desktop_client_nonce = v.trim().to_string();
            } else if k.trim().eq_ignore_ascii_case("x-server-nonce") {
                desktop_server_nonce = v.trim().to_string();
            } else if k.trim().eq_ignore_ascii_case("x-view-only") {
                desktop_view_only = v.trim() == "1";
            }
        }
    }
    if content_length > 4_194_304 {
        gateway_err_json(&mut stream, 413, "Payload Too Large", "请求体过大");
        return;
    }
    let mut body: Vec<u8> = buf.split_off(head_end);
    while body.len() < content_length {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
    }
    body.truncate(content_length);
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null);
    let field = |k: &str| json.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();

    // 屏幕远程长连接（v0.1.546）：鉴权后连接转为帧通道（视频下行 + 输入上行），
    // 不走请求/响应。只接受直连（局域网/Tailscale 共用本监听）；中转在消息层
    // 的 screen.request 就已被明确拒绝，根本走不到这里。
    if path == "/remote/screen" {
        remote_screen_conn(stream, screen_device_id, screen_device_token, proof_hdr.clone(), ts_hdr, via_tls);
        return;
    }

    if method == "POST" && path == "/remote/desktop/hello" {
        remote_desktop_hello(stream, &json, via_tls);
        return;
    }

    if path == "/remote/desktop/screen" {
        remote_desktop_screen_conn(stream, desktop_client_nonce, desktop_server_nonce, desktop_proof_hdr, desktop_view_only);
        return;
    }

    if path == "/remote/ping" && (method == "GET" || method == "POST") {
        // 704 SEC-22：未鉴权 ping 只回存活与能力标记，不再带网卡 MAC；
        // 已配对手机 POST 带 HMAC 证明（或旧版令牌）验过才回 macAddr
        // 供局域网唤醒，手机配对后存本地记录、探测时自动补上。
        // 711：ping 自报 TLS 能力与证书指纹（指纹本身公开，钉扎核对
        // 另走 E2E 通道，明文 ping 里的指纹不作信任依据）
        let tls_fp = remote_tls_identity().map(|id| id.fingerprint.clone()).unwrap_or_default();
        let mut body = serde_json::json!({ "ok": true, "service": "ai-cube-remote", "version": 3, "auth": "proof-v2", "tls": !tls_fp.is_empty(), "tlsFingerprint": tls_fp, "viaTls": via_tls });
        if method == "POST" {
            let device_id = field("deviceId");
            let proof = field("proof");
            let ts = json.get("ts").and_then(|v| v.as_i64()).unwrap_or(0);
            if remote_device_auth(&device_id, &field("token"), &proof, ts, &remote_sha256_hex("ping"), via_tls) == RemoteAuth::Ok {
                let mac = remote_local_mac();
                if !mac.is_empty() {
                    body["macAddr"] = serde_json::Value::String(mac);
                }
            }
        }
        gateway_write(&mut stream, 200, "OK", "application/json", body.to_string().as_bytes());
        return;
    }

    if method == "POST" && path == "/remote/pair/request" {
        let pairing_id = field("pairingId");
        if pairing_id.is_empty() {
            gateway_err_json(&mut stream, 400, "Bad Request", "缺少 pairingId");
            return;
        }
        // 704 SEC-23：按来源限速（每 IP 60 秒最多 10 次）+ 挂起表过期清理；
        // 表满（32 条未过期）时拒绝新请求，绝不丢弃正在等待确认的配对。
        {
            let mut g = match remote_inner().lock() { Ok(g) => g, Err(_) => return };
            let now = std::time::Instant::now();
            g.pairs.retain(|_, slot| slot.created.elapsed() < std::time::Duration::from_secs(300));
            let attempts_len = {
                let attempts = g.pair_attempts.entry(peer_ip).or_default();
                attempts.retain(|t| t.elapsed() < std::time::Duration::from_secs(60));
                attempts.len()
            };
            if attempts_len >= 10 {
                gateway_err_json(&mut stream, 429, "Too Many Requests", "配对请求太频繁，请稍后再试");
                return;
            }
            if g.pairs.len() >= 32 && !g.pairs.contains_key(&pairing_id) {
                gateway_err_json(&mut stream, 429, "Too Many Requests", "同时等待的配对太多，请稍后再试");
                return;
            }
            g.pair_attempts.entry(peer_ip).or_default().push(now);
            if g.pair_attempts.len() > 1024 {
                g.pair_attempts.retain(|_, v| v.iter().any(|t| t.elapsed() < std::time::Duration::from_secs(60)));
            }
            g.pairs.insert(pairing_id.clone(), RemotePairSlot {
                status: "pending".to_string(),
                result: String::new(),
                secret_hash: field("statusSecretHash"),
                created: now,
                delivered: None,
            });
        }
        remote_emit("remote-pair-request", serde_json::json!({
            "pairingId": pairing_id,
            "deviceName": field("deviceName"),
            "code": field("code"),
            "pubKey": field("pubKey"),
            "pairV": json.get("pairV").and_then(|v| v.as_u64()).unwrap_or(1),
            "via": "lan",
        }));
        let body = serde_json::json!({ "ok": true, "status": "pending" }).to_string();
        gateway_write(&mut stream, 200, "OK", "application/json", body.as_bytes());
        return;
    }

    if method == "POST" && path == "/remote/pair/status" {
        let pairing_id = field("pairingId");
        // 704 SEC-04：status 必须出示发起时的一次性状态密钥（请求时只登记
        // 其哈希）；对不上按 unknown 回，不泄露配对存在性与状态。paired
        // 结果首次取走后 60 秒清掉，防重复轮询取令牌（结果本身另有信封）。
        let body = {
            let mut g = match remote_inner().lock() { Ok(g) => g, Err(_) => return };
            g.pairs.retain(|_, slot| slot.created.elapsed() < std::time::Duration::from_secs(300));
            match g.pairs.get_mut(&pairing_id) {
                Some(slot) => {
                    let secret_ok = slot.secret_hash.is_empty()
                        || remote_sha256_hex(&field("statusSecret")) == slot.secret_hash;
                    if !secret_ok {
                        serde_json::json!({ "status": "unknown" }).to_string()
                    } else {
                        if slot.status == "paired" {
                            match slot.delivered {
                                None => slot.delivered = Some(std::time::Instant::now()),
                                Some(at) if at.elapsed() > std::time::Duration::from_secs(60) => {
                                    slot.result = String::new();
                                }
                                _ => {}
                            }
                        }
                        serde_json::json!({ "status": slot.status, "result": slot.result }).to_string()
                    }
                }
                None => serde_json::json!({ "status": "unknown" }).to_string(),
            }
        };
        gateway_write(&mut stream, 200, "OK", "application/json", body.as_bytes());
        return;
    }

    if method == "POST" && path == "/remote/msg" {
        let device_id = field("deviceId");
        let token = field("token");
        let envelope = json.get("envelope").cloned().unwrap_or(serde_json::Value::Null);
        // 704：HMAC 证明（绑定信封哈希）优先，令牌本体仅旧客户端兼容
        let proof = field("proof");
        let ts = json.get("ts").and_then(|v| v.as_i64()).unwrap_or(0);
        let payload_hash = remote_sha256_hex(&format!("{}.{}",
            envelope.get("iv").and_then(|v| v.as_str()).unwrap_or(""),
            envelope.get("data").and_then(|v| v.as_str()).unwrap_or("")));
        match remote_device_auth(&device_id, &token, &proof, ts, &payload_hash, via_tls) {
            RemoteAuth::Ok => {}
            RemoteAuth::PlainLatched => {
                gateway_err_json(&mut stream, 426, "Upgrade Required", "这台设备已升级加密直连，明文连接被拒绝：请用新版魔方经加密通道连接");
                return;
            }
            RemoteAuth::Bad => {
                gateway_err_json(&mut stream, 401, "Unauthorized", "设备令牌无效或已撤销");
                return;
            }
        }
        let (tx, rx) = std::sync::mpsc::channel::<String>();
        let req_id = {
            let mut g = match remote_inner().lock() { Ok(g) => g, Err(_) => return };
            g.seq += 1;
            let id = format!("rq-{}-{}", g.seq, SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0));
            g.responders.insert(id.clone(), tx);
            id
        };
        remote_emit("remote-msg", serde_json::json!({
            "reqId": req_id, "deviceId": device_id, "envelope": envelope,
        }));
        match rx.recv_timeout(std::time::Duration::from_secs(120)) {
            Ok(resp) => {
                gateway_write(&mut stream, 200, "OK", "application/json", resp.as_bytes());
            }
            Err(_) => {
                let mut g = match remote_inner().lock() { Ok(g) => g, Err(_) => return };
                g.responders.remove(&req_id);
                gateway_err_json(&mut stream, 504, "Gateway Timeout", "Mac 端处理超时");
            }
        }
        return;
    }

    gateway_err_json(&mut stream, 404, "Not Found", "路径不存在");
}

