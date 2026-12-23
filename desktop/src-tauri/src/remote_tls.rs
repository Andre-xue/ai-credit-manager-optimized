// v0.1.714 DUP-04 大文件拆分：远程直连 TLS（自签证书、指纹钉扎、双工流）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ================= 远程直连 TLS（v0.1.711） =================
// 704 之后直连仍是明文 HTTP（消息本身 E2E 加密、令牌证明化，但配对请求、
// 设备 id、流量元数据与屏幕握手头在局域网内可见，且无传输层对端认证）。
// 711 给同端口加 TLS：
// - 桌面本机生成 ECDSA P-256 自签证书，私钥与证书以 base64 存
//   local-store/remote-tls.json（0600 原子写，与 device-key 同口径，
//   不进系统钥匙串、不弹系统密码窗）。指纹 = sha256(证书 DER) hex。
// - 指纹钉扎而非 CA 信任：配对时经 ECDH 信封（配对码 + Mac 人工确认
//   认证）把指纹交给手机，手机原生层只信任该指纹的证书，绝不全局
//   信任自签；已配对旧设备经 E2E 加密的 host.ping 核对指纹后由用户
//   在手机上确认钉扎（见 remoteClient 迁移流程）。
// - 同端口分流：首字节 0x16（TLS ClientHello）走 TLS，其余按明文
//   HTTP 处理——仅为旧版手机/旧版桌面兼容，且受 allow_plain 开关与
//   per-device 闩锁约束：设备一旦经 TLS 鉴权成功，之后明文一律拒绝
//   （防中间人把已升级设备降级回明文）。中转路径不变。

/// DER 编码小工具（只够拼一张自签证书，不引入 rcgen 新依赖下载）
pub(crate) fn der_len(out: &mut Vec<u8>, len: usize) {
    if len < 0x80 {
        out.push(len as u8);
    } else if len < 0x100 {
        out.push(0x81);
        out.push(len as u8);
    } else {
        out.push(0x82);
        out.push((len >> 8) as u8);
        out.push(len as u8);
    }
}
pub(crate) fn der_tlv(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    der_len(&mut out, content.len());
    out.extend_from_slice(content);
    out
}
pub(crate) fn der_seq(parts: &[Vec<u8>]) -> Vec<u8> {
    let mut content = Vec::new();
    for p in parts { content.extend_from_slice(p); }
    der_tlv(0x30, &content)
}
pub(crate) fn der_oid(bytes: &[u8]) -> Vec<u8> { der_tlv(0x06, bytes) }
pub(crate) fn der_int(bytes: &[u8]) -> Vec<u8> {
    // 正整数：高位为 1 时补 0x00 前缀
    let mut content = Vec::new();
    if bytes.first().map(|b| b & 0x80 != 0).unwrap_or(false) { content.push(0); }
    content.extend_from_slice(bytes);
    der_tlv(0x02, &content)
}

/// unix 秒 → GeneralizedTime（YYYYMMDDHHMMSSZ），civil-from-days 算法
pub(crate) fn der_generalized_time(unix_secs: i64) -> Vec<u8> {
    let days = unix_secs.div_euclid(86_400);
    let secs = unix_secs.rem_euclid(86_400);
    let (hh, mm, ss) = (secs / 3600, (secs % 3600) / 60, secs % 60);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    let text = format!("{:04}{:02}{:02}{:02}{:02}{:02}Z", year, m, d, hh, mm, ss);
    der_tlv(0x18, text.as_bytes())
}

/// 生成自签证书 DER + PKCS8 私钥 DER。CN/SAN 固定 ai-cube.local，
/// 真正的信任锚是指纹钉扎，域名只作形状完整（原生层不按域名验）。
pub(crate) fn remote_tls_generate_cert() -> Result<(Vec<u8>, Vec<u8>), String> {
    use ring::rand::SecureRandom;
    use ring::signature::KeyPair;
    let rng = ring::rand::SystemRandom::new();
    let alg = &ring::signature::ECDSA_P256_SHA256_FIXED_SIGNING;
    let pkcs8 = ring::signature::EcdsaKeyPair::generate_pkcs8(alg, &rng)
        .map_err(|_| "生成 TLS 私钥失败".to_string())?;
    let key_pair = ring::signature::EcdsaKeyPair::from_pkcs8(alg, pkcs8.as_ref(), &rng)
        .map_err(|_| "解析 TLS 私钥失败".to_string())?;
    let pub_point = key_pair.public_key().as_ref().to_vec(); // 65B 未压缩点
    let mut serial = [0u8; 16];
    rng.fill(&mut serial).map_err(|_| "生成证书序列号失败".to_string())?;
    serial[0] &= 0x7f;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let oid_ecdsa_sha256 = der_oid(&[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]);
    let alg_id = der_seq(&[oid_ecdsa_sha256]);
    let name = der_seq(&[der_tlv(0x31, &der_seq(&[
        der_oid(&[0x55, 0x04, 0x03]), // CN
        der_tlv(0x0c, b"AI Cube Remote"),
    ]))]);
    let spki = der_seq(&[
        der_seq(&[
            der_oid(&[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01]), // ecPublicKey
            der_oid(&[0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]), // P-256
        ]),
        der_tlv(0x03, &[&[0u8][..], &pub_point[..]].concat()),
    ]);
    let ext = |oid: &[u8], critical: bool, value: Vec<u8>| -> Vec<u8> {
        let mut parts = vec![der_oid(oid)];
        if critical { parts.push(der_tlv(0x01, &[0xff])); }
        parts.push(der_tlv(0x04, &value));
        der_seq(&parts)
    };
    let skid = &sha256_bytes(&pub_point)[..20];
    let extensions = der_tlv(0xa3, &der_seq(&[
        // basicConstraints CA:FALSE（critical）
        ext(&[0x55, 0x1d, 0x13], true, der_seq(&[der_tlv(0x01, &[0x00])])),
        // keyUsage digitalSignature（critical）
        ext(&[0x55, 0x1d, 0x0f], true, der_tlv(0x03, &[0x07, 0x80])),
        // extKeyUsage serverAuth
        ext(&[0x55, 0x1d, 0x25], false, der_seq(&[der_oid(&[0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01])])),
        // subjectAltName: DNS ai-cube.local + IP 127.0.0.1
        ext(&[0x55, 0x1d, 0x11], false, der_seq(&[
            der_tlv(0x82, b"ai-cube.local"),
            der_tlv(0x87, &[127, 0, 0, 1]),
        ])),
        // subjectKeyIdentifier
        ext(&[0x55, 0x1d, 0x0e], false, der_tlv(0x04, skid)),
    ]));
    let tbs = der_seq(&[
        der_tlv(0xa0, &der_int(&[2])), // version v3
        der_int(&serial),
        alg_id.clone(),
        name.clone(),
        der_seq(&[
            der_generalized_time(now - 86_400),
            der_generalized_time(now + 5 * 365 * 86_400),
        ]),
        name,
        spki,
        extensions,
    ]);
    let sig = key_pair.sign(&rng, &tbs).map_err(|_| "证书签名失败".to_string())?;
    let sig_bytes = sig.as_ref(); // fixed r||s 各 32B → DER SEQ{INT,INT}
    if sig_bytes.len() != 64 { return Err("证书签名长度异常".to_string()); }
    let sig_der = der_seq(&[der_int(&sig_bytes[..32]), der_int(&sig_bytes[32..])]);
    let cert = der_seq(&[
        tbs,
        alg_id,
        der_tlv(0x03, &[&[0u8][..], &sig_der[..]].concat()),
    ]);
    Ok((cert, pkcs8.as_ref().to_vec()))
}

pub(crate) struct RemoteTlsIdentity {
    pub(crate) fingerprint: String,
    pub(crate) server_config: std::sync::Arc<rustls::ServerConfig>,
}

pub(crate) fn remote_tls_file() -> Option<std::path::PathBuf> {
    app_data_root().map(|r| r.join("local-store").join("remote-tls.json"))
}

pub(crate) fn remote_tls_build(cert_der: Vec<u8>, key_der: Vec<u8>) -> Result<RemoteTlsIdentity, String> {
    crate::mail_imap::ensure_crypto_provider();
    let fingerprint = hex_encode(&sha256_bytes(&cert_der));
    let cert = rustls::pki_types::CertificateDer::from(cert_der);
    let key = rustls::pki_types::PrivateKeyDer::Pkcs8(
        rustls::pki_types::PrivatePkcs8KeyDer::from(key_der),
    );
    let config = rustls::ServerConfig::builder()
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)
        .map_err(|e| format!("TLS 服务配置失败：{}", e))?;
    Ok(RemoteTlsIdentity { fingerprint, server_config: std::sync::Arc::new(config) })
}

/// 取（或首次生成并落盘）本机 TLS 身份。存量文件损坏/指纹对不上时
/// 重新生成——指纹随之变化，手机侧钉扎会明示不一致并走重新确认，
/// 绝不静默换证还假装没事（状态里带新指纹、设置卡展示）。
pub(crate) fn remote_tls_identity() -> Result<std::sync::Arc<RemoteTlsIdentity>, String> {
    use base64::Engine;
    static CACHE: OnceLock<std::sync::Mutex<Option<std::sync::Arc<RemoteTlsIdentity>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    let mut guard = cache.lock().map_err(|_| "TLS 身份状态锁定失败".to_string())?;
    if let Some(id) = guard.as_ref() { return Ok(id.clone()); }
    let path = remote_tls_file().ok_or_else(|| "取不到本机数据目录，无法保存 TLS 证书".to_string())?;
    restrict_sensitive_path(&path);
    let loaded = std::fs::read_to_string(&path).ok().and_then(|text| {
        let v: serde_json::Value = serde_json::from_str(&text).ok()?;
        let cert = base64::engine::general_purpose::STANDARD
            .decode(v.get("certB64")?.as_str()?).ok()?;
        let key = base64::engine::general_purpose::STANDARD
            .decode(v.get("keyB64")?.as_str()?).ok()?;
        let fp = v.get("fingerprint")?.as_str()?.to_string();
        if hex_encode(&sha256_bytes(&cert)) != fp { return None; }
        remote_tls_build(cert, key).ok()
    });
    let identity = match loaded {
        Some(id) => id,
        None => {
            let (cert, key) = remote_tls_generate_cert()?;
            let id = remote_tls_build(cert.clone(), key.clone())?;
            let record = serde_json::json!({
                "v": 1,
                "certB64": base64::engine::general_purpose::STANDARD.encode(&cert),
                "keyB64": base64::engine::general_purpose::STANDARD.encode(&key),
                "fingerprint": id.fingerprint,
                "createdAt": SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0),
            }).to_string();
            write_sensitive_file_atomic(&path, &record)?;
            id
        }
    };
    let arc = std::sync::Arc::new(identity);
    *guard = Some(arc.clone());
    Ok(arc)
}

/// 本机 TLS 证书指纹（设置卡展示 + 配对信封下发给手机钉扎）
#[tauri::command]
pub(crate) fn remote_tls_fingerprint() -> Result<String, String> {
    Ok(remote_tls_identity()?.fingerprint.clone())
}


/// rustls Server/Client 连接的统一面（ConnectionCommon 的 Deref 目标
/// 按 Side 分型，泛型 bound 写不顺，用小 trait 收口泵与握手需要的面）
pub(crate) trait TlsConnLike: Send {
    fn is_handshaking(&self) -> bool;
    fn wants_read(&self) -> bool;
    fn wants_write(&self) -> bool;
    fn read_tls(&mut self, rd: &mut dyn std::io::Read) -> std::io::Result<usize>;
    fn write_tls(&mut self, wr: &mut dyn std::io::Write) -> std::io::Result<usize>;
    fn process_new_packets(&mut self) -> Result<(), rustls::Error>;
    fn read_plain(&mut self, buf: &mut [u8]) -> std::io::Result<usize>;
    fn write_plain(&mut self, buf: &[u8]) -> std::io::Result<()>;
    fn send_close_notify(&mut self);
}
macro_rules! impl_tls_conn_like {
    ($t:ty) => {
        impl TlsConnLike for $t {
            fn is_handshaking(&self) -> bool { (**self).is_handshaking() }
            fn wants_read(&self) -> bool { (**self).wants_read() }
            fn wants_write(&self) -> bool { (**self).wants_write() }
            fn read_tls(&mut self, rd: &mut dyn std::io::Read) -> std::io::Result<usize> { (**self).read_tls(rd) }
            fn write_tls(&mut self, wr: &mut dyn std::io::Write) -> std::io::Result<usize> { (**self).write_tls(wr) }
            fn process_new_packets(&mut self) -> Result<(), rustls::Error> {
                (**self).process_new_packets().map(|_| ())
            }
            fn read_plain(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
                use std::io::Read as _;
                (**self).reader().read(buf)
            }
            fn write_plain(&mut self, buf: &[u8]) -> std::io::Result<()> {
                use std::io::Write as _;
                (**self).writer().write_all(buf)
            }
            fn send_close_notify(&mut self) { (**self).send_close_notify() }
        }
    };
}
impl_tls_conn_like!(rustls::ServerConnection);
impl_tls_conn_like!(rustls::ClientConnection);

// ---------- TLS 双工流 ----------
// rustls 连接不能 try_clone，而帧通道是读/写双线程共用一条连接。
// TlsDuplex 用一条泵线程独占 rustls 连接，对外提供可克隆的
// Read/Write 句柄（通道转发明文），帧通道/消息处理代码零改动。
// 背压：有界通道，写满阻塞（与 socket 语义一致），读侧积压封顶后
// 泵停读、TCP 窗口自然收紧。
pub(crate) struct TlsDuplex {
    pub(crate) read_rx: std::sync::Arc<std::sync::Mutex<std::sync::mpsc::Receiver<Vec<u8>>>>,
    pub(crate) read_buf: std::sync::Arc<std::sync::Mutex<(Vec<u8>, usize)>>,
    pub(crate) write_tx: std::sync::Arc<std::sync::Mutex<Option<std::sync::mpsc::SyncSender<Vec<u8>>>>>,
    pub(crate) read_timeout: std::sync::Arc<std::sync::Mutex<Option<std::time::Duration>>>,
    /// 底层 socket 句柄（只用于设 nodelay/写超时），Arc 共享给克隆体
    pub(crate) sock: std::sync::Arc<std::net::TcpStream>,
}

pub(crate) fn tls_pump<C: TlsConnLike>(mut conn: C, mut sock: std::net::TcpStream,
               write_rx: std::sync::mpsc::Receiver<Vec<u8>>,
               read_tx: std::sync::mpsc::SyncSender<Vec<u8>>) {
    let _ = sock.set_nonblocking(true);
    let mut write_open = true;
    let mut read_open = true;
    loop {
        let mut progressed = false;
        // 明文上行 → rustls → socket
        if write_open {
            loop {
                match write_rx.try_recv() {
                    Ok(chunk) => {
                        progressed = true;
                        if conn.write_plain(&chunk).is_err() { write_open = false; break; }
                    }
                    Err(std::sync::mpsc::TryRecvError::Empty) => break,
                    Err(std::sync::mpsc::TryRecvError::Disconnected) => { write_open = false; break; }
                }
            }
        }
        while conn.wants_write() {
            match conn.write_tls(&mut sock) {
                Ok(0) => break,
                Ok(_) => progressed = true,
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(_) => { read_open = false; write_open = false; break; }
            }
        }
        // socket → rustls → 明文下行
        if read_open {
            match conn.read_tls(&mut sock) {
                Ok(0) => { read_open = false; }
                Ok(_) => {
                    progressed = true;
                    if conn.process_new_packets().is_err() { read_open = false; }
                    loop {
                        let mut buf = vec![0u8; 32768];
                        match conn.read_plain(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => {
                                buf.truncate(n);
                                if read_tx.send(buf).is_err() { read_open = false; break; }
                            }
                            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                            Err(_) => { read_open = false; break; }
                        }
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
                Err(_) => { read_open = false; }
            }
        }
        if !write_open && !conn.wants_write() {
            // 本端写侧全部关闭：发 close_notify 后收尾（对端读到干净 EOF）
            conn.send_close_notify();
            let _ = sock.set_nonblocking(false);
            let _ = sock.set_write_timeout(Some(std::time::Duration::from_secs(3)));
            while conn.wants_write() {
                if conn.write_tls(&mut sock).is_err() { break; }
            }
            break;
        }
        if !read_open && !write_open { break; }
        if !progressed {
            std::thread::sleep(std::time::Duration::from_millis(2));
        }
    }
    let _ = sock.shutdown(std::net::Shutdown::Both);
}

impl Clone for TlsDuplex {
    fn clone(&self) -> Self {
        TlsDuplex {
            read_rx: self.read_rx.clone(),
            read_buf: self.read_buf.clone(),
            write_tx: self.write_tx.clone(),
            read_timeout: self.read_timeout.clone(),
            sock: self.sock.clone(),
        }
    }
}

impl TlsDuplex {
    pub(crate) fn spawn<C: TlsConnLike + 'static>(conn: C, sock: std::net::TcpStream) -> std::io::Result<TlsDuplex> {
        let (write_tx, write_rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(64);
        let (read_tx, read_rx) = std::sync::mpsc::sync_channel::<Vec<u8>>(128);
        let sock_clone = sock.try_clone()?;
        std::thread::spawn(move || tls_pump(conn, sock, write_rx, read_tx));
        Ok(TlsDuplex {
            read_rx: std::sync::Arc::new(std::sync::Mutex::new(read_rx)),
            read_buf: std::sync::Arc::new(std::sync::Mutex::new((Vec::new(), 0))),
            write_tx: std::sync::Arc::new(std::sync::Mutex::new(Some(write_tx))),
            read_timeout: std::sync::Arc::new(std::sync::Mutex::new(None)),
            sock: std::sync::Arc::new(sock_clone),
        })
    }
    pub(crate) fn shutdown(&self) {
        if let Ok(mut tx) = self.write_tx.lock() { *tx = None; }
    }
}

impl std::io::Read for TlsDuplex {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        {
            let mut buf = self.read_buf.lock().unwrap_or_else(|e| e.into_inner());
            if buf.1 < buf.0.len() {
                let n = (buf.0.len() - buf.1).min(out.len());
                out[..n].copy_from_slice(&buf.0[buf.1..buf.1 + n]);
                buf.1 += n;
                if buf.1 >= buf.0.len() { buf.0.clear(); buf.1 = 0; }
                return Ok(n);
            }
        }
        let timeout = self.read_timeout.lock().map(|g| *g).unwrap_or(None);
        let rx = self.read_rx.lock().unwrap_or_else(|e| e.into_inner());
        let chunk = match timeout {
            Some(d) => match rx.recv_timeout(d) {
                Ok(c) => c,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    return Err(std::io::Error::new(std::io::ErrorKind::TimedOut, "TLS 读超时"));
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return Ok(0),
            },
            None => match rx.recv() {
                Ok(c) => c,
                Err(_) => return Ok(0),
            },
        };
        let n = chunk.len().min(out.len());
        out[..n].copy_from_slice(&chunk[..n]);
        if n < chunk.len() {
            let mut buf = self.read_buf.lock().unwrap_or_else(|e| e.into_inner());
            buf.0 = chunk;
            buf.1 = n;
        }
        Ok(n)
    }
}

impl std::io::Write for TlsDuplex {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        let tx = {
            let guard = self.write_tx.lock().unwrap_or_else(|e| e.into_inner());
            guard.clone()
        };
        match tx {
            Some(tx) => tx.send(data.to_vec())
                .map(|_| data.len())
                .map_err(|_| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "TLS 连接已关闭")),
            None => Err(std::io::Error::new(std::io::ErrorKind::BrokenPipe, "TLS 连接已关闭")),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) } // 泵线程即时写出
}

/// 远程连接流：明文（旧版兼容）或 TLS（711 起新版默认），
/// 接口与 TcpStream 对齐（try_clone/超时/shutdown），上层零感知。
pub(crate) enum RemoteStream {
    Plain(std::net::TcpStream),
    Tls(TlsDuplex),
}

impl RemoteStream {
    pub(crate) fn try_clone(&self) -> std::io::Result<RemoteStream> {
        match self {
            RemoteStream::Plain(s) => Ok(RemoteStream::Plain(s.try_clone()?)),
            RemoteStream::Tls(t) => Ok(RemoteStream::Tls(t.clone())),
        }
    }
    pub(crate) fn set_read_timeout(&self, d: Option<std::time::Duration>) -> std::io::Result<()> {
        match self {
            RemoteStream::Plain(s) => s.set_read_timeout(d),
            RemoteStream::Tls(t) => {
                if let Ok(mut g) = t.read_timeout.lock() { *g = d; }
                Ok(())
            }
        }
    }
    pub(crate) fn set_write_timeout(&self, d: Option<std::time::Duration>) -> std::io::Result<()> {
        match self {
            RemoteStream::Plain(s) => s.set_write_timeout(d),
            RemoteStream::Tls(t) => t.sock.set_write_timeout(d),
        }
    }
    pub(crate) fn set_nodelay(&self, v: bool) -> std::io::Result<()> {
        match self {
            RemoteStream::Plain(s) => s.set_nodelay(v),
            RemoteStream::Tls(t) => t.sock.set_nodelay(v),
        }
    }
    pub(crate) fn shutdown(&self, how: std::net::Shutdown) -> std::io::Result<()> {
        match self {
            RemoteStream::Plain(s) => s.shutdown(how),
            RemoteStream::Tls(t) => { t.shutdown(); Ok(()) }
        }
    }
}

impl std::io::Read for RemoteStream {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            RemoteStream::Plain(s) => s.read(buf),
            RemoteStream::Tls(t) => t.read(buf),
        }
    }
}
impl std::io::Write for RemoteStream {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        match self {
            RemoteStream::Plain(s) => s.write(buf),
            RemoteStream::Tls(t) => t.write(buf),
        }
    }
    fn flush(&mut self) -> std::io::Result<()> {
        match self {
            RemoteStream::Plain(s) => s.flush(),
            RemoteStream::Tls(t) => t.flush(),
        }
    }
}

/// 同步驱动 rustls 握手（socket 已设超时）；完成后再交泵线程
pub(crate) fn tls_handshake<C: TlsConnLike>(conn: &mut C, sock: &mut std::net::TcpStream) -> Result<(), String> {
    while conn.is_handshaking() {
        if conn.wants_write() {
            conn.write_tls(sock).map_err(|e| format!("TLS 握手写失败：{}", e))?;
        }
        if conn.wants_read() {
            match conn.read_tls(sock) {
                Ok(0) => return Err("TLS 握手时对端关闭连接".to_string()),
                Ok(_) => { conn.process_new_packets().map_err(|e| format!("TLS 握手失败：{}", e))?; }
                Err(e) => return Err(format!("TLS 握手读失败：{}", e)),
            }
        }
    }
    // 握手尾包（session ticket 等）尽量发出
    while conn.wants_write() {
        if conn.write_tls(sock).is_err() { break; }
    }
    Ok(())
}

/// 指纹钉扎校验器（桌面作主控连对端）：expected 有值必须相等；
/// 无值时捕获指纹供首次信任（TOFU）后落盘钉扎。签名校验走 ring
/// 标准算法，绝不无条件放行——只有证书身份锚从 CA 换成指纹。
#[derive(Debug)]
pub(crate) struct PinVerifier {
    pub(crate) expected: Option<String>,
    pub(crate) captured: std::sync::Arc<std::sync::Mutex<Option<String>>>,
}

impl rustls::client::danger::ServerCertVerifier for PinVerifier {
    fn verify_server_cert(
        &self,
        end_entity: &rustls::pki_types::CertificateDer<'_>,
        _intermediates: &[rustls::pki_types::CertificateDer<'_>],
        _server_name: &rustls::pki_types::ServerName<'_>,
        _ocsp_response: &[u8],
        _now: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        let fp = hex_encode(&sha256_bytes(end_entity.as_ref()));
        if let Ok(mut g) = self.captured.lock() { *g = Some(fp.clone()); }
        match &self.expected {
            Some(want) if *want != fp => Err(rustls::Error::General(
                "TLS_PIN_MISMATCH: 对端证书指纹与已钉扎的不一致".to_string(),
            )),
            _ => Ok(rustls::client::danger::ServerCertVerified::assertion()),
        }
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            message, cert, dss,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            message, cert, dss,
            &rustls::crypto::ring::default_provider().signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        rustls::crypto::ring::default_provider()
            .signature_verification_algorithms
            .supported_schemes()
    }
}

/// 明文是否放行（纯函数，单测覆盖）：TLS 永远放行；明文只在
/// allow_plain 开着且该设备从未经 TLS 鉴权（未闩锁）时放行。
pub(crate) fn remote_plain_allowed(allow_plain: bool, device_tls_seen: bool, via_tls: bool) -> bool {
    via_tls || (allow_plain && !device_tls_seen)
}

#[cfg(test)]
mod remote_tls_tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn generated_cert_shape_and_fingerprint() {
        let (cert, key) = remote_tls_generate_cert().expect("生成证书");
        assert_eq!(cert[0], 0x30, "证书应为 DER SEQUENCE");
        assert!(cert.windows(13).any(|w| w == b"ai-cube.local"), "SAN 应含 ai-cube.local");
        let id = remote_tls_build(cert.clone(), key).expect("构建 TLS 配置");
        assert_eq!(id.fingerprint, hex_encode(&sha256_bytes(&cert)));
        assert_eq!(id.fingerprint.len(), 64);
    }

    #[test]
    fn generalized_time_known_value() {
        // 2026-12-23T00:00:00Z = 1797984000
        let der = der_generalized_time(1_797_984_000);
        assert_eq!(&der[2..], b"20261223000000Z");
    }

    #[test]
    fn plain_latch_decision() {
        assert!(remote_plain_allowed(false, true, true));
        assert!(remote_plain_allowed(true, false, false));
        assert!(!remote_plain_allowed(true, true, false), "已闩锁设备明文必须拒绝");
        assert!(!remote_plain_allowed(false, false, false));
    }

    /// 真握手回环：自签证书 + 指纹钉扎客户端 + TlsDuplex 双向收发，
    /// 钉错指纹必须握手失败（不全局信任自签的证据）。
    #[test]
    fn tls_duplex_loopback_pinned() {
        crate::mail_imap::ensure_crypto_provider();
        let (cert, key) = remote_tls_generate_cert().expect("生成证书");
        let fp = hex_encode(&sha256_bytes(&cert));
        let identity = remote_tls_build(cert, key).expect("构建配置");
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("监听");
        let addr = listener.local_addr().unwrap();
        let server_config = identity.server_config.clone();
        let server = std::thread::spawn(move || {
            let (mut sock, _) = listener.accept().expect("accept");
            sock.set_read_timeout(Some(std::time::Duration::from_secs(10))).ok();
            let mut conn = rustls::ServerConnection::new(server_config).expect("server conn");
            tls_handshake(&mut conn, &mut sock).expect("server 握手");
            let mut duplex = TlsDuplex::spawn(conn, sock).expect("duplex");
            let mut buf = [0u8; 5];
            duplex.read_exact(&mut buf).expect("server 读");
            assert_eq!(&buf, b"hello");
            duplex.write_all(b"world").expect("server 写");
            duplex.flush().ok();
            std::thread::sleep(std::time::Duration::from_millis(200));
        });
        // 钉对指纹：通
        let captured = std::sync::Arc::new(std::sync::Mutex::new(None));
        let config = rustls::ClientConfig::builder()
            .dangerous()
            .with_custom_certificate_verifier(std::sync::Arc::new(PinVerifier {
                expected: Some(fp.clone()), captured: captured.clone(),
            }))
            .with_no_client_auth();
        let mut sock = std::net::TcpStream::connect(addr).expect("connect");
        sock.set_read_timeout(Some(std::time::Duration::from_secs(10))).ok();
        let name = rustls::pki_types::ServerName::try_from("ai-cube.local").unwrap();
        let mut conn = rustls::ClientConnection::new(std::sync::Arc::new(config), name).expect("client conn");
        tls_handshake(&mut conn, &mut sock).expect("client 握手（钉对指纹）");
        assert_eq!(captured.lock().unwrap().as_deref(), Some(fp.as_str()));
        let mut duplex = TlsDuplex::spawn(conn, sock).expect("client duplex");
        duplex.write_all(b"hello").expect("client 写");
        let mut buf = [0u8; 5];
        duplex.read_exact(&mut buf).expect("client 读");
        assert_eq!(&buf, b"world");
        drop(duplex);
        server.join().expect("server 线程");
    }

    #[test]
    fn tls_pin_mismatch_rejected() {
        crate::mail_imap::ensure_crypto_provider();
        let (cert, key) = remote_tls_generate_cert().expect("生成证书");
        let identity = remote_tls_build(cert, key).expect("构建配置");
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("监听");
        let addr = listener.local_addr().unwrap();
        let server_config = identity.server_config.clone();
        let server = std::thread::spawn(move || {
            if let Ok((mut sock, _)) = listener.accept() {
                sock.set_read_timeout(Some(std::time::Duration::from_secs(10))).ok();
                if let Ok(mut conn) = rustls::ServerConnection::new(server_config) {
                    let _ = tls_handshake(&mut conn, &mut sock);
                }
            }
        });
        let config = rustls::ClientConfig::builder()
            .dangerous()
            .with_custom_certificate_verifier(std::sync::Arc::new(PinVerifier {
                expected: Some("00".repeat(32)),
                captured: std::sync::Arc::new(std::sync::Mutex::new(None)),
            }))
            .with_no_client_auth();
        let mut sock = std::net::TcpStream::connect(addr).expect("connect");
        sock.set_read_timeout(Some(std::time::Duration::from_secs(10))).ok();
        let name = rustls::pki_types::ServerName::try_from("ai-cube.local").unwrap();
        let mut conn = rustls::ClientConnection::new(std::sync::Arc::new(config), name).expect("client conn");
        assert!(tls_handshake(&mut conn, &mut sock).is_err(), "钉错指纹必须拒绝");
        drop(sock);
        server.join().expect("server 线程");
    }
}

