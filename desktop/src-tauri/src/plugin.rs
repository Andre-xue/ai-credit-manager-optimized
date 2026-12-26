// v0.1.714 DUP-04 大文件拆分：插件系统（网络代理、面板文档、桌面进程插件）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ---------------- 插件系统（v0.1.264）：网络代理 + 桌面进程插件 ----------------

/// IP 直连专用的钉址客户端（v0.1.561）：与 shared_provider_client 同口径
/// （UA/120 秒/禁重定向），仅多一条 resolve 把指定域名钉到指定 IP——连接走
/// IP，TLS 的 SNI 与证书校验仍按 URL 域名（reqwest resolve 的既定语义）。
/// 按 (域名, IP, 端口) 缓存，避免直连模式下每次请求重建客户端丢连接池。
pub(crate) fn pinned_direct_client(host: &str, ip: std::net::IpAddr, port: u16) -> Result<reqwest::Client, String> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, reqwest::Client>>> = std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
    let key = format!("{}|{}|{}", host, ip, port);
    if let Ok(g) = cache.lock() {
        if let Some(c) = g.get(&key) { return Ok(c.clone()); }
    }
    let client = reqwest::Client::builder()
        .user_agent("ai-credit-manager/0.1")
        .timeout(std::time::Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::none())
        .resolve(host, std::net::SocketAddr::new(ip, port))
        .build()
        .map_err(|e| format!("直连客户端初始化失败：{}", e))?;
    if let Ok(mut g) = cache.lock() { g.insert(key, client.clone()); }
    Ok(client)
}


/// 719：reqwest 错误原文带完整 URL+查询参数（device_id/fp 等）糊脸。
/// 剥掉查询串只留主机路径，并带上 source 链的真实原因（超时/连接/TLS），
/// 前端 networkError 再分类人话化。
pub(crate) fn reqwest_error_text(e: &reqwest::Error, url: &str) -> String {
    let safe_url = url.split(['?', '#']).next().unwrap_or(url);
    let mut msg = e.to_string();
    if !url.is_empty() { msg = msg.replace(url, safe_url); }
    // reqwest Display 里 url 段可能已被规范化，再兜底剥一遍查询串
    if let Some(q) = msg.find('?') {
        if msg[..q].contains("http") {
            let tail: String = msg[q..].chars().skip_while(|c| !matches!(c, ')' | ' ' | ':')).collect();
            msg = format!("{}{}", &msg[..q], tail);
        }
    }
    let mut src = std::error::Error::source(e);
    let mut causes = Vec::new();
    while let Some(c) = src {
        causes.push(c.to_string());
        src = c.source();
        if causes.len() >= 3 { break; }
    }
    if causes.is_empty() { format!("请求失败：{}", msg) }
    else { format!("请求失败：{}（{}）", msg, causes.join(" / ")) }
}

/// 插件网络代理：URL 先过 SSRF 校验（validate_proxy_url）；具体域名白名单在 TS 宿主侧
/// 按插件清单校验。与 call_provider_api 不同：不强制 Bearer 头、不要求成功状态码，
/// 状态码与响应体原样回传给插件自行判断。
#[tauri::command]
pub(crate) async fn plugin_http(url: String, method: String, headers_json: Option<String>, body: Option<String>, allow_remote_http: Option<bool>, timeout_ms: Option<u64>, resolve_ip: Option<String>) -> Result<String, String> {
    // allow_remote_http 仅 WebDAV 同步在用户显式开启「允许 http（自建服务器）」时传 true：
    // 放行远程 http 且跳过其 DNS 解析校验（自建服务器可能就在局域网内，用户自担明文风险）；
    // 不传/传 false 时与原行为完全一致，https 的解析校验不受影响。
    let allow_http = allow_remote_http.unwrap_or(false);
    let parsed = validate_proxy_url_opts(&url, allow_http)?;
    // IP 直连兜底（v0.1.561）：前端兜底编排（directFallback）经 DoH 解析出真实
    // IP 后传 resolve_ip，把域名钉到该 IP 直连（代理软件按域名甩节点的场景）。
    // 钉住的 IP 必须是真公网地址：is_public_ip 之外再叠 is_internal_ip 与
    // 198.18/15（fake-IP 段，直连它没有意义）双重拒绝，防被污染的解析结果
    // 把流量钉到局域网/保留目标。带 resolve_ip 时跳过域名解析校验——要校验
    // 的正是系统 DNS，而它就是被代理污染的那一环；IP 本身已单独验过公网性。
    let resolve_target: Option<(String, std::net::IpAddr)> = match resolve_ip.as_deref().map(str::trim) {
        Some(s) if !s.is_empty() => {
            let ip: std::net::IpAddr = s.parse().map_err(|_| "直连 IP 格式不对".to_string())?;
            let benchmark = match ip { std::net::IpAddr::V4(v) => { let o = v.octets(); o[0] == 198 && (o[1] == 18 || o[1] == 19) }, std::net::IpAddr::V6(_) => false };
            if !is_public_ip(&ip) || is_internal_ip(&ip) || benchmark {
                return Err("直连 IP 不是公网地址，已拒绝".to_string());
            }
            let host = parsed.host_str().ok_or("URL 缺少主机名")?.to_string();
            Some((host, ip))
        }
        _ => None,
    };
    if resolve_target.is_none() && !(allow_http && parsed.scheme() == "http") {
        validate_resolved_public(&parsed).await?;
    }
    let url = parsed.to_string();
    let m = method.to_uppercase();
    let parsed_method = reqwest::Method::from_bytes(m.as_bytes())
        .map_err(|_| format!("不支持的请求方法：{}", m))?;
    // 已禁用重定向，避免 302 跳内网绕过 SSRF 校验（钉址客户端同口径）
    let client = match &resolve_target {
        Some((host, ip)) => {
            let port = parsed.port_or_known_default().ok_or("URL 缺少端口")?;
            pinned_direct_client(host, *ip, port)?
        }
        None => shared_provider_client().clone(),
    };
    let mut req = client.request(parsed_method, &url);
    if let Some(hj) = headers_json.as_deref() {
        if let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(hj) {
            for (k, v) in map {
                if let Some(s) = v.as_str() { req = req.header(k, s); }
            }
        }
    }
    if let Some(b) = body { req = req.body(b); }
    // 可选单请求超时（v0.1.560）：共享客户端的全局超时是 120 秒，对登录这类
    // 交互请求太长——账号客户端传 15 秒，超时由 reqwest 掐断并报错，前端再
    // 人话化。不传的调用方（WebDAV 同步等）行为与原先完全一致。
    if let Some(ms) = timeout_ms { req = req.timeout(std::time::Duration::from_millis(ms)); }
    let resp = req.send().await.map_err(|e| reqwest_error_text(&e, &url))?;
    let status = resp.status().as_u16();
    let mut headers_map = serde_json::Map::new();
    for (k, v) in resp.headers().iter() {
        if let Ok(s) = v.to_str() {
            // v0.1.648：同名响应头（如多个 Set-Cookie）合并保留，旧版 insert 覆盖
            // 只剩最后一个，Marvis 换票的 openid/accesstoken 被丢、登录必失败
            match headers_map.get_mut(k.as_str()) {
                Some(serde_json::Value::String(prev)) => { prev.push_str(", "); prev.push_str(s); }
                _ => { headers_map.insert(k.as_str().to_string(), serde_json::Value::String(s.to_string())); }
            }
        }
    }
    let text = resp.text().await.map_err(|e| format!("读取响应失败：{}", e))?;
    Ok(serde_json::json!({ "status": status, "body": text, "headers": headers_map }).to_string())
}

/// 二进制安全版网络代理（v0.1.459，邮箱 Graph 通道取原始 MIME 用）：与 plugin_http
/// 同样的 SSRF 校验与不跟随重定向口径，区别只有响应体按字节读、base64 回传——
/// plugin_http 的 resp.text() 是 UTF-8 有损解码，会把原始 MIME 里的 8bit 字节
/// （GBK 正文、二进制附件）弄坏，Graph 的 /messages/{id}/$value 必须走这条。
#[tauri::command]
pub(crate) async fn plugin_http_b64(url: String, method: String, headers_json: Option<String>, body: Option<String>) -> Result<String, String> {
    let parsed = validate_proxy_url_opts(&url, false)?;
    validate_resolved_public(&parsed).await?;
    let url = parsed.to_string();
    let m = method.to_uppercase();
    let parsed_method = reqwest::Method::from_bytes(m.as_bytes())
        .map_err(|_| format!("不支持的请求方法：{}", m))?;
    let client = shared_provider_client(); // 与 plugin_http 一致：禁用重定向
    let mut req = client.request(parsed_method, &url);
    if let Some(hj) = headers_json.as_deref() {
        if let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(hj) {
            for (k, v) in map {
                if let Some(s) = v.as_str() { req = req.header(k, s); }
            }
        }
    }
    if let Some(b) = body { req = req.body(b); }
    let resp = req.send().await.map_err(|e| reqwest_error_text(&e, &url))?;
    let status = resp.status().as_u16();
    let mut headers_map = serde_json::Map::new();
    for (k, v) in resp.headers().iter() {
        if let Ok(s) = v.to_str() {
            // v0.1.648：同名响应头（如多个 Set-Cookie）合并保留，旧版 insert 覆盖
            // 只剩最后一个，Marvis 换票的 openid/accesstoken 被丢、登录必失败
            match headers_map.get_mut(k.as_str()) {
                Some(serde_json::Value::String(prev)) => { prev.push_str(", "); prev.push_str(s); }
                _ => { headers_map.insert(k.as_str().to_string(), serde_json::Value::String(s.to_string())); }
            }
        }
    }
    let bytes = resp.bytes().await.map_err(|e| format!("读取响应失败：{}", e))?;
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(serde_json::json!({ "status": status, "bodyBase64": b64, "headers": headers_map }).to_string())
}

/// 媒体探测取正文（v0.1.411）：供看剧源体检真验流用——拉 m3u8 播放列表验分片。
/// 与 plugin_http 的区别：校验用 validate_media_url（公网 http(s) 都放行，
/// 只拦本机/内网/保留字面地址），因为直播流地址大多是 http；plugin_http 的
/// 「http 仅限本机」会把七成流地址直接拒掉（iptv-org cn.m3u 里 108/151 是 http）。
/// 同样过 validate_resolved_public（DNS 解析到内网即拒）、同样禁用重定向
/// （302 跳转由 TS 侧手动跟，每跳重新过校验）；正文分块读、封顶 256KB
/// （播放列表很小），防误指大文件拖垮内存。
#[tauri::command]
pub(crate) async fn plugin_http_media(url: String, headers_json: Option<String>, max_bytes: Option<usize>) -> Result<String, String> {
    // v0.1.710（SEC-15）：桌面 CSP 收敛后自定义播放列表也走本通道，
    // 封顶可由调用方放大（默认仍 256KB 验流口径，上限 16MB 防拖垮内存）。
    let cap = max_bytes.unwrap_or(256 * 1024).clamp(1024, 16 * 1024 * 1024);
    let parsed = validate_media_url(&url)?;
    validate_resolved_public(&parsed).await?;
    let url = parsed.to_string();
    let client = shared_provider_client();
    let mut req = client.request(reqwest::Method::GET, &url);
    if let Some(hj) = headers_json.as_deref() {
        if let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(hj) {
            for (k, v) in map {
                if let Some(s) = v.as_str() { req = req.header(k, s); }
            }
        }
    }
    let mut resp = req.send().await.map_err(|e| reqwest_error_text(&e, &url))?;
    let status = resp.status().as_u16();
    let mut headers_map = serde_json::Map::new();
    for (k, v) in resp.headers().iter() {
        if let Ok(s) = v.to_str() {
            // v0.1.648：同名响应头（如多个 Set-Cookie）合并保留，旧版 insert 覆盖
            // 只剩最后一个，Marvis 换票的 openid/accesstoken 被丢、登录必失败
            match headers_map.get_mut(k.as_str()) {
                Some(serde_json::Value::String(prev)) => { prev.push_str(", "); prev.push_str(s); }
                _ => { headers_map.insert(k.as_str().to_string(), serde_json::Value::String(s.to_string())); }
            }
        }
    }
    let mut buf: Vec<u8> = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                buf.extend_from_slice(&chunk);
                if buf.len() >= cap { buf.truncate(cap); break; }
            }
            Ok(None) => break,
            Err(e) => return Err(format!("读取响应失败：{}", e)),
        }
    }
    let text = String::from_utf8_lossy(&buf).into_owned();
    Ok(serde_json::json!({ "status": status, "body": text, "headers": headers_map }).to_string())
}

// ---------------- 插件面板文档服务（v0.1.284） ----------------
// 真因记录：主窗口 CSP 是 script-src 'self'，srcdoc 子文档按规范继承嵌入方 CSP，
// 插件面板的内联脚本（桥 + 插件代码）在桌面端全被拦截——面板 HTML 能显示、点击毫无反应（v0.1.264 起）。
// 改法：面板 HTML 先经 plugin_frame_put 暂存，再让 iframe 加载自定义协议 acmplugin:// 的独立文档，
// 该文档带自己的 CSP 响应头（只放行内联脚本/样式，直连网络全禁，能力照旧走宿主 RPC）；
// iframe 的 sandbox="allow-scripts"（无 allow-same-origin）不变，插件与宿主依然不同源。
pub(crate) fn plugin_frames() -> &'static std::sync::Mutex<std::collections::HashMap<String, String>> {
    static FRAMES: OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> = OnceLock::new();
    FRAMES.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

#[tauri::command]
pub(crate) fn plugin_frame_put(id: String, html: String) -> Result<(), String> {
    if html.len() > 5_000_000 { return Err("插件面板文档过大".into()) }
    plugin_frames().lock().map_err(|_| "面板表锁定失败".to_string())?.insert(id, html);
    Ok(())
}

#[tauri::command]
pub(crate) fn plugin_frame_remove(id: String) -> Result<(), String> {
    plugin_frames().lock().map_err(|_| "面板表锁定失败".to_string())?.remove(&id);
    Ok(())
}

pub(crate) fn plugin_frame_response(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let id = request.uri().path().rsplit('/').next().unwrap_or("").to_string();
    let html = plugin_frames().lock().ok()
        .and_then(|m| m.get(&id).cloned())
        .unwrap_or_else(|| "<!doctype html><html><body></body></html>".to_string());
    tauri::http::Response::builder()
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https:; media-src data: blob: https:; font-src data:")
        .body(html.into_bytes())
        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

/// 桌面进程插件：用户在插件清单里声明的本地命令，由用户手动启动/停止；输出留最近 300 行。
pub(crate) struct PluginProc {
    pub(crate) child: std::process::Child,
    pub(crate) output: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
}

pub(crate) fn plugin_procs() -> &'static std::sync::Mutex<std::collections::HashMap<String, PluginProc>> {
    static PROCS: OnceLock<std::sync::Mutex<std::collections::HashMap<String, PluginProc>>> = OnceLock::new();
    PROCS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}


/// GUI 启动的 App 继承不到终端 PATH：Homebrew（/opt/homebrew/bin）与 ~/.local/bin 都不在内，
/// 裸命令名（uvx/npx）直接 spawn 会报 No such file or directory（v0.1.322，Ethan 实测 Fetch 连接失败）。
/// 这里解析命令到绝对路径（PATH + 常见 bin 目录），并给子进程一份补全后的 PATH，
/// 让 uvx/npx 再拉起的 python/node 子进程也找得到。
pub(crate) fn resolve_command(command: &str) -> (std::path::PathBuf, std::ffi::OsString) {
    let mut dirs: Vec<std::path::PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    #[cfg(unix)]
    {
        let mut extra = vec![
            std::path::PathBuf::from("/opt/homebrew/bin"),
            std::path::PathBuf::from("/usr/local/bin"),
        ];
        if let Some(home) = std::env::var_os("HOME") {
            extra.push(std::path::PathBuf::from(&home).join(".local/bin"));
            extra.push(std::path::PathBuf::from(&home).join(".cargo/bin"));
        }
        for d in extra.into_iter() {
            if !dirs.contains(&d) { dirs.insert(0, d); }
        }
    }
    let full_path = std::env::join_paths(&dirs).unwrap_or_default();
    let cmd_path = if command.contains('/') || command.contains('\\') {
        std::path::PathBuf::from(command)
    } else {
        dirs.iter().map(|d| d.join(command)).find(|cand| cand.is_file())
            .unwrap_or_else(|| std::path::PathBuf::from(command))
    };
    (cmd_path, full_path)
}

/// 进程插件可启动的命令白名单（v0.1.535 安全修复）：盘点依据——仓内无内置 process 型
/// 插件，插件编辑器界面明示 npx / uvx / node，python3 为 MCP/脚本型进程插件的常见运行时。
/// 注意：这是纵深防御不是沙箱——npx/uvx 本身能拉任意包，白名单只堵「manifest 被篡改后
/// 直接 spawn 任意系统命令（bash/curl/绝对路径）」这一层。plugin_process_start 权威执行，
/// 前端 plugins.ts 有同名单预检给人话报错。
pub(crate) const PLUGIN_PROCESS_ALLOWLIST: [&str; 4] = ["uvx", "npx", "node", "python3"];

pub(crate) fn plugin_process_command_allowed(command: &str) -> Result<(), String> {
    let cmd = command.trim();
    if cmd.is_empty() {
        return Err("插件进程命令为空，已拒绝启动".to_string());
    }
    if cmd.contains('/') || cmd.contains('\\') {
        return Err(format!(
            "插件进程命令「{}」带路径，已拒绝启动：只允许白名单内的裸命令名（{}）",
            command,
            PLUGIN_PROCESS_ALLOWLIST.join(" / ")
        ));
    }
    if !PLUGIN_PROCESS_ALLOWLIST.contains(&cmd) {
        return Err(format!(
            "插件进程命令「{}」不在允许名单内，已拒绝启动：仅允许 {}",
            command,
            PLUGIN_PROCESS_ALLOWLIST.join(" / ")
        ));
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn plugin_process_start(id: String, command: String, args: Vec<String>) -> Result<u32, String> {
    use std::process::{Command, Stdio};
    plugin_process_command_allowed(&command)?;
    let mut map = plugin_procs().lock().map_err(|_| "进程表锁定失败".to_string())?;
    let running = map.get_mut(&id)
        .map(|e| matches!(e.child.try_wait(), Ok(None)))
        .unwrap_or(false);
    if running { return Err("该插件进程已在运行".into()); }
    map.remove(&id);
    let (cmd_path, child_path) = resolve_command(command.trim());
    let mut child = Command::new(&cmd_path)
        .args(&args)
        .env("PATH", &child_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("启动失败：{}", e))?;
    let pid = child.id();
    let output = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    fn drain<R: std::io::Read + Send + 'static>(stream: R, buf: std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
        use std::io::{BufRead, BufReader};
        std::thread::spawn(move || {
            for line in BufReader::new(stream).lines() {
                match line {
                    Ok(l) => {
                        if let Ok(mut v) = buf.lock() {
                            v.push(l);
                            if v.len() > 300 { let excess = v.len() - 300; v.drain(0..excess); }
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }
    if let Some(out) = child.stdout.take() { drain(out, output.clone()); }
    if let Some(err) = child.stderr.take() { drain(err, output.clone()); }
    map.insert(id, PluginProc { child, output });
    Ok(pid)
}

#[tauri::command]
pub(crate) fn plugin_process_stop(id: String) -> Result<(), String> {
    let mut map = plugin_procs().lock().map_err(|_| "进程表锁定失败".to_string())?;
    if let Some(mut entry) = map.remove(&id) {
        let _ = entry.child.kill();
        let _ = entry.child.wait();
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn plugin_process_running(id: String) -> bool {
    let mut map = match plugin_procs().lock() { Ok(m) => m, Err(_) => return false };
    match map.get_mut(&id) {
        Some(entry) => matches!(entry.child.try_wait(), Ok(None)),
        None => false,
    }
}

#[tauri::command]
pub(crate) fn plugin_process_output(id: String) -> String {
    let map = match plugin_procs().lock() { Ok(m) => m, Err(_) => return String::new() };
    match map.get(&id) {
        Some(entry) => entry.output.lock().map(|v| v.join("\n")).unwrap_or_default(),
        None => String::new(),
    }
}


