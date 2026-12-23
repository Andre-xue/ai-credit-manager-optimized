#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::time::{SystemTime, UNIX_EPOCH};
use std::sync::OnceLock;

mod dlna;
mod identifier_migration;
pub mod mail_imap;
pub mod translator;

/// 进程级共享 HTTP Client：复用 TLS 连接池，避免每次调用重新握手（性能）。
/// v0.1.285 起禁用重定向：云端请求带会话令牌/自定义头，reqwest 跟随重定向时不会剥离
/// 自定义头，3xx 跳到内网/第三方会同时构成 SSRF 与凭据外泄面；官方端点本就不应重定向。
fn shared_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("ai-credit-manager/0.1")
            .timeout(std::time::Duration::from_secs(120))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("初始化 HTTP 客户端失败")
    })
}

fn shared_provider_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent("ai-credit-manager/0.1")
            .timeout(std::time::Duration::from_secs(120))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("初始化 API 代理客户端失败")
    })
}

/// 校验代理目标 URL，防止 SSRF 与 API Key 外泄。
/// - https：允许公网域名；字面量的内网/回环/链路本地/云元数据地址拒绝，
///   域名解析结果由 validate_resolved_public 在请求前另行校验（防解析到内网的域名）
/// - http：仅允许本机（localhost / 127.0.0.0/8 / ::1），供本地 Ollama 等模型使用；
///   allow_remote_http=true 时放行远程 http——仅供 WebDAV 同步在用户显式打开
///   「允许 http 地址（自建服务器）」开关后经 plugin_http 传入（v0.1.444），
///   其余一切调用方（含插件）不传该参数、行为不变。
fn validate_proxy_url(raw: &str) -> Result<reqwest::Url, String> {
    validate_proxy_url_opts(raw, false)
}

fn validate_proxy_url_opts(raw: &str, allow_remote_http: bool) -> Result<reqwest::Url, String> {
    let u = reqwest::Url::parse(raw).map_err(|_| "URL 格式不合法".to_string())?;
    let scheme = u.scheme();
    if scheme != "https" && scheme != "http" {
        return Err("仅允许 http(s) 协议".into())
    }
    let host = u.host_str().ok_or_else(|| "URL 缺少主机".to_string())?;
    // 本机判定必须基于解析后的 IP，禁止用 "127." 前缀匹配域名（127.0.0.1.evil.com 不是本机）
    let is_local = host == "localhost"
        || host.parse::<std::net::IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
        || host == "0.0.0.0";
    if scheme == "http" {
        if !is_local && !allow_remote_http {
            return Err("http 仅允许本机地址（localhost / 127.0.0.1 / ::1）".into())
        }
        return Ok(u)
    }
    // https：拒绝字面量的内网/保留地址（防止 https://127.0.0.1、169.254.169.254 等绕过）
    let ip_blocked = host.parse::<std::net::IpAddr>().map(|ip| !is_public_ip(&ip)).unwrap_or(false);
    if is_local || ip_blocked {
        return Err("不允许请求内网或本机地址".into())
    }
    Ok(u)
}

/// 媒体下载校验：官方接口在已鉴权响应里返回的临时文件地址专用（如 DashScope 合成
/// 音频的 OSS 链接，带签名、会过期、下载不携带任何凭据）。这类地址常是 http，
/// 不能套用通用代理的「http 仅限本机」规则；但仍拒绝内网/回环/保留字面地址防 SSRF。
fn validate_media_url(raw: &str) -> Result<reqwest::Url, String> {
    let u = reqwest::Url::parse(raw).map_err(|_| "URL 格式不合法".to_string())?;
    let scheme = u.scheme();
    if scheme != "https" && scheme != "http" {
        return Err("仅允许 http(s) 协议".into());
    }
    let host = u.host_str().ok_or_else(|| "URL 缺少主机".to_string())?;
    let is_local = host == "localhost"
        || host.parse::<std::net::IpAddr>().map(|ip| ip.is_loopback()).unwrap_or(false)
        || host == "0.0.0.0";
    let ip_blocked = host.parse::<std::net::IpAddr>().map(|ip| !is_public_ip(&ip)).unwrap_or(false);
    if is_local || ip_blocked {
        return Err("不允许请求内网或本机地址".into());
    }
    Ok(u)
}

/// 判断 IP 是否为公网地址（用于 SSRF 防护）
fn is_public_ip(ip: &std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            !(o[0] == 10
                || o[0] == 127
                || o[0] == 0
                || (o[0] == 169 && o[1] == 254)
                || (o[0] == 172 && (16..=31).contains(&o[1]))
                || (o[0] == 192 && o[1] == 168)
                || (o[0] == 100 && (64..=127).contains(&o[1]))
                // 注意：198.18.0.0/15（基准测试段）刻意不拦——Clash/Surge/sing-box 的
                // fake-IP 模式会把真实域名解析到该段，拦了会让这类用户的所有外网请求全灭
                // （v0.1.286 实测：汇率面板 RPC 被误杀）；该段也不可路由到局域网设备，非 SSRF 目标。
                || (o[0] == 192 && o[1] == 0 && o[2] == 0) // 192.0.0.0/24
                || (o[0] == 192 && o[1] == 0 && o[2] == 2) // 文档示例段 TEST-NET-1/2/3
                || (o[0] == 198 && o[1] == 51 && o[2] == 100)
                || (o[0] == 203 && o[1] == 0 && o[2] == 113)
                || (o[0] >= 224))
        }
        IpAddr::V6(v) => {
            let s = v.segments();
            !v.is_loopback() && !v.is_unspecified() && !v.is_multicast()
                && (s[0] & 0xffc0) != 0xfe80 // fe80::/10 链路本地
                && (s[0] & 0xfe00) != 0xfc00 // fc00::/7 ULA
                // 拒绝 IPv4 映射的内网地址
                && v.to_ipv4().map(|x| is_public_ip(&IpAddr::V4(x))).unwrap_or(true)
        }
    }
}

/// 对已通过 validate_proxy_url 的 URL 再做一次 DNS 解析校验：域名解析结果只要含任一
/// 明确的内网/本机地址（见 is_internal_ip）即拒绝（防 *.nip.io 式域名与静态重绑定
/// 把请求引到内网/云元数据）；特殊保留段不在此列，避免误杀 fake-IP 代理用户。
/// 说明：reqwest 发请求时会再次解析，校验与连接之间仍有极小的动态重绑定窗口，
/// 但静态解析到内网的域名（现实中的绝大多数情况）会被这里拦下（v0.1.285）。
async fn validate_resolved_public(u: &reqwest::Url) -> Result<(), String> {
    use std::net::ToSocketAddrs;
    let host = match u.host_str() { Some(h) => h.to_string(), None => return Ok(()) };
    if host == "localhost" || host.parse::<std::net::IpAddr>().is_ok() { return Ok(()) }
    let port = u.port().unwrap_or(if u.scheme() == "http" { 80 } else { 443 });
    let addrs: Vec<std::net::SocketAddr> = (host.as_str(), port).to_socket_addrs()
        .map_err(|_| "域名解析失败".to_string())?.collect();
    if addrs.is_empty() { return Err("域名无有效解析结果".into()) }
    if addrs.iter().any(|a| is_internal_ip(&a.ip())) {
        return Err("域名解析到内网或保留地址，已拒绝".into())
    }
    Ok(())
}

/// DNS 解析结果专用判定：是否为「明确的内网/本机目标」（回环、RFC1918 私有段、
/// 链路本地含云元数据段、ULA、组播）。与 is_public_ip 的区别：解析校验只拦这些
/// 真正能到达局域网/本机/元数据的地址——fake-IP 代理（Clash/Surge/sing-box）会把
/// 所有真实域名解析到 198.18.0.0/15 等特殊段、连接由用户自己的代理接管，
/// 若按「非公网即拒绝」会把这类用户的全部外网请求误杀（v0.1.286 实测：
/// api.siliconflow.cn 与 open.er-api.com 在公共 DNS 均为正常公网 IP，
/// 在用户机器上被本地代理改写解析后遭误拒，模型拉取与汇率面板同时中招）。
fn is_internal_ip(ip: &std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v) => {
            let o = v.octets();
            o[0] == 10
                || o[0] == 127
                || o[0] == 0
                || (o[0] == 169 && o[1] == 254)
                || (o[0] == 172 && (16..=31).contains(&o[1]))
                || (o[0] == 192 && o[1] == 168)
                || (o[0] >= 224)
        }
        IpAddr::V6(v) => {
            let s = v.segments();
            v.is_loopback() || v.is_unspecified() || v.is_multicast()
                || (s[0] & 0xffc0) == 0xfe80
                || (s[0] & 0xfe00) == 0xfc00
                || v.to_ipv4().map(|x| is_internal_ip(&IpAddr::V4(x))).unwrap_or(false)
        }
    }
}

/// 主机是否为本机/局域网地址（localhost、回环、私有段、链路本地、ULA；
/// 但云元数据段 169.254.0.0/16 永不视为本地服务）
fn is_local_host(host: &str) -> bool {
    if host == "localhost" { return true }
    match host.parse::<std::net::IpAddr>() {
        Ok(std::net::IpAddr::V4(v)) => {
            let o = v.octets();
            if o[0] == 169 && o[1] == 254 { return false }
            v.is_loopback() || o[0] == 10
                || (o[0] == 172 && (16..=31).contains(&o[1]))
                || (o[0] == 192 && o[1] == 168)
        }
        Ok(std::net::IpAddr::V6(v)) => {
            let s = v.segments();
            v.is_loopback()
                || (s[0] & 0xffc0) == 0xfe80
                || (s[0] & 0xfe00) == 0xfc00
                || v.to_ipv4().map(|x| is_local_host(&x.to_string())).unwrap_or(false)
        }
        Err(_) => false,
    }
}

/// 本地服务专用校验（ComfyUI / Ollama / LM Studio）：只允许 http(s) + 本机/局域网地址，
/// 拒绝公网域名与公网 IP——这类服务按定义就在用户自己的网络里（v0.1.285 SSRF 收口）。
fn validate_local_service_url(raw: &str) -> Result<String, String> {
    let u = reqwest::Url::parse(raw).map_err(|_| "URL 格式不合法".to_string())?;
    if u.scheme() != "https" && u.scheme() != "http" { return Err("仅允许 http(s) 协议".into()) }
    let host = u.host_str().ok_or_else(|| "URL 缺少主机".to_string())?;
    if !is_local_host(host) { return Err("本地服务地址只允许本机或局域网地址".into()) }
    Ok(u.to_string().trim_end_matches('/').to_string())
}

/// 通用服务地址校验（VoiceStudio 等用户自填端点）：本机/局域网走本地规则，公网走 validate_proxy_url。
fn validate_service_url(raw: &str) -> Result<String, String> {
    let u = reqwest::Url::parse(raw).map_err(|_| "URL 格式不合法".to_string())?;
    let host = u.host_str().ok_or_else(|| "URL 缺少主机".to_string())?;
    if is_local_host(host) {
        if u.scheme() != "https" && u.scheme() != "http" { return Err("仅允许 http(s) 协议".into()) }
        return Ok(u.to_string().trim_end_matches('/').to_string())
    }
    Ok(validate_proxy_url(raw)?.to_string().trim_end_matches('/').to_string())
}

/// 通用模型 API 代理：让「用自己 Key 调用」绕过桌面 CORS。
/// 安全约束：仅 http(s)，且拒绝内网/回环/保留地址（防止开放代理 SSRF 与 Key 外发）；
/// 不存储任何凭证，Key 仅用于本次请求头。生图/视频的异步任务也用此命令提交与轮询。
#[tauri::command]
async fn call_provider_api(url: String, api_key: String, body_json: String, method: String, headers_json: Option<String>) -> Result<String, String> {
    if api_key.trim().is_empty() { return Err("API Key 不能为空".into()) }
    let parsed = validate_proxy_url(&url)?;
    validate_resolved_public(&parsed).await?;
    let url = parsed.to_string();
    let m = method.to_uppercase();
    if m != "POST" && m != "GET" { return Err("仅支持 POST / GET".into()) }

    let client = shared_provider_client(); // 进程级复用；已禁用重定向，避免 302 到内网绕过 SSRF 校验

    let mut req = if m == "POST" {
        let parsed: serde_json::Value = serde_json::from_str(&body_json)
            .map_err(|e| format!("请求体不是合法 JSON：{}", e))?;
        // .json() 已自动设置 Content-Type: application/json。
        // 绝不可再手动 .header("Content-Type", ...) —— reqwest 的 header() 是「追加」语义，
        // 会产生两个 Content-Type 头（合并成 application/json, application/json），
        // DeepSeek 等严格网关会因此返回 415，而 GLM/Kimi 宽容只取第一个故正常。
        client.post(&url).json(&parsed)
    } else {
        client.get(&url)
    };
    // 只设 Authorization；Content-Type 由 .json() 唯一提供（GET 无需 Content-Type）。
    req = req.header("Authorization", format!("Bearer {}", api_key));
    // 附加业务头（如百炼视频的 X-DashScope-Async）：跳过 Authorization/Content-Type，避免覆盖与重复头。
    if let Some(hj) = headers_json.as_deref() {
        if let Ok(serde_json::Value::Object(map)) = serde_json::from_str::<serde_json::Value>(hj) {
            for (k, v) in map {
                let lk = k.to_ascii_lowercase();
                if lk == "authorization" || lk == "content-type" { continue }
                if let Some(s) = v.as_str() { req = req.header(k, s); }
            }
        }
    }

    let resp = req.send().await.map_err(|e| format!("请求失败：{}", e))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("读取响应失败：{}", e))?;
    if !status.is_success() {
        // 错误里带上实际请求的 URL 与请求体，便于定位 415 等兼容性问题（不含 api_key）
        let method = req::method_name(&m);
        return Err(format!("接口返回 {} [{} {} body={}]：{}",
            status.as_u16(), method, url,
            body_json.chars().take(300).collect::<String>(),
            text.chars().take(200).collect::<String>()))
    }
    Ok(text)
}

/// 语音转写代理（v0.1.542）：附件理解管线把音频附件发到已接入平台的
/// OpenAI 兼容 POST /audio/transcriptions（multipart：file + model）。
/// call_provider_api 只传 JSON、组不了 multipart，故单开此命令：文件以
/// base64 入参，Rust 侧手工组 multipart（与 qwentts_synthesize 同范式）。
/// URL 同样过 SSRF 校验；错误按 TS 侧 httpErrorText 同口径：JSON 错误信封
/// 的 code/message 前置完整保留，非 JSON 才截断原文。
#[tauri::command]
async fn call_provider_transcribe(url: String, api_key: String, model: String, file_name: String, mime: String, file_base64: String) -> Result<String, String> {
    if api_key.trim().is_empty() { return Err("API Key 不能为空".into()) }
    let parsed = validate_proxy_url(&url)?;
    validate_resolved_public(&parsed).await?;
    let url = parsed.to_string();
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(file_base64.as_bytes())
        .map_err(|e| format!("音频数据解码失败：{}", e))?;
    if bytes.is_empty() { return Err("音频数据为空".into()) }
    let boundary = format!("----AcmTranscribeBoundary{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
    let safe_name = file_name.replace(['"', '\r', '\n'], "_");
    let mut body: Vec<u8> = Vec::new();
    body.extend_from_slice(format!("--{}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{}\r\n", boundary, model).as_bytes());
    body.extend_from_slice(format!("--{}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n", boundary, safe_name, mime).as_bytes());
    body.extend_from_slice(&bytes);
    body.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());
    let client = shared_provider_client();
    let resp = client.post(&url)
        .header("Authorization", format!("Bearer {}", api_key))
        .header("Content-Type", format!("multipart/form-data; boundary={}", boundary))
        .body(body)
        .send().await.map_err(|e| format!("请求失败：{}", e))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("读取响应失败：{}", e))?;
    if !status.is_success() {
        // 与 TS httpErrorText 同口径：JSON 信封优先提 code/message
        let detail = serde_json::from_str::<serde_json::Value>(&text).ok()
            .and_then(|j| {
                let err = j.get("error").filter(|v| v.is_object()).cloned().unwrap_or_else(|| j.clone());
                let code = err.get("code").and_then(|v| if v.is_string() { v.as_str().map(|s| s.to_string()) } else { Some(v.to_string()) });
                let message = err.get("message").and_then(|v| v.as_str().map(|s| s.to_string()));
                if message.is_some() || code.is_some() {
                    Some(format!("{}{}", code.map(|c| format!("[{}] ", c)).unwrap_or_default(), message.unwrap_or_default()))
                } else { None }
            })
            .unwrap_or_else(|| text.chars().take(200).collect::<String>());
        return Err(format!("接口返回 {}：{}", status.as_u16(), detail.trim()));
    }
    Ok(text)
}

mod req {
    pub fn method_name(m: &str) -> &'static str {
        if m == "GET" { "GET" } else { "POST" }
    }
}

// ---------------- 插件系统（v0.1.264）：网络代理 + 桌面进程插件 ----------------

/// IP 直连专用的钉址客户端（v0.1.561）：与 shared_provider_client 同口径
/// （UA/120 秒/禁重定向），仅多一条 resolve 把指定域名钉到指定 IP——连接走
/// IP，TLS 的 SNI 与证书校验仍按 URL 域名（reqwest resolve 的既定语义）。
/// 按 (域名, IP, 端口) 缓存，避免直连模式下每次请求重建客户端丢连接池。
fn pinned_direct_client(host: &str, ip: std::net::IpAddr, port: u16) -> Result<reqwest::Client, String> {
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

/// 插件网络代理：URL 先过 SSRF 校验（validate_proxy_url）；具体域名白名单在 TS 宿主侧
/// 按插件清单校验。与 call_provider_api 不同：不强制 Bearer 头、不要求成功状态码，
/// 状态码与响应体原样回传给插件自行判断。
#[tauri::command]
async fn plugin_http(url: String, method: String, headers_json: Option<String>, body: Option<String>, allow_remote_http: Option<bool>, timeout_ms: Option<u64>, resolve_ip: Option<String>) -> Result<String, String> {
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
    let resp = req.send().await.map_err(|e| format!("请求失败：{}", e))?;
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
async fn plugin_http_b64(url: String, method: String, headers_json: Option<String>, body: Option<String>) -> Result<String, String> {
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
    let resp = req.send().await.map_err(|e| format!("请求失败：{}", e))?;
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
async fn plugin_http_media(url: String, headers_json: Option<String>, max_bytes: Option<usize>) -> Result<String, String> {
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
    let mut resp = req.send().await.map_err(|e| format!("请求失败：{}", e))?;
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
fn plugin_frames() -> &'static std::sync::Mutex<std::collections::HashMap<String, String>> {
    static FRAMES: OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> = OnceLock::new();
    FRAMES.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

#[tauri::command]
fn plugin_frame_put(id: String, html: String) -> Result<(), String> {
    if html.len() > 5_000_000 { return Err("插件面板文档过大".into()) }
    plugin_frames().lock().map_err(|_| "面板表锁定失败".to_string())?.insert(id, html);
    Ok(())
}

#[tauri::command]
fn plugin_frame_remove(id: String) -> Result<(), String> {
    plugin_frames().lock().map_err(|_| "面板表锁定失败".to_string())?.remove(&id);
    Ok(())
}

fn plugin_frame_response(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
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
struct PluginProc {
    child: std::process::Child,
    output: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
}

fn plugin_procs() -> &'static std::sync::Mutex<std::collections::HashMap<String, PluginProc>> {
    static PROCS: OnceLock<std::sync::Mutex<std::collections::HashMap<String, PluginProc>>> = OnceLock::new();
    PROCS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}


/// GUI 启动的 App 继承不到终端 PATH：Homebrew（/opt/homebrew/bin）与 ~/.local/bin 都不在内，
/// 裸命令名（uvx/npx）直接 spawn 会报 No such file or directory（v0.1.322，Ethan 实测 Fetch 连接失败）。
/// 这里解析命令到绝对路径（PATH + 常见 bin 目录），并给子进程一份补全后的 PATH，
/// 让 uvx/npx 再拉起的 python/node 子进程也找得到。
fn resolve_command(command: &str) -> (std::path::PathBuf, std::ffi::OsString) {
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
const PLUGIN_PROCESS_ALLOWLIST: [&str; 4] = ["uvx", "npx", "node", "python3"];

fn plugin_process_command_allowed(command: &str) -> Result<(), String> {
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
fn plugin_process_start(id: String, command: String, args: Vec<String>) -> Result<u32, String> {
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
fn plugin_process_stop(id: String) -> Result<(), String> {
    let mut map = plugin_procs().lock().map_err(|_| "进程表锁定失败".to_string())?;
    if let Some(mut entry) = map.remove(&id) {
        let _ = entry.child.kill();
        let _ = entry.child.wait();
    }
    Ok(())
}

#[tauri::command]
fn plugin_process_running(id: String) -> bool {
    let mut map = match plugin_procs().lock() { Ok(m) => m, Err(_) => return false };
    match map.get_mut(&id) {
        Some(entry) => matches!(entry.child.try_wait(), Ok(None)),
        None => false,
    }
}

#[tauri::command]
fn plugin_process_output(id: String) -> String {
    let map = match plugin_procs().lock() { Ok(m) => m, Err(_) => return String::new() };
    match map.get(&id) {
        Some(entry) => entry.output.lock().map(|v| v.join("\n")).unwrap_or_default(),
        None => String::new(),
    }
}


// ---------------- Skill 库一键装（v0.1.622） ----------------
// 下载 GitHub 仓库 zipball，找出含 SKILL.md 的技能目录，审权限（脚本/联网/凭据字样）
// 后真写入对应工具的技能目录。dry_run 只审不写，前端确认后才真装。
// 安全边界：工具→目录白名单写死；repo 形状校验；zip 路径穿越/符号链接/大小上限全拦。

fn skill_target_dir(tool: &str) -> Option<&'static str> {
    match tool {
        "claude-code" => Some(".claude/skills"),
        "codex" => Some(".codex/skills"),
        "antigravity" => Some(".gemini/antigravity/skills"),
        "pi" => Some(".pi/agent/skills"),
        "opencode" => Some(".config/opencode/skills"),
        "dsh" => Some(".dsh/skills"),
        "cursor" => Some(".cursor/skills"),
        "windsurf" => Some(".codeium/windsurf/skills"),
        "trae" => Some(".trae/skills"),
        "qoder" => Some(".qoder/skills"),
        "workbuddy" => Some(".workbuddy/skills"),
        _ => None,
    }
}

fn skill_repo_ok(repo: &str) -> bool {
    let parts: Vec<&str> = repo.split('/').collect();
    parts.len() == 2 && parts.iter().all(|p| {
        !p.is_empty() && p.len() <= 64
            && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
            && *p != "." && *p != ".."
    })
}

const SKILL_RISK_PATTERNS: &[(&str, &str)] = &[
    ("curl ", "含 curl 联网下载"), ("wget ", "含 wget 联网下载"),
    ("rm -rf", "含 rm -rf 删除"), ("sudo ", "含 sudo 提权"),
    ("eval(", "含 eval 执行"), ("child_process", "含子进程调用"),
    ("subprocess", "含子进程调用"), ("os.system", "含系统命令调用"),
    ("api_key", "涉及 API Key"), ("apikey", "涉及 API Key"),
    ("password", "涉及密码"), ("token", "涉及 Token"),
    (".ssh", "涉及 SSH 目录"), ("chmod +x", "含加可执行权限"),
];

/// codeload 下载地址（v0.1.625）：分支名来自 stars.json 的 defaultBranch，
/// 走 zip/refs/heads/<branch>；无分支信息走 zip/HEAD（默认分支）。
/// 旧写法 zip/refs/heads/HEAD 不是合法引用，GitHub 必回 404（obra/superpowers 实报）。
fn skill_zip_url(repo: &str, branch: &str) -> String {
    let b = branch.trim();
    if b.is_empty() || b == "HEAD" || !b.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '/'))
        || b.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..") {
        return format!("https://codeload.github.com/{repo}/zip/HEAD");
    }
    format!("https://codeload.github.com/{repo}/zip/refs/heads/{b}")
}

#[tauri::command]
async fn skill_install(repo: String, tool: String, dry_run: bool, branch: Option<String>) -> Result<String, String> {
    let branch = branch.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || skill_install_blocking(&repo, &tool, dry_run, &branch))
        .await
        .map_err(|e| format!("安装任务异常结束：{e}"))?
}

fn skill_install_blocking(repo: &str, tool: &str, dry_run: bool, branch: &str) -> Result<String, String> {
    use std::io::Read;
    if !skill_repo_ok(repo) { return Err(format!("仓库名不合法：{repo}")); }
    let rel = skill_target_dir(tool).ok_or_else(|| format!("该工具不支持一键装：{tool}"))?;
    let home = std::path::PathBuf::from(std::env::var_os("HOME").ok_or("拿不到用户主目录")?);
    let target_root = home.join(rel);

    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .user_agent("ai-cube-skill-lib")
        .build().map_err(|e| e.to_string())?;
    let url = skill_zip_url(repo, branch);
    let mut resp = client.get(&url).send().map_err(|e| format!("下载失败：{e}"))?;
    // 分支改名/数据过期时 404：回落默认分支 zip/HEAD 再试一次，不直接报错
    if resp.status() == reqwest::StatusCode::NOT_FOUND && !url.ends_with("/zip/HEAD") {
        resp = client.get(format!("https://codeload.github.com/{repo}/zip/HEAD"))
            .send().map_err(|e| format!("下载失败：{e}"))?;
    }
    if !resp.status().is_success() { return Err(format!("下载失败：GitHub {}", resp.status())); }
    let bytes = resp.bytes().map_err(|e| format!("下载失败：{e}"))?;
    if bytes.len() > 64 * 1024 * 1024 { return Err("仓库压缩包超过 64MB，已拒绝".into()); }

    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("解压失败：{e}"))?;
    // 收集条目：相对路径（去掉 zipball 顶层目录）+ 内容（小文件才读入审）
    struct Entry { rel: String, data: Vec<u8> }
    let mut entries: Vec<Entry> = Vec::new();
    let mut total: u64 = 0;
    for i in 0..zip.len() {
        let mut f = zip.by_index(i).map_err(|e| e.to_string())?;
        if f.is_dir() { continue; }
        if f.unix_mode().map(|m| m & 0o170000 == 0o120000).unwrap_or(false) { continue; } // 符号链接跳过
        let name = match f.name() { Ok(n) => n.replace('\\', "/"), Err(_) => continue };
        let rel_path = match name.split_once('/') { Some((_, rest)) => rest.to_string(), None => continue };
        if rel_path.is_empty() || rel_path.split('/').any(|p| p == ".." || p == ".") { continue; }
        total += f.size();
        if total > 128 * 1024 * 1024 { return Err("仓库解压后超过 128MB，已拒绝".into()); }
        if f.size() > 8 * 1024 * 1024 { continue; }
        let mut data = Vec::new();
        f.read_to_end(&mut data).map_err(|e| e.to_string())?;
        entries.push(Entry { rel: rel_path, data });
        if entries.len() > 4000 { return Err("仓库文件过多，已拒绝".into()); }
    }
    // 技能目录 = 含 SKILL.md 的目录；根目录有 SKILL.md 则整仓是一个技能
    let mut skill_dirs: Vec<String> = entries.iter()
        .filter(|e| e.rel == "SKILL.md" || e.rel.ends_with("/SKILL.md"))
        .map(|e| e.rel.trim_end_matches("SKILL.md").trim_end_matches('/').to_string())
        .collect();
    skill_dirs.sort(); skill_dirs.dedup();
    // 只留最浅层技能目录（嵌套的不重复装）
    let shallow: Vec<String> = skill_dirs.iter()
        .filter(|d| !skill_dirs.iter().any(|o| o != *d && (o.is_empty() || d.starts_with(&format!("{o}/")))))
        .cloned().collect();
    if shallow.is_empty() { return Err("仓库里没找到 SKILL.md，不是标准 Skill 仓库，未安装".into()); }

    let repo_name = repo.split('/').nth(1).unwrap_or("skill").to_string();
    let mut skills: Vec<String> = Vec::new();
    let mut risks: Vec<String> = Vec::new();
    let mut file_count = 0usize;
    for dir in &shallow {
        let skill_name = if dir.is_empty() { repo_name.clone() }
            else { dir.rsplit('/').next().unwrap_or(dir).to_string() };
        if !skill_name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_') || skill_name == "." || skill_name == ".." {
            continue;
        }
        skills.push(skill_name.clone());
        for e in &entries {
            let inside = if dir.is_empty() { Some(e.rel.as_str()) }
                else { e.rel.strip_prefix(&format!("{dir}/")) };
            let Some(inner) = inside else { continue };
            file_count += 1;
            let lower = String::from_utf8_lossy(&e.data).to_lowercase();
            for (pat, label) in SKILL_RISK_PATTERNS {
                if lower.contains(pat) && !risks.iter().any(|r| r == label) { risks.push(label.to_string()); }
            }
            if !dry_run {
                let dest = target_root.join(&skill_name).join(inner);
                if let Some(parent) = dest.parent() {
                    std::fs::create_dir_all(parent).map_err(|e| format!("建目录失败：{e}"))?;
                }
                std::fs::write(&dest, &e.data).map_err(|e| format!("写入失败：{e}"))?;
            }
        }
    }
    if skills.is_empty() { return Err("技能目录名不合法，未安装".into()); }
    Ok(serde_json::json!({
        "skills": skills, "files": file_count, "risks": risks,
        "targetDir": target_root.to_string_lossy(),
    }).to_string())
}

// ---------------- Agent 工作台（v0.1.507） ----------------
// 宿主派活的桌面能力层：① 检测本机已装 Agent（桌面 .app / CLI）；
// ② CLI 型 Agent 真派活：spawn 子进程（新进程组、环境变量注入、输出缓冲轮询、停止杀进程组）；
// ③ 桌面型 Agent 按需打开（open -a / open -b，只打开不强杀）；
// ④ 文件保险箱：工作目录基线镜像 + 运行中 diff 把被改/被删文件的上一版沉入保险箱 + 一键还原。
// 保险箱只存本机 ~/.ai-credit-manager/agent-vault/，不进云同步/备份。

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentProbeIn {
    id: String,
    #[serde(default)]
    app_names: Vec<String>,
    #[serde(default)]
    bundle_ids: Vec<String>,
    #[serde(default)]
    cli_names: Vec<String>,
}

#[derive(serde::Serialize)]
struct AgentDetectOut {
    id: String,
    installed: bool,
    via: String,
    path: String,
    /// v0.1.509：桌面应用与 CLI 命令双通道分开回报（档位判定要用）
    #[serde(rename = "appPath")]
    app_path: String,
    #[serde(rename = "cliPath")]
    cli_path: String,
    #[serde(rename = "cliVersion")]
    cli_version: String,
}

/// HOME 下常见 CLI 落点（纯函数，单测钉住）：GUI 进程 PATH 不全，官方脚本
/// 安装型 Agent 的落点必须逐个收进来，否则装完也检测不到（v0.1.580：
/// Kimi Code 官方脚本装到 ~/.kimi-code/bin，此前不在清单、装完仍报未安装；
/// agy 官方脚本落 ~/.local/bin，已在清单）。
fn agent_cli_home_dirs(home: &std::path::Path) -> Vec<std::path::PathBuf> {
    let h = home;
    let mut extra = vec![
        h.join(".local/bin"),
        h.join(".cargo/bin"),
        h.join(".npm-global/bin"),
        h.join(".bun/bin"),
        h.join(".volta/bin"),
        h.join("Library/pnpm"),
        h.join(".local/share/pnpm"),
        h.join(".npm/bin"),
        h.join(".kimi-code/bin"),
    ];
    // v0.1.511（③）：nvm 的 node 装在 ~/.nvm/versions/node/<版本>/bin，
    // 逐个版本展开（读不到目录就静默跳过）
    if let Ok(rd) = std::fs::read_dir(h.join(".nvm/versions/node")) {
        for ent in rd.flatten() {
            let bin = ent.path().join("bin");
            if bin.is_dir() { extra.push(bin); }
        }
    }
    extra
}

fn agent_cli_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs: Vec<std::path::PathBuf> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    #[cfg(unix)]
    {
        let mut extra = vec![
            std::path::PathBuf::from("/opt/homebrew/bin"),
            std::path::PathBuf::from("/usr/local/bin"),
            std::path::PathBuf::from("/opt/homebrew/sbin"),
        ];
        if let Some(home) = std::env::var_os("HOME") {
            extra.extend(agent_cli_home_dirs(&std::path::PathBuf::from(&home)));
        }
        for d in extra.into_iter() {
            if !dirs.contains(&d) { dirs.push(d); }
        }
    }
    dirs
}

fn agent_cli_name_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

/// 快速解析 CLI：只查已知 bin 目录（v0.1.582 首屏探测用，不起 shell）。
fn agent_resolve_cli_fast(name: &str) -> Option<std::path::PathBuf> {
    if !agent_cli_name_ok(name) { return None; }
    if name.contains('/') {
        let p = std::path::PathBuf::from(name);
        return if p.is_file() { Some(p) } else { None };
    }
    for d in agent_cli_dirs() {
        let cand = d.join(name);
        if cand.is_file() { return Some(cand); }
    }
    None
}

/// 登录 shell 批量 which（v0.1.582）：一次 shell 调用查全部未命中名字，
/// 避免未安装 Agent 越多、逐个起 shell 越慢。名字已过 agent_cli_name_ok。
fn agent_shell_which_batch(names: &[String]) -> std::collections::HashMap<String, std::path::PathBuf> {
    let mut out_map = std::collections::HashMap::new();
    let valid: Vec<&String> = names.iter().filter(|n| agent_cli_name_ok(n) && !n.contains('/')).collect();
    if valid.is_empty() { return out_map; }
    #[cfg(unix)]
    {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
        let list = valid.iter().map(|n| n.as_str()).collect::<Vec<_>>().join(" ");
        let script = format!(
            "for n in {}; do p=$(command -v \"$n\" 2>/dev/null || true); printf '%s\\t%s\\n' \"$n\" \"$p\"; done",
            list
        );
        if let Ok(out) = std::process::Command::new(&shell).args(["-lc", &script]).output() {
            if out.status.success() {
                for line in String::from_utf8_lossy(&out.stdout).lines() {
                    if let Some((name, path)) = line.split_once('\t') {
                        let pb = std::path::PathBuf::from(path.trim());
                        if pb.is_file() { out_map.insert(name.to_string(), pb); }
                    }
                }
            }
        }
    }
    #[cfg(windows)]
    {
        for name in valid {
            if let Ok(out) = std::process::Command::new("where").arg(name).output() {
                if out.status.success() {
                    let p = String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or("").trim().to_string();
                    if !p.is_empty() { out_map.insert(name.clone(), std::path::PathBuf::from(p)); }
                }
            }
        }
    }
    out_map
}

/// 解析 CLI 到绝对路径：先查常见 bin 目录，再退回登录 shell 的 which（GUI 进程 PATH 不全）。
fn agent_resolve_cli(name: &str) -> Option<std::path::PathBuf> {
    if let Some(p) = agent_resolve_cli_fast(name) { return Some(p); }
    agent_shell_which_batch(&[name.to_string()]).remove(name)
}

fn agent_app_path(name: &str) -> Option<std::path::PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let file_name = if name.ends_with(".app") { name.to_string() } else { format!("{}.app", name) };
        let mut roots = vec![std::path::PathBuf::from("/Applications")];
        if let Some(home) = std::env::var_os("HOME") {
            roots.push(std::path::PathBuf::from(&home).join("Applications"));
        }
        for r in roots {
            let cand = r.join(&file_name);
            if cand.is_dir() { return Some(cand); }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = name;
    }
    None
}

fn agent_detect_finish(mut out: AgentDetectOut) -> AgentDetectOut {
    out.installed = !out.app_path.is_empty() || !out.cli_path.is_empty();
    if !out.cli_path.is_empty() {
        out.via = "cli".to_string();
        out.path = out.cli_path.clone();
    } else if !out.app_path.is_empty() {
        out.via = "app".to_string();
        out.path = out.app_path.clone();
    } else {
        out.via = String::new();
        out.path = String::new();
    }
    out
}

/// 快速探测（v0.1.582）：只查应用目录与 CLI 目录存在性，不起 shell/mdfind、不取版本行。
fn agent_detect_one_fast(p: &AgentProbeIn) -> AgentDetectOut {
    let mut app_path = String::new();
    for name in &p.app_names {
        if let Some(path) = agent_app_path(name) {
            app_path = path.to_string_lossy().to_string();
            break;
        }
    }
    let mut cli_path = String::new();
    for name in &p.cli_names {
        if let Some(path) = agent_resolve_cli_fast(name) {
            cli_path = path.to_string_lossy().to_string();
            break;
        }
    }
    agent_detect_finish(AgentDetectOut {
        id: p.id.clone(), installed: false, via: String::new(), path: String::new(),
        app_path, cli_path, cli_version: String::new(),
    })
}

fn agent_mdfind_app(bundle_ids: &[String]) -> String {
    #[cfg(target_os = "macos")]
    for bid in bundle_ids {
        if bid.is_empty() || !bid.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') { continue }
        if let Ok(out) = std::process::Command::new("mdfind")
            .arg(format!("kMDItemCFBundleIdentifier == '{}'", bid)).output()
        {
            let found = String::from_utf8_lossy(&out.stdout).lines().next().unwrap_or("").trim().to_string();
            if !found.is_empty() { return found; }
        }
    }
    let _ = bundle_ids;
    String::new()
}

#[tauri::command]
fn agent_detect(probes: Vec<AgentProbeIn>, mode: Option<String>) -> Vec<AgentDetectOut> {
    let full = mode.as_deref() != Some("fast");
    // 快速层并行：每个 Agent 只做目录存在性检查，线程数与注册表同量级。
    let mut outs: Vec<AgentDetectOut> = std::thread::scope(|scope| {
        let handles: Vec<_> = probes.iter().map(|p| scope.spawn(move || agent_detect_one_fast(p))).collect();
        handles.into_iter().map(|h| h.join().unwrap_or_else(|_| AgentDetectOut {
            id: String::new(), installed: false, via: String::new(), path: String::new(),
            app_path: String::new(), cli_path: String::new(), cli_version: String::new(),
        })).collect()
    });
    // 线程异常兜底时 id 可能为空，按探针顺序补回（正常路径不会走到）。
    for (i, out) in outs.iter_mut().enumerate() {
        if out.id.is_empty() { out.id = probes[i].id.clone(); }
    }
    if !full { return outs; }

    // 完整层一：CLI 未命中的名字一次性批量 shell which。
    let mut missing_names: Vec<String> = Vec::new();
    for (i, p) in probes.iter().enumerate() {
        if outs[i].cli_path.is_empty() {
            for name in &p.cli_names {
                if !missing_names.contains(name) { missing_names.push(name.clone()); }
            }
        }
    }
    if !missing_names.is_empty() {
        let found = agent_shell_which_batch(&missing_names);
        for (i, p) in probes.iter().enumerate() {
            if !outs[i].cli_path.is_empty() { continue; }
            for name in &p.cli_names {
                if let Some(path) = found.get(name) {
                    outs[i].cli_path = path.to_string_lossy().to_string();
                    break;
                }
            }
        }
    }

    // 完整层二：应用未命中的并行 mdfind 兜底。
    let app_misses: Vec<usize> = outs.iter().enumerate()
        .filter(|(_, o)| o.app_path.is_empty())
        .map(|(i, _)| i)
        .collect();
    if !app_misses.is_empty() {
        let found: Vec<(usize, String)> = std::thread::scope(|scope| {
            let handles: Vec<_> = app_misses.iter().map(|&i| {
                let bundle_ids = &probes[i].bundle_ids;
                scope.spawn(move || (i, agent_mdfind_app(bundle_ids)))
            }).collect();
            handles.into_iter().filter_map(|h| h.join().ok()).collect()
        });
        for (i, path) in found {
            if !path.is_empty() { outs[i].app_path = path; }
        }
    }

    // 完整层三：版本行只在完整探测取（仅 dsh/codex/agy，函数内已收口）。
    for (i, p) in probes.iter().enumerate() {
        if outs[i].cli_path.is_empty() { continue; }
        let path = std::path::PathBuf::from(&outs[i].cli_path);
        for name in &p.cli_names {
            let v = agent_cli_version(&path, name);
            if !v.is_empty() { outs[i].cli_version = v; break; }
        }
    }

    outs.into_iter().map(agent_detect_finish).collect()
}

/// 子进程 PATH（v0.1.511 ③⑥）：补全目录之外，再把已解析命令的所在目录置于最前——
/// resolve 可能走登录 shell which 兜底拿到 agent_cli_dirs 之外的路径（如 fnm/nvm 的
/// 版本目录），npm 装的命令是 #!/usr/bin/env node 脚本，目录不在 PATH 里 env 就找不到
/// node 直接报 "env: node: No such file or directory"。解析到哪，运行时就从哪找。
fn agent_child_path(cmd_path: &std::path::Path) -> std::ffi::OsString {
    let mut dirs = agent_cli_dirs();
    if let Some(parent) = cmd_path.parent() {
        let p = parent.to_path_buf();
        dirs.retain(|d| d != &p);
        dirs.insert(0, p);
    }
    std::env::join_paths(dirs).unwrap_or_default()
}

/// 版本行像不像报错（env:/error 开头、No such file 等）：像就绝不把原文当版本号回显
fn agent_version_line_ok(line: &str) -> bool {
    let l = line.trim();
    if l.is_empty() { return false }
    let low = l.to_lowercase();
    !(low.starts_with("env:") || low.starts_with("error")
        || low.contains("no such file or directory") || low.contains("permission denied"))
}

/// 无头三家（dsh/codex/agy）的版本行：界面如实展示，headless 接口随版本变，失败靠降档兜底。
/// v0.1.511（③）：与派活同口径补 PATH（此前裸跑，dsh 这种 env node 脚本必报 env: node，
/// 报错行还被当成版本号显示在 Agent 管理里）；退出非零或输出像报错一律返回空串。
fn agent_cli_version(path: &std::path::Path, name: &str) -> String {
    if !matches!(name, "dsh" | "codex" | "agy" | "deveco") { return String::new() }
    let out = match std::process::Command::new(path).arg("--version")
        .env("PATH", agent_child_path(path)).output() {
        Ok(o) => o,
        Err(_) => return String::new(),
    };
    if !out.status.success() { return String::new() }
    let text = if out.stdout.is_empty() {
        String::from_utf8_lossy(&out.stderr).to_string()
    } else {
        String::from_utf8_lossy(&out.stdout).to_string()
    };
    let line = text.lines().next().unwrap_or("").trim();
    if !agent_version_line_ok(line) { return String::new() }
    line.chars().take(80).collect()
}

// ---------------- 多账户凭据目录（v0.1.509，仅本机） ----------------

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentAccountProbeIn {
    entry_id: String,
    agent_id: String,
    /// "native" = 用户原生凭据目录；"isolated" = ~/.ai-credit-manager/agents/creds/<agent>/<entry>
    cred_dir: String,
    /// 原生目录相对 HOME 的路径（注册表写死，如 ".dsh" / ".gemini/antigravity-cli"）
    native_home: String,
    /// 登录态探测文件（相对凭据目录，如 ".credentials.yaml" / "auth.json"）
    probe_file: String,
    /// 探测文件缺失时的语义："no" = 确定未登录；"unknown" = 读不到（如登录存在系统钥匙串）
    missing_means: String,
    /// v0.1.512（④）：多段相对探测路径（如 ".gemini/antigravity-cli"）；非空时优先于
    /// probe_file，存在性按文件或目录都算
    #[serde(default)]
    probe_path: String,
    /// 探测目标存在时的语义："unknown" = 存在也只证明跑过、不证明已登录（agy 的状态
    /// 目录在登录前就会被建出来，真令牌在系统钥匙串里读不到），登录态留给派活实证
    #[serde(default)]
    probe_exists_means: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentAccountStatusOut {
    entry_id: String,
    dir_path: String,
    dir_exists: bool,
    /// "yes" | "no" | "unknown"
    login: String,
}

/// 路径段安全校验：只许字母数字与 - _ .，且不能是 "." / ".."，防目录穿越
fn agent_safe_segment(seg: &str) -> bool {
    !seg.is_empty() && seg.len() <= 80 && seg != "." && seg != ".."
        && seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

fn agent_account_dir(agent_id: &str, entry_id: &str, cred_dir: &str, native_home: &str) -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    if cred_dir == "native" {
        let mut p = home;
        for seg in native_home.split('/') {
            if !agent_safe_segment(seg) { return None }
            p.push(seg);
        }
        Some(p)
    } else if cred_dir == "isolated" {
        if !agent_safe_segment(agent_id) || !agent_safe_segment(entry_id) { return None }
        Some(home.join(".ai-credit-manager").join("agents").join("creds").join(agent_id).join(entry_id))
    } else {
        None
    }
}

/// 批量探测各账户条目的登录态：只看探测文件在不在，绝不读凭据内容
#[tauri::command]
fn agent_account_probe(probes: Vec<AgentAccountProbeIn>) -> Vec<AgentAccountStatusOut> {
    probes.iter().map(|p| {
        match agent_account_dir(&p.agent_id, &p.entry_id, &p.cred_dir, &p.native_home) {
            Some(dir) => {
                let file_ok = if !p.probe_path.is_empty() {
                    let mut target = dir.clone();
                    let mut ok = true;
                    for seg in p.probe_path.split('/') {
                        if !agent_safe_segment(seg) { ok = false; break }
                        target.push(seg);
                    }
                    ok && target.exists()
                } else {
                    agent_safe_segment(&p.probe_file) && dir.join(&p.probe_file).is_file()
                };
                let login = if file_ok && p.probe_exists_means != "unknown" {
                    "yes"
                } else if !file_ok && p.missing_means == "no" {
                    "no"
                } else {
                    "unknown"
                };
                AgentAccountStatusOut {
                    entry_id: p.entry_id.clone(),
                    dir_path: dir.to_string_lossy().to_string(),
                    dir_exists: dir.is_dir(),
                    login: login.to_string(),
                }
            }
            None => AgentAccountStatusOut {
                entry_id: p.entry_id.clone(),
                dir_path: String::new(),
                dir_exists: false,
                login: "unknown".to_string(),
            },
        }
    }).collect()
}

/// 查一个命令的解析路径（空串 = 找不到）；一键安装前探 npm 在不在用
#[tauri::command]
fn agent_which(name: String) -> String {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return String::new();
    }
    agent_resolve_cli(&name).map(|p| p.to_string_lossy().to_string()).unwrap_or_default()
}

/// 为新账户条目建隔离凭据目录；Codex 额外预置「凭据存文件」配置，登录才会落进本目录的 auth.json
#[tauri::command]
fn agent_account_create_dir(agent_id: String, entry_id: String) -> Result<String, String> {
    let dir = agent_account_dir(&agent_id, &entry_id, "isolated", "")
        .ok_or_else(|| "凭据目录路径不合法".to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建凭据目录失败：{e}"))?;
    if agent_id == "codex-desktop" {
        let cfg = dir.join("config.toml");
        if !cfg.exists() {
            let _ = std::fs::write(&cfg, "cli_auth_credentials_store = \"file\"\n");
        }
    }
    Ok(dir.to_string_lossy().to_string())
}

/// v0.1.518：删除隔离条目的凭据目录（删条目时连带删本机登录文件，不留孤儿目录）。
/// 路径安全：agent_account_dir 已对每段做 agent_safe_segment 校验（禁穿越）；这里再
/// 显式复核目标严格位于 ~/.ai-credit-manager/agents/creds/<agent_id>/<entry_id>：
/// 必须在 creds 根之下、父段等于 agent_id、最后一段等于 entry_id，不合规拒绝执行。
/// Antigravity 条目连带删 creds/antigravity/<entry_id>.kcpass（钥匙串密码文件）。
/// 目录本来就不存在视为已删（Ok）；删除动作失败返回 Err，界面会如实提示位置。
#[tauri::command]
fn agent_account_delete_dir(agent_id: String, entry_id: String) -> Result<String, String> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME").ok_or_else(|| "拿不到用户主目录".to_string())?);
    let creds_root = home.join(".ai-credit-manager").join("agents").join("creds");
    let dir = agent_account_dir(&agent_id, &entry_id, "isolated", "")
        .ok_or_else(|| "凭据目录路径不合法".to_string())?;
    let last_ok = dir.file_name().map(|n| n.to_string_lossy() == entry_id.as_str()).unwrap_or(false);
    let parent_ok = dir.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy() == agent_id.as_str()).unwrap_or(false);
    if !dir.starts_with(&creds_root) || !last_ok || !parent_ok {
        return Err("凭据目录路径校验不通过，已拒绝删除".to_string());
    }
    if dir.exists() {
        std::fs::remove_dir_all(&dir).map_err(|e| format!("删除凭据目录失败：{e}"))?;
    }
    if agent_id == "antigravity" {
        if let Some(kcpass) = agent_agy_kcpass_path(&entry_id) {
            if kcpass.exists() { let _ = std::fs::remove_file(&kcpass); }
        }
    }
    Ok(dir.to_string_lossy().to_string())
}

// ---------------- Antigravity HOME 型条目（v0.1.512 ④） ----------------
// agy 没有凭据目录变量，但登录按 HOME 隔离（2026-11-28 Ethan 真机实证）：条目目录即
// HOME、状态落其下 .gemini；令牌存 macOS 钥匙串、钥匙串路径随 HOME 走，所以建条目时
// 必须先在条目 HOME 下备好 Library/Keychains/login.keychain-db，否则 agy 登录时弹
// 「找不到钥匙串」。钥匙串密码由 App 生成、只存本机 creds 目录旁的 .kcpass 文件
// （0600 权限），不进日志、不进界面、不随同步走，报错文案也绝不带密码。
// v0.1.526 定案（2026-11-28 23:11 终端三段对照实证）：文件名 login.keychain-db 本身
// 被 macOS 特殊处理（login 钥匙串语义、与开机密码绑定），security 建串对这个
// 名字传的密码不作数——同目录同命令换成自定义名则建+解全通。故真实钥匙串文件
// 改名 agy.keychain-db（密码 App 说了算），login.keychain-db 只做指向它的链接
// （硬链接优先、退符号链接）：agy 按 login 名打开的是同一个文件，App 解锁永远
// 走真实路径，重启后锁上也能解开。521–523 的登记/姿势链/创建矩阵均因此撤除。
// v0.1.528（2026-11-29 00:09–00:16 Ethan 真机实证）：526 装好后点「+ 添加账户」
// 仍弹系统窗「"security" 想使用 "登录" 钥匙串。请输入钥匙串密码。」——触发点
// 是 security CLI 建串这一步本身；他输 Mac 开机密码点「好」后创建仍断（直读其
// 机设置与 creds 目录：无新条目/新目录、自清理后无痕），且 App 侧无他能看见的
// 报错（原话「没反应」）。定论：CLI 建串路线整体走不通。本版建串与解锁自检改
// 走 Swift 小助手 acm-keychain（SecKeychainCreate / SecKeychainUnlock 直调
// Security framework、密码走 stdin），小助手缺失/失败如实报错、绝不回落 CLI
// 建串；单纯 unlock 与信息校验当时维持 CLI 按真实路径调用。setup 失败文案把
// 清理结果说满，前端改常驻失败提示（AgentSettingsPanel 的 addError），不许
// 再静默。
// v0.1.529（2026-11-29 01:29 Ethan 红框截图定案）：528 的常驻红框给出系统
// 原话——小助手 create + unlock 自检其实已成功、串真建成了，整单死在最后一
// 步链接校验：setup 拿 CLI 信息查询子命令查 login.keychain-db 链接路径，系
// 统对这个文件名按登录钥匙串语义弹「想使用登录钥匙串」窗，用户取消后该步
// 报 User canceled、setup 判失败清理。本版定案：链接校验改纯文件系统判定
// （两路径跟随 ino 相同 = Ready）+ 小助手 info 模式只查真实文件；try_unlock
// 的解锁与状态校验一并改走小助手——agy 流程内不再有任何 CLI 调用，链接路
// 径的值只许出现在文件系统链接/形态函数里，绝不流进任何外部命令。
// v0.1.533（2026-11-29 03:09 真机实证）：529 验通后用户在终端跑 HOME=<新
// 条目目录> agy 登录，系统弹「找不到用于储存 "antigravity" 的钥匙串」
// （按钮 取消/还原为默认，已点取消）——而另一个条目同操作弹的是密码窗
// （找得到、只是锁着），两次表现不一致。根因：SecKeychainCreate 只建文件、
// 从不登记搜索列表；钥匙串搜索列表按 HOME 域存放（该 HOME 的
// Library/Preferences 偏好），以条目 HOME 运行的 agy 只认该域列表，列表
// 里没有这把串就报找不到。用户早前在 /tmp 隔离 HOME 里用终端建串一次成
// 功，正是那个建串命令会顺带把新串登记进该 HOME 的列表。修法：小助手扩
// register 模式（SecKeychainAddToSearchList），Rust 以 HOME=<条目目录>
// 启动它，登记只落隔离 HOME 域；建串流程末尾必登记（失败如实报错不留半
// 成品），存量条目由设置面板探测时与派活前解锁时静默补登记自愈。红线不
// 变：登记对象只许是真实文件 agy.keychain-db，绝不对 login 链接路径调
// 任何外部命令，绝不碰用户真实 HOME 的钥匙串与搜索列表。
// v0.1.537（2026-11-29 06:05–06:20 真机纠正）：533 的框架登记路线真机不
// 落盘——装 535 后打开设置面板触发自愈、以条目 HOME 查搜索列表仍只有
// 系统串，终端里手动按域设置一遍同样不落（写路径经用户会话的系统服务、
// 不认外来 HOME 的覆盖）。有效办法是把搜索列表文件直接写进条目 HOME：
// <条目目录>/Library/Preferences/com.apple.security.plist（XML，
// DLDBSearchList 里一条 login 串的 dict）——06:14 手工直写后列表立刻含
// 条目自己的 login.keychain-db，06:20 终端 agy 直进登录 xwj 账号成功、
// 全程无弹窗。本版定案：登记改 Rust 直写该 plist（目录不存在则建、文件
// 不存在则写模板、已登记幂等不动、缺登记只补一条 dict 并保留原有条
// 目），小助手 register 模式删除。红线不变：只写条目 HOME 内的这一个
// 文件，绝不碰用户真实 HOME 的 plist 与搜索列表。

/// 条目目录 / 钥匙串链接 / 钥匙串真实文件 / 密码文件的路径配对（纯函数，可单测）
/// ——四者只由 home 与 entry_id 决定：条目目录 = creds/antigravity/<entry_id>，
/// 链接与真实文件都在条目 HOME 的 Library/Keychains/ 下（login.keychain-db 为
/// 链接、agy.keychain-db 为真实文件），密码文件在 creds/antigravity 旁的
/// <entry_id>.kcpass。setup / unlock / 自愈全部经此解路径，杜绝两边各拼一套
/// 导致配对不上。
fn agent_agy_paths(home: &std::path::Path, entry_id: &str) -> Option<(std::path::PathBuf, std::path::PathBuf, std::path::PathBuf, std::path::PathBuf)> {
    if !agent_safe_segment(entry_id) { return None }
    let agent_root = home.join(".ai-credit-manager").join("agents").join("creds").join("antigravity");
    let dir = agent_root.join(entry_id);
    let kc_dir = dir.join("Library").join("Keychains");
    let kc_link = kc_dir.join("login.keychain-db");
    let kc_real = kc_dir.join("agy.keychain-db");
    let kcpass = agent_root.join(format!("{entry_id}.kcpass"));
    Some((dir, kc_link, kc_real, kcpass))
}

fn agent_agy_kcpass_path(entry_id: &str) -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    agent_agy_paths(&home, entry_id).map(|(_, _, _, p)| p)
}

/// login.keychain-db 链接路径（agy 按 HOME 打开的那把钥匙串名）
fn agent_agy_keychain_path(entry_id: &str) -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    agent_agy_paths(&home, entry_id).map(|(_, kc, _, _)| kc)
}

/// agy.keychain-db 真实文件路径（App 建串/解锁只走这条）
fn agent_agy_keychain_real_path(entry_id: &str) -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    agent_agy_paths(&home, entry_id).map(|(_, _, kc, _)| kc)
}

/// 条目 HOME 下 agy 令牌文件的路径（与登录态探测同口径：状态目录
/// .gemini/antigravity-cli 下的 antigravity-oauth-token）。只查存在性、绝不读内容；
/// 解锁失败时用它判断条目是否登录过——没登录过才许重建钥匙串，已有登录的不许动。
fn agent_agy_token_path(entry_id: &str) -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    agent_agy_paths(&home, entry_id).map(|(dir, _, _, _)| dir.join(".gemini").join("antigravity-cli").join("antigravity-oauth-token"))
}

/// 条目钥匙串的形态（v0.1.526）：真实文件 agy.keychain-db 与 login 链接的关系。
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
enum AgyKcState {
    /// 新方案就绪：真实文件存在，且 login 路径跟随到的正是同一个文件
    Ready,
    /// 真实文件在、login 链接丢了：补建链接即可，不用重建钥匙串
    LinkMissing,
    /// 旧方案残留：login 路径是与真实文件无关的实体文件（≤523 以 login 名建的
    /// 串，密码不可知），或只剩 login 实体而真实文件不存在
    Legacy,
    /// 两处都不存在：条目还没建过钥匙串
    Absent,
}

/// 形态判定（纯函数，可单测）：入参是真实文件与 login 路径各自跟随链接后的
/// inode（读不到为 None）。硬链接与符号链接跟随到的都是真实文件本身、ino
/// 相同——同 ino 才算新方案就绪；login 在但 ino 不同 = 旧实体文件残留。
fn agent_agy_kc_state(real_ino: Option<u64>, link_ino: Option<u64>) -> AgyKcState {
    match (real_ino, link_ino) {
        (Some(r), Some(l)) if r == l => AgyKcState::Ready,
        (Some(_), None) => AgyKcState::LinkMissing,
        (Some(_), Some(_)) => AgyKcState::Legacy,
        (None, Some(_)) => AgyKcState::Legacy,
        (None, None) => AgyKcState::Absent,
    }
}

/// 采集条目钥匙串的当前形态：两处路径各取跟随链接的 metadata.ino 喂判定函数。
fn agent_agy_kc_state_now(real: &std::path::Path, link: &std::path::Path) -> AgyKcState {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let ino = |p: &std::path::Path| std::fs::metadata(p).ok().map(|m| m.ino());
        agent_agy_kc_state(ino(real), ino(link))
    }
    #[cfg(not(unix))]
    {
        // 非 unix 不跑 agy 钥匙串（命令仅 macOS 注册），按存在性粗判保持编译口径
        match (real.exists(), link.exists()) {
            (true, true) => AgyKcState::Ready,
            (true, false) => AgyKcState::LinkMissing,
            (false, true) => AgyKcState::Legacy,
            (false, false) => AgyKcState::Absent,
        }
    }
}

/// 在 login.keychain-db 处建指向真实文件的链接：硬链接优先（同一文件两个名字，
/// App 按真实路径解锁、agy 按 login 名打开，内容与锁定状态天然一致），失败退
/// 符号链接；两者都失败带原因报错。目标位置有残留（包括悬空符号链接）先删净。
fn agent_agy_make_link(real: &std::path::Path, link: &std::path::Path) -> Result<(), String> {
    if std::fs::symlink_metadata(link).is_ok() {
        let _ = std::fs::remove_file(link);
    }
    match std::fs::hard_link(real, link) {
        Ok(()) => Ok(()),
        Err(hard_err) => {
            #[cfg(unix)]
            {
                std::os::unix::fs::symlink(real, link)
                    .map_err(|e| format!("建硬链接失败（{hard_err}），退符号链接也失败（{e}）"))
            }
            #[cfg(not(unix))]
            {
                Err(format!("建硬链接失败：{hard_err}"))
            }
        }
    }
}

/// 把一段文本截断到至多 max_chars 个字符（纯函数，可单测）：先去首尾空白，超长
/// 时按字符边界截断并加省略号。诊断串拼装与报错整体截断共用。
fn agent_agy_truncate(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max_chars { return trimmed.to_string() }
    let head: String = trimmed.chars().take(max_chars).collect();
    format!("{head}…")
}

/// 拼解锁失败诊断串（纯函数，可单测）：每步一行「步骤名：该步系统输出首行」，
/// 输出为空写「（无输出）」；每行再截断到 200 字，保证整串能完整进报错区。
fn agent_agy_format_diag(steps: &[(String, String)]) -> String {
    steps.iter().map(|(name, out)| {
        let first = out.lines().next().map(|l| l.trim()).filter(|l| !l.is_empty())
            .unwrap_or("（无输出）");
        format!("{name}：{}", agent_agy_truncate(first, 200))
    }).collect::<Vec<_>>().join("\n")
}

/// 用给定密码试解锁钥匙串（setup 自检与派活解锁共用同一条路径，保证配对一致）。
/// v0.1.526：根因已定案（login 文件名被系统特殊处理），解锁永远只按真实路径
/// （agy.keychain-db）走——522 的多姿势链（登记/HOME 姿势）整体撤除，不再扰动
/// 用户的钥匙串搜索列表。login 链接丢失时先补建再解（agy 按 login 名找串，
/// 链接不在它登录必弹「找不到钥匙串」）。
/// v0.1.529：状态校验与解锁都改走直建小助手（info / unlock 模式、只碰真实
/// 路径）——CLI 信息查询子命令查 login 链接路径会触发登录钥匙串窗（01:29
/// 红框实证），CLI 在 agy 流程内整体退场（原 CLI 帮手函数已整体删除）；链接
/// 路径在此只参与文件系统形态判定与补建，绝不作为任何外部命令的参数。
/// 失败回诊断串：先一行真实文件实况与状态校验结果，再一行系统原话。
#[cfg(target_os = "macos")]
fn agent_agy_try_unlock(helper: &std::path::Path, real: &std::path::Path, link: &std::path::Path, pw: &str) -> Result<(), String> {
    let mut attempts: Vec<(String, String)> = Vec::new();

    // 信息行：真实文件到底在不在、多大；小助手按真实路径打不打得开
    let file_part = match std::fs::metadata(real) {
        Ok(m) => format!("文件存在（{} 字节）", m.len()),
        Err(_) => "文件不存在".to_string(),
    };
    let (info_ok, info_err) = agent_agy_keychain_helper(helper, "info", real, "");
    let info_text = if info_ok {
        format!("{file_part}；小助手状态校验成功")
    } else {
        let first = info_err.lines().next().map(|l| l.trim()).filter(|l| !l.is_empty())
            .unwrap_or("（无输出）");
        format!("{file_part}；小助手状态校验失败：{first}")
    };
    attempts.push(("钥匙串状态".to_string(), info_text));

    // login 链接丢失先补建（补不上不挡解锁：解锁只认真实路径，报错由上层处理）
    if agent_agy_kc_state_now(real, link) == AgyKcState::LinkMissing {
        let _ = agent_agy_make_link(real, link);
    }

    // 只按真实路径解锁（小助手直调 Security framework，不经 CLI）
    let (ok, err) = agent_agy_keychain_helper(helper, "unlock", real, pw);
    if ok { return Ok(()) }
    attempts.push(("按真实路径解锁".to_string(), err));

    Err(agent_agy_format_diag(&attempts))
}

fn agent_agy_load_or_make_password(entry_id: &str) -> Result<String, String> {
    let path = agent_agy_kcpass_path(entry_id).ok_or_else(|| "条目标识不合法".to_string())?;
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let pw = existing.trim().to_string();
        if pw.len() >= 16 { return Ok(pw) }
    }
    // 32 位十六进制随机密码：/dev/urandom 优先，读不到退回时间+进程散列（只本机用）
    let mut bytes = [0u8; 16];
    let filled = std::fs::File::open("/dev/urandom")
        .and_then(|mut f| { use std::io::Read; f.read_exact(&mut bytes) })
        .is_ok();
    if !filled {
        use std::collections::hash_map::DefaultHasher;
        use std::hash::{Hash, Hasher};
        let mut h = DefaultHasher::new();
        (std::time::SystemTime::now(), std::process::id(), entry_id).hash(&mut h);
        bytes[..8].copy_from_slice(&h.finish().to_be_bytes());
        let mut h2 = DefaultHasher::new();
        (entry_id, std::process::id(), std::time::SystemTime::now()).hash(&mut h2);
        bytes[8..].copy_from_slice(&h2.finish().to_be_bytes());
    }
    let pw: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    if let Some(parent) = path.parent() { let _ = std::fs::create_dir_all(parent); }
    std::fs::write(&path, &pw).map_err(|e| format!("保存钥匙串密码失败：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(pw)
}

/// 定位钥匙串直建小助手 acm-keychain（v0.1.528；定位口径与 biometric_helper_path
/// 一致：打包态认 resource_dir，开发态仅 debug 构建才向上找 src-tauri/binaries，
/// 防止同名文件被预置到 exe 上层目录后被抢注执行，口径同 v0.1.285）。
#[cfg(target_os = "macos")]
fn agy_keychain_helper_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join("binaries").join("acm-keychain-aarch64-apple-darwin");
        if p.exists() { return Some(p) }
        let p2 = dir.join("acm-keychain-aarch64-apple-darwin");
        if p2.exists() { return Some(p2) }
    }
    #[cfg(debug_assertions)]
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent();
        while let Some(d) = dir {
            let p = d.join("binaries").join("acm-keychain-aarch64-apple-darwin");
            if p.exists() { return Some(p) }
            dir = d.parent();
        }
    }
    None
}

/// 调直建小助手执行 create / unlock / info（v0.1.528 建、v0.1.529 扩 info；
/// v0.1.533 曾扩的 register 模式已于 v0.1.537 删除——框架登记在外来 HOME
/// 下不落盘，登记改 Rust 直写条目 HOME 的搜索列表文件，见
/// agent_agy_register_in_search_list）：
/// create/unlock 的密码只经 stdin 传入——绝不走 argv（ps 可见），绝不进返回
/// 串、日志或任何错误文案；info 不要密码（传空串占位）。回 (是否成功,
/// stderr 原文截断 300 字)；stderr 是小助手带回的 OSStatus 与系统信息
/// 原文（沿 522 起的诊断口径：失败要让用户能把系统原话发给开发者）。
/// 三个动作都只按绝对路径操作、与 HOME 域无关，不给子进程覆盖 HOME。
#[cfg(target_os = "macos")]
fn agent_agy_keychain_helper(helper: &std::path::Path, action: &str, kc: &std::path::Path, pw: &str) -> (bool, String) {
    use std::io::Write;
    let mut cmd = std::process::Command::new(helper);
    cmd.arg(action)
        .arg(kc)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped());
    let spawned = cmd.spawn();
    let mut child = match spawned {
        Ok(c) => c,
        Err(e) => return (false, format!("启动钥匙串直建组件失败：{e}")),
    };
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(pw.as_bytes());
        let _ = stdin.write_all(b"\n");
    }
    match child.wait_with_output() {
        Ok(out) => (out.status.success(), agent_agy_truncate(&String::from_utf8_lossy(&out.stderr), 300)),
        Err(e) => (false, format!("等待钥匙串直建组件失败：{e}")),
    }
}

/// 建条目钥匙串并当场验通（setup 与派活自愈重建共用）：
/// v0.1.526 的定案骨架保留——真实文件用自定义名 agy.keychain-db（login 名被
/// 系统接管、建串传的密码不作数，521–523 全灭于此）、login.keychain-db 只做
/// 指向它的链接（硬链接优先、退符号链接）。
/// v0.1.528 换执行方式：526 真机实证 CLI 建串这一步本身会触发「想使用登录
/// 钥匙串」系统密码窗、且输密码批准后创建仍断，CLI 建串路线整体走不通——
/// create 与 unlock 自检改走 Swift 小助手 acm-keychain 的 SecKeychainCreate /
/// SecKeychainUnlock 直建（密码经 stdin），本文件内不再有 CLI 建串调用；小
/// 助手缺失/失败如实报错，绝不静默回落 CLI 建串（会把系统密码窗带回来）。
/// v0.1.529 校验换法：528 红框实证整单死在最后一步链接校验（CLI 查 login
/// 链接路径弹窗、用户取消即判失败）——链接校验改纯文件系统判定（agent_agy_
/// kc_state_now == Ready，即 login 跟随到的 ino 与真实文件相同）+ 小助手
/// info 模式只查真实文件；链接路径从此绝不作为任何外部命令的参数。
/// 条目搜索列表里 login 串的 DbName 标记：在条目自己的 HOME 域里，
/// ~/Library/Keychains/login.keychain 展开的正是这个条目自己的 login 串
/// （login.keychain-db 真实文件/链接），幂等判定认它即可（本文件只存在于
/// 条目 HOME 内，不会与别的条目或真实 HOME 的记录混淆）。
const AGY_SEARCH_LIST_DBNAME: &str = "Library/Keychains/login.keychain";

/// 合并时插入的单条 dict（缩进与系统自写格式一致：dict 在 array 内两级
/// tab、键值三级 tab）。GUID 是 login 串的固定 GUID、SubserviceType 6，
/// 与真机 plist 里系统自写的每条记录同格式。
const AGY_SEARCH_LIST_DICT: &str = "\t\t<dict>\n\t\t\t<key>DbName</key>\n\t\t\t<string>~/Library/Keychains/login.keychain</string>\n\t\t\t<key>GUID</key>\n\t\t\t<string>{87191ca3-0fc9-11d4-849a-000502b52122}</string>\n\t\t\t<key>SubserviceType</key>\n\t\t\t<integer>6</integer>\n\t\t</dict>\n";

/// 新建 com.apple.security.plist 的全文模板（v0.1.537）：与 2026-11-29
/// 真机手工直写并当场验通的内容逐字一致——写入后以条目 HOME 查搜索列表
/// 立刻含条目自己的 login.keychain-db，agy 直进登录、无任何弹窗。
const AGY_SEARCH_LIST_PLIST_FRESH: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n\t<key>DLDBSearchList</key>\n\t<array>\n\t\t<dict>\n\t\t\t<key>DbName</key>\n\t\t\t<string>~/Library/Keychains/login.keychain</string>\n\t\t\t<key>GUID</key>\n\t\t\t<string>{87191ca3-0fc9-11d4-849a-000502b52122}</string>\n\t\t\t<key>SubserviceType</key>\n\t\t\t<integer>6</integer>\n\t\t</dict>\n\t</array>\n</dict>\n</plist>\n";

/// 纯函数（可单测）：由条目现有 plist 内容算出登记后的内容。
/// - None（文件不存在）→ 全新模板；
/// - 已含 login 串登记 → 原样返回（幂等，调用方据此跳过重写）；
/// - 有 DLDBSearchList 数组但缺本条 → 只在该数组末尾插入本条 dict，
///   文件里已有条目与其余内容逐字保留；
/// - 结构认不出（无 DLDBSearchList / 无数组收尾）→ None，调用方如实
///   报错、绝不覆盖原文件。
fn agent_agy_search_list_merged(existing: Option<&str>) -> Option<String> {
    match existing {
        None => Some(AGY_SEARCH_LIST_PLIST_FRESH.to_string()),
        Some(s) => {
            if s.contains(AGY_SEARCH_LIST_DBNAME) { return Some(s.to_string()) }
            let key_pos = s.find("DLDBSearchList")?;
            let arr_end = s[key_pos..].find("</array>").map(|i| i + key_pos)?;
            // v0.1.709：插入点退到 </array> 前的缩进 tab 之前，否则 dict 插在
            // tab 与 </array> 之间、收尾缩进被吞（CI 首跑 lib 单测揪出）。
            let insert_at = if arr_end > 0 && s.as_bytes()[arr_end - 1] == b'\t' { arr_end - 1 } else { arr_end };
            let mut out = String::with_capacity(s.len() + AGY_SEARCH_LIST_DICT.len());
            out.push_str(&s[..insert_at]);
            out.push_str(AGY_SEARCH_LIST_DICT);
            out.push_str(&s[insert_at..]);
            Some(out)
        }
    }
}

/// 把条目钥匙串登记进隔离 HOME 的钥匙串搜索列表（v0.1.533 问题二的修法，
/// v0.1.537 改直写）：搜索列表按 HOME 域存放在该 HOME 的
/// Library/Preferences/com.apple.security.plist 里，以该 HOME 运行的
/// agy 只认这个域的列表——SecKeychainCreate 只建文件从不登记，列表里没
/// 有这把串，agy 就弹「找不到用于储存 "antigravity" 的钥匙串」。
/// 533 曾用框架登记 API（经小助手以条目 HOME 启动补登记），537 真机实证
/// 该写路径经用户会话的系统服务落盘、不认外来 HOME 的覆盖，登记根本没
/// 落下；直写 plist 才是落盘的办法（06:14 手工实证、06:20 登录成功）。
/// 本函数只写条目 HOME 内的这一个文件：偏好目录不存在则建、文件不存在
/// 则写模板、已登记则幂等不动、缺登记只补一条并保留原有内容、结构认不
/// 出或读写失败如实回错。红线：绝不碰用户真实 HOME 的 plist 与搜索
/// 列表，绝不对 login 链接路径调任何外部命令（529 定案不变）。
#[cfg(target_os = "macos")]
fn agent_agy_register_in_search_list(entry_dir: &std::path::Path) -> (bool, String) {
    let prefs = entry_dir.join("Library").join("Preferences");
    if let Err(e) = std::fs::create_dir_all(&prefs) {
        return (false, format!("建条目偏好目录失败：{e}"));
    }
    let plist_path = prefs.join("com.apple.security.plist");
    let existing = match std::fs::read_to_string(&plist_path) {
        Ok(s) => Some(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return (false, format!("读条目搜索列表文件失败：{e}")),
    };
    let merged = match agent_agy_search_list_merged(existing.as_deref()) {
        Some(m) => m,
        None => return (false, "条目搜索列表文件结构无法识别，本次没有改动它".to_string()),
    };
    if existing.as_deref() == Some(merged.as_str()) {
        return (true, String::new()); // 已登记：幂等，不重写文件
    }
    match std::fs::write(&plist_path, merged) {
        Ok(()) => (true, String::new()),
        Err(e) => (false, format!("写条目搜索列表文件失败：{e}")),
    }
}

/// 步骤：删净两处旧文件/旧链接 → 小助手在真实路径直建 → 小助手按真实路径
/// unlock 自检（必须成功）→ 在 login.keychain-db 处建硬链接（退符号链接）→
/// 文件系统形态判定 Ready + 小助手 info 查真实文件 → 登记进隔离 HOME 的
/// 钥匙串搜索列表（v0.1.533：不登记的话终端里以该 HOME 跑 agy 找不到串、
/// 弹「找不到用于储存 "antigravity" 的钥匙串」）。任一步失败回 Err(诊断
/// 串)，每步带系统原文；密码绝不进诊断/日志/文案。
#[cfg(target_os = "macos")]
fn agent_agy_create_keychain(helper: &std::path::Path, entry_dir: &std::path::Path, real: &std::path::Path, link: &std::path::Path, pw: &str) -> Result<(), String> {
    let mut steps: Vec<(String, String)> = Vec::new();

    // 删净目标位置的旧文件/旧链接（含 ≤523 的 login 名实体文件与悬空链接）
    let _ = std::fs::remove_file(real);
    let _ = std::fs::remove_file(link);

    // 小助手只对真实文件（自定义名）直建——login 名从此绝不作为建串目标
    let (created, create_err) = agent_agy_keychain_helper(helper, "create", real, pw);
    if !created {
        steps.push(("建钥匙串".to_string(), format!("Swift 小助手直建失败：{create_err}")));
        return Err(agent_agy_format_diag(&steps));
    }

    // 立刻按真实路径自检解锁（同走小助手）：密码配对不上当场失败，不留半成品
    let (ok, err) = agent_agy_keychain_helper(helper, "unlock", real, pw);
    if !ok {
        steps.push(("解锁自检".to_string(), err));
        return Err(agent_agy_format_diag(&steps));
    }

    // 在 login.keychain-db 处建指向真实文件的链接
    if let Err(e) = agent_agy_make_link(real, link) {
        steps.push(("建 login 链接".to_string(), e));
        return Err(agent_agy_format_diag(&steps));
    }

    // 校验一（纯文件系统，v0.1.529 定案）：login 路径跟随到的必须与真实文件
    // 是同一个文件（ino 相同 = Ready）。链接路径只在这里被文件系统读取——
    // 绝不作为任何外部命令的参数（528 红框实证：CLI 查它必触发登录钥匙串窗）。
    if agent_agy_kc_state_now(real, link) != AgyKcState::Ready {
        steps.push(("链接校验".to_string(),
            "login 链接跟随到的不是刚建好的真实文件，链接可能没有建成".to_string()));
        return Err(agent_agy_format_diag(&steps));
    }
    let real_len = std::fs::metadata(real).map(|m| m.len()).unwrap_or(0);
    if real_len == 0 {
        steps.push(("链接校验".to_string(), "真实钥匙串文件大小为 0，建串结果不可信".to_string()));
        return Err(agent_agy_format_diag(&steps));
    }

    // 校验二（小助手 info，只查真实文件）：系统能按真实路径打开这把钥匙串
    let (info_ok, info_err) = agent_agy_keychain_helper(helper, "info", real, "");
    if !info_ok {
        steps.push(("真实文件校验".to_string(), format!("小助手打开真实钥匙串失败：{info_err}")));
        return Err(agent_agy_format_diag(&steps));
    }

    // 登记（v0.1.533 问题二、v0.1.537 改直写）：把钥匙串登记进隔离 HOME
    // 的搜索列表文件，终端里以该 HOME 跑 agy 才找得到它。没登记的条目
    // 等于没法在终端登录，属于半成品——如实失败、按 setup 既有口径
    // 清理，不留到登录时才炸。
    let (reg_ok, reg_err) = agent_agy_register_in_search_list(entry_dir);
    if !reg_ok {
        steps.push(("登记搜索列表".to_string(), format!("直写条目 HOME 的搜索列表文件失败：{reg_err}")));
        return Err(agent_agy_format_diag(&steps));
    }

    Ok(())
}

/// 建 Antigravity 隔离条目：HOME 目录 + 预建钥匙串。
/// v0.1.518：密码先经 .kcpass 落定（无论钥匙串是否已存在都走同一条），建完（或
/// 已存在时）立即用同一密码自检解锁一次——配对不上当场如实报错，不再把半成品
/// 留到首次派活才炸（512 的幂等跳过分支正是这么留下对不上的配对的）。
/// v0.1.521：自检最终仍失败时，若条目目录是本次新建的，先删掉目录与 .kcpass
/// 再返回错误，不留孤儿（518 当晚真机连建 4 次、自检全拦下、留下 4 个孤儿
/// 目录）；目录此前已存在的不是本次的产物，绝不删。
/// v0.1.526：定案做法——真实串改名 agy.keychain-db、login 只做链接（见
/// agent_agy_create_keychain）。按当前形态分流：Ready/LinkMissing（新方案的
/// 串已在，链接丢了 try_unlock 里会补）只验现状不重建；Legacy（≤523 的
/// login 名实体残留——那些条目从未通过自检、更没登录过）与 Absent 一律删净
/// 走新方案建串。失败文案与清理把关同前，诊断带系统原话。
/// v0.1.528：需要建串时先定位直建小助手 acm-keychain，缺失直接如实报错（不
/// 回落 CLI 建串）；失败文案把清理结果说满（已清理/未动旧目录二选一明示），
/// 前端改常驻失败提示承接（526 真机失败时用户只看到「没反应」）。
/// v0.1.529：解锁自检（Ready/LinkMissing 分支）也改走小助手（try_unlock 内
/// 全程小助手），故两种形态统一先定位小助手、缺失一律如实报错。
#[tauri::command]
fn agent_agy_setup_entry(app: tauri::AppHandle, entry_id: String) -> Result<String, String> {
    let _ = &app;
    let dir = agent_account_dir("antigravity", &entry_id, "isolated", "")
        .ok_or_else(|| "凭据目录路径不合法".to_string())?;
    let dir_pre_existed = dir.exists();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建条目目录失败：{e}"))?;
    #[cfg(target_os = "macos")]
    {
        let kc_link = agent_agy_keychain_path(&entry_id).ok_or_else(|| "条目标识不合法".to_string())?;
        let kc_real = agent_agy_keychain_real_path(&entry_id).ok_or_else(|| "条目标识不合法".to_string())?;
        if let Some(kc_dir) = kc_real.parent() {
            std::fs::create_dir_all(kc_dir).map_err(|e| format!("创建钥匙串目录失败：{e}"))?;
        }
        let pw = agent_agy_load_or_make_password(&entry_id)?;
        // v0.1.529：建串与解锁自检都经直建小助手（agy 流程内已无 CLI 调用），
        // 两种形态统一先定位小助手，缺失一律如实报错、不回落任何 CLI 路线
        let check = match agy_keychain_helper_path(&app) {
            None => Err("直建组件缺失：安装包里没有 acm-keychain 组件，无法建钥匙串，请重新安装最新版 AI 魔方".to_string()),
            Some(helper) => match agent_agy_kc_state_now(&kc_real, &kc_link) {
                AgyKcState::Ready | AgyKcState::LinkMissing => agent_agy_try_unlock(&helper, &kc_real, &kc_link, &pw),
                AgyKcState::Legacy | AgyKcState::Absent => agent_agy_create_keychain(&helper, &dir, &kc_real, &kc_link, &pw),
            },
        };
        if let Err(diag) = check {
            let cleaned = if dir_pre_existed { false } else {
                let _ = std::fs::remove_dir_all(&dir);
                if let Some(kcpass) = agent_agy_kcpass_path(&entry_id) { let _ = std::fs::remove_file(&kcpass); }
                true
            };
            // v0.1.528：清理结果必须在文案里说满——526 真机失败后用户无从判断
            // 条目到底留没留下来，清没清干净，只能说「没反应」
            return Err(format!(
                "钥匙串没有建成，这个账户没有添加成功。{}请稍后重新添加这个账户；若反复出现，请把这条报错发给开发者\n系统原话：\n{}",
                if cleaned { "本次新建的条目目录与密码文件已自动清理，不会留下半成品。" } else { "条目目录此前已存在，本次没有动它；可以删掉这个条目后重新添加。" },
                agent_agy_truncate(&diag, 1000)
            ));
        }
    }
    Ok(dir.to_string_lossy().to_string())
}

/// 派活前解锁条目钥匙串（重启/睡醒后会锁上）；失败如实报错、绝不带密码原文。
/// v0.1.518：解锁失败先自愈一次——条目从未登录过（HOME 下无令牌文件）时钥匙串里
/// 没有值得保护的数据，删掉旧串按 .kcpass 的密码重建再试；已登录过的条目绝不
/// 自动重建（会弄丢登录），如实报错让用户先在终端用该条目打开一次 agy。
/// v0.1.526：解锁只按真实路径（agy.keychain-db）走 try_unlock（链接丢失它会
/// 先补链接）；自愈重建改走定案的 agent_agy_create_keychain。存量形态处理：
/// login 路径是 ≤523 的旧实体文件（Legacy）时，未登录条目在自愈里被删净按
/// 新方案重建；已登录条目命中 Legacy 则带诊断报错、绝不动它（红线不变）。
/// 两处都不存在（Absent）维持「条目建得不完整、删掉重加」的既有报错。
/// v0.1.528：自愈重建经 agent_agy_create_keychain 走直建小助手；小助手缺失
/// 时带原诊断如实报错，不回落 CLI 建串。
/// v0.1.529：解锁本身也改走小助手（try_unlock 内部全程小助手、CLI 退场），
/// 故进门先定位小助手、缺失如实报错；自愈重建复用同一次定位的结果。
#[tauri::command]
fn agent_agy_unlock_keychain(app: tauri::AppHandle, entry_id: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let kc_link = agent_agy_keychain_path(&entry_id).ok_or_else(|| "条目标识不合法".to_string())?;
        let kc_real = agent_agy_keychain_real_path(&entry_id).ok_or_else(|| "条目标识不合法".to_string())?;
        if agent_agy_kc_state_now(&kc_real, &kc_link) == AgyKcState::Absent {
            return Err("这个账户条目的钥匙串不存在（条目可能建得不完整）：请删掉该条目后重新添加".to_string());
        }
        let pw = agent_agy_load_or_make_password(&entry_id)?;
        // v0.1.529：解锁与自愈重建都经直建小助手，进门先定位、缺失如实报错
        let helper = match agy_keychain_helper_path(&app) {
            Some(h) => h,
            None => return Err("这个账户的钥匙串解锁失败：直建组件（acm-keychain）缺失，无法解锁也无法自动重建，请重新安装最新版 AI 魔方后再试".to_string()),
        };
        // v0.1.533（问题二自愈）、v0.1.537（改直写 plist）：533 前建的条目
        // 钥匙串没登记进隔离 HOME 的搜索列表——派活前顺手静默补登记
        // （幂等；补不上不挡解锁，agy 侧的真实结果会如实落在任务卡上）。
        // 设置面板打开时也会补（命令 agent_agy_ensure_search_list），两处
        // 覆盖存量条目、不用删重建。
        if let Some(dir) = agent_account_dir("antigravity", &entry_id, "isolated", "") {
            let _ = agent_agy_register_in_search_list(&dir);
        }
        let diag = match agent_agy_try_unlock(&helper, &kc_real, &kc_link, &pw) {
            Ok(()) => return Ok(()),
            Err(diag) => diag,
        };
        let logged_in = agent_agy_token_path(&entry_id).map(|p| p.exists()).unwrap_or(false);
        if logged_in {
            return Err(format!(
                "这个账户的钥匙串解锁失败：它已经登录过，魔方没有自动重建钥匙串以免弄丢登录。请先在终端用这个条目打开一次 agy，再回来派活\n系统原话：\n{}",
                agent_agy_truncate(&diag, 1000)
            ));
        }
        let entry_dir = agent_account_dir("antigravity", &entry_id, "isolated", "")
            .ok_or_else(|| "凭据目录路径不合法".to_string())?;
        if let Err(diag2) = agent_agy_create_keychain(&helper, &entry_dir, &kc_real, &kc_link, &pw) {
            return Err(format!(
                "这个账户的钥匙串解锁失败，魔方自动重建后仍解不开：它还没登录过，可以删掉这个条目重新添加一次\n系统原话：\n{}",
                agent_agy_truncate(&diag2, 1000)
            ));
        }
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, &entry_id);
        Ok(())
    }
}

/// v0.1.533（问题二自愈）、v0.1.537（改直写 plist）：把存量条目的钥匙串
/// 补登记进隔离 HOME 的钥匙串搜索列表。设置面板每次探测时对每个 agy
/// 隔离条目静默调用（幂等、无弹窗、不读钥匙串内容）；成功（含本来就在
/// 列表里）返回 true；非 macOS / 条目还没有钥匙串 / 登记失败返回
/// false——自愈尽力而为、失败不打扰用户，派活前解锁命令里还会再补
/// 一次。登记机制与红线见 agent_agy_register_in_search_list（537 起只
/// 直写条目 HOME 的 plist 文件，不再经小助手与框架登记 API）。
#[tauri::command]
fn agent_agy_ensure_search_list(app: tauri::AppHandle, entry_id: String) -> bool {
    #[cfg(target_os = "macos")]
    {
        let _ = &app;
        let kc_real = match agent_agy_keychain_real_path(&entry_id) { Some(p) => p, None => return false };
        if !kc_real.exists() { return false }
        let dir = match agent_account_dir("antigravity", &entry_id, "isolated", "") { Some(d) => d, None => return false };
        let (ok, _) = agent_agy_register_in_search_list(&dir);
        ok
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, &entry_id);
        false
    }
}

#[cfg(test)]
mod remote_lan_ip_tests {
    use super::{remote_pick_lan_ip, remote_pick_mac, RemoteIface};
    use std::net::Ipv4Addr;

    fn ip(s: &str) -> Ipv4Addr { s.parse().unwrap() }

    #[test]
    fn picks_physical_wifi_over_tun() {
        // 真机翻车现场：TUN 的 198.18.0.1 与 Wi-Fi 的 192.168 共存时选后者
        let got = remote_pick_lan_ip(&[ip("198.18.0.1"), ip("192.168.1.20")]);
        assert_eq!(got, Some(ip("192.168.1.20")));
    }

    #[test]
    fn rejects_tun_loopback_linklocal_and_public() {
        assert_eq!(remote_pick_lan_ip(&[ip("198.18.0.1")]), None);
        assert_eq!(remote_pick_lan_ip(&[ip("127.0.0.1"), ip("169.254.1.1"), ip("8.8.8.8")]), None);
        assert_eq!(remote_pick_lan_ip(&[]), None);
    }

    #[test]
    fn rank_prefers_192_then_10_then_172() {
        assert_eq!(remote_pick_lan_ip(&[ip("172.16.0.5"), ip("10.0.0.5"), ip("192.168.0.5")]), Some(ip("192.168.0.5")));
        assert_eq!(remote_pick_lan_ip(&[ip("172.20.0.5"), ip("10.1.1.1")]), Some(ip("10.1.1.1")));
        // 172.32 已出 RFC1918 的 /12 范围，不算私有
        assert_eq!(remote_pick_lan_ip(&[ip("172.32.0.5")]), None);
    }

    fn iface(name: &str, ipv4: Option<&str>, mac: Option<[u8; 6]>) -> RemoteIface {
        RemoteIface { name: name.to_string(), ipv4: ipv4.map(|s| ip(s)), mac }
    }

    #[test]
    fn pick_mac_prefers_lan_ip_owner() {
        // 承载局域网 IP 的网卡优先于 en0（插着网线时 Wi-Fi 不是唤醒口）
        let list = vec![
            iface("en0", Some("192.168.1.30"), Some([0x3c, 0x22, 0xfb, 0x00, 0x00, 0x01])),
            iface("en7", Some("192.168.1.48"), Some([0x00, 0x50, 0xb6, 0x00, 0x00, 0x02])),
        ];
        assert_eq!(remote_pick_mac(&list, Some(ip("192.168.1.48"))), Some("00:50:b6:00:00:02".to_string()));
    }

    #[test]
    fn pick_mac_falls_back_to_en0_then_en_star() {
        let wifi_only = vec![
            iface("utun4", None, None),
            iface("en0", Some("192.168.1.48"), Some([0x3c, 0x22, 0xfb, 0x11, 0x22, 0x33])),
        ];
        assert_eq!(remote_pick_mac(&wifi_only, None), Some("3c:22:fb:11:22:33".to_string()));
        let no_en0 = vec![
            iface("en9", None, Some([0x00, 0x50, 0xb6, 0x00, 0x00, 0x09])),
            iface("en5", None, Some([0x00, 0x50, 0xb6, 0x00, 0x00, 0x05])),
        ];
        assert_eq!(remote_pick_mac(&no_en0, None), Some("00:50:b6:00:00:05".to_string()));
    }

    #[test]
    fn pick_mac_rejects_zero_and_multicast() {
        let bad = vec![
            iface("en0", Some("192.168.1.48"), Some([0, 0, 0, 0, 0, 0])),
            iface("en1", None, Some([0x01, 0x00, 0x5e, 0x00, 0x00, 0x01])),
        ];
        assert_eq!(remote_pick_mac(&bad, Some(ip("192.168.1.48"))), None);
        assert_eq!(remote_pick_mac(&[], None), None);
    }
}

#[cfg(test)]
mod agent_cli_dirs_tests {
    use super::agent_cli_home_dirs;
    use std::path::Path;

    #[test]
    fn home_dirs_cover_script_install_landings() {
        // v0.1.580：Kimi Code 官方脚本落 ~/.kimi-code/bin、agy 落 ~/.local/bin，
        // 两处都必须在检测清单里，装完才不会仍报未安装
        let dirs = agent_cli_home_dirs(Path::new("/Users/tester"));
        assert!(dirs.contains(&Path::new("/Users/tester/.kimi-code/bin").to_path_buf()));
        assert!(dirs.contains(&Path::new("/Users/tester/.local/bin").to_path_buf()));
    }
}

#[cfg(test)]
mod agy_path_pairing_tests {
    use super::{agent_agy_format_diag, agent_agy_kc_state, agent_agy_kc_state_now, agent_agy_make_link, agent_agy_paths, agent_agy_search_list_merged, agent_agy_truncate, AgyKcState, AGY_SEARCH_LIST_DICT, AGY_SEARCH_LIST_PLIST_FRESH};

    #[test]
    fn agy_truncate_bounds() {
        assert_eq!(agent_agy_truncate("  abc  ", 10), "abc");
        assert_eq!(agent_agy_truncate("", 10), "");
        let long = "钥".repeat(50);
        let out = agent_agy_truncate(&long, 10);
        // 按字符截断不切坏多字节字符：10 个字 + 省略号
        assert_eq!(out.chars().count(), 11);
        assert!(out.ends_with('…'));
        // 恰好等长不截断
        assert_eq!(agent_agy_truncate("12345", 5), "12345");
    }

    #[test]
    fn agy_format_diag_lines() {
        let steps = vec![
            ("钥匙串状态".to_string(), "文件存在（123 字节）；小助手状态校验成功".to_string()),
            ("按真实路径解锁".to_string(), "SecKeychainUnlock: The user name or passphrase you entered is not correct.\n第二行不该出现".to_string()),
            ("建 login 链接".to_string(), "".to_string()),
            ("链接校验".to_string(), "   \n".to_string()),
        ];
        let diag = agent_agy_format_diag(&steps);
        let lines: Vec<&str> = diag.lines().collect();
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0], "钥匙串状态：文件存在（123 字节）；小助手状态校验成功");
        // 只取首行
        assert!(lines[1].starts_with("按真实路径解锁：SecKeychainUnlock"));
        assert!(!diag.contains("第二行不该出现"));
        // 空输出与纯空白都写（无输出）
        assert_eq!(lines[2], "建 login 链接：（无输出）");
        assert_eq!(lines[3], "链接校验：（无输出）");
        // 诊断串里绝不该出现密码样式的长串被整段带出：超长首行截断到 200 字 + 省略号
        let noisy = vec![("按真实路径解锁".to_string(), "x".repeat(500))];
        let line = agent_agy_format_diag(&noisy);
        assert!(line.chars().count() <= "按真实路径解锁：".chars().count() + 201);
    }

    #[test]
    fn agy_kc_state_judgement() {
        // 同 ino（硬链接/符号链接跟随到同一文件）= 新方案就绪
        assert_eq!(agent_agy_kc_state(Some(42), Some(42)), AgyKcState::Ready);
        // 真实文件在、login 跟随不到 = 链接丢失，可补建
        assert_eq!(agent_agy_kc_state(Some(42), None), AgyKcState::LinkMissing);
        // ino 不同 = login 是独立实体文件（≤523 旧方案残留）
        assert_eq!(agent_agy_kc_state(Some(42), Some(7)), AgyKcState::Legacy);
        // 只剩 login 实体、真实文件不在 = 同样是旧残留
        assert_eq!(agent_agy_kc_state(None, Some(7)), AgyKcState::Legacy);
        // 两处都不在 = 还没建过
        assert_eq!(agent_agy_kc_state(None, None), AgyKcState::Absent);
    }

    #[test]
    fn agy_paths_pairing() {
        let home = std::path::Path::new("/Users/test");
        let (dir, kc_link, kc_real, kcpass) = agent_agy_paths(home, "ent-antigravity-abc-0").expect("路径应可解");
        assert_eq!(dir, home.join(".ai-credit-manager").join("agents").join("creds").join("antigravity").join("ent-antigravity-abc-0"));
        // 链接与真实文件必须同在条目 HOME 的 Library/Keychains 下：login 名只做
        // 链接、agy 名是真实文件——setup 建串与 unlock 解锁都经 agent_agy_paths
        // 取这组路径，配对关系由此保证；密码文件是条目目录同级的 <entry_id>.kcpass
        let kc_dir = dir.join("Library").join("Keychains");
        assert_eq!(kc_link, kc_dir.join("login.keychain-db"));
        assert_eq!(kc_real, kc_dir.join("agy.keychain-db"));
        assert_eq!(kcpass, dir.parent().unwrap().join("ent-antigravity-abc-0.kcpass"));
    }

    #[cfg(unix)]
    #[test]
    fn agy_make_link_and_state_now() {
        // 临时目录里走一遍真实文件系统：建真实文件 → 建硬链接 → 形态 Ready；
        // 删链接 → LinkMissing；login 处放独立实体文件 → Legacy
        let base = std::env::temp_dir().join(format!("acm-agy-link-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).expect("建临时目录");
        let real = base.join("agy.keychain-db");
        let link = base.join("login.keychain-db");
        std::fs::write(&real, b"fake-keychain").expect("写真实文件");
        assert_eq!(agent_agy_kc_state_now(&real, &link), AgyKcState::LinkMissing);
        agent_agy_make_link(&real, &link).expect("建链接应成功");
        assert_eq!(agent_agy_kc_state_now(&real, &link), AgyKcState::Ready);
        // 链接跟随读到的内容与真实文件一致
        assert_eq!(std::fs::read(&link).unwrap(), b"fake-keychain");
        // 删链接回 LinkMissing（try_unlock 会补建）
        std::fs::remove_file(&link).expect("删链接");
        assert_eq!(agent_agy_kc_state_now(&real, &link), AgyKcState::LinkMissing);
        // login 处是独立实体文件（ino 不同）= 旧方案残留
        std::fs::write(&link, b"legacy-keychain").expect("写旧实体文件");
        assert_eq!(agent_agy_kc_state_now(&real, &link), AgyKcState::Legacy);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn agy_paths_reject_traversal() {
        let home = std::path::Path::new("/Users/test");
        assert!(agent_agy_paths(home, "..").is_none());
        assert!(agent_agy_paths(home, "a/b").is_none());
        assert!(agent_agy_paths(home, "").is_none());
    }

    #[test]
    fn agy_search_list_fresh_template_matches_proven_layout() {
        // v0.1.537：无文件时生成的全文必须与真机手工直写并验通的模板逐字
        // 一致——DLDBSearchList 一条 dict、DbName/GUID/SubserviceType 齐全
        let out = agent_agy_search_list_merged(None).expect("无文件应生成模板");
        assert_eq!(out, AGY_SEARCH_LIST_PLIST_FRESH);
        assert!(out.contains("<key>DLDBSearchList</key>"));
        assert!(out.contains("<string>~/Library/Keychains/login.keychain</string>"));
        assert!(out.contains("{87191ca3-0fc9-11d4-849a-000502b52122}"));
        assert!(out.contains("<integer>6</integer>"));
        assert!(out.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>"));
        assert!(out.ends_with("</plist>\n"));
    }

    #[test]
    fn agy_search_list_merged_is_idempotent() {
        // 已登记（含刚生成的模板）再合并必须逐字不变——ensure 反复调用不重写
        let once = agent_agy_search_list_merged(None).expect("模板");
        let twice = agent_agy_search_list_merged(Some(&once)).expect("幂等");
        assert_eq!(once, twice);
    }

    #[test]
    fn agy_search_list_merge_preserves_existing_entries() {
        // 已有别的记录时只补本条：原记录逐字保留、本条 dict 插在数组收尾前
        let existing = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\">\n<dict>\n\t<key>DLDBSearchList</key>\n\t<array>\n\t\t<dict>\n\t\t\t<key>DbName</key>\n\t\t\t<string>~/Library/Keychains/other.keychain</string>\n\t\t</dict>\n\t</array>\n</dict>\n</plist>\n";
        let merged = agent_agy_search_list_merged(Some(existing)).expect("可合并");
        assert!(merged.contains("~/Library/Keychains/other.keychain"));
        assert!(merged.contains("~/Library/Keychains/login.keychain"));
        assert!(merged.find("other.keychain").unwrap() < merged.find("login.keychain").unwrap());
        assert!(merged.ends_with("\t</array>\n</dict>\n</plist>\n"));
        // 合并结果再合并仍幂等
        assert_eq!(agent_agy_search_list_merged(Some(&merged)).as_deref(), Some(merged.as_str()));
        // 插入片段与模板内的 dict 逐字一致
        assert!(merged.contains(AGY_SEARCH_LIST_DICT));
    }

    #[test]
    fn agy_search_list_merge_rejects_unrecognized() {
        // 结构认不出（无 DLDBSearchList / 无数组收尾）→ None，调用方不覆盖
        assert!(agent_agy_search_list_merged(Some("not a plist")).is_none());
        assert!(agent_agy_search_list_merged(Some("<plist><dict></dict></plist>")).is_none());
    }
}

// ---------------- 导入会话：读各 CLI 本地会话存档（v0.1.512 ①） ----------------
// 只读元信息：会话 id / 标题 / 工作目录 / 时间。标题优先取存档自带字段，没有就取首条
// 用户输入截断并标注来源；解析不出的存档计入 skipped、不糊原始报错给界面。

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AgentSessionHomeIn {
    entry_id: String,
    entry_label: String,
    home_path: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentSessionOut {
    entry_id: String,
    entry_label: String,
    session_id: String,
    title: String,
    /// "archive" = 存档自带标题；"first-input" = 取首条用户输入；"none" = 无标题可取
    title_source: String,
    cwd: String,
    created_at: i64,
    updated_at: i64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentSessionListOut {
    sessions: Vec<AgentSessionOut>,
    skipped: u32,
}

fn sess_mtime_ms(p: &std::path::Path) -> i64 {
    std::fs::metadata(p).ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn sess_read_head_lines(p: &std::path::Path, max_lines: usize, max_bytes: usize) -> Vec<String> {
    use std::io::{BufRead, BufReader, Read};
    let f = match std::fs::File::open(p) { Ok(f) => f, Err(_) => return vec![] };
    let mut reader = BufReader::new(f.take(max_bytes as u64));
    let mut out = Vec::new();
    let mut line = String::new();
    loop {
        if out.len() >= max_lines { break }
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => out.push(line.trim().to_string()),
            Err(_) => break,
        }
    }
    out
}

/// v0.1.519（③）：DSH v4 存档是 zstd 压缩的 JSONL（session.v4.jsonl.zstd），
/// 512 的解析器只认明文 .jsonl、读不到里面，故列表全是无标题/没记工作目录。
/// 这里做头部流式解压：只解出前 max_bytes 字节、取前 max_lines 行就停，
/// 不整包解压；解压或读到一半出错就返回已读到的行（调用方还有目录名兜底）。
fn sess_read_zstd_head_lines(p: &std::path::Path, max_lines: usize, max_bytes: usize) -> Vec<String> {
    use std::io::{BufRead, BufReader, Read};
    let f = match std::fs::File::open(p) { Ok(f) => f, Err(_) => return vec![] };
    let dec = match zstd::stream::read::Decoder::new(f) { Ok(d) => d, Err(_) => return vec![] };
    let mut reader = BufReader::new(dec.take(max_bytes as u64));
    let mut out = Vec::new();
    let mut line = String::new();
    loop {
        if out.len() >= max_lines { break }
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => out.push(line.trim().to_string()),
            Err(_) => break,
        }
    }
    out
}

/// 按文件形态选读法：.zstd 走流式解压，其余按明文头部读
fn sess_read_archive_head_lines(p: &std::path::Path, max_lines: usize, max_bytes: usize) -> Vec<String> {
    if p.to_string_lossy().ends_with(".zstd") {
        sess_read_zstd_head_lines(p, max_lines, max_bytes)
    } else {
        sess_read_head_lines(p, max_lines, max_bytes)
    }
}

/// DSH 存档按工作目录分组存放，父目录名是 cwd 的编码：'/' 换成 '-'、首尾各加一对 '-'。
/// 解码候选（纯函数，单测覆盖）：--Users-andre-- → /Users/andre；--root-- 是根目录
/// 的编码（今晚 headless 在 / 下跑出的存档实证），候选 ["/", "/root"] 由调用方按存在性挑。
fn sess_decode_cwd_candidates(name: &str) -> Vec<String> {
    let inner = match name.strip_prefix("--").and_then(|s| s.strip_suffix("--")) {
        Some(s) if !s.is_empty() => s,
        _ => return vec![],
    };
    if inner == "root" { return vec!["/".to_string(), "/root".to_string()] }
    vec![format!("/{}", inner.replace('-', "/"))]
}

/// 从存档父目录名兜底解工作目录：候选里第一个真实存在的目录才算数，
/// 一个都不存在就返回空（宁可显示「没记工作目录」，不拿解码猜测冒充）。
fn sess_cwd_from_dirname(parent_name: &str) -> String {
    for cand in sess_decode_cwd_candidates(parent_name) {
        if std::path::Path::new(&cand).is_dir() { return cand }
    }
    String::new()
}

fn sess_truncate(s: &str, max_chars: usize) -> String {
    let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().count() <= max_chars { t } else { format!("{}…", t.chars().take(max_chars).collect::<String>()) }
}

/// 解析 ISO8601（YYYY-MM-DDTHH:MM:SS(.fff)Z）为毫秒；失败返回 0（调用方退回文件时间）
fn sess_parse_iso_ms(s: &str) -> i64 {
    if s.len() < 19 { return 0 }
    let num = |a: usize, n: usize| -> Option<i64> { s.get(a..a + n)?.parse().ok() };
    let (y, mo, d) = match (num(0, 4), num(5, 2), num(8, 2)) { (Some(a), Some(b), Some(c)) => (a, b, c), _ => return 0 };
    let (h, mi, sec) = match (num(11, 2), num(14, 2), num(17, 2)) { (Some(a), Some(b), Some(c)) => (a, b, c), _ => return 0 };
    let yy = if mo <= 2 { y - 1 } else { y };
    let era = if yy >= 0 { yy } else { yy - 399 } / 400;
    let yoe = yy - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let mut ms = (((days * 24 + h) * 60 + mi) * 60 + sec) * 1000;
    if s.len() > 20 && s.as_bytes()[19] == b'.' {
        if let Some(frac) = s.get(20..23) { if let Ok(f) = frac.parse::<i64>() { ms += f } }
    }
    ms
}

fn sess_uuid_from_name(p: &std::path::Path) -> Option<String> {
    let name = p.file_name()?.to_string_lossy().to_string();
    let stem = name.strip_suffix(".jsonl").unwrap_or(&name);
    if stem.len() < 36 { return None }
    let tail = &stem[stem.len() - 36..];
    let ok = tail.chars().enumerate().all(|(i, c)| match i {
        8 | 13 | 18 | 23 => c == '-',
        _ => c.is_ascii_hexdigit(),
    });
    if ok { Some(tail.to_string()) } else { None }
}

/// Codex rollout 里的一条用户输入文本（跳过环境注入块，只认真实用户消息）
fn sess_codex_user_text(v: &serde_json::Value) -> Option<String> {
    let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
    let pl = v.get("payload")?;
    if ty == "response_item" {
        if pl.get("type").and_then(|x| x.as_str()) != Some("message") { return None }
        if pl.get("role").and_then(|x| x.as_str()) != Some("user") { return None }
        for c in pl.get("content")?.as_array()? {
            if let Some(t) = c.get("text").and_then(|x| x.as_str()) {
                let t = t.trim();
                if !t.is_empty() && !t.starts_with('<') && !t.starts_with("# AGENTS.md") {
                    return Some(t.to_string());
                }
            }
        }
        return None;
    }
    if ty == "event_msg" && pl.get("type").and_then(|x| x.as_str()) == Some("user_message") {
        if let Some(m) = pl.get("message").and_then(|x| x.as_str()) {
            let m = m.trim();
            if !m.is_empty() { return Some(m.to_string()) }
        }
    }
    None
}

fn sess_parse_codex_file(p: &std::path::Path, entry: &AgentSessionHomeIn, skipped: &mut u32) -> Option<AgentSessionOut> {
    let lines = sess_read_head_lines(p, 220, 512 * 1024);
    let mut session_id = String::new();
    let mut cwd = String::new();
    let mut created_at = 0i64;
    let mut title = String::new();
    let mut title_source = "none".to_string();
    for line in &lines {
        if !line.starts_with('{') { continue }
        let v: serde_json::Value = match serde_json::from_str(line) { Ok(v) => v, Err(_) => continue };
        if v.get("type").and_then(|x| x.as_str()) == Some("session_meta") && session_id.is_empty() {
            let pl = v.get("payload").cloned().unwrap_or(serde_json::Value::Null);
            if let Some(id) = pl.get("id").and_then(|x| x.as_str()) { session_id = id.to_string(); }
            if let Some(c) = pl.get("cwd").and_then(|x| x.as_str()) { cwd = c.to_string(); }
            if let Some(ts) = pl.get("timestamp").and_then(|x| x.as_str()) { created_at = sess_parse_iso_ms(ts); }
            if let Some(t) = pl.get("title").and_then(|x| x.as_str()) {
                if !t.trim().is_empty() { title = sess_truncate(t, 90); title_source = "archive".to_string(); }
            }
        }
        if title.is_empty() {
            if let Some(t) = sess_codex_user_text(&v) {
                title = sess_truncate(&t, 90);
                title_source = "first-input".to_string();
            }
        }
        if !session_id.is_empty() && !title.is_empty() { break }
    }
    if session_id.is_empty() {
        if let Some(id) = sess_uuid_from_name(p) { session_id = id; }
    }
    if session_id.is_empty() { *skipped += 1; return None }
    let updated_at = sess_mtime_ms(p);
    if created_at == 0 { created_at = updated_at }
    Some(AgentSessionOut {
        entry_id: entry.entry_id.clone(), entry_label: entry.entry_label.clone(),
        session_id, title, title_source, cwd, created_at, updated_at,
    })
}

fn sess_collect_jsonl(dir: &std::path::Path, depth: usize, out: &mut Vec<std::path::PathBuf>) {
    if depth > 4 { return }
    if let Ok(rd) = std::fs::read_dir(dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if p.is_dir() {
                sess_collect_jsonl(&p, depth + 1, out);
            } else if ent.file_name().to_string_lossy().starts_with("rollout-")
                && p.extension().map(|e| e == "jsonl").unwrap_or(false) {
                out.push(p);
            }
        }
    }
}

/// 从一个 JSON 值里掏纯文本：字符串直取；数组取各段 text 拼接；对象取 content/text
fn sess_text_of(v: &serde_json::Value) -> Option<String> {
    if let Some(s) = v.as_str() {
        let s = s.trim();
        if !s.is_empty() { return Some(s.to_string()) }
        return None;
    }
    if let Some(arr) = v.as_array() {
        let mut parts = Vec::new();
        for c in arr {
            if let Some(t) = c.get("text").and_then(|x| x.as_str()) { parts.push(t.to_string()) }
            else if let Some(t) = c.as_str() { parts.push(t.to_string()) }
        }
        let joined = parts.join(" ").trim().to_string();
        if !joined.is_empty() { return Some(joined) }
        return None;
    }
    if v.is_object() {
        for key in ["content", "text"] {
            if let Some(inner) = v.get(key) {
                if let Some(t) = sess_text_of(inner) { return Some(t) }
            }
        }
    }
    None
}

/// DSH 事件里的一条用户输入文本（v0.1.519 ③）：认几种已知形状——role=user 的
/// 消息事件、type 带 user/input 的事件；跳过以 '<' 开头的注入块，不冒充用户的话。
fn sess_dsh_user_text(v: &serde_json::Value) -> Option<String> {
    let data = v.get("data").cloned().unwrap_or(serde_json::Value::Null);
    for o in [v, &data] {
        if o.get("role").and_then(|x| x.as_str()) == Some("user") {
            for key in ["content", "message", "text"] {
                if let Some(inner) = o.get(key) {
                    if let Some(t) = sess_text_of(inner) {
                        if !t.starts_with('<') { return Some(t) }
                    }
                }
            }
        }
        let ty = o.get("type").and_then(|x| x.as_str()).unwrap_or("");
        if ty.contains("user") || ty == "input" || ty == "user_input" || ty == "prompt" {
            for key in ["text", "message", "content", "input", "prompt"] {
                if let Some(inner) = o.get(key) {
                    if let Some(t) = sess_text_of(inner) {
                        if !t.starts_with('<') { return Some(t) }
                    }
                }
            }
        }
    }
    None
}

/// DSH 事件日志里尽力提取 (会话 id, 标题, 标题来源, 工作目录)：认标题事件与头部字段
/// 几种已知形状；存档没自带标题时退回首条用户输入（截断 40 字、来源标 first-input）。
fn sess_dsh_extract(lines: &[String]) -> (String, String, String, String) {
    let mut id = String::new();
    let mut title = String::new();
    let mut title_source = "none".to_string();
    let mut first_input = String::new();
    let mut cwd = String::new();
    for line in lines {
        if !line.starts_with('{') { continue }
        let v: serde_json::Value = match serde_json::from_str(line) { Ok(v) => v, Err(_) => continue };
        let ty = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
        let data = v.get("data").cloned().unwrap_or(serde_json::Value::Null);
        if id.is_empty() {
            for cand in [
                v.get("sessionId"), v.get("session_id"),
                data.get("sessionId"), data.get("session_id"),
                if ty.contains("header") || ty == "session" { v.get("id") } else { None },
            ] {
                if let Some(s) = cand.and_then(|x| x.as_str()) { if !s.is_empty() { id = s.to_string(); break } }
            }
        }
        if cwd.is_empty() {
            for cand in [v.get("cwd"), data.get("cwd")] {
                if let Some(s) = cand.and_then(|x| x.as_str()) { if !s.is_empty() { cwd = s.to_string(); break } }
            }
        }
        if title.is_empty() && ty.contains("title") {
            for cand in [data.get("title"), v.get("title")] {
                if let Some(s) = cand.and_then(|x| x.as_str()) {
                    if !s.trim().is_empty() { title = sess_truncate(s, 90); title_source = "archive".to_string(); break }
                }
            }
        }
        if first_input.is_empty() {
            if let Some(t) = sess_dsh_user_text(&v) { first_input = sess_truncate(&t, 40) }
        }
        if !id.is_empty() && !title.is_empty() && !cwd.is_empty() { break }
    }
    if title.is_empty() && !first_input.is_empty() {
        title = first_input;
        title_source = "first-input".to_string();
    }
    (id, title, title_source, cwd)
}

fn sess_parse_dsh_dir(dir: &std::path::Path, entry: &AgentSessionHomeIn) -> Option<AgentSessionOut> {
    let rd = std::fs::read_dir(dir).ok()?;
    let mut jsonl_files: Vec<std::path::PathBuf> = Vec::new();
    let mut meta: Option<serde_json::Value> = None;
    let mut latest = sess_mtime_ms(dir);
    for ent in rd.flatten() {
        let p = ent.path();
        if !p.is_file() { continue }
        latest = latest.max(sess_mtime_ms(&p));
        let name = ent.file_name().to_string_lossy().to_string();
        if name.ends_with(".jsonl") || name.ends_with(".jsonl.zstd") {
            jsonl_files.push(p);
        } else if matches!(name.as_str(), "header.json" | "session.json" | "meta.json" | "index.json") {
            if let Ok(text) = std::fs::read_to_string(&p) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) { meta = Some(v); }
            }
        }
    }
    let mut id = String::new();
    let mut title = String::new();
    let mut title_source = "none".to_string();
    let mut cwd = String::new();
    let mut created_at = 0i64;
    if let Some(m) = &meta {
        for cand in [m.get("id"), m.get("sessionId"), m.get("session_id")] {
            if let Some(s) = cand.and_then(|x| x.as_str()) { if !s.is_empty() { id = s.to_string(); break } }
        }
        if let Some(t) = m.get("title").and_then(|x| x.as_str()) {
            if !t.trim().is_empty() { title = sess_truncate(t, 90); title_source = "archive".to_string(); }
        }
        if let Some(c) = m.get("cwd").and_then(|x| x.as_str()) { cwd = c.to_string(); }
        if let Some(n) = m.get("createdAt").and_then(|x| x.as_i64()) { created_at = n }
        if created_at == 0 {
            if let Some(s) = m.get("createdAt").and_then(|x| x.as_str()) { created_at = sess_parse_iso_ms(s) }
        }
    }
    if id.is_empty() || title.is_empty() || cwd.is_empty() {
        // v0.1.519（③）：读取按形态分流——.jsonl.zstd 走头部流式解压，明文走头部直读
        for f in &jsonl_files {
            let lines = sess_read_archive_head_lines(f, 160, 256 * 1024);
            let (i2, t2, ts2, c2) = sess_dsh_extract(&lines);
            if id.is_empty() { id = i2 }
            if title.is_empty() && !t2.is_empty() { title = t2; title_source = ts2 }
            if cwd.is_empty() { cwd = c2 }
            if !id.is_empty() && !title.is_empty() && !cwd.is_empty() { break }
        }
    }
    if cwd.is_empty() {
        // 存档里没解出工作目录：退回父目录名解码（父目录名就是 cwd 的编码）
        if let Some(parent_name) = dir.parent().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().to_string()) {
            cwd = sess_cwd_from_dirname(&parent_name);
        }
    }
    if id.is_empty() {
        id = dir.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    }
    if id.is_empty() { return None }
    if created_at == 0 { created_at = latest }
    Some(AgentSessionOut {
        entry_id: entry.entry_id.clone(), entry_label: entry.entry_label.clone(),
        session_id: id, title, title_source, cwd, created_at, updated_at: latest,
    })
}

fn sess_parse_dsh_file(p: &std::path::Path, entry: &AgentSessionHomeIn) -> Option<AgentSessionOut> {
    let lines = sess_read_archive_head_lines(p, 160, 256 * 1024);
    let (mut id, title, title_source, mut cwd) = sess_dsh_extract(&lines);
    if id.is_empty() {
        if let Some(u) = sess_uuid_from_name(p) { id = u }
    }
    if id.is_empty() { return None }
    if cwd.is_empty() {
        if let Some(parent_name) = p.parent().and_then(|d| d.file_name()).map(|n| n.to_string_lossy().to_string()) {
            cwd = sess_cwd_from_dirname(&parent_name);
        }
    }
    let updated_at = sess_mtime_ms(p);
    Some(AgentSessionOut {
        entry_id: entry.entry_id.clone(), entry_label: entry.entry_label.clone(),
        session_id: id, title, title_source, cwd, created_at: updated_at, updated_at,
    })
}

fn sess_looks_like_session_id(name: &str) -> bool {
    name.len() >= 8 && name.len() <= 80
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && name.chars().filter(|c| c.is_ascii_digit()).count() >= 2
}

fn sess_walk_dsh(dir: &std::path::Path, depth: usize, entry: &AgentSessionHomeIn, out: &mut Vec<AgentSessionOut>, skipped: &mut u32) {
    if depth > 5 { return }
    let rd = match std::fs::read_dir(dir) { Ok(r) => r, Err(_) => return };
    let mut subdirs: Vec<std::path::PathBuf> = Vec::new();
    for ent in rd.flatten() {
        let p = ent.path();
        let name = ent.file_name().to_string_lossy().to_string();
        if p.is_dir() {
            if sess_looks_like_session_id(&name) {
                match sess_parse_dsh_dir(&p, entry) {
                    Some(s) => out.push(s),
                    None => *skipped += 1,
                }
            } else {
                subdirs.push(p);
            }
        } else if name.ends_with(".jsonl") || name.ends_with(".jsonl.zstd") {
            match sess_parse_dsh_file(&p, entry) {
                Some(s) => out.push(s),
                None => *skipped += 1,
            }
        }
    }
    for d in subdirs { sess_walk_dsh(&d, depth + 1, entry, out, skipped); }
}

/// 列出某 Agent 在各账户条目 HOME 下的本地会话存档（DSH 发现式扫描多个候选根：
/// DSH_HOME 直下与各 profile 下的 sessions/projects；Codex 认 CODEX_HOME/sessions）
#[tauri::command]
fn agent_list_sessions(agent_id: String, homes: Vec<AgentSessionHomeIn>) -> AgentSessionListOut {
    let mut sessions: Vec<AgentSessionOut> = Vec::new();
    let mut skipped: u32 = 0;
    for home in &homes {
        if home.home_path.is_empty() { continue }
        let hp = std::path::PathBuf::from(&home.home_path);
        if !hp.is_dir() { continue }
        if agent_id == "codex-desktop" {
            let mut files = Vec::new();
            sess_collect_jsonl(&hp.join("sessions"), 0, &mut files);
            for f in files {
                if let Some(s) = sess_parse_codex_file(&f, home, &mut skipped) { sessions.push(s); }
            }
        } else if agent_id == "dsh" {
            let mut roots: Vec<std::path::PathBuf> = vec![hp.join("sessions"), hp.join("projects")];
            if let Ok(rd) = std::fs::read_dir(hp.join("profiles")) {
                for ent in rd.flatten() {
                    roots.push(ent.path().join("sessions"));
                    roots.push(ent.path().join("projects"));
                }
            }
            for root in roots {
                if root.is_dir() { sess_walk_dsh(&root, 0, home, &mut sessions, &mut skipped); }
            }
        }
    }
    let mut seen = std::collections::HashSet::new();
    sessions.retain(|s| seen.insert(format!("{}::{}", s.entry_id, s.session_id)));
    sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    sessions.truncate(120);
    AgentSessionListOut { sessions, skipped }
}

// ---------------- 赛马：git worktree 操作（v0.1.512 ②） ----------------
// 全部走 git 参数数组（不拼 shell 字符串）；分支名逐段校验，防注入怪名。

fn agent_git_run(repo: &std::path::Path, args: &[&str]) -> Result<String, String> {
    let out = std::process::Command::new("git").arg("-C").arg(repo).args(args)
        .output().map_err(|e| format!("调用 git 失败：{e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        let tail = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let tail: String = tail.chars().take(300).collect();
        Err(if tail.is_empty() { "git 执行失败".to_string() } else { tail })
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentGitInfoOut {
    is_repo: bool,
    branch: String,
}

#[tauri::command]
fn agent_git_info(dir: String) -> AgentGitInfoOut {
    let p = std::path::PathBuf::from(&dir);
    if dir.is_empty() || !p.is_dir() {
        return AgentGitInfoOut { is_repo: false, branch: String::new() };
    }
    match agent_git_run(&p, &["rev-parse", "--is-inside-work-tree"]) {
        Ok(s) if s.trim() == "true" => {
            let branch = agent_git_run(&p, &["rev-parse", "--abbrev-ref", "HEAD"])
                .map(|s| s.trim().to_string()).unwrap_or_default();
            AgentGitInfoOut { is_repo: true, branch }
        }
        _ => AgentGitInfoOut { is_repo: false, branch: String::new() },
    }
}

fn agent_branch_ok(branch: &str) -> bool {
    !branch.is_empty() && branch.len() <= 120
        && branch.split('/').all(|seg| agent_safe_segment(seg))
}

#[tauri::command]
fn agent_worktree_add(repo: String, branch: String, path: String) -> Result<(), String> {
    if !agent_branch_ok(&branch) { return Err("分支名不合法".to_string()) }
    let repo_p = std::path::PathBuf::from(&repo);
    let wt_p = std::path::PathBuf::from(&path);
    if !repo_p.is_dir() { return Err("仓库目录不存在".to_string()) }
    if wt_p.exists() { return Err("赛马工作目录已存在（可能上次没清理干净），请先到仓库目录里检查".to_string()) }
    if let Some(parent) = wt_p.parent() { let _ = std::fs::create_dir_all(parent); }
    agent_git_run(&repo_p, &["worktree", "add", "-b", &branch, &path]).map(|_| ())
        .map_err(|e| format!("建赛马工作区失败：{e}"))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentWorktreeDiffOut {
    stat: String,
    diff: String,
    changed_files: Vec<String>,
}

#[tauri::command]
fn agent_worktree_diff(worktree: String) -> Result<AgentWorktreeDiffOut, String> {
    let p = std::path::PathBuf::from(&worktree);
    if !p.is_dir() { return Err("赛马工作区不存在（可能已被清理）".to_string()) }
    let status = agent_git_run(&p, &["status", "--porcelain"]).unwrap_or_default();
    let mut changed: Vec<String> = Vec::new();
    let mut untracked: Vec<String> = Vec::new();
    for l in status.lines() {
        if l.len() > 3 {
            let f = l[3..].trim().to_string();
            if l.starts_with("??") { untracked.push(f.clone()); }
            if !f.is_empty() { changed.push(f); }
        }
    }
    changed.sort();
    changed.dedup();
    let stat = agent_git_run(&p, &["diff", "HEAD", "--stat"]).unwrap_or_default();
    let mut diff = agent_git_run(&p, &["diff", "HEAD"]).unwrap_or_default();
    const CAP: usize = 120_000;
    if diff.len() > CAP {
        diff = diff.chars().take(CAP).collect();
        diff.push_str("\n…（diff 过长已截断，对比时请以文件清单与统计为准）");
    }
    if !untracked.is_empty() {
        diff.push_str("\n\n【未跟踪的新文件（内容未纳入 diff 对比）】\n");
        for f in &untracked { diff.push_str(&format!("- {f}\n")); }
    }
    Ok(AgentWorktreeDiffOut { stat, diff, changed_files: changed })
}

#[tauri::command]
fn agent_worktree_merge(repo: String, branch: String) -> Result<String, String> {
    if !agent_branch_ok(&branch) { return Err("分支名不合法".to_string()) }
    let p = std::path::PathBuf::from(&repo);
    if !p.is_dir() { return Err("仓库目录不存在".to_string()) }
    // 合并前要求主工作区干净：有未提交改动时合并会把用户手头的活搅在一起，先停住
    let status = agent_git_run(&p, &["status", "--porcelain"]).unwrap_or_default();
    if !status.trim().is_empty() {
        return Err("主仓库有未提交的改动：先在仓库里提交或暂存，再回来合并胜出版本".to_string());
    }
    let msg = format!("赛马胜出合并：{branch}");
    agent_git_run(&p, &["merge", "--no-ff", "-m", &msg, &branch])
        .map(|_| "merged".to_string())
        .map_err(|e| format!("合并失败（可能有冲突，需要你在仓库里手动处理）：{e}"))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentWorktreeRemoveOut {
    worktree_removed: bool,
    branch_deleted: bool,
    note: String,
}

#[tauri::command]
fn agent_worktree_remove(repo: String, path: String, branch: String) -> AgentWorktreeRemoveOut {
    let p = std::path::PathBuf::from(&repo);
    let mut note = String::new();
    let wt_ok = agent_git_run(&p, &["worktree", "remove", "--force", &path]).is_ok();
    if !wt_ok {
        // 工作区已被手动删过等情形：清残留目录 + prune 登记
        let _ = std::fs::remove_dir_all(&path);
        let _ = agent_git_run(&p, &["worktree", "prune"]);
        note = "工作区目录已按残留清理".to_string();
    }
    let br_ok = if agent_branch_ok(&branch) {
        agent_git_run(&p, &["branch", "-D", &branch]).is_ok()
    } else { false };
    AgentWorktreeRemoveOut { worktree_removed: wt_ok, branch_deleted: br_ok, note }
}

/// 按需打开桌面应用：只负责拉起，绝不强杀用户应用。
#[tauri::command]
fn agent_launch_app(app_names: Vec<String>, bundle_ids: Vec<String>) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        for name in &app_names {
            if agent_app_path(name).is_some() {
                let ok = std::process::Command::new("open").arg("-a").arg(name).status()
                    .map(|s| s.success()).unwrap_or(false);
                if ok { return Ok(true); }
            }
        }
        for bid in &bundle_ids {
            if bid.is_empty() || !bid.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') { continue }
            if let Ok(out) = std::process::Command::new("mdfind")
                .arg(format!("kMDItemCFBundleIdentifier == '{}'", bid)).output()
            {
                if !out.stdout.is_empty() {
                    let ok = std::process::Command::new("open").arg("-b").arg(bid).status()
                        .map(|s| s.success()).unwrap_or(false);
                    if ok { return Ok(true); }
                }
            }
        }
        Ok(false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app_names, bundle_ids);
        Ok(false)
    }
}

struct AgentRun {
    child: std::process::Child,
    output: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    exit_code: Option<i32>,
}

fn agent_runs() -> &'static std::sync::Mutex<std::collections::HashMap<String, AgentRun>> {
    static RUNS: OnceLock<std::sync::Mutex<std::collections::HashMap<String, AgentRun>>> = OnceLock::new();
    RUNS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

#[cfg(unix)]
extern "C" { fn setsid() -> i32; }


/// GUI 进程缺失、终端里却有的环境（v0.1.629）：代理与 XDG 目录。
/// DevEco/OpenCode 的登录凭据与模型刷新走 XDG 目录 + 网络：终端设了
/// XDG_*/HTTP(S)_PROXY 而 GUI 没继承时，stats（本地库）通、models（要
/// 读凭据+联网）挂——与真机症状一致。从登录 shell 白名单补齐，缓存一次，
/// 3 秒不返回就放弃（不拖住派活）。
fn agent_login_shell_env() -> &'static Vec<(String, String)> {
    static CACHE: OnceLock<Vec<(String, String)>> = OnceLock::new();
    CACHE.get_or_init(|| {
        let mut out: Vec<(String, String)> = Vec::new();
        #[cfg(unix)]
        {
            const KEYS: [&str; 12] = [
                "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY",
                "http_proxy", "https_proxy", "all_proxy", "no_proxy",
                "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME",
            ];
            let missing: Vec<&str> = KEYS.iter().copied()
                .filter(|k| std::env::var_os(k).is_none()).collect();
            if !missing.is_empty() {
                let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
                let script = missing.iter()
                    .map(|k| format!("printf '%s\\t%s\\n' '{}' \"${}\"", k, k))
                    .collect::<Vec<_>>().join("; ");
                if let Ok(mut child) = std::process::Command::new(&shell)
                    .args(["-lc", &script])
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::piped())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                {
                    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
                    loop {
                        match child.try_wait() {
                            Ok(Some(_)) => break,
                            Ok(None) => {
                                if std::time::Instant::now() > deadline {
                                    let _ = child.kill();
                                    let _ = child.wait();
                                    return out;
                                }
                                std::thread::sleep(std::time::Duration::from_millis(50));
                            }
                            Err(_) => return out,
                        }
                    }
                    if let Some(mut so) = child.stdout.take() {
                        use std::io::Read;
                        let mut text = String::new();
                        let _ = so.read_to_string(&mut text);
                        for line in text.lines() {
                            if let Some((k, v)) = line.split_once('\t') {
                                if KEYS.contains(&k) && !v.trim().is_empty() {
                                    out.push((k.to_string(), v.trim().to_string()));
                                }
                            }
                        }
                    }
                }
            }
        }
        out
    })
}

#[tauri::command]
fn agent_run_start(run_id: String, command: String, args: Vec<String>, cwd: String, env_pairs: Vec<(String, String)>) -> Result<u32, String> {
    use std::process::{Command, Stdio};
    let mut map = agent_runs().lock().map_err(|_| "进程表锁定失败".to_string())?;
    if let Some(e) = map.get_mut(&run_id) {
        if matches!(e.child.try_wait(), Ok(None)) { return Err("该任务进程已在运行".into()); }
    }
    map.remove(&run_id);
    let cmd_path = agent_resolve_cli(&command)
        .ok_or_else(|| format!("找不到命令 {}（请先安装并确保终端里能运行）", command))?;
    // v0.1.511（⑥）：PATH 把已解析命令的所在目录置于最前——resolve 走登录 shell 兜底时
    // 命令可能在补全目录之外，env node 脚本会因缺 node 启动失败（Codex 真机实证）
    let child_path = agent_child_path(&cmd_path);
    let mut cmd = Command::new(&cmd_path);
    // v0.1.629：stdin 明确关闭——OpenCode 系非 TTY 下会等 stdin EOF 才动
    // （models/run 挂起、stats 不读 stdin 所以通）；TERM/NO_COLOR 去交互色码
    cmd.args(&args).env("PATH", &child_path)
        .env("TERM", "dumb").env("NO_COLOR", "1")
        .stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (k, v) in agent_login_shell_env() {
        if std::env::var_os(k).is_none() { cmd.env(k, v); }
    }
    for (k, v) in &env_pairs {
        // 环境变量名只允许大写字母/数字/下划线，防注入怪名
        if !k.is_empty() && k.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_') {
            cmd.env(k, v);
        }
    }
    if !cwd.is_empty() && std::path::Path::new(&cwd).is_dir() {
        cmd.current_dir(&cwd);
    } else if let Some(home) = std::env::var_os("HOME") {
        // GUI 进程 cwd 常为 /，配置扫描/相对路径全错位；缺省落 HOME 与终端一致
        cmd.current_dir(home);
    }
    #[cfg(unix)]
    unsafe {
        use std::os::unix::process::CommandExt;
        cmd.pre_exec(|| {
            // 子进程在 fork 后、exec 前执行：自成进程组，停止时可整组杀掉不误伤 App
            let rc = unsafe { setsid() };
            if rc == -1 { return Err(std::io::Error::last_os_error()); }
            Ok(())
        });
    }
    let mut child = cmd.spawn().map_err(|e| format!("启动失败：{}", e))?;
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
                            if v.len() > 2000 { let excess = v.len() - 2000; v.drain(0..excess); }
                        }
                    }
                    Err(_) => break,
                }
            }
        });
    }
    if let Some(out) = child.stdout.take() { drain(out, output.clone()); }
    if let Some(err) = child.stderr.take() { drain(err, output.clone()); }
    map.insert(run_id, AgentRun { child, output, exit_code: None });
    Ok(pid)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentRunPoll {
    lines: Vec<String>,
    next: usize,
    running: bool,
    exit_code: Option<i32>,
}

#[tauri::command]
fn agent_run_poll(run_id: String, cursor: usize) -> AgentRunPoll {
    let mut map = match agent_runs().lock() { Ok(m) => m, Err(_) => return AgentRunPoll { lines: vec![], next: cursor, running: false, exit_code: None } };
    let entry = match map.get_mut(&run_id) { Some(e) => e, None => return AgentRunPoll { lines: vec![], next: cursor, running: false, exit_code: None } };
    if entry.exit_code.is_none() {
        match entry.child.try_wait() {
            Ok(Some(status)) => { entry.exit_code = Some(status.code().unwrap_or(-1)); }
            Ok(None) => {}
            Err(_) => { entry.exit_code = Some(-1); }
        }
    }
    let running = entry.exit_code.is_none();
    let (lines, next) = match entry.output.lock() {
        Ok(v) => {
            let start = cursor.min(v.len());
            (v[start..].to_vec(), v.len())
        }
        Err(_) => (vec![], cursor),
    };
    AgentRunPoll { lines, next, running, exit_code: entry.exit_code }
}

#[tauri::command]
fn agent_run_stop(run_id: String) -> Result<(), String> {
    let mut map = agent_runs().lock().map_err(|_| "进程表锁定失败".to_string())?;
    if let Some(mut entry) = map.remove(&run_id) {
        let pid = entry.child.id();
        #[cfg(unix)]
        {
            // 子进程已 setsid 成组长：负 pid 即整组，先 TERM 再兜底 KILL 本进程
            let _ = std::process::Command::new("kill").arg("-TERM").arg(format!("-{}", pid)).status();
        }
        let _ = entry.child.kill();
        let _ = entry.child.wait();
    }
    Ok(())
}

// ---------- 文件保险箱 ----------

const VAULT_SKIP_DIRS: &[&str] = &[".git", "node_modules", ".next", "dist", "build", "target", ".venv", "__pycache__", ".svn", ".hg", "Pods", ".gradle"];
const VAULT_MAX_FILE: u64 = 64 * 1024 * 1024;

fn agent_vault_root() -> std::path::PathBuf {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    home.join(".ai-credit-manager").join("agent-vault")
}

fn vault_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: OnceLock<std::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

fn vault_now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// APFS 克隆复制的回落判定（纯函数，与前端 core/agentVault.ts 的 apfsCopyOutcome 同一口径）：
/// 只有 macOS 才尝试克隆；克隆成功记 "cloned"，其余一律回落普通复制记 "copied"。
fn vault_copy_outcome(is_macos: bool, clone_ok: bool) -> &'static str {
    if is_macos && clone_ok { "cloned" } else { "copied" }
}

/// 复制文件：macOS 上优先 APFS 克隆复制（cp -c，写时复制、近零成本），失败回落普通复制。
/// 基线镜像/镜像刷新/还原都走这里。返回值是实际用的方式（"cloned" | "copied"）。
fn vault_copy_file(src: &std::path::Path, dst: &std::path::Path) -> Result<&'static str, String> {
    let mut clone_ok = false;
    if cfg!(target_os = "macos") {
        // clonefile 要求目标不存在，先清掉旧目标再克隆
        if dst.exists() { let _ = std::fs::remove_file(dst); }
        clone_ok = std::process::Command::new("/bin/cp")
            .arg("-c").arg(src).arg(dst)
            .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
            .status().map(|s| s.success()).unwrap_or(false)
            && dst.is_file();
    }
    if vault_copy_outcome(cfg!(target_os = "macos"), clone_ok) == "cloned" {
        return Ok("cloned");
    }
    std::fs::copy(src, dst).map_err(|e| format!("复制文件失败：{}", e))?;
    Ok("copied")
}

/// 递归求目录总字节（保险箱占用统计用；读不到的条目跳过）
fn vault_dir_bytes(dir: &std::path::Path) -> u64 {
    let mut total: u64 = 0;
    let mut stack: Vec<std::path::PathBuf> = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        let rd = match std::fs::read_dir(&d) { Ok(r) => r, Err(_) => continue };
        for ent in rd.flatten() {
            let ft = match ent.file_type() { Ok(f) => f, Err(_) => continue };
            if ft.is_dir() { stack.push(ent.path()); }
            else if ft.is_file() { total += ent.metadata().map(|m| m.len()).unwrap_or(0); }
        }
    }
    total
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct VaultEntry {
    id: String,
    task_id: String,
    agent_id: String,
    agent_name: String,
    task_title: String,
    original_path: String,
    stored_rel: String,
    size: u64,
    created_at: i64,
    kind: String,
}

fn vault_index_path() -> std::path::PathBuf { agent_vault_root().join("index.json") }

fn vault_load_index() -> Vec<VaultEntry> {
    let p = vault_index_path();
    match std::fs::read_to_string(&p) {
        Ok(s) => serde_json::from_str(&s).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

fn vault_save_index(entries: &[VaultEntry]) -> Result<(), String> {
    let root = agent_vault_root();
    std::fs::create_dir_all(&root).map_err(|e| format!("创建保险箱目录失败：{}", e))?;
    let s = serde_json::to_string_pretty(entries).map_err(|e| e.to_string())?;
    std::fs::write(vault_index_path(), s).map_err(|e| format!("写入保险箱索引失败：{}", e))
}

/// 递归收集工作目录文件：rel 路径 -> (size, mtime 秒)。跳过版本控制/依赖等大目录、符号链接与超大文件。
fn vault_walk(workdir: &std::path::Path) -> (std::collections::HashMap<String, (u64, i64)>, u32) {
    let mut out: std::collections::HashMap<String, (u64, i64)> = std::collections::HashMap::new();
    let mut skipped: u32 = 0;
    let mut stack: Vec<std::path::PathBuf> = vec![workdir.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let rd = match std::fs::read_dir(&dir) { Ok(r) => r, Err(_) => continue };
        for ent in rd.flatten() {
            let path = ent.path();
            let ft = match ent.file_type() { Ok(f) => f, Err(_) => continue };
            if ft.is_symlink() { skipped += 1; continue; }
            if ft.is_dir() {
                let name = ent.file_name().to_string_lossy().to_string();
                if VAULT_SKIP_DIRS.contains(&name.as_str()) { skipped += 1; continue; }
                stack.push(path);
                continue;
            }
            if !ft.is_file() { continue }
            let meta = match ent.metadata() { Ok(m) => m, Err(_) => continue };
            if meta.len() > VAULT_MAX_FILE { skipped += 1; continue; }
            let rel = path.strip_prefix(workdir).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            let mtime = meta.modified().ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs() as i64).unwrap_or(0);
            out.insert(rel, (meta.len(), mtime));
        }
    }
    (out, skipped)
}

fn vault_task_dir(task_id: &str) -> std::path::PathBuf {
    let safe: String = task_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    agent_vault_root().join("tasks").join(safe)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultScanOut { files: u32, bytes: u64, skipped: u32 }

#[tauri::command]
fn agent_vault_scan(workdir: String) -> Result<VaultScanOut, String> {
    let dir = std::path::PathBuf::from(&workdir);
    if !dir.is_dir() { return Err("工作目录不存在".into()); }
    let (map, skipped) = vault_walk(&dir);
    let bytes: u64 = map.values().map(|v| v.0).sum();
    Ok(VaultScanOut { files: map.len() as u32, bytes, skipped })
}

#[tauri::command]
fn agent_vault_baseline(task_id: String, agent_id: String, agent_name: String, task_title: String, workdir: String) -> Result<VaultScanOut, String> {
    let _guard = vault_lock().lock().map_err(|_| "保险箱锁定失败".to_string())?;
    let dir = std::path::PathBuf::from(&workdir);
    if !dir.is_dir() { return Err("工作目录不存在".into()); }
    let tdir = vault_task_dir(&task_id);
    if tdir.exists() { let _ = std::fs::remove_dir_all(&tdir); }
    let mirror = tdir.join("mirror");
    std::fs::create_dir_all(&mirror).map_err(|e| format!("创建基线目录失败：{}", e))?;
    let (map, skipped) = vault_walk(&dir);
    let mut bytes: u64 = 0;
    let mut manifest = serde_json::Map::new();
    for (rel, (size, mtime)) in &map {
        let src = dir.join(rel);
        let dst = mirror.join(rel);
        if let Some(parent) = dst.parent() { let _ = std::fs::create_dir_all(parent); }
        if vault_copy_file(&src, &dst).is_ok() {
            bytes += size;
            manifest.insert(rel.clone(), serde_json::json!([size, mtime]));
        }
    }
    let meta = serde_json::json!({
        "task_id": task_id, "agent_id": agent_id, "agent_name": agent_name,
        "task_title": task_title, "workdir": workdir, "created_at": vault_now_ms(),
    });
    std::fs::write(tdir.join("meta.json"), meta.to_string()).map_err(|e| e.to_string())?;
    std::fs::write(tdir.join("manifest.json"), serde_json::Value::Object(manifest).to_string()).map_err(|e| e.to_string())?;
    Ok(VaultScanOut { files: map.len() as u32, bytes, skipped })
}

// ---------------- Agent 派活附件与项目交付（v0.1.581） ----------------

const AGENT_ATTACHMENT_MAX_BYTES: usize = 8 * 1024 * 1024;
const AGENT_PROJECT_MAX_BYTES: u64 = 200 * 1024 * 1024;
const AGENT_PROJECT_MAX_FILES: u32 = 5000;
const AGENT_RESULT_LIST_CAP: usize = 200;

fn agent_task_id_ok(task_id: &str) -> bool {
    !task_id.is_empty() && task_id.len() <= 128
        && task_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn agent_workdir_path(workdir: &str) -> Result<std::path::PathBuf, String> {
    let dir = std::path::PathBuf::from(workdir);
    if !dir.is_dir() { return Err("工作目录不存在，请先填写有效工作目录".into()); }
    dir.canonicalize().map_err(|e| format!("工作目录不可用：{}", e))
}

fn agent_attachment_root(workdir: &std::path::Path, task_id: &str) -> Result<std::path::PathBuf, String> {
    if !agent_task_id_ok(task_id) { return Err("任务编号不合法".into()); }
    Ok(workdir.join(".ai-cube").join("attachments").join(task_id))
}

fn agent_result_dir_path(workdir: &std::path::Path, task_id: &str) -> Result<std::path::PathBuf, String> {
    if !agent_task_id_ok(task_id) { return Err("任务编号不合法".into()); }
    Ok(workdir.join("AI-Cube-Result").join(task_id))
}

fn ensure_agent_task_dirs(workdir: &std::path::Path, task_id: &str) -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
    let root = agent_attachment_root(workdir, task_id)?;
    let result = agent_result_dir_path(workdir, task_id)?;
    std::fs::create_dir_all(&root).map_err(|e| format!("创建附件目录失败：{}", e))?;
    std::fs::create_dir_all(&result).map_err(|e| format!("创建结果目录失败：{}", e))?;
    Ok((root, result))
}

fn agent_unique_file_path(dir: &std::path::Path, filename: &str) -> Result<std::path::PathBuf, String> {
    let safe = safe_filename(filename)?;
    let first = dir.join(&safe);
    if !first.exists() { return Ok(first); }
    let p = std::path::Path::new(&safe);
    let stem = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "附件".to_string());
    let ext = p.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    for i in 1..1000 {
        let cand = dir.join(format!("{}-{}{}", stem, i, ext));
        if !cand.exists() { return Ok(cand); }
    }
    Err("附件重名过多，无法保存".into())
}

fn agent_relative_path(workdir: &std::path::Path, path: &std::path::Path) -> String {
    path.strip_prefix(workdir).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentAttachmentWriteOut { path: String, relative_path: String, size: u64 }

#[tauri::command]
fn agent_attachment_write(task_id: String, workdir: String, filename: String, content_base64: String) -> Result<AgentAttachmentWriteOut, String> {
    use std::io::Write;
    let bytes = base64_decode(&content_base64)?;
    if bytes.len() > AGENT_ATTACHMENT_MAX_BYTES {
        return Err(format!("附件超过 8MB（{:.1}MB），已拒绝保存", bytes.len() as f64 / 1048576.0));
    }
    let wd = agent_workdir_path(&workdir)?;
    let (root, _) = ensure_agent_task_dirs(&wd, &task_id)?;
    let path = agent_unique_file_path(&root, &filename)?;
    let mut f = std::fs::File::create(&path).map_err(|e| format!("创建附件失败：{}", e))?;
    f.write_all(&bytes).map_err(|e| format!("写入附件失败：{}", e))?;
    Ok(AgentAttachmentWriteOut {
        relative_path: agent_relative_path(&wd, &path),
        path: path.to_string_lossy().to_string(),
        size: bytes.len() as u64,
    })
}

fn agent_safe_join(base: &std::path::Path, rel: &std::path::Path) -> Result<std::path::PathBuf, String> {
    if rel.as_os_str().is_empty() { return Err("项目内路径为空".into()); }
    let raw = rel.to_string_lossy();
    if raw.contains('\\') || raw.contains('\0') { return Err("项目内路径不合法".into()); }
    let mut out = base.to_path_buf();
    for comp in rel.components() {
        match comp {
            std::path::Component::Normal(part) => out.push(part),
            _ => return Err("项目内路径越界，已拒绝导入".into()),
        }
    }
    if !out.starts_with(base) { return Err("项目内路径越界，已拒绝导入".into()); }
    Ok(out)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentProjectImportOut {
    path: String,
    relative_path: String,
    source_name: String,
    file_count: u32,
    total_bytes: u64,
    skipped: u32,
}

fn agent_project_dest(workdir: &std::path::Path, task_id: &str) -> Result<std::path::PathBuf, String> {
    let (root, _) = ensure_agent_task_dirs(workdir, task_id)?;
    let dest = root.join("project");
    if dest.exists() {
        if !dest.starts_with(&root) { return Err("项目目标目录不合法".into()); }
        std::fs::remove_dir_all(&dest).map_err(|e| format!("清理旧项目副本失败：{}", e))?;
    }
    std::fs::create_dir_all(&dest).map_err(|e| format!("创建项目副本目录失败：{}", e))?;
    Ok(dest)
}

fn agent_import_project_folder(source: &std::path::Path, dest: &std::path::Path) -> Result<(u32, u64, u32), String> {
    let mut file_count: u32 = 0;
    let mut total_bytes: u64 = 0;
    let mut skipped: u32 = 0;
    let mut stack: Vec<std::path::PathBuf> = vec![source.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let rd = std::fs::read_dir(&dir).map_err(|e| format!("读取项目目录失败：{}", e))?;
        for ent in rd {
            let ent = ent.map_err(|e| format!("读取项目目录失败：{}", e))?;
            let path = ent.path();
            let meta = std::fs::symlink_metadata(&path).map_err(|e| format!("读取项目文件失败：{}", e))?;
            let ft = meta.file_type();
            if ft.is_symlink() { skipped += 1; continue; }
            let rel = path.strip_prefix(source).map_err(|_| "项目内路径越界，已拒绝导入".to_string())?;
            if ft.is_dir() {
                let name = ent.file_name().to_string_lossy().to_string();
                if VAULT_SKIP_DIRS.contains(&name.as_str()) || name == ".ai-cube" || name == "AI-Cube-Result" {
                    skipped += 1;
                    continue;
                }
                let out = agent_safe_join(dest, rel)?;
                std::fs::create_dir_all(&out).map_err(|e| format!("创建项目子目录失败：{}", e))?;
                stack.push(path);
                continue;
            }
            if !ft.is_file() { skipped += 1; continue; }
            file_count += 1;
            if file_count > AGENT_PROJECT_MAX_FILES {
                return Err(format!("项目文件数超过 {} 个，已中止导入", AGENT_PROJECT_MAX_FILES));
            }
            total_bytes = total_bytes.saturating_add(meta.len());
            if total_bytes > AGENT_PROJECT_MAX_BYTES {
                return Err("项目总大小超过 200MB，已中止导入".into());
            }
            let out = agent_safe_join(dest, rel)?;
            if let Some(parent) = out.parent() {
                std::fs::create_dir_all(parent).map_err(|e| format!("创建项目子目录失败：{}", e))?;
            }
            std::fs::copy(&path, &out).map_err(|e| format!("复制项目文件失败：{}", e))?;
        }
    }
    Ok((file_count, total_bytes, skipped))
}

fn agent_import_project_zip(source: &std::path::Path, dest: &std::path::Path) -> Result<(u32, u64, u32), String> {
    use std::io::Read;
    let file = std::fs::File::open(source).map_err(|e| format!("打开项目 zip 失败：{}", e))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("项目 zip 无法读取：{}", e))?;
    let mut file_count: u32 = 0;
    let mut total_bytes: u64 = 0;
    let mut skipped: u32 = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("读取项目 zip 条目失败：{}", e))?;
        let enclosed = entry.enclosed_name().ok_or_else(|| "项目 zip 内路径越界，已拒绝导入".to_string())?;
        let out = agent_safe_join(dest, &enclosed)?;
        if entry.is_dir() {
            std::fs::create_dir_all(&out).map_err(|e| format!("创建项目子目录失败：{}", e))?;
            continue;
        }
        if let Some(mode) = entry.unix_mode() {
            if mode & 0o170000 == 0o120000 { skipped += 1; continue; }
        }
        file_count += 1;
        if file_count > AGENT_PROJECT_MAX_FILES {
            return Err(format!("项目文件数超过 {} 个，已中止导入", AGENT_PROJECT_MAX_FILES));
        }
        if entry.size() > AGENT_PROJECT_MAX_BYTES || total_bytes.saturating_add(entry.size()) > AGENT_PROJECT_MAX_BYTES {
            return Err("项目总大小超过 200MB，已中止导入".into());
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建项目子目录失败：{}", e))?;
        }
        let mut outfile = std::fs::File::create(&out).map_err(|e| format!("创建项目文件失败：{}", e))?;
        let mut limited = (&mut entry).take(AGENT_PROJECT_MAX_BYTES + 1);
        let written = std::io::copy(&mut limited, &mut outfile).map_err(|e| format!("解压项目文件失败：{}", e))?;
        total_bytes = total_bytes.saturating_add(written);
        if total_bytes > AGENT_PROJECT_MAX_BYTES {
            return Err("项目总大小超过 200MB，已中止导入".into());
        }
    }
    Ok((file_count, total_bytes, skipped))
}

#[tauri::command]
fn agent_project_import(task_id: String, workdir: String, source_path: String, source_kind: String) -> Result<AgentProjectImportOut, String> {
    let wd = agent_workdir_path(&workdir)?;
    let dest = agent_project_dest(&wd, &task_id)?;
    let source = std::path::PathBuf::from(&source_path);
    let source_name = source.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "项目".to_string());
    let (file_count, total_bytes, skipped) = if source_kind == "zip" {
        if !source.is_file() { return Err("项目 zip 文件不存在".into()); }
        agent_import_project_zip(&source, &dest)?
    } else if source_kind == "folder" {
        let src = source.canonicalize().map_err(|e| format!("项目文件夹不可用：{}", e))?;
        if !src.is_dir() { return Err("项目文件夹不存在".into()); }
        if dest.starts_with(&src) && src == wd {
            // 源就是工作目录时靠跳过 .ai-cube / AI-Cube-Result 防递归；其余情况 dest 位于 src 内也同样跳过这两类目录。
        }
        agent_import_project_folder(&src, &dest)?
    } else {
        return Err("项目来源类型不合法".into());
    };
    Ok(AgentProjectImportOut {
        relative_path: agent_relative_path(&wd, &dest),
        path: dest.to_string_lossy().to_string(),
        source_name,
        file_count,
        total_bytes,
        skipped,
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentTaskResultFile { relative_path: String, path: String, size: u64 }

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AgentTaskResultListOut {
    dir: String,
    relative_dir: String,
    total: u32,
    total_bytes: u64,
    files: Vec<AgentTaskResultFile>,
}

#[tauri::command]
fn agent_task_result_list(task_id: String, workdir: String) -> Result<AgentTaskResultListOut, String> {
    let wd = agent_workdir_path(&workdir)?;
    let (_, dir) = ensure_agent_task_dirs(&wd, &task_id)?;
    let mut files: Vec<AgentTaskResultFile> = Vec::new();
    let mut total: u32 = 0;
    let mut total_bytes: u64 = 0;
    let mut stack: Vec<std::path::PathBuf> = vec![dir.clone()];
    while let Some(d) = stack.pop() {
        let rd = match std::fs::read_dir(&d) { Ok(r) => r, Err(_) => continue };
        for ent in rd.flatten() {
            let path = ent.path();
            let meta = match std::fs::symlink_metadata(&path) { Ok(m) => m, Err(_) => continue };
            let ft = meta.file_type();
            if ft.is_symlink() { continue; }
            if ft.is_dir() { stack.push(path); continue; }
            if !ft.is_file() { continue; }
            total += 1;
            total_bytes = total_bytes.saturating_add(meta.len());
            files.push(AgentTaskResultFile {
                relative_path: agent_relative_path(&dir, &path),
                path: path.to_string_lossy().to_string(),
                size: meta.len(),
            });
        }
    }
    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    files.truncate(AGENT_RESULT_LIST_CAP);
    Ok(AgentTaskResultListOut {
        relative_dir: agent_relative_path(&wd, &dir),
        dir: dir.to_string_lossy().to_string(),
        total,
        total_bytes,
        files,
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultPollOut { backed_up: u32, entries: Vec<VaultEntry> }

fn vault_store_entry(tdir: &std::path::Path, meta: &serde_json::Value, rel: &str, original_path: &str, kind: &str, index: &mut Vec<VaultEntry>) -> Option<VaultEntry> {
    let mirror_file = tdir.join("mirror").join(rel);
    if !mirror_file.is_file() { return None; }
    let size = std::fs::metadata(&mirror_file).map(|m| m.len()).unwrap_or(0);
    let stamp = vault_now_ms();
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let entry_id = format!("{}-{}-{}", meta["task_id"].as_str().unwrap_or("task"), stamp, nanos % 1_000_000);
    let base = std::path::Path::new(rel).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".to_string());
    let stored_rel = format!("entries/{}/{}", entry_id, base);
    let stored_abs = agent_vault_root().join(&stored_rel);
    if let Some(parent) = stored_abs.parent() { let _ = std::fs::create_dir_all(parent); }
    // 移动镜像里的上一版进保险箱条目（镜像随后会被新版覆盖/删除）
    if std::fs::rename(&mirror_file, &stored_abs).is_err() {
        if std::fs::copy(&mirror_file, &stored_abs).is_err() { return None; }
        let _ = std::fs::remove_file(&mirror_file);
    }
    let entry = VaultEntry {
        id: entry_id,
        task_id: meta["task_id"].as_str().unwrap_or("").to_string(),
        agent_id: meta["agent_id"].as_str().unwrap_or("").to_string(),
        agent_name: meta["agent_name"].as_str().unwrap_or("").to_string(),
        task_title: meta["task_title"].as_str().unwrap_or("").to_string(),
        original_path: original_path.to_string(),
        stored_rel,
        size,
        created_at: stamp,
        kind: kind.to_string(),
    };
    index.push(entry.clone());
    Some(entry)
}

#[tauri::command]
fn agent_vault_poll(task_id: String) -> Result<VaultPollOut, String> {
    let _guard = vault_lock().lock().map_err(|_| "保险箱锁定失败".to_string())?;
    let tdir = vault_task_dir(&task_id);
    let meta: serde_json::Value = std::fs::read_to_string(tdir.join("meta.json"))
        .ok().and_then(|s| serde_json::from_str(&s).ok())
        .ok_or_else(|| "基线不存在（任务可能未建基线）".to_string())?;
    let workdir = std::path::PathBuf::from(meta["workdir"].as_str().unwrap_or(""));
    if !workdir.is_dir() { return Err("工作目录不存在".into()); }
    let manifest_val: serde_json::Value = std::fs::read_to_string(tdir.join("manifest.json"))
        .ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(serde_json::json!({}));
    let mut last: std::collections::HashMap<String, (u64, i64)> = std::collections::HashMap::new();
    if let Some(obj) = manifest_val.as_object() {
        for (k, v) in obj {
            if let Some(arr) = v.as_array() {
                last.insert(k.clone(), (arr.first().and_then(|x| x.as_u64()).unwrap_or(0), arr.get(1).and_then(|x| x.as_i64()).unwrap_or(0)));
            }
        }
    }
    let (current, _skipped) = vault_walk(&workdir);
    let mut index = vault_load_index();
    let mut new_entries: Vec<VaultEntry> = Vec::new();
    let mirror = tdir.join("mirror");
    // 被删 / 被改：先把镜像里的上一版沉入保险箱
    for (rel, (size, mtime)) in &last {
        let cur = current.get(rel);
        let changed = match cur { None => true, Some((s, m)) => s != size || m != mtime };
        if changed {
            let original = workdir.join(rel).to_string_lossy().to_string();
            if let Some(e) = vault_store_entry(&tdir, &meta, rel, &original, "prev-version", &mut index) {
                new_entries.push(e);
            }
        }
    }
    // 刷新镜像到当前状态（新增 + 已改）
    let mut manifest = serde_json::Map::new();
    for (rel, (size, mtime)) in &current {
        manifest.insert(rel.clone(), serde_json::json!([size, mtime]));
        let need_copy = match last.get(rel) { None => true, Some((s, m)) => s != size || m != mtime };
        if need_copy {
            let src = workdir.join(rel);
            let dst = mirror.join(rel);
            if let Some(parent) = dst.parent() { let _ = std::fs::create_dir_all(parent); }
            let _ = vault_copy_file(&src, &dst);
        }
    }
    // 镜像里已不存在于工作目录的残留清掉
    for rel in last.keys() {
        if !current.contains_key(rel) {
            let stale = mirror.join(rel);
            if stale.is_file() { let _ = std::fs::remove_file(&stale); }
        }
    }
    std::fs::write(tdir.join("manifest.json"), serde_json::Value::Object(manifest).to_string()).map_err(|e| e.to_string())?;
    if !new_entries.is_empty() { vault_save_index(&index)?; }
    Ok(VaultPollOut { backed_up: new_entries.len() as u32, entries: new_entries })
}

#[tauri::command]
fn agent_vault_list() -> Vec<VaultEntry> {
    let mut entries = vault_load_index();
    entries.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    entries
}

#[tauri::command]
fn agent_vault_restore(entry_id: String) -> Result<String, String> {
    let _guard = vault_lock().lock().map_err(|_| "保险箱锁定失败".to_string())?;
    let mut index = vault_load_index();
    let entry = index.iter().find(|e| e.id == entry_id).cloned()
        .ok_or_else(|| "保险箱条目不存在".to_string())?;
    let stored_abs = agent_vault_root().join(&entry.stored_rel);
    if !stored_abs.is_file() { return Err("备份文件已丢失，无法还原".into()); }
    let target = std::path::PathBuf::from(&entry.original_path);
    let mut pre_restore_id = String::new();
    // 还原前先把当前版再备份一份，防误还原
    if target.is_file() {
        let stamp = vault_now_ms();
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let new_id = format!("restore-{}-{}", stamp, nanos % 1_000_000);
        let base = target.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| "file".to_string());
        let stored_rel = format!("entries/{}/{}", new_id, base);
        let dst = agent_vault_root().join(&stored_rel);
        if let Some(parent) = dst.parent() { let _ = std::fs::create_dir_all(parent); }
        if vault_copy_file(&target, &dst).is_ok() {
            let size = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
            index.push(VaultEntry {
                id: new_id.clone(), task_id: entry.task_id.clone(), agent_id: entry.agent_id.clone(),
                agent_name: entry.agent_name.clone(), task_title: entry.task_title.clone(),
                original_path: entry.original_path.clone(), stored_rel, size,
                created_at: stamp, kind: "pre-restore".to_string(),
            });
            pre_restore_id = new_id;
        }
    }
    if let Some(parent) = target.parent() { std::fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
    vault_copy_file(&stored_abs, &target).map_err(|e| format!("还原失败：{}", e))?;
    vault_save_index(&index)?;
    Ok(pre_restore_id)
}

#[tauri::command]
fn agent_vault_delete_entries(ids: Vec<String>) -> Result<u32, String> {
    let _guard = vault_lock().lock().map_err(|_| "保险箱锁定失败".to_string())?;
    let mut index = vault_load_index();
    let mut removed: u32 = 0;
    let mut kept: Vec<VaultEntry> = Vec::new();
    for e in index.drain(..) {
        if ids.contains(&e.id) {
            let dir = agent_vault_root().join("entries").join(&e.id);
            let _ = std::fs::remove_dir_all(&dir);
            removed += 1;
        } else {
            kept.push(e);
        }
    }
    if removed > 0 { vault_save_index(&kept)?; }
    Ok(removed)
}

/// 清理规则（版本条目与前端 core/agentVault.ts 的 selectPruneVictims 同一口径）：先删过期，再按最旧删到容量内；另回收过期与空的任务基线目录（v0.1.584）。
#[tauri::command]
fn agent_vault_prune(retention_days: i64, cap_bytes: u64) -> Result<u32, String> {
    let _guard = vault_lock().lock().map_err(|_| "保险箱锁定失败".to_string())?;
    let mut index = vault_load_index();
    let now = vault_now_ms();
    let cutoff = now - retention_days.max(0) * 86_400_000;
    let mut victims: Vec<String> = Vec::new();
    let mut remaining: Vec<VaultEntry> = Vec::new();
    for e in index.drain(..) {
        if e.created_at < cutoff { victims.push(e.id.clone()); } else { remaining.push(e); }
    }
    let mut total: u64 = remaining.iter().map(|e| e.size).sum();
    if total > cap_bytes {
        let mut sorted = remaining.clone();
        sorted.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        for e in sorted {
            if total <= cap_bytes { break; }
            victims.push(e.id.clone());
            total = total.saturating_sub(e.size);
        }
    }
    let kept: Vec<VaultEntry> = remaining.into_iter().filter(|e| !victims.contains(&e.id)).collect();
    for id in &victims {
        let dir = agent_vault_root().join("entries").join(id);
        let _ = std::fs::remove_dir_all(&dir);
    }
    // v0.1.584：任务基线目录同样回收——meta 创建时间早于保留期截止的整目录删除；
    // 镜像为空且索引里该任务无版本条目的空目录也删除（无可还原内容，删除安全；
    // 近 1 小时内建的空目录可能是运行中任务的基线，先留着）。
    let kept_task_ids: std::collections::HashSet<&str> = kept.iter().map(|e| e.task_id.as_str()).collect();
    let mut baseline_removed: u32 = 0;
    let tasks_dir = agent_vault_root().join("tasks");
    if let Ok(rd) = std::fs::read_dir(&tasks_dir) {
        for ent in rd.flatten() {
            let tdir = ent.path();
            if !tdir.is_dir() { continue; }
            let meta: serde_json::Value = std::fs::read_to_string(tdir.join("meta.json"))
                .ok().and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or(serde_json::json!({}));
            let dir_name = ent.file_name().to_string_lossy().to_string();
            let task_id = meta["task_id"].as_str().filter(|s| !s.is_empty()).unwrap_or(&dir_name).to_string();
            let created_at = meta["created_at"].as_i64().unwrap_or(0);
            let mirror = tdir.join("mirror");
            let mirror_bytes = if mirror.is_dir() { vault_dir_bytes(&mirror) } else { 0 };
            let expired = created_at > 0 && created_at < cutoff;
            let empty = mirror_bytes == 0 && !kept_task_ids.contains(task_id.as_str())
                && created_at > 0 && created_at < now - 3_600_000;
            if expired || empty {
                if std::fs::remove_dir_all(&tdir).is_ok() { baseline_removed += 1; }
            }
        }
    }
    if !victims.is_empty() { vault_save_index(&kept)?; }
    Ok(victims.len() as u32 + baseline_removed)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultBaselineInfo {
    task_id: String,
    task_title: String,
    agent_name: String,
    created_at: i64,
    baseline_bytes: u64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultStatsOut {
    total_bytes: u64,
    baselines: Vec<VaultBaselineInfo>,
}

/// 保险箱占用统计（二期）：整库总字节 + 每任务基线镜像占用。
/// 版本条目的占用前端已有（agent_vault_list），这里只补基线与总量。
#[tauri::command]
fn agent_vault_stats() -> VaultStatsOut {
    let root = agent_vault_root();
    let total_bytes = if root.is_dir() { vault_dir_bytes(&root) } else { 0 };
    let mut baselines: Vec<VaultBaselineInfo> = Vec::new();
    let tasks_dir = root.join("tasks");
    if let Ok(rd) = std::fs::read_dir(&tasks_dir) {
        for ent in rd.flatten() {
            let tdir = ent.path();
            if !tdir.is_dir() { continue; }
            let meta: serde_json::Value = std::fs::read_to_string(tdir.join("meta.json"))
                .ok().and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or(serde_json::json!({}));
            let mirror = tdir.join("mirror");
            baselines.push(VaultBaselineInfo {
                task_id: meta["task_id"].as_str().unwrap_or("").to_string(),
                task_title: meta["task_title"].as_str().unwrap_or("").to_string(),
                agent_name: meta["agent_name"].as_str().unwrap_or("").to_string(),
                created_at: meta["created_at"].as_i64().unwrap_or(0),
                baseline_bytes: if mirror.is_dir() { vault_dir_bytes(&mirror) } else { 0 },
            });
        }
    }
    baselines.sort_by(|a, b| b.baseline_bytes.cmp(&a.baseline_bytes));
    VaultStatsOut { total_bytes, baselines }
}

/// 清理某个任务的基线镜像（版本条目不在此列、保持不动）；返回释放的字节数。
#[tauri::command]
fn agent_vault_delete_baseline(task_id: String) -> Result<u64, String> {
    let _guard = vault_lock().lock().map_err(|_| "保险箱锁定失败".to_string())?;
    let tdir = vault_task_dir(&task_id);
    if !tdir.is_dir() { return Ok(0); }
    let freed = vault_dir_bytes(&tdir);
    std::fs::remove_dir_all(&tdir).map_err(|e| format!("清理基线失败：{}", e))?;
    Ok(freed)
}

// ---------------- MCP 服务器 stdio 桥（v0.1.264） ----------------
// 本地 MCP 服务器就是普通子进程：JSON-RPC 按行走 stdin/stdout。
// 前端用 mcp_write 写入一行请求、用 mcp_read 轮询取走新到的 stdout 行（无需 Tauri 事件）。

struct McpProc {
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    lines: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    logs: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
}

fn mcp_procs() -> &'static std::sync::Mutex<std::collections::HashMap<String, McpProc>> {
    static PROCS: OnceLock<std::sync::Mutex<std::collections::HashMap<String, McpProc>>> = OnceLock::new();
    PROCS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn mcp_drain<R: std::io::Read + Send + 'static>(stream: R, buf: std::sync::Arc<std::sync::Mutex<Vec<String>>>, cap: usize) {
    use std::io::{BufRead, BufReader};
    std::thread::spawn(move || {
        for line in BufReader::new(stream).lines() {
            match line {
                Ok(l) => {
                    if let Ok(mut v) = buf.lock() {
                        v.push(l);
                        if v.len() > cap { let excess = v.len() - cap; v.drain(0..excess); }
                    }
                }
                Err(_) => break,
            }
        }
    });
}

// ---- 写文件目录限制（v0.1.707，SEC-10） ----
// 此前 write_file_to_dir/write_binary_to_dir/sync_file_* 的目录参数由前端
// 任意传入，主界面脚本一旦失陷即可写用户可写的任意目录。口径：只许写
// ①用户经系统目录选择框（choose_save_dir）亲自选定的目录——选定即由
// Rust 登记进 ~/.ai-credit-manager/local-store/allowed-dirs.json（0600，
// 前端无登记入口，脚本伪造不了）；②iCloud 同步目录（Rust 按固定路径
// 推导并登记）；③App 数据目录 ~/.ai-credit-manager。校验时目录先
// canonicalize 再做前缀判定（符号链接跳出不算），敏感目录
// （.ssh/.gnupg/.aws/钥匙串等）即使用户选过也拒绝写入。
// 存量用户旧版选定的保存/存储目录不在登记表里，升级后首次写入会被
// 拒绝并明示重新选择一次目录（选择即登记，之后照常）。

fn app_data_root() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    Some(std::path::PathBuf::from(home).join(".ai-credit-manager"))
}

fn allowed_dirs_file() -> Option<std::path::PathBuf> {
    app_data_root().map(|r| r.join("local-store").join("allowed-dirs.json"))
}

fn load_allowed_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(root) = app_data_root() {
        if let Ok(c) = std::fs::canonicalize(&root) { dirs.push(c); } else { dirs.push(root); }
    }
    if let Some(file) = allowed_dirs_file() {
        if let Ok(text) = std::fs::read_to_string(&file) {
            if let Ok(serde_json::Value::Array(arr)) = serde_json::from_str::<serde_json::Value>(&text) {
                for v in arr {
                    if let Some(p) = v.as_str() {
                        if let Ok(c) = std::fs::canonicalize(p) { dirs.push(c); }
                    }
                }
            }
        }
    }
    dirs
}

/// 登记用户亲自选定的目录（仅 choose_save_dir / icloud_drive_dir 调用，
/// 不暴露给前端）。敏感目录不登记。
fn register_allowed_dir(dir: &str) {
    let Ok(canon) = std::fs::canonicalize(dir) else { return };
    if is_sensitive_path(&canon) { return; }
    let Some(file) = allowed_dirs_file() else { return };
    let mut list: Vec<String> = Vec::new();
    if let Ok(text) = std::fs::read_to_string(&file) {
        if let Ok(serde_json::Value::Array(arr)) = serde_json::from_str::<serde_json::Value>(&text) {
            list = arr.iter().filter_map(|v| v.as_str().map(|x| x.to_string())).collect();
        }
    }
    let entry = canon.to_string_lossy().to_string();
    if list.contains(&entry) { return; }
    list.push(entry);
    if list.len() > 64 { list.drain(0..list.len() - 64); }
    let _ = write_sensitive_file_atomic(&file, &serde_json::Value::Array(
        list.into_iter().map(serde_json::Value::String).collect(),
    ).to_string());
}

/// 敏感目录判定：凭据/钥匙串类目录永不许写、永不许经 open 打开
fn is_sensitive_path(canon: &std::path::Path) -> bool {
    let parts: Vec<String> = canon.components()
        .map(|c| c.as_os_str().to_string_lossy().to_lowercase())
        .collect();
    const SENSITIVE: [&str; 8] = [".ssh", ".gnupg", ".aws", ".kube", ".docker", "keychains", ".password-store", ".config/gcloud"];
    for (i, part) in parts.iter().enumerate() {
        if SENSITIVE.contains(&part.as_str()) { return true; }
        if part == ".config" && parts.get(i + 1).map(|n| n == "gcloud").unwrap_or(false) { return true; }
    }
    false
}

/// 目录是否在允许范围内：canonicalize 后须等于或位于某个登记目录之下。
/// 目录尚不存在时（sync_file_write 建子目录）以最近存在祖先 canonicalize
/// 后判定，且剩余段不许含 .. 。
fn dir_within_allowed(dir: &str, allowed: &[std::path::PathBuf]) -> Result<std::path::PathBuf, String> {
    let path = std::path::Path::new(dir);
    if !path.is_absolute() {
        return Err("保存目录必须是绝对路径".into());
    }
    // 找最近存在祖先 canonicalize，剩余段逐段拼回（拒绝 .. 与根目录段）
    let mut ancestor = path;
    let mut rest: Vec<std::ffi::OsString> = Vec::new();
    let canon_ancestor = loop {
        match std::fs::canonicalize(ancestor) {
            Ok(c) => break c,
            Err(_) => {
                match ancestor.file_name() {
                    Some(name) => {
                        if name == ".." { return Err("保存目录不合法".into()); }
                        rest.push(name.to_os_string());
                        ancestor = ancestor.parent().ok_or("保存目录不合法")?;
                    }
                    None => return Err("保存目录不存在".into()),
                }
            }
        }
    };
    let mut canon = canon_ancestor;
    for seg in rest.iter().rev() { canon.push(seg); }
    if is_sensitive_path(&canon) {
        return Err("该目录是敏感目录（凭据/钥匙串类），拒绝写入".into());
    }
    if allowed.iter().any(|a| canon == *a || canon.starts_with(a)) {
        Ok(canon)
    } else {
        Err("该保存目录未经本机确认：请重新选择一次保存目录（在系统选择框里选定后即可正常写入）".into())
    }
}

/// 写/读文件命令共用：校验目录并返回 canonical 目录
fn checked_write_dir(dir: &str) -> Result<std::path::PathBuf, String> {
    dir_within_allowed(dir, &load_allowed_dirs())
}

/// open_external_path 收敛（SEC-10）：只打开真实存在的文件/目录，
/// 拒绝可执行/脚本/App 包（打开即运行）与敏感目录内文件。
fn checked_open_path(path: &str) -> Result<std::path::PathBuf, String> {
    let canon = std::fs::canonicalize(path).map_err(|_| "路径不存在，无法打开".to_string())?;
    if is_sensitive_path(&canon) {
        return Err("敏感目录内的文件不经此入口打开".into());
    }
    {
        // .app/.workflow 等包是目录，扩展名检查不分文件/目录
        const EXEC_EXTS: [&str; 16] = [
            "app", "sh", "command", "exe", "bat", "cmd", "ps1", "vbs", "js", "jse",
            "jar", "workflow", "automator", "scpt", "msi", "scr",
        ];
        if let Some(ext) = canon.extension().map(|e| e.to_string_lossy().to_lowercase()) {
            if EXEC_EXTS.contains(&ext.as_str()) {
                return Err("可执行文件/脚本/App 包不经此入口打开（请在访达里自行确认打开）".into());
            }
        }
    }
    if canon.is_file() {
        // 无扩展名但带可执行位的普通文件同样拒绝（Unix）
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if canon.extension().is_none() {
                if let Ok(meta) = std::fs::metadata(&canon) {
                    if meta.permissions().mode() & 0o111 != 0 {
                        return Err("可执行文件不经此入口打开（请在访达里自行确认打开）".into());
                    }
                }
            }
        }
    }
    Ok(canon)
}

#[tauri::command]
fn open_external_path(path: String) -> Result<(), String> {
    // 用系统默认应用打开本机文件（文件管家「打开」按钮）：路径来自用户自己
    // 浏览的目录；707 收敛：须真实存在、拒可执行/脚本/App 包与敏感目录
    let checked = checked_open_path(&path)?;
    let path = checked.to_string_lossy().to_string();
    #[cfg(target_os = "macos")]
    let mut cmd = { let mut c = std::process::Command::new("open"); c.arg(&path); c };
    #[cfg(target_os = "windows")]
    let mut cmd = { let mut c = std::process::Command::new("explorer"); c.arg(&path); c };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = { let mut c = std::process::Command::new("xdg-open"); c.arg(&path); c };
    cmd.spawn().map_err(|e| format!("打开失败：{e}"))?;
    Ok(())
}

/// MCP 启动审计日志（v0.1.707，SEC-24）：每次启动追加一行到
/// ~/.ai-credit-manager/local-store/mcp-audit.log（0600），含时间/id/
/// 完整命令；日志封顶约 512KB，超限截断重写尾部。写日志失败不阻断启动
/// （首次启动确认在前端、是主防线），但尽量落盘。
fn mcp_audit_log(id: &str, command: &str, args: &[String]) {
    use std::io::Write;
    let Some(root) = app_data_root() else { return };
    let dir = root.join("local-store");
    if std::fs::create_dir_all(&dir).is_err() { return; }
    restrict_dir_owner_only(&dir);
    let file = dir.join("mcp-audit.log");
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let line = format!("{} id={} cmd={} {}\n", ts, id, command, args.join(" "));
    if let Ok(meta) = std::fs::metadata(&file) {
        if meta.len() > 512 * 1024 {
            if let Ok(text) = std::fs::read_to_string(&file) {
                let tail: String = text.chars().skip(text.chars().count().saturating_sub(256 * 1024)).collect();
                let _ = std::fs::write(&file, tail);
            }
        }
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
        let _ = f.write_all(line.as_bytes());
    }
    restrict_file_owner_only(&file);
}

#[tauri::command]
fn mcp_start(id: String, command: String, args: Vec<String>) -> Result<u32, String> {
    use std::process::{Command, Stdio};
    let mut map = mcp_procs().lock().map_err(|_| "MCP 进程表锁定失败".to_string())?;
    let running = map.get_mut(&id)
        .map(|e| matches!(e.child.try_wait(), Ok(None)))
        .unwrap_or(false);
    if running { return Err("该 MCP 服务器已在运行".into()); }
    map.remove(&id);
    // v0.1.327 一劳永逸：@HOME@ 展开为用户主目录（Filesystem 预设默认目录，不用手填路径）；
    // Filesystem 服务器的目录参数中不存在的（如非 Mac 上的 /Applications）直接跳过，避免服务器启动即退出
    let is_filesystem = args.iter().any(|a| a.contains("@modelcontextprotocol/server-filesystem"));
    let home = std::env::var("HOME").unwrap_or_default();
    let args: Vec<String> = args.iter().map(|a| {
        if a == "@HOME@" && !home.is_empty() { home.clone() }
        else if a.starts_with("~/") && !home.is_empty() { format!("{}/{}", home, &a[2..]) }
        else { a.clone() }
    }).filter(|a| !(is_filesystem && a.starts_with('/') && !std::path::Path::new(a.as_str()).exists()))
    .collect();
    mcp_audit_log(&id, &command, &args);
    let (cmd_path, child_path) = resolve_command(&command);
    let mut child = Command::new(&cmd_path)
        .args(&args)
        .env("PATH", &child_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                format!("启动 MCP 服务器失败：命令 {} 未找到（已搜索 PATH、Homebrew 与 ~/.local/bin，请确认已安装）", command)
            } else {
                format!("启动 MCP 服务器失败：{}", e)
            }
        })?;
    let pid = child.id();
    let stdin = child.stdin.take().ok_or_else(|| "无法打开 MCP 服务器 stdin".to_string())?;
    let lines = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let logs = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    if let Some(out) = child.stdout.take() { mcp_drain(out, lines.clone(), 2000); }
    if let Some(err) = child.stderr.take() { mcp_drain(err, logs.clone(), 300); }
    map.insert(id, McpProc { child, stdin, lines, logs });
    Ok(pid)
}

#[tauri::command]
fn mcp_write(id: String, line: String) -> Result<(), String> {
    use std::io::Write;
    let mut map = mcp_procs().lock().map_err(|_| "MCP 进程表锁定失败".to_string())?;
    let entry = map.get_mut(&id).ok_or_else(|| "MCP 服务器未运行".to_string())?;
    entry.stdin.write_all(line.as_bytes()).map_err(|e| format!("写入 MCP 服务器失败：{}", e))?;
    entry.stdin.write_all(b"\n").map_err(|e| format!("写入 MCP 服务器失败：{}", e))?;
    entry.stdin.flush().map_err(|e| format!("写入 MCP 服务器失败：{}", e))?;
    Ok(())
}

/// 取走自上次读取以来新到的 stdout 行（JSON-RPC 消息，一行一条）
#[tauri::command]
fn mcp_read(id: String) -> Vec<String> {
    let map = match mcp_procs().lock() { Ok(m) => m, Err(_) => return Vec::new() };
    match map.get(&id) {
        Some(entry) => entry.lines.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or_default(),
        None => Vec::new(),
    }
}

#[tauri::command]
fn mcp_stop(id: String) -> Result<(), String> {
    let mut map = mcp_procs().lock().map_err(|_| "MCP 进程表锁定失败".to_string())?;
    if let Some(mut entry) = map.remove(&id) {
        let _ = entry.child.kill();
        let _ = entry.child.wait();
    }
    Ok(())
}

#[tauri::command]
fn mcp_running(id: String) -> bool {
    let mut map = match mcp_procs().lock() { Ok(m) => m, Err(_) => return false };
    match map.get_mut(&id) {
        Some(entry) => matches!(entry.child.try_wait(), Ok(None)),
        None => false,
    }
}

#[tauri::command]
fn mcp_logs(id: String) -> String {
    let map = match mcp_procs().lock() { Ok(m) => m, Err(_) => return String::new() };
    match map.get(&id) {
        Some(entry) => entry.logs.lock().map(|v| v.join("\n")).unwrap_or_default(),
        None => String::new(),
    }
}

/// 官方只读用量代理：仅允许白名单官方端点，绕过桌面端 CORS 限制。
/// 不接收任意 URL，防止被用作开放代理（SSRF）；不存储任何凭证。
/// 定位 Touch ID helper 二进制（开发态与打包态）
fn biometric_helper_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    if let Ok(dir) = app.path().resource_dir() {
        let p = dir.join("binaries").join("acm-biometric-aarch64-apple-darwin");
        if p.exists() { return Some(p) }
        let p2 = dir.join("acm-biometric-aarch64-apple-darwin");
        if p2.exists() { return Some(p2) }
    }
    // 开发态：从 exe 目录向上找 src-tauri/binaries（仅 debug 构建；发布构建只认 resource_dir，
    // 防止同名文件被预置到 exe 上层目录后被抢注执行，v0.1.285）
    #[cfg(debug_assertions)]
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent();
        while let Some(d) = dir {
            let p = d.join("binaries").join("acm-biometric-aarch64-apple-darwin");
            if p.exists() { return Some(p) }
            dir = d.parent();
        }
    }
    None
}

#[tauri::command]
async fn biometric_available(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let p = biometric_helper_path(&app).ok_or("未找到指纹验证组件")?;
        let out = std::process::Command::new(p).arg("check").output()
            .map_err(|e| format!("指纹检测失败：{}", e))?;
        Ok(out.status.success())
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = app; Ok(false) }
}

/// v0.1.525：桌面「保持解锁」托管已搬出系统 login 钥匙串——原 vault_keychain_*
/// 三命令（keyring，service ai-cube-vault）就此删除。原因：App 是自签证书，系统
/// 按签名认人，每次更新后新二进制读旧条目必弹「输入钥匙串 login 的密码」窗且无
/// 「始终允许」，Ethan 2026-11-28 定案「不要再有这个」。桌面改走本机文件副本
/// （deviceKey 加密 + local_store 的 vault-keepalive，见 TS persistentUnlock）。
/// 系统钥匙串里的旧条目不读、不删、直接弃用（读/删都可能再弹一次窗）。

#[tauri::command]
async fn biometric_auth(app: tauri::AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let p = biometric_helper_path(&app).ok_or("未找到指纹验证组件")?;
        let out = std::process::Command::new(p).arg("auth").output()
            .map_err(|e| format!("指纹验证失败：{}", e))?;
        Ok(out.status.success())
    }
    #[cfg(not(target_os = "macos"))]
    { let _ = app; Ok(false) }
}

/// 在系统默认浏览器打开外部链接。仅允许 http(s)，防止被滥用。
/// 弹出系统文件夹选择框，返回选中目录路径（macOS 用 osascript，零依赖）
#[tauri::command]
async fn choose_save_dir() -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let script = "POSIX path of (choose folder with prompt \"选择导出文件的保存位置\")";
        let out = std::process::Command::new("osascript")
            .arg("-e").arg(script).output()
            .map_err(|e| format!("打开文件夹选择失败：{}", e))?;
        if !out.status.success() {
            return Ok(None) // 用户取消
        }
        let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if path.is_empty() { return Ok(None); }
        // v0.1.707（SEC-10）：用户在系统选择框亲自选定的目录登记进写白名单
        register_allowed_dir(&path);
        Ok(Some(path))
    }
    #[cfg(not(target_os = "macos"))]
    { Err("当前平台暂不支持选择保存目录，请使用默认下载".into()) }
}

/// 导出文件名净化（v0.1.285）：文件名来自文档标题/AI 生成名等不可信数据，
/// 只允许单个文件名——拒绝路径分隔符、.. 与绝对路径，防止写出目标目录之外。
fn safe_filename(filename: &str) -> Result<String, String> {
    let name = filename.trim();
    if name.is_empty() || name == "." || name == ".."
        || name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err("文件名不合法".into())
    }
    Ok(name.to_string())
}

/// iCloud Drive 文件夹路径（v0.1.336）：macOS 为 ~/Library/Mobile Documents/com~apple~CloudDocs，
/// Windows 为 iCloud for Windows 的 %USERPROFILE%\\iCloudDrive；目录不存在（未开启 iCloud Drive）返回 None
#[tauri::command]
fn icloud_drive_dir() -> Option<String> {
    // v0.1.707（SEC-10）：iCloud 同步目录由 Rust 按固定路径推导，登记进
    // 写白名单后 sync_file_* 才能写（前端传的任意目录仍被拒）
    if let Ok(home) = std::env::var("HOME") {
        let mac = format!("{home}/Library/Mobile Documents/com~apple~CloudDocs");
        if std::path::Path::new(&mac).is_dir() {
            register_allowed_dir(&mac);
            return Some(mac);
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let win = format!("{profile}\\iCloudDrive");
        if std::path::Path::new(&win).is_dir() {
            register_allowed_dir(&win);
            return Some(win);
        }
    }
    None
}

/// 视频缩略图（v0.1.337，仅 macOS）：用系统 qlmanage 生成 QuickLook 缩略图，返回 data URL。
/// 按 路径+修改时间 哈希缓存到临时目录，重复打开不重复生成；其他平台返回错误，JS 回落图标/打开按钮。
#[tauri::command]
async fn video_thumb(path: String) -> Result<String, String> {
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        return Err("当前平台不支持生成视频缩略图".into());
    }
    #[cfg(target_os = "macos")]
    {
        let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let mut h: u64 = 1469598103934665603;
        for b in format!("{path}:{mtime}").bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(1099511628211);
        }
        let dir = std::env::temp_dir().join("acm-vthumbs");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let cached = dir.join(format!("{h:x}.png"));
        if !cached.exists() {
            let _ = std::process::Command::new("qlmanage")
                .args(["-t", "-s", "512", "-o", dir.to_str().unwrap_or_default(), &path])
                .output()
                .map_err(|e| e.to_string())?;
            let base = std::path::Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            let produced = dir.join(format!("{base}.png"));
            if !produced.exists() {
                return Err("生成缩略图失败".into());
            }
            std::fs::rename(&produced, &cached).map_err(|e| e.to_string())?;
        }
        let bytes = std::fs::read(&cached).map_err(|e| e.to_string())?;
        Ok(format!("data:image/png;base64,{}", base64_encode(&bytes)))
    }
}

/// 媒体缩略图（图库用）：与 video_thumb 同实现（qlmanage 对图片同样有效）
#[tauri::command]
async fn media_thumb(path: String) -> Result<String, String> {
    video_thumb(path).await
}

/// asset 协议运行时 scope 登记（v0.1.571，安全审计修复 3/4）：tauri.conf.json 的
/// assetProtocol 静态 scope 已从 $HOME/** 收窄为空，WebView 经 asset: 能读到的
/// 本地文件只剩经本命令登记过的——前端在 convertFileSrc 打开文件前登记单个
/// 文件（图库大图/悬停视频、文件管理待播视频），在图库扫描与文件管理根目录
/// 就绪时登记整个目录。登记面只覆盖用户正在用的来源，不再整片开放主目录。
#[tauri::command]
fn asset_scope_allow(app: tauri::AppHandle, path: String, is_dir: bool) -> Result<(), String> {
    use tauri::Manager;
    let raw = std::path::PathBuf::from(&path);
    // 路径存在时先 canonicalize 消除符号链接差异（如 /tmp → /private/tmp），
    // 保证登记的路径与 asset 协议校验时规范化后的请求路径对得上。
    let p = std::fs::canonicalize(&raw).unwrap_or(raw);
    let scope = app.asset_protocol_scope();
    if is_dir {
        scope
            .allow_directory(&p, true)
            .map_err(|e| format!("登记目录到文件读取范围失败：{e}"))
    } else {
        scope
            .allow_file(&p)
            .map_err(|e| format!("登记文件到文件读取范围失败：{e}"))
    }
}

#[derive(serde::Serialize)]
struct GalleryItem {
    path: String,
    size: u64,
    mtime: u64,
}

/// 图库扫描（v0.1.339）：递归列出一个文件夹内的图片/视频文件（路径/大小/修改时间秒），
/// 跳过隐藏项，深度 ≤5、总量 ≤5000，供 AI 图库按日期分组展示
#[tauri::command]
fn gallery_scan(dir: String) -> Result<Vec<GalleryItem>, String> {
    let root = std::path::Path::new(&dir);
    if !root.is_dir() {
        return Err("文件夹不存在".into());
    }
    const EXTS: [&str; 28] = [
        "png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "heic",
        "dng", "tif", "tiff", "cr2", "cr3", "nef", "arw", "rw2", "orf",
        "mp4", "mov", "webm", "m4v", "ts", "mkv", "avi", "flv", "wmv", "mpg", "mpeg",
    ];
    let mut out: Vec<GalleryItem> = Vec::new();
    let mut stack: Vec<(std::path::PathBuf, usize)> = vec![(root.to_path_buf(), 0)];
    while let Some((d, depth)) = stack.pop() {
        if depth > 5 || out.len() >= 5000 {
            continue;
        }
        let rd = match std::fs::read_dir(&d) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for e in rd.flatten() {
            if out.len() >= 5000 {
                break;
            }
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let ft = match e.file_type() {
                Ok(t) => t,
                Err(_) => continue,
            };
            let p = e.path();
            if ft.is_dir() {
                stack.push((p, depth + 1));
                continue;
            }
            let ext = p
                .extension()
                .map(|x| x.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if !EXTS.contains(&ext.as_str()) {
                continue;
            }
            if let Ok(md) = e.metadata() {
                let mtime = md
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                out.push(GalleryItem {
                    path: p.to_string_lossy().to_string(),
                    size: md.len(),
                    mtime,
                });
            }
        }
    }
    Ok(out)
}

/// 在 ~/Pictures 下找 *.photoslibrary 包（v0.1.340 起；v0.1.347 抽出供数据库读取共用）
fn find_photos_library_package() -> Option<std::path::PathBuf> {
    let home = std::env::var("HOME").ok()?;
    let pics = std::path::Path::new(&home).join("Pictures");
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    let preferred = pics.join("Photos Library.photoslibrary");
    if preferred.is_dir() {
        candidates.push(preferred);
    }
    if let Ok(rd) = std::fs::read_dir(&pics) {
        for e in rd.flatten() {
            let p = e.path();
            let is_pkg = p.extension().map(|x| x == "photoslibrary").unwrap_or(false);
            if p.is_dir() && is_pkg && !candidates.contains(&p) {
                candidates.push(p);
            }
        }
    }
    for pkg in candidates {
        for sub in ["originals", "Masters"] {
            if pkg.join(sub).is_dir() {
                return Some(pkg);
            }
        }
    }
    None
}

/// Mac 照片图库原图目录：返回图库包的 originals（新版）或 Masters（旧版）目录；找不到返回空
#[tauri::command]
fn photos_library_dir() -> Option<String> {
    let pkg = find_photos_library_package()?;
    for sub in ["originals", "Masters"] {
        let d = pkg.join(sub);
        if d.is_dir() {
            return Some(d.to_string_lossy().to_string());
        }
    }
    None
}

/// 对 Photos.sqlite 跑一条查询，返回 JSON 行数组文本。
/// 先只读直读原库；失败则把库（连 -wal/-shm）复制到临时目录再查（绕开锁定/权限边角）。
fn run_photos_sqlite(db: &std::path::Path, sql: &str) -> Result<String, String> {
    let run = |path: &std::path::Path, readonly: bool| -> Result<String, String> {
        let mut cmd = std::process::Command::new("/usr/bin/sqlite3");
        cmd.arg("-json");
        if readonly {
            cmd.arg("-readonly");
        }
        cmd.arg(path).arg(sql);
        let out = cmd.output().map_err(|e| format!("sqlite3 启动失败：{e}"))?;
        if !out.status.success() {
            return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
        }
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    };
    match run(db, true) {
        Ok(t) => Ok(t),
        Err(first) => {
            let tmp = std::env::temp_dir().join("acm-photos-db");
            let _ = std::fs::create_dir_all(&tmp);
            let copy = tmp.join("Photos.sqlite");
            let copied = std::fs::copy(db, &copy).is_ok();
            if copied {
                for suffix in ["-wal", "-shm"] {
                    let src = std::path::PathBuf::from(format!("{}{suffix}", db.to_string_lossy()));
                    if src.exists() {
                        let _ = std::fs::copy(&src, tmp.join(format!("Photos.sqlite{suffix}")));
                    }
                }
                run(&copy, false).map_err(|e| if e.is_empty() { first } else { e })
            } else {
                Err(first)
            }
        }
    }
}

const PHOTOS_SQL_FULL: &str = "SELECT ZFILENAME AS name, ZDIRECTORY AS dir, CAST(ZDATECREATED AS INTEGER) AS created, ZKIND AS kind, COALESCE(ZVIDEODURATION, 0) AS dur FROM ZASSET WHERE ZTRASHEDSTATE = 0 AND ZHIDDEN = 0 LIMIT 80000";
const PHOTOS_SQL_MIN: &str = "SELECT ZFILENAME AS name, ZDIRECTORY AS dir, CAST(ZDATECREATED AS INTEGER) AS created, ZKIND AS kind FROM ZASSET WHERE ZTRASHEDSTATE = 0 LIMIT 80000";

/// 照片数据库全量资产（v0.1.347，Ethan 选 B 方案）：读 Photos.sqlite 列出全部照片/视频，
/// 逐项核对 originals 里有没有本地原文件——没有的就是只在 iCloud 云端的项（local=false）。
#[tauri::command]
fn photos_db_assets() -> Result<serde_json::Value, String> {
    let pkg = find_photos_library_package().ok_or("未找到照片图库")?;
    let db = pkg.join("database").join("Photos.sqlite");
    if !db.exists() {
        return Err("照片图库数据库不存在".into());
    }
    let text = run_photos_sqlite(&db, PHOTOS_SQL_FULL)
        .or_else(|_| run_photos_sqlite(&db, PHOTOS_SQL_MIN))
        .map_err(|e| format!("读取照片数据库失败（可能未授权）：{e}"))?;
    let rows: Vec<serde_json::Value> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let originals = pkg.join("originals");
    let originals = if originals.is_dir() { originals } else { pkg.join("Masters") };
    let mut assets = Vec::new();
    for r in rows {
        let name = r.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let dir = r.get("dir").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if name.is_empty() {
            continue;
        }
        let created_raw = r.get("created").and_then(|v| v.as_i64()).unwrap_or(0);
        let kind_num = r.get("kind").and_then(|v| v.as_i64()).unwrap_or(0);
        let dur = r.get("dur").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let full = originals.join(&dir).join(&name);
        let meta = std::fs::metadata(&full).ok();
        assets.push(serde_json::json!({
            "name": name,
            "dir": dir,
            "created": created_raw + 978307200,
            "kind": if kind_num == 1 { "video" } else { "image" },
            "dur": dur,
            "local": meta.is_some(),
            "size": meta.map(|m| m.len()).unwrap_or(0),
        }));
    }
    Ok(serde_json::json!({ "assets": assets }))
}

/// 照片授权探测（v0.1.347）：试读图库包与数据库计数，能触发系统授权弹窗；返回可读状态
#[tauri::command]
fn photos_access_probe() -> Result<String, String> {
    let pkg = find_photos_library_package().ok_or("未找到照片图库")?;
    std::fs::read_dir(&pkg).map_err(|e| format!("读不到图库（可能未授权）：{e}"))?;
    let db = pkg.join("database").join("Photos.sqlite");
    if db.exists() {
        let text = run_photos_sqlite(&db, "SELECT COUNT(*) AS n FROM ZASSET WHERE ZTRASHEDSTATE = 0")
            .map_err(|e| format!("数据库读不到（可能未授权）：{e}"))?;
        let rows: Vec<serde_json::Value> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let n = rows.first().and_then(|r| r.get("n")).and_then(|v| v.as_i64()).unwrap_or(0);
        return Ok(format!("已可读取照片图库数据库，共 {n} 项"));
    }
    Ok("已可访问图库文件夹".into())
}

/// 更新镜像源（v0.1.346）：GitHub 直连 + 国内常用加速前缀，测速选最快、慢/断自动切换
const UPDATE_MIRRORS: [&str; 4] = [
    "https://gh-proxy.com/https://github.com",
    "https://ghproxy.net/https://github.com",
    "https://ghfast.top/https://github.com",
    "https://github.com",
];
const UPDATE_REPO: &str = "Andre-xue/ai-credit-manager-optimized";

/// 更新下载进度（v0.1.495：通道同时带总大小。此前只报已下载字节，前端算不出
/// 百分比、进度条永远 0%——手动弹窗与后台下载都只能干显示「已下载 X MB」，
/// 正是「点了下载并安装几乎没反馈」的实处。total=0 表示源站未给长度。）
#[derive(Clone, serde::Serialize)]
struct UpdateDlProgress {
    downloaded: u64,
    total: u64,
}

// ---------------- 更新链诊断日志（v0.1.498） ----------------
// ~/.ai-credit-manager/update/diag.log：检查、下载、安装、关窗闸门各环节
// 记一行（事件名 + 版本/通道/字节/耗时/错误类别）。474/495 的更新链无头
// 自测通过、真机未过且无从定位——本日志是下次真机出问题时的定位依据。
// 口径仿 translator diag：只记事件与量，URL 只记主机名，不记任何凭据。

fn update_diag_path() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME")?;
    Some(std::path::PathBuf::from(home).join(".ai-credit-manager").join("update").join("diag.log"))
}

fn update_utc_stamp(secs: u64) -> String {
    // unix 秒 → UTC YYYY-MM-DD HH:MM:SS（civil-from-days 算法，无外部依赖）
    let days = (secs / 86_400) as i64;
    let tod = secs % 86_400;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}Z",
        year, m, d,
        tod / 3600, (tod % 3600) / 60, tod % 60
    )
}

pub fn update_diag(event: &str, detail: &str) {
    let Some(path) = update_diag_path() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let clean: String = detail.replace('\n', " ").chars().take(300).collect();
    let line = format!("{} {} {}\n", update_utc_stamp(secs), event, clean);
    use std::io::Write;
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = f.write_all(line.as_bytes());
    }
}

/// URL 只取主机名落盘（不记路径与查询参数）
fn update_url_host(url: &str) -> String {
    url.split("://").nth(1).and_then(|r| r.split('/').next()).unwrap_or("").to_string()
}

/// 前端更新链事件落盘（check、gate、install 决策等 TS 侧事件经此进来）
#[tauri::command]
fn update_diag_note(event: String, detail: String) {
    update_diag(&event, &detail);
}

/// 读诊断日志（设置页「复制日志」用；文件过长时只回尾部 64KB）
#[tauri::command]
fn update_diag_read() -> Result<String, String> {
    let Some(path) = update_diag_path() else { return Err("拿不到日志路径".into()) };
    let data = std::fs::read(&path).map_err(|e| e.to_string())?;
    let start = data.len().saturating_sub(64 * 1024);
    Ok(String::from_utf8_lossy(&data[start..]).to_string())
}

/// 诊断日志所在目录（设置页「打开目录」用；不存在时先建）
#[tauri::command]
fn update_diag_dir() -> Result<String, String> {
    let Some(path) = update_diag_path() else { return Err("拿不到日志路径".into()) };
    let dir = path.parent().ok_or("日志路径异常")?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    Ok(dir.to_string_lossy().to_string())
}

/// 测速：对每个候选源拉前 32KB，按耗时排序（失败排最后）
fn probe_mirror_order(path: &str) -> Vec<String> {
    let client = match reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .connect_timeout(std::time::Duration::from_secs(4))
        .build()
    {
        Ok(c) => c,
        Err(_) => return UPDATE_MIRRORS.iter().map(|m| format!("{m}/{UPDATE_REPO}/{path}")).collect(),
    };
    let mut scored: Vec<(u128, String)> = Vec::new();
    for m in UPDATE_MIRRORS {
        let url = format!("{m}/{UPDATE_REPO}/{path}");
        let t0 = std::time::Instant::now();
        let ok = client
            .get(&url)
            .header("Range", "bytes=0-32767")
            .send()
            .and_then(|r| r.bytes())
            .map(|b| !b.is_empty())
            .unwrap_or(false);
        let ms = if ok { t0.elapsed().as_millis() } else { u128::MAX };
        scored.push((ms, url));
    }
    scored.sort_by_key(|(ms, _)| *ms);
    scored.into_iter().map(|(_, u)| u).collect()
}

/// 更新包临时目录：快速通道下载落盘处，安装时路径必须限在此目录内
/// （v0.1.702，BUG-07）。下载与安装复核共用同一定义，避免两处口径漂移。
fn update_tmp_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("acm-update")
}

/// 校验快速通道的下载路径形状（v0.1.702，SEC-01）：只允许
/// `releases/download/v<版本>/<文件名>`，且文件名与 file_name 一致、
/// 版本与前端声明版本一致。镜像只能加速传输这条固定路径下的字节，
/// 不能把下载指向别的仓库路径或别的版本。返回路径中的版本号。
fn validate_update_path(path: &str, file_name: &str, version: Option<&str>) -> Result<String, String> {
    if file_name.is_empty()
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name == "."
        || file_name == ".."
    {
        return Err("更新包文件名不合法，已回退官方签名更新通道".into());
    }
    let rest = path
        .strip_prefix("releases/download/v")
        .ok_or("更新包下载路径不合法，已回退官方签名更新通道")?;
    let (ver, file) = rest
        .split_once('/')
        .ok_or("更新包下载路径不合法，已回退官方签名更新通道")?;
    if file != file_name
        || ver.is_empty()
        || ver.contains("..")
        || !ver.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        || !ver.chars().any(|c| c.is_ascii_digit())
    {
        return Err("更新包下载路径不合法，已回退官方签名更新通道".into());
    }
    if let Some(v) = version.map(|s| s.trim().trim_start_matches('v')).filter(|s| !s.is_empty()) {
        if v != ver {
            return Err("更新包版本与下载路径不一致，已回退官方签名更新通道".into());
        }
    }
    Ok(ver.to_string())
}

/// 内置 updater 公钥（v0.1.702，SEC-01）：直接读编译期嵌入的
/// tauri.conf.json 里 plugins.updater.pubkey，与官方签名通道同一把
/// 公钥、单一来源，不在 Rust 里再抄一份常量防漂移。
fn updater_pubkey_b64() -> Result<String, String> {
    let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
        .map_err(|e| format!("内置更新配置解析失败：{e}"))?;
    conf.get("plugins")
        .and_then(|p| p.get("updater"))
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .filter(|k| !k.trim().is_empty())
        .map(|k| k.trim().to_string())
        .ok_or_else(|| "内置更新公钥缺失，已回退官方签名更新通道".to_string())
}

/// base64 文本 → 原文（Tauri 的 pubkey 与 .sig 资产都是
/// 「minisign 文件文本再 base64 一层」的形态）。
fn decode_b64_text(s: &str) -> Result<String, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(s.trim().as_bytes())
        .map_err(|e| format!("base64 解码失败：{e}"))?;
    String::from_utf8(bytes).map_err(|e| format!("解码后不是文本：{e}"))
}

/// minisign 验签纯函数（v0.1.702，SEC-01）：用给定公钥校验字节与
/// 签名，成功时返回签名 trusted comment 里声明的版本号（若有）。
/// trusted comment 本身带全局签名，verify 通过即其内容可信，可用它
/// 绑定「这份包确实是声明的那个版本」，防镜像拿旧版真包顶替新版。
fn verify_minisign(pubkey_b64: &str, bytes: &[u8], signature_b64: &str) -> Result<Option<String>, String> {
    let pk_text = decode_b64_text(pubkey_b64)?;
    let public_key = minisign_verify::PublicKey::decode(&pk_text)
        .map_err(|e| format!("内置更新公钥解析失败：{e}"))?;
    let sig_text = decode_b64_text(signature_b64)?;
    let signature = minisign_verify::Signature::decode(&sig_text)
        .map_err(|e| format!("更新包签名解析失败：{e}"))?;
    public_key
        .verify(bytes, &signature, false)
        .map_err(|_| "更新包签名校验失败（minisign），已回退官方签名更新通道".to_string())?;
    let trusted_version = sig_text
        .lines()
        .find(|l| l.starts_with("trusted comment:"))
        .and_then(|l| {
            l.split('\t')
                .find_map(|part| part.trim().strip_prefix("version:").map(|v| v.trim().to_string()))
        })
        .filter(|v| !v.is_empty());
    Ok(trusted_version)
}

/// 用内置公钥验签并核对版本绑定（v0.1.702）：期望版本给定时，
/// 签名 trusted comment 必须声明同一版本，否则按校验失败处理。
fn verify_update_signature(bytes: &[u8], signature_b64: &str, expect_version: Option<&str>) -> Result<(), String> {
    let trusted = verify_minisign(&updater_pubkey_b64()?, bytes, signature_b64)?;
    if let Some(expect) = expect_version.map(|s| s.trim().trim_start_matches('v')).filter(|s| !s.is_empty()) {
        match trusted.as_deref() {
            Some(v) if v == expect => {}
            _ => {
                return Err(format!(
                    "更新包签名声明的版本与期望版本 {expect} 不一致，已回退官方签名更新通道"
                ));
            }
        }
    }
    Ok(())
}

/// 收集签名候选（v0.1.702）：前端从权威 latest.json 带入的签名
/// 直接用（验签会核对它与包/版本是否匹配，带错只会验不过并回落
/// 官方通道），不再逐源拉 .sig 拖慢下载；未带签名时才逐源拉
/// `{path}.sig` 资产——签名自带公钥校验、来源不可信也无妨，
/// 镜像给假签名只会验不过，逐个候选试到通过为止。
fn fetch_signature_candidates(
    client: &reqwest::blocking::Client,
    path: &str,
    provided: Option<&str>,
) -> Vec<String> {
    if let Some(sig) = provided.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        return vec![sig.to_string()];
    }
    let mut out: Vec<String> = Vec::new();
    for base in UPDATE_MIRRORS {
        let url = format!("{base}/{UPDATE_REPO}/{path}.sig");
        if let Ok(r) = client.get(&url).timeout(std::time::Duration::from_secs(8)).send() {
            if r.status().is_success() {
                if let Ok(text) = r.text() {
                    let sig = text.trim().to_string();
                    if !sig.is_empty() && !out.contains(&sig) {
                        out.push(sig);
                    }
                }
            }
        }
    }
    out
}

/// 已下载更新包的校验记录侧车文件（v0.1.702，BUG-07）：下载验签
/// 通过后把版本号/文件名/SHA-256/签名记在包旁，安装前据此复核——
/// 下载完成到用户确认安装之间包被替换，复核必失败。
fn update_meta_path(dest: &std::path::Path) -> std::path::PathBuf {
    std::path::PathBuf::from(format!("{}.acm-meta.json", dest.to_string_lossy()))
}

/// 安装前复核已下载更新包（v0.1.702，SEC-01/BUG-07）：路径必须
/// 位于更新临时目录内且文件名一致；侧车记录必须齐全；文件当前
/// SHA-256 必须与下载时记录一致；minisign 签名必须再次验过且
/// 版本绑定一致。任一步失败都拒绝安装，由前端回落官方通道。
fn verify_downloaded_package(
    dest: &std::path::Path,
    file_name: &str,
    expect_version: Option<&str>,
) -> Result<(), String> {
    if file_name.is_empty() || file_name.contains('/') || file_name.contains('\\') {
        return Err("更新包文件名不合法，已回退官方签名更新通道".into());
    }
    let canon = dest
        .canonicalize()
        .map_err(|_| "已下载的更新包不存在（可能已被系统清理），请重新下载".to_string())?;
    let tmp = update_tmp_dir()
        .canonicalize()
        .map_err(|_| "更新临时目录不存在，请重新下载".to_string())?;
    if canon.parent() != Some(tmp.as_path())
        || canon.file_name().map(|n| n.to_string_lossy().to_string()).as_deref() != Some(file_name)
    {
        update_diag("install-verify-fail", &format!("file={file_name} reason=path-outside-update-dir"));
        return Err("更新包不在应用更新目录内，拒绝安装，已回退官方签名更新通道".into());
    }
    let meta_text = std::fs::read_to_string(update_meta_path(&canon)).map_err(|_| {
        update_diag("install-verify-fail", &format!("file={file_name} reason=meta-missing"));
        "已下载更新包缺少校验记录，拒绝安装，已回退官方签名更新通道".to_string()
    })?;
    let meta: serde_json::Value = serde_json::from_str(&meta_text)
        .map_err(|_| "已下载更新包校验记录损坏，拒绝安装，已回退官方签名更新通道".to_string())?;
    let meta_version = meta.get("version").and_then(|v| v.as_str()).unwrap_or("");
    let meta_file = meta.get("fileName").and_then(|v| v.as_str()).unwrap_or("");
    let meta_sha = meta.get("sha256").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
    let meta_sig = meta.get("signature").and_then(|v| v.as_str()).unwrap_or("");
    if meta_file != file_name || meta_version.is_empty() || meta_sha.is_empty() || meta_sig.is_empty() {
        update_diag("install-verify-fail", &format!("file={file_name} reason=meta-incomplete"));
        return Err("已下载更新包校验记录不完整，拒绝安装，已回退官方签名更新通道".into());
    }
    if let Some(expect) = expect_version.map(|s| s.trim().trim_start_matches('v')).filter(|s| !s.is_empty()) {
        if expect != meta_version {
            update_diag("install-verify-fail", &format!("file={file_name} reason=version-mismatch"));
            return Err("已下载更新包版本与待安装版本不一致，拒绝安装，已回退官方签名更新通道".into());
        }
    }
    use sha2::Digest;
    let bytes = std::fs::read(&canon).map_err(|e| e.to_string())?;
    let got = format!("{:x}", sha2::Sha256::digest(&bytes));
    if got != meta_sha {
        update_diag("install-verify-fail", &format!("file={file_name} reason=sha256-mismatch"));
        return Err("已下载更新包哈希复核不一致（文件可能已被替换），拒绝安装，已回退官方签名更新通道".into());
    }
    verify_update_signature(&bytes, meta_sig, Some(meta_version)).inspect_err(|_| {
        update_diag("install-verify-fail", &format!("file={file_name} reason=signature"));
    })?;
    update_diag("install-verify-ok", &format!("file={file_name} version={meta_version}"));
    Ok(())
}

/// 更新包下载（v0.1.346 的下载半段，v0.1.474 拆出；v0.1.702 安全
/// 重做 SEC-01）：镜像只加速传输字节——安装包逐源下载后必须用
/// 内置公钥验 minisign 签名（.sig 候选逐个试），验过才落盘并写
/// 校验记录侧车；旧版只比镜像同源的 SHA256SUMS.txt，镜像可同时
/// 替换清单、校验和与安装包，现已废弃该判定（SHA-256 只在验签
/// 通过后记录，供安装前复核文件未被替换）。只下载不安装——后台
/// 自动更新先把包下好，用户确认或关窗时再调
/// update_install_downloaded 安装；手动流程走 update_fast_install。
fn download_update_package(
    path: &str,
    file_name: &str,
    version: Option<&str>,
    signature: Option<&str>,
    on_progress: &tauri::ipc::Channel<UpdateDlProgress>,
) -> Result<(std::path::PathBuf, String), String> {
    use sha2::Digest;
    let ver = validate_update_path(path, file_name, version)?;
    let order = probe_mirror_order(path);
    // v0.1.498：client 本身只设 connect_timeout——正文读取的卡死防护在
    // download_with_watchdog 里用线程监督实现（reqwest blocking 的 read
    // 没有单步超时，代理掐流时可无限阻塞，见该函数注释）。
    let client = reqwest::blocking::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    update_diag("download-start", &format!("file={file_name} version={ver} channel=mirror"));
    let dl_t0 = std::time::Instant::now();
    // 先备齐签名候选：一个都拿不到就不必下载安装包，直接回落官方通道。
    let sig_candidates = fetch_signature_candidates(&client, path, signature);
    if sig_candidates.is_empty() {
        update_diag("download-signature-missing", &format!("file={file_name} version={ver}"));
        return Err("拿不到更新包签名（.sig），已回退官方签名更新通道".into());
    }
    let tmp_dir = update_tmp_dir();
    let _ = std::fs::create_dir_all(&tmp_dir);
    let dest = tmp_dir.join(file_name);
    let mut last_err = String::new();
    for url in &order {
        let _ = std::fs::remove_file(&dest);
        let _ = std::fs::remove_file(update_meta_path(&dest));
        if let Err(e) = download_with_watchdog(&client, url, &dest, on_progress) {
            update_diag(
                "download-attempt-fail",
                &format!("host={} err={}", update_url_host(url), e.chars().take(80).collect::<String>()),
            );
            last_err = e;
            continue;
        }
        let bytes = match std::fs::read(&dest) {
            Ok(b) => b,
            Err(e) => {
                last_err = e.to_string();
                continue;
            }
        };
        // 验签：任一候选签名通过即认定包为官方构建；全不过说明该源
        // 字节被替换或损坏，删包换下一源，绝不带着未验包往下走。
        let chosen_sig = sig_candidates
            .iter()
            .find(|sig| verify_update_signature(&bytes, sig, Some(&ver)).is_ok());
        let Some(chosen_sig) = chosen_sig else {
            update_diag(
                "download-signature-fail",
                &format!("file={file_name} version={ver} host={}", update_url_host(url)),
            );
            let _ = std::fs::remove_file(&dest);
            last_err = "更新包签名校验失败（minisign），已回退官方签名更新通道".into();
            continue;
        };
        let sha = format!("{:x}", sha2::Sha256::digest(&bytes));
        let meta = serde_json::json!({
            "version": ver,
            "fileName": file_name,
            "sha256": sha,
            "signature": chosen_sig,
        });
        if let Err(e) = std::fs::write(update_meta_path(&dest), meta.to_string()) {
            let _ = std::fs::remove_file(&dest);
            return Err(format!("更新包校验记录写入失败：{e}，已回退官方签名更新通道"));
        }
        update_diag(
            "download-done",
            &format!(
                "file={file_name} version={ver} channel=mirror host={} bytes={} verified=minisign elapsed_ms={}",
                update_url_host(url),
                bytes.len(),
                dl_t0.elapsed().as_millis()
            ),
        );
        return Ok((dest, url.clone()));
    }
    update_diag("download-fail", &format!("file={file_name} version={ver} channel=mirror elapsed_ms={}", dl_t0.elapsed().as_millis()));
    if last_err.contains("签名校验失败") {
        Err(last_err)
    } else {
        Err(format!("所有镜像下载失败：{last_err}，已回退官方签名更新通道"))
    }
}

/// 更新快速安装（v0.1.346）：下载（测速换源 + minisign 验签）后
/// 安装前再复核一遍（路径/哈希/签名），通过才按平台安装：macOS
/// 解压替换 .app 并重启；Windows 运行安装器；其他平台报错由前端
/// 回退官方 updater。
/// v0.1.503：改 async + spawn_blocking——旧实现是同步命令，Tauri 同步命令
/// 在主线程执行，整段下载（测速+流式拉包+SHA256）把 UI 线程堵死，真机
/// 表现为点下载后 macOS 彩色转圈、窗口无响应（2026-11-27 实证）。
#[tauri::command]
async fn update_fast_install(
    app: tauri::AppHandle,
    path: String,
    file_name: String,
    version: Option<String>,
    signature: Option<String>,
    on_progress: tauri::ipc::Channel<UpdateDlProgress>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (dest, used_url) = download_update_package(
            &path,
            &file_name,
            version.as_deref(),
            signature.as_deref(),
            &on_progress,
        )?;
        verify_downloaded_package(&dest, &file_name, version.as_deref())?;
        install_downloaded_update(&app, &dest, &file_name, version.as_deref())?;
        Ok(used_url)
    })
    .await
    .map_err(|e| format!("更新任务异常结束：{e}"))?
}

/// 后台下载更新包（v0.1.474）：只下载+验签、落盘，返回绝对路径，
/// 不安装。v0.1.503：同 update_fast_install，改 async + spawn_blocking
/// 离主线程。
#[tauri::command]
async fn update_fast_download(
    path: String,
    file_name: String,
    version: Option<String>,
    signature: Option<String>,
    on_progress: tauri::ipc::Channel<UpdateDlProgress>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (dest, _used_url) = download_update_package(
            &path,
            &file_name,
            version.as_deref(),
            signature.as_deref(),
            &on_progress,
        )?;
        Ok(dest.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("下载任务异常结束：{e}"))?
}

/// 安装此前 update_fast_download 已下载并验签过的更新包（v0.1.474；
/// v0.1.702 安装前强制复核 BUG-07：路径限更新临时目录、哈希与
/// 下载记录比对、minisign 签名重验，任一不过拒绝安装）。
/// macOS/Windows 安装成功即重启进新版（进程在本调用内退出/交棒）。
/// v0.1.503：改 async + spawn_blocking——解压/校验/替换 .app 同样是耗时
/// 同步活，留在主线程会冻结界面（安装遮罩动画都转不动）。
#[tauri::command]
async fn update_install_downloaded(
    app: tauri::AppHandle,
    file_path: String,
    file_name: String,
    version: Option<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dest = std::path::PathBuf::from(&file_path);
        verify_downloaded_package(&dest, &file_name, version.as_deref())?;
        install_downloaded_update(&app, &dest, &file_name, version.as_deref())
    })
    .await
    .map_err(|e| format!("安装任务异常结束：{e}"))?
}

/// 下载线程 → 监督线程的消息（v0.1.498 线程监督看门狗）
enum DlMsg {
    Progress(u64),
    Done(Result<(), String>),
}

/// 流式下载 + 双层看门狗（v0.1.498 重做监督方式）：
/// - 速度层（下载线程内）：每 8 秒窗口下载量 <240KB 判定太慢，中断换源；
/// - 卡死层（监督线程）：实际 read 关进下载线程，主线程每收到一口字节就
///   重置 20 秒期限，连续 20 秒无字节 = 连接被掐流卡死，判 stall-timeout
///   换源。此前 read 直接在命令线程里跑且没有任何单步超时——镜像经本机
///   代理中途掐流（连接不断、字节不再来）时 read 无限阻塞，速度看门狗只
///   在 read 返回后才检查、永远轮不到触发，前端无限菊花（2026-11-27 真
///   机实证）。判卡死后下载线程随连接断开自行消亡（每源至多漏一个线程；
///   下一源尝试前会先删目标文件，其迟到写入不影响校验环节）。
fn download_with_watchdog(
    client: &reqwest::blocking::Client,
    url: &str,
    dest: &std::path::Path,
    on_progress: &tauri::ipc::Channel<UpdateDlProgress>,
) -> Result<(), String> {
    use std::sync::mpsc;
    let client = client.clone();
    let url = url.to_string();
    let dest = dest.to_path_buf();
    let ch = on_progress.clone();
    let (tx, rx) = mpsc::channel::<DlMsg>();
    std::thread::spawn(move || {
        let r = download_stream(&client, &url, &dest, &ch, &tx);
        let _ = tx.send(DlMsg::Done(r));
    });
    loop {
        match rx.recv_timeout(std::time::Duration::from_secs(20)) {
            Ok(DlMsg::Progress(_)) => continue,
            Ok(DlMsg::Done(r)) => return r,
            Err(mpsc::RecvTimeoutError::Timeout) => return Err("stall-timeout".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err("下载线程意外结束".into()),
        }
    }
}

/// 实际流式下载（在下载线程里跑）：逐块落盘 + 进度上报 + 速度看门狗
fn download_stream(
    client: &reqwest::blocking::Client,
    url: &str,
    dest: &std::path::Path,
    on_progress: &tauri::ipc::Channel<UpdateDlProgress>,
    tx: &std::sync::mpsc::Sender<DlMsg>,
) -> Result<(), String> {
    use std::io::{Read, Write};
    let mut resp = client.get(url).send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 65536];
    let mut total_bytes: u64 = 0;
    let start = std::time::Instant::now();
    let mut window_start = std::time::Instant::now();
    let mut window_bytes: u64 = 0;
    loop {
        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        total_bytes += n as u64;
        window_bytes += n as u64;
        let _ = on_progress.send(UpdateDlProgress { downloaded: total_bytes, total });
        let _ = tx.send(DlMsg::Progress(total_bytes));
        if window_start.elapsed() >= std::time::Duration::from_secs(8) {
            if start.elapsed() > std::time::Duration::from_secs(10) && window_bytes < 240 * 1024 {
                return Err("该镜像速度过慢，自动切换".into());
            }
            window_start = std::time::Instant::now();
            window_bytes = 0;
        }
    }
    if total_bytes < 1024 * 1024 {
        return Err("下载内容异常过小".into());
    }
    Ok(())
}

// ---------------- 更新后重启布防（v0.1.500 重做） ----------------
// 495 的做法：Command 裸 spawn 一个 /bin/sh -c 一行脚本守 PID 再 open。
// 真机实证（498→499，diag.log 全文）：下载、安装落盘全成，唯独新版没被
// 拉起来，且脚本死活、open 成败在日志里完全无痕。审计结论：
// ① 派发是裸 spawn——没 setsid、没新进程组、stdio 全继承、Child 句柄
//    立即丢弃；脚本与 App 同进程组/会话，存活寄托于「孤儿被 launchd
//    收养」的未受控假设，以进程组为单位的终止/回收会连带带走它；
// ② while kill -0 无超时：PID 僵尸（kill -0 对僵尸仍成功）或被复用
//    时死循环，open 永不执行；
// ③ open 目标是正式安装路径、替换在派脚本前已同步完成——这两项无误；
// ④ open 零记录：退出码无人接收，脚本无任何日志。
// 本版改法：脚本落盘为独立文件（模板 relaunch.sh.tmpl，可事后检查），
// 交 launchd 瞬时任务托管（归 PID 1 管，与本进程会话/进程组脱钩），
// launchctl 不可用时兜底 detached 子进程（新进程组 + stdio 全关）；
// 脚本内等 PID（带僵尸判定与 120 秒上限）→ 等版本标识变为新版 →
// open 重试 5 次，每步追加写 diag.log；Rust 侧另在退出前记
// relaunch-armed 并落「待确认安装」标记，新进程启动时据标记补
// install-done 并清标记（见 confirm_pending_install）。

/// 单引号包裹并转义（脚本生成用纯函数，可单测）
fn shell_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// 生成更新后重启脚本（纯函数，可单测）：模板 relaunch.sh.tmpl 随源码
/// 编译进来，这里只做占位符替换，外部值一律经单引号转义后注入。
fn build_relaunch_script(old_pid: u32, bundle: &str, diag_log: &str, expect_version: &str, label: &str) -> String {
    const TMPL: &str = include_str!("relaunch.sh.tmpl");
    TMPL.replace("__ACM_OLD_PID__", &old_pid.to_string())
        .replace("__ACM_BUNDLE__", &shell_single_quote(bundle))
        .replace("__ACM_DIAG__", &shell_single_quote(diag_log))
        .replace("__ACM_EXPECT__", &shell_single_quote(expect_version))
        .replace("__ACM_LABEL__", &shell_single_quote(label))
}

/// 从 Info.plist 的 XML 文本里取 CFBundleShortVersionString（纯函数，
/// 可单测；plist 为二进制时取不到、返回 None，调用方不因此阻断）
fn parse_short_version(plist_text: &str) -> Option<String> {
    let key = plist_text.find("CFBundleShortVersionString")?;
    let rest = &plist_text[key..];
    let open = rest.find("<string>")? + "<string>".len();
    let close = rest[open..].find("</string>")? + open;
    let v = rest[open..close].trim();
    if v.is_empty() { None } else { Some(v.to_string()) }
}

/// 读某个 .app 当前落盘的版本标识（替换完成后取新包的真实版本）
fn bundle_short_version(bundle: &std::path::Path) -> Option<String> {
    let text = std::fs::read_to_string(bundle.join("Contents").join("Info.plist")).ok()?;
    parse_short_version(&text)
}

fn update_dir_path() -> Option<std::path::PathBuf> {
    update_diag_path().and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

fn pending_install_path() -> Option<std::path::PathBuf> {
    update_dir_path().map(|d| d.join("pending-install.json"))
}

/// 安装退出前落「待确认安装」标记：目标版本号 + 布防时刻（unix 秒）
fn write_pending_install_marker(version: &str) {
    let Some(path) = pending_install_path() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let ver = version.replace('\\', "\\\\").replace('"', "\\\"");
    let _ = std::fs::write(&path, format!("{{\"version\":\"{ver}\",\"armed_at\":{secs}}}"));
}

#[derive(Debug, PartialEq)]
enum PendingInstallVerdict {
    Confirmed,
    Stale,
}

/// 纯函数：解析待确认标记并判断与当前运行版本的关系（可单测）
fn judge_pending_install(marker_json: &str, current_version: &str) -> Option<(String, PendingInstallVerdict)> {
    let v: serde_json::Value = serde_json::from_str(marker_json).ok()?;
    let ver = v.get("version")?.as_str()?.to_string();
    let verdict = if ver == current_version {
        PendingInstallVerdict::Confirmed
    } else {
        PendingInstallVerdict::Stale
    };
    Some((ver, verdict))
}

/// 新进程启动时核对待确认标记：版本对上 → diag 补 install-done 并清
/// 标记；对不上（标记过期/被手动装了别的版本）→ 记 install-unconfirmed
/// 并清标记，不让陈旧标记反复触发。前端「已更新到 vX」轻提示仍走既有
/// localStorage markJustUpdated/consumeJustUpdated，本标记只补可观测性。
fn confirm_pending_install(current_version: &str) {
    let Some(path) = pending_install_path() else { return };
    let Ok(text) = std::fs::read_to_string(&path) else { return };
    let _ = std::fs::remove_file(&path);
    match judge_pending_install(&text, current_version) {
        Some((ver, PendingInstallVerdict::Confirmed)) => {
            update_diag("install-done", &format!("version={ver} confirmed-by=new-process"))
        }
        Some((ver, PendingInstallVerdict::Stale)) => {
            update_diag("install-unconfirmed", &format!("version={ver} running={current_version}"))
        }
        None => update_diag("install-unconfirmed", "reason=marker-unparsable"),
    }
}

/// 布防重启：把脚本落盘并交给 launchd 托管（兜底 detached 子进程）。
/// 返回实际用上的机制名供 diag 记录；两路都失败才返回 Err。
#[cfg(target_os = "macos")]
fn arm_relaunch_after_install(bundle: &std::path::Path, expect_version: &str) -> Result<String, String> {
    let dir = update_dir_path().ok_or("拿不到更新目录")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let pid = std::process::id();
    let label = format!("com.aicube.update.relaunch.{pid}");
    let diag = dir.join("diag.log");
    let script = build_relaunch_script(
        pid,
        &bundle.to_string_lossy(),
        &diag.to_string_lossy(),
        expect_version,
        &label,
    );
    let script_path = dir.join("relaunch.sh");
    std::fs::write(&script_path, script).map_err(|e| e.to_string())?;
    // 主通道：launchd 瞬时任务——脚本归 PID 1 管，本进程退出方式与
    // 进程组回收都带不走它；脚本结束时自摘任务（见模板末行）。
    let submitted = std::process::Command::new("/bin/launchctl")
        .args(["submit", "-l", &label, "--", "/bin/sh"])
        .arg(&script_path)
        .status()
        .map(|st| st.success())
        .unwrap_or(false);
    if submitted {
        return Ok("launchd".to_string());
    }
    // 兜底：detached 子进程——新进程组 + stdio 全关，尽量脱离本进程。
    use std::os::unix::process::CommandExt;
    std::process::Command::new("/bin/sh")
        .arg(&script_path)
        .process_group(0)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("重启脚本派发失败：{e}"))?;
    Ok("detached".to_string())
}

/// 安装已下载并校验过的更新包（平台分支）。外层包一层 diag（v0.1.498）：
/// install-start / install-done / install-fail 落盘，macOS 成功路径在内层
/// exit(0) 退出进程，install-done 记在退出前由内层分支不可达，故成功以
/// 「install-start 后进程重启、回来 consumeJustUpdated」为据，diag 里有
/// start 无 done 且无 fail 即表示已交棒安装器。
fn install_downloaded_update(app: &tauri::AppHandle, dest: &std::path::Path, file_name: &str, expect_version: Option<&str>) -> Result<(), String> {
    update_diag("install-start", &format!("file={file_name}"));
    let r = install_downloaded_update_inner(app, dest, file_name, expect_version);
    match &r {
        Ok(()) => update_diag("install-done", &format!("file={file_name}")),
        Err(e) => update_diag("install-fail", &format!("file={file_name} err={}", e.chars().take(80).collect::<String>())),
    }
    r
}

fn install_downloaded_update_inner(app: &tauri::AppHandle, dest: &std::path::Path, file_name: &str, expect_version: Option<&str>) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        if !file_name.ends_with(".app.tar.gz") {
            return Err("macOS 更新包格式不符".into());
        }
        let extract = std::env::temp_dir().join("acm-update-extract");
        let _ = std::fs::remove_dir_all(&extract);
        std::fs::create_dir_all(&extract).map_err(|e| e.to_string())?;
        let st = std::process::Command::new("tar")
            .args(["-xzf", &dest.to_string_lossy(), "-C", &extract.to_string_lossy()])
            .status()
            .map_err(|e| e.to_string())?;
        if !st.success() {
            return Err("更新包解压失败".into());
        }
        let new_app = find_app_bundle(&extract).ok_or("更新包里没找到 .app")?;
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let bundle = exe
            .ancestors()
            .nth(3)
            .map(|p| p.to_path_buf())
            .filter(|p| p.extension().map(|x| x == "app").unwrap_or(false))
            .ok_or("定位不到当前应用包")?;
        let backup = bundle.with_extension("app.acm-bak");
        let _ = std::fs::remove_dir_all(&backup);
        std::fs::rename(&bundle, &backup).map_err(|e| format!("替换应用失败（权限）：{e}"))?;
        if let Err(e) = std::fs::rename(&new_app, &bundle) {
            let _ = std::fs::rename(&backup, &bundle);
            return Err(format!("写入新应用失败：{e}"));
        }
        let _ = std::fs::remove_dir_all(&backup);
        // 重启必须等本进程完全退出后再拉起新包（v0.1.495 修）：此前直接 open
        // 同一 bundle 再 exit(0)——对仍在运行的同 bundle id 执行 open，
        // LaunchServices 只激活现有实例、不拉新进程，本进程随即退出就变成
        // 「装完 App 直接消失、没有自动重启回来」（2026-11-26 录屏症状；
        // 手动快速通道 update_fast_install 与后台安装共用此函数，同受影响）。
        // 495 改派 detached 小脚本守 PID 再 open，但 498→499 真机实证仍没
        // 回来且脚本零日志无从定位——审计与新机制见上方「更新后重启布防」
        // 一节（v0.1.500）：脚本落盘交 launchd 托管、逐步回写 diag。
        let expect = expect_version
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .or_else(|| bundle_short_version(&bundle))
            .unwrap_or_else(|| "unknown".to_string());
        // 先落待确认标记与布防记录再退出：这两行是旧进程在 diag 里最后
        // 的痕迹，新进程据标记补 install-done（confirm_pending_install）。
        write_pending_install_marker(&expect);
        match arm_relaunch_after_install(&bundle, &expect) {
            Ok(via) => update_diag(
                "relaunch-armed",
                &format!("via={via} pid={} version={expect}", std::process::id()),
            ),
            Err(e) => update_diag(
                "relaunch-arm-fail",
                &format!("version={expect} err={}", e.chars().take(80).collect::<String>()),
            ),
        }
        std::process::exit(0);
        #[allow(unreachable_code)]
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        if !file_name.ends_with(".exe") {
            return Err("Windows 更新包格式不符".into());
        }
        std::process::Command::new(dest).spawn().map_err(|e| e.to_string())?;
        app.exit(0);
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (app, dest, file_name, expect_version);
        Err("该平台暂走官方更新通道".into())
    }
}

/// 在解压目录里找 .app（顶层或一层子目录）
fn find_app_bundle(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let rd = std::fs::read_dir(dir).ok()?;
    let mut subdirs = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            if p.extension().map(|x| x == "app").unwrap_or(false) {
                return Some(p);
            }
            subdirs.push(p);
        }
    }
    for d in subdirs {
        if let Some(found) = find_app_bundle(&d) {
            return Some(found);
        }
    }
    None
}

/// 将文本文件写入指定目录
#[tauri::command]
async fn write_file_to_dir(dir: String, filename: String, content: String) -> Result<String, String> {
    use std::io::Write;
    let path = checked_write_dir(&dir)?.join(safe_filename(&filename)?);
    let mut f = std::fs::File::create(&path).map_err(|e| format!("创建文件失败：{}", e))?;
    f.write_all(content.as_bytes()).map_err(|e| format!("写入失败：{}", e))?;
    Ok(path.to_string_lossy().to_string())
}

/// 写二进制文件到指定目录（content 为 base64），用于 docx / 图片等
#[tauri::command]
async fn write_binary_to_dir(dir: String, filename: String, content_base64: String) -> Result<String, String> {
    use std::io::Write;
    let bytes = base64_decode(&content_base64)?;
    let path = checked_write_dir(&dir)?.join(safe_filename(&filename)?);
    let mut f = std::fs::File::create(&path).map_err(|e| format!("创建文件失败：{}", e))?;
    f.write_all(&bytes).map_err(|e| format!("写入失败：{}", e))?;
    Ok(path.to_string_lossy().to_string())
}

/// 通道同步文件读（v0.1.352，iCloud Drive 同步用）：文件不存在返回 None
/// v0.1.536：改 spawn_blocking——同步文件可达 MB 级，且 iCloud 占位文件被驱逐时
/// 读取要等云端下载，在 async 命令里直接整读会堵住 async 运行时（Sonar rust:S7487 同族）。
#[tauri::command]
async fn sync_file_read(dir: String, filename: String) -> Result<Option<String>, String> {
    let path = checked_write_dir(&dir)?.join(safe_filename(&filename)?);
    tauri::async_runtime::spawn_blocking(move || {
        match std::fs::read_to_string(&path) {
            Ok(text) => Ok(Some(text)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(format!("读取失败：{}", e)),
        }
    })
    .await
    .map_err(|e| format!("读取任务异常结束：{e}"))?
}

/// 通道同步文件写（v0.1.352）：目录不存在先建，再整体写入
#[tauri::command]
async fn sync_file_write(dir: String, filename: String, content: String) -> Result<String, String> {
    use std::io::Write;
    let checked = checked_write_dir(&dir)?;
    std::fs::create_dir_all(&checked).map_err(|e| format!("创建目录失败：{}", e))?;
    let path = checked.join(safe_filename(&filename)?);
    let mut f = std::fs::File::create(&path).map_err(|e| format!("创建文件失败：{}", e))?;
    f.write_all(content.as_bytes()).map_err(|e| format!("写入失败：{}", e))?;
    Ok(path.to_string_lossy().to_string())
}

// ---- 本机关键数据文件存储（v0.1.510） ----
// 背景：Agent 工作台的设置/任务/账本与静默更新开关等关键本机数据原存 WebView
// localStorage，App 更新换包时这块存储被重置（2026-11-27 实报：507 上开过的
// Agent 开关装 508 后全关）。改存 ~/.ai-credit-manager/local-store/ 实体文件
// （更新只换 .app 包、动不到这里），localStorage 退为镜像。name 走白名单，
// 只许读写下列固定文件，防任意路径访问。

/// v0.1.511（⑤）：DSH 账号路线覆盖层——headless 档案的默认模型路线是 deepseek-official
/// （API Key 路线），账号登录用户的派活必须逐次用 --patch 传入本覆盖层把默认模型
/// 改到 deepseek-account（内容与用户 desktop 档案里的同名条目一致）。覆盖层只写 App
/// 自己目录 ~/.ai-credit-manager/agents/，绝不改用户 ~/.dsh 或隔离目录的档案文件。
const DSH_ACCOUNT_PATCH_YML: &str = "- id: agent-default-model\n  name: \"@deepseek-ai/dsh-agent-default-model\"\n  config:\n    provider: \"deepseek-account\"\n    model: \"deepseek-flash\"\n";

#[tauri::command]
fn agent_dsh_account_patch() -> Result<String, String> {
    let home = std::env::var_os("HOME").ok_or_else(|| "取不到 HOME 目录".to_string())?;
    let dir = std::path::PathBuf::from(home).join(".ai-credit-manager").join("agents");
    std::fs::create_dir_all(&dir).map_err(|e| format!("建覆盖层目录失败：{}", e))?;
    let path = dir.join("dsh-account-route.yml");
    let stale = match std::fs::read_to_string(&path) {
        Ok(cur) => cur != DSH_ACCOUNT_PATCH_YML,
        Err(_) => true,
    };
    if stale {
        // 临时文件 + rename，避免派活进程恰好读到半个文件
        let tmp = dir.join(".dsh-account-route.yml.tmp");
        std::fs::write(&tmp, DSH_ACCOUNT_PATCH_YML).map_err(|e| format!("写覆盖层失败：{}", e))?;
        std::fs::rename(&tmp, &path).map_err(|e| format!("落覆盖层失败：{}", e))?;
    }
    Ok(path.to_string_lossy().to_string())
}

fn local_store_path(name: &str) -> Result<std::path::PathBuf, String> {
    let file = match name {
        "agents-settings" => "agents-settings.json",
        "agents-tasks" => "agents-tasks.json",
        "agents-ledger" => "agents-ledger.json",
        "agents-vault-prune-log" => "agents-vault-prune-log.json",
        "agents-draft" => "agents-draft.json",
        "agents-hidden-sessions" => "agents-hidden-sessions.json",
        // v0.1.589：流程模板记录（步骤任务 id + 确认清单）
        "agents-flows" => "agents-flows.json",
        // v0.1.525：桌面「保持解锁」的主密码托管副本（deviceKey 加密密文，TS 侧管理）
        "vault-keepalive" => "vault-keepalive.json",
        // v0.1.705（SEC-06）：桌面设备密钥本体（0600 文件，不进系统钥匙串——
        // 525 定案自签证书更新读钥匙串必弹系统密码窗，绝不引入）
        "device-key" => "device-key.json",
        "prefs" => "prefs.json",
        _ => return Err(format!("不允许的本机存储名：{}", name)),
    };
    let home = std::env::var("HOME").map_err(|_| "HOME 未设置".to_string())?;
    Ok(std::path::PathBuf::from(home)
        .join(".ai-credit-manager")
        .join("local-store")
        .join(file))
}

/// v0.1.705（SEC-14）：敏感本机文件权限收紧——文件 0600、目录 0700，
/// 只防其他本机用户读取，不防本机用户本人/已以该用户运行的进程。
/// Windows 降级明示：无 Unix 模式位，靠用户目录 ACL（%USERPROFILE% 默认
/// 仅本人与管理员），本函数在 Windows 为无操作，不声称已设 0600。
#[cfg(unix)]
fn restrict_file_owner_only(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}
#[cfg(not(unix))]
fn restrict_file_owner_only(_path: &std::path::Path) {}

#[cfg(unix)]
fn restrict_dir_owner_only(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700));
}
#[cfg(not(unix))]
fn restrict_dir_owner_only(_path: &std::path::Path) {}

/// 收紧敏感文件及其父目录链中 App 自有目录（~/.ai-credit-manager 与
/// local-store / appDataDir 本身）；只动传入的目录，不向上改用户主目录。
fn restrict_sensitive_path(path: &std::path::Path) {
    if path.exists() {
        restrict_file_owner_only(path);
    }
    if let Some(dir) = path.parent() {
        restrict_dir_owner_only(dir);
        // local-store 的上一级 ~/.ai-credit-manager 同为 App 自有目录
        if dir.file_name().map(|n| n == "local-store").unwrap_or(false) {
            if let Some(parent) = dir.parent() {
                restrict_dir_owner_only(parent);
            }
        }
    }
}

/// 原子写敏感文件：临时文件以 0600 创建（Unix OpenOptions mode，写内容前
/// 就已收紧，不留默认 umask 窗口）、写完 rename、落盘后再收紧一次。
fn write_sensitive_file_atomic(path: &std::path::Path, content: &str) -> Result<(), String> {
    use std::io::Write;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建敏感文件目录失败：{}", e))?;
        restrict_dir_owner_only(dir);
        if dir.file_name().map(|n| n == "local-store").unwrap_or(false) {
            if let Some(parent) = dir.parent() {
                restrict_dir_owner_only(parent);
            }
        }
    }
    let tmp = path.with_extension("json.tmp");
    {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp).map_err(|e| format!("创建临时文件失败：{}", e))?;
        // 临时文件可能是上次崩溃残留的旧文件（mode 只对新建生效），补收紧
        restrict_file_owner_only(&tmp);
        f.write_all(content.as_bytes()).map_err(|e| format!("写入敏感文件失败：{}", e))?;
        let _ = f.sync_all();
    }
    std::fs::rename(&tmp, path).map_err(|e| format!("落盘敏感文件失败：{}", e))?;
    restrict_file_owner_only(path);
    Ok(())
}

/// 读一份本机存储：文件不存在返回 None；读失败返回 Err（前端据此回落镜像，不静默丢数据）。
/// 705：读时一并收紧存量文件/目录权限（旧版按 umask 创建的 vault-keepalive、
/// prefs 等不等下次写入，启动 hydrate 读到即收紧）。
#[tauri::command]
fn local_store_read(name: String) -> Result<Option<String>, String> {
    let path = local_store_path(&name)?;
    restrict_sensitive_path(&path);
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取本机存储失败：{}", e)),
    }
}

/// 写一份本机存储：原子替换 + 0600/0700（705 SEC-14，含 vault-keepalive、
/// device-key、prefs 等全部 local-store 文件）
#[tauri::command]
fn local_store_write(name: String, content: String) -> Result<(), String> {
    let path = local_store_path(&name)?;
    write_sensitive_file_atomic(&path, &content)
}

/// v0.1.705（SEC-14）：持久化镜像 acm-local-backup.json 的专用读写命令。
/// 路径在 Rust 侧固定为 appDataDir 下该文件，前端不传路径（不扩大任意
/// 路径写面）；含保险箱盐/校验记录，落盘 0600、目录 0700，读时收紧存量。
fn persistence_backup_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .map(|d| d.join("acm-local-backup.json"))
        .map_err(|e| format!("无法定位应用数据目录：{}", e))
}

#[tauri::command]
fn persistence_backup_read(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let path = persistence_backup_path(&app)?;
    restrict_sensitive_path(&path);
    match std::fs::read_to_string(&path) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取持久化镜像失败：{}", e)),
    }
}

#[tauri::command]
fn persistence_backup_write(app: tauri::AppHandle, content: String) -> Result<(), String> {
    let path = persistence_backup_path(&app)?;
    write_sensitive_file_atomic(&path, &content)
}

#[tauri::command]
fn persistence_backup_delete(app: tauri::AppHandle) -> Result<(), String> {
    let path = persistence_backup_path(&app)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除持久化镜像失败：{}", e)),
    }
}

/// 删一份本机存储：文件不存在视为成功（幂等）。v0.1.525 为「保持解锁」关开关
/// 清副本引入（关掉必须真删文件，不许只写空串留残文件）。
#[tauri::command]
fn local_store_delete(name: String) -> Result<(), String> {
    let path = local_store_path(&name)?;
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除本机存储失败：{}", e)),
    }
}


// ---- 阅览方式（v0.1.306）：扫描本机能打开视频/图片的软件 + 用指定软件打开生成的媒体 ----
// macOS 按各 App 在 Info.plist 里声明的文档类型（UTI/扩展名）分类；每次调用都重新扫描，
// 新安装的软件自然会出现。非 macOS 返回空列表（设置里只剩「应用内/系统默认」）。

#[derive(serde::Serialize)]
struct MediaAppInfo {
    name: String,
    path: String,
    kinds: Vec<String>,
}

#[cfg(target_os = "macos")]
fn scan_media_apps_macos() -> Vec<MediaAppInfo> {
    use std::collections::BTreeMap;
    const VIDEO_UTIS: [&str; 10] = ["public.movie", "public.video", "public.mpeg-4", "com.apple.quicktime-movie", "public.avi", "public.mpeg", "public.3gpp", "public.3gpp2", "com.apple.protected-mpeg-4-video", "public.enhanced-definition-3gpp"];
    const IMAGE_UTIS: [&str; 12] = ["public.image", "public.jpeg", "public.png", "public.heic", "public.heif", "public.tiff", "public.gif", "com.compuserve.gif", "public.svg-image", "public.camera-raw-image", "public.avif", "com.microsoft.bmp"];
    const VIDEO_EXTS: [&str; 13] = ["mp4", "mov", "m4v", "mkv", "avi", "webm", "wmv", "flv", "mpg", "mpeg", "ts", "3gp", "rmvb"];
    const IMAGE_EXTS: [&str; 13] = ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "svg", "avif", "ico"];
    let mut dirs = vec![
        "/Applications".to_string(),
        "/System/Applications".to_string(),
        "/System/Applications/Utilities".to_string(),
    ];
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(format!("{home}/Applications"));
    }
    let mut found: BTreeMap<String, MediaAppInfo> = BTreeMap::new();
    for dir in dirs {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        for ent in rd.flatten() {
            let path = ent.path();
            if path.extension().and_then(|e| e.to_str()) != Some("app") { continue }
            let plist = path.join("Contents/Info.plist");
            if !plist.exists() { continue }
            let Ok(out) = std::process::Command::new("/usr/bin/plutil")
                .args(["-convert", "json", "-o", "-", "--"]).arg(&plist).output() else { continue };
            if !out.status.success() { continue }
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else { continue };
            // 后台代理类 App（无界面）不列入，避免噪音
            if v.get("LSUIElement").and_then(|x| x.as_bool()) == Some(true) { continue }
            if v.get("LSBackgroundOnly").and_then(|x| x.as_bool()) == Some(true) { continue }
            let name = v.get("CFBundleDisplayName").and_then(|x| x.as_str())
                .or_else(|| v.get("CFBundleName").and_then(|x| x.as_str()))
                .map(|x| x.to_string())
                .unwrap_or_else(|| path.file_stem().and_then(|x| x.to_str()).unwrap_or("").to_string());
            if name.is_empty() { continue }
            let (mut is_video, mut is_image) = (false, false);
            if let Some(types) = v.get("CFBundleDocumentTypes").and_then(|x| x.as_array()) {
                for ty in types {
                    if let Some(utis) = ty.get("LSItemContentTypes").and_then(|x| x.as_array()) {
                        for u in utis.iter().filter_map(|x| x.as_str()) {
                            if VIDEO_UTIS.contains(&u) { is_video = true }
                            if IMAGE_UTIS.contains(&u) { is_image = true }
                        }
                    }
                    if let Some(exts) = ty.get("CFBundleTypeExtensions").and_then(|x| x.as_array()) {
                        for e in exts.iter().filter_map(|x| x.as_str()) {
                            let e = e.to_lowercase();
                            if VIDEO_EXTS.contains(&e.as_str()) { is_video = true }
                            if IMAGE_EXTS.contains(&e.as_str()) { is_image = true }
                        }
                    }
                }
            }
            if !is_video && !is_image { continue }
            let path_str = path.to_string_lossy().to_string();
            let mut kinds = Vec::new();
            if is_video { kinds.push("video".to_string()) }
            if is_image { kinds.push("image".to_string()) }
            found.entry(path_str.clone()).or_insert(MediaAppInfo { name, path: path_str, kinds });
        }
    }
    let mut list: Vec<MediaAppInfo> = found.into_values().collect();
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    list
}

#[tauri::command]
async fn list_media_apps() -> Result<Vec<MediaAppInfo>, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(scan_media_apps_macos)
            .await
            .map_err(|e| format!("扫描本机软件失败：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(Vec::new())
    }
}

// v0.1.589：脚本模板「应用名」占位符的已装应用选择器——列出常用应用目录下的
// .app（名称 + 路径），去重排序；只读目录名，不读应用内容。非 macOS 返回空。
#[derive(serde::Serialize)]
struct InstalledAppInfo {
    name: String,
    path: String,
}

#[cfg(target_os = "macos")]
fn scan_installed_apps_macos() -> Vec<InstalledAppInfo> {
    use std::collections::BTreeMap;
    let mut dirs = vec![
        std::path::PathBuf::from("/Applications"),
        std::path::PathBuf::from("/System/Applications"),
    ];
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(std::path::PathBuf::from(home).join("Applications"));
    }
    let mut found: BTreeMap<String, InstalledAppInfo> = BTreeMap::new();
    // 顶层 + 一层子目录（如 Utilities），不进 .app 包内部
    let mut scan_dir = |dir: &std::path::Path, collect_subdirs: bool, found: &mut BTreeMap<String, InstalledAppInfo>| -> Vec<std::path::PathBuf> {
        let mut subdirs = Vec::new();
        let Ok(rd) = std::fs::read_dir(dir) else { return subdirs };
        for ent in rd.flatten() {
            let path = ent.path();
            if path.extension().and_then(|e| e.to_str()) == Some("app") {
                let name = path.file_stem().and_then(|x| x.to_str()).unwrap_or("").to_string();
                if name.is_empty() { continue }
                let path_str = path.to_string_lossy().to_string();
                found.entry(path_str.clone()).or_insert(InstalledAppInfo { name, path: path_str });
            } else if collect_subdirs && path.is_dir() {
                subdirs.push(path);
            }
        }
        subdirs
    };
    for dir in dirs {
        for sub in scan_dir(&dir, true, &mut found) {
            scan_dir(&sub, false, &mut found);
        }
    }
    let mut list: Vec<InstalledAppInfo> = found.into_values().collect();
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()).then_with(|| a.path.cmp(&b.path)));
    list
}

#[tauri::command]
async fn list_installed_apps() -> Result<Vec<InstalledAppInfo>, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(scan_installed_apps_macos)
            .await
            .map_err(|e| format!("扫描已装应用失败：{e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(Vec::new())
    }
}

fn media_ext_for(mime: &str, kind: &str) -> &'static str {
    match mime {
        "video/mp4" => "mp4",
        "video/quicktime" => "mov",
        "video/webm" => "webm",
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => if kind == "video" { "mp4" } else { "png" },
    }
}

fn write_media_cache(bytes: &[u8], ext: &str) -> Result<std::path::PathBuf, String> {
    let dir = std::env::temp_dir().join("acm-viewer");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建缓存目录失败：{e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("media-{stamp}.{ext}"));
    std::fs::write(&path, bytes).map_err(|e| format!("写入媒体缓存失败：{e}"))?;
    Ok(path)
}

// 用指定软件（或系统默认）打开 AI 生成的媒体：source 可为 data: / http(s): / 本地路径。
#[tauri::command]
async fn open_media_external(source: String, kind: String, app_path: Option<String>) -> Result<String, String> {
    let file_path: std::path::PathBuf = if let Some(rest) = source.strip_prefix("data:") {
        let (meta, data) = rest.split_once(',').ok_or("媒体数据格式不正确")?;
        let mime = meta.split(';').next().unwrap_or("");
        let bytes = if meta.contains("base64") {
            base64_decode(data.trim())?
        } else {
            data.as_bytes().to_vec()
        };
        write_media_cache(&bytes, media_ext_for(mime, &kind))?
    } else if source.starts_with("http://") || source.starts_with("https://") {
        let resp = reqwest::get(&source).await.map_err(|e| format!("下载媒体失败：{e}"))?;
        if !resp.status().is_success() {
            return Err(format!("下载媒体失败：HTTP {}", resp.status()));
        }
        let ct = resp.headers().get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()).unwrap_or("").split(';').next().unwrap_or("").trim().to_string();
        let bytes = resp.bytes().await.map_err(|e| format!("下载媒体失败：{e}"))?;
        write_media_cache(&bytes, media_ext_for(&ct, &kind))?
    } else {
        let p = std::path::PathBuf::from(&source);
        if !p.exists() { return Err("本地媒体文件不存在".into()) }
        p
    };
    let file_str = file_path.to_string_lossy().to_string();
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if let Some(app) = app_path.as_deref().filter(|a| !a.is_empty()) {
            cmd.arg("-a").arg(app);
        }
        let ok = cmd.arg(&file_path).status().map(|s| s.success()).unwrap_or(false);
        if !ok { return Err("打开媒体失败：所选软件可能已卸载".into()) }
    }
    #[cfg(target_os = "windows")]
    {
        let _ = &app_path;
        let ok = std::process::Command::new("cmd").args(["/C", "start", "", &file_str]).status()
            .map(|s| s.success()).unwrap_or(false);
        if !ok { return Err("打开媒体失败".into()) }
    }
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    {
        let _ = &app_path;
        let ok = std::process::Command::new("xdg-open").arg(&file_path).status()
            .map(|s| s.success()).unwrap_or(false);
        if !ok { return Err("打开媒体失败".into()) }
    }
    Ok(file_str)
}

#[tauri::command]
async fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://") && !url.starts_with("http://") {
        return Err("仅允许 http(s) 链接".into())
    }
    // 校验 URL 不含空白与控制字符，杜绝 cmd/shell 元字符注入面
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("链接含非法字符".into())
    }
    // Windows 用 rundll32 直接交给系统处理 URL，不走 cmd，避免 &|^ 等被当作命令分隔符。
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &url]).status();
    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(&url).status();
    #[cfg(target_os = "linux")]
    let result = std::process::Command::new("xdg-open").arg(&url).status();
    result.map(|_| ()).map_err(|e| format!("打开浏览器失败：{}", e))
}

/// 打开客户端协议链接（v0.1.413：游戏链接直达桌面客户端）。
/// 只放行 steam:// 与 com.epicgames.launcher:// 两个 scheme，其余一律拒绝；
/// 校验不含空白与控制字符，杜绝 cmd/shell 元字符注入面。
/// 返回是否成功发起：macOS 下 `open <url>` 在没有应用注册该 scheme 时返回非 0，
/// 调用方据此回落浏览器；Windows 的 rundll32 退出码不可靠，基本总返回 true，
/// 属尽力而为（Ethan 在 Mac 上，macOS 路径是实测主线）。
#[tauri::command]
async fn open_protocol_url(url: String) -> Result<bool, String> {
    if !url.starts_with("steam://") && !url.starts_with("com.epicgames.launcher://") {
        return Err("仅允许 steam:// 与 com.epicgames.launcher:// 链接".into())
    }
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("链接含非法字符".into())
    }
    #[cfg(target_os = "macos")]
    {
        let out = std::process::Command::new("open").arg(&url).output()
            .map_err(|e| format!("打开客户端失败：{}", e))?;
        Ok(out.status.success())
    }
    #[cfg(target_os = "windows")]
    {
        let st = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &url]).status()
            .map_err(|e| format!("打开客户端失败：{}", e))?;
        Ok(st.success())
    }
    #[cfg(target_os = "linux")]
    {
        let st = std::process::Command::new("xdg-open").arg(&url).status()
            .map_err(|e| format!("打开客户端失败：{}", e))?;
        Ok(st.success())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = &url;
        Ok(false)
    }
}

/// 打开系统「麦克风隐私设置」面板。目标地址固定，不接受前端传参，避免命令注入。
#[tauri::command]
async fn open_mic_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        // 新系统 scheme 先跳麦克风页；再显式唤起系统设置 App 保证窗口到前台
        let _ = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone").status();
        let _ = std::process::Command::new("open").args(["-a", "System Settings"]).status();
        return Ok(())
    }
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", "ms-settings:privacy-microphone"]).status();
    #[cfg(target_os = "linux")]
    let result = std::process::Command::new("xdg-open").arg("gnome-control-center privacy").status();
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    let result = Ok(std::process::ExitStatus::default());
    #[cfg(not(target_os = "macos"))]
    result.map(|_| ()).map_err(|e| format!("打开系统设置失败：{}", e))
}

/// 打开系统「语音识别隐私设置」面板（仅桌面端）。
#[tauri::command]
async fn open_speech_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition").status();
        let _ = std::process::Command::new("open").args(["-a", "System Settings"]).status();
        return Ok(())
    }
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", "ms-settings:privacy-speech"]).status();
    #[cfg(target_os = "linux")]
    let result = std::process::Command::new("xdg-open").arg("gnome-control-center privacy").status();
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    let result = Ok(std::process::ExitStatus::default());
    #[cfg(not(target_os = "macos"))]
    result.map(|_| ()).map_err(|e| format!("打开系统设置失败：{}", e))
}

/// 检测本机是否安装了指定客户端。
/// macOS：用 mdfind 按官方 bundle id 精确匹配（Spotlight 索引）；Windows：查注册表 App Paths / where。
/// 仅做只读检测，不启动任何程序。
#[tauri::command]
async fn is_app_installed(bundle_ids: Vec<String>, exe_names: Vec<String>) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        for bid in &bundle_ids {
            if bid.is_empty() { continue }
            // 允许字母数字、点、横线，防止命令注入
            if !bid.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') { continue }
            if let Ok(out) = std::process::Command::new("mdfind")
                .arg(format!("kMDItemCFBundleIdentifier == '{}'", bid)).output() {
                if !out.stdout.is_empty() { return Ok(true) }
            }
        }
        // mdfind 索引未建立时，回退检查常见安装目录（整行精确匹配 xxx.app，避免子串误判）
        if let Ok(out) = std::process::Command::new("ls").arg("/Applications").output() {
            let installed: Vec<String> = String::from_utf8_lossy(&out.stdout)
                .lines().map(|l| l.trim().to_lowercase()).collect();
            for exe in &exe_names {
                let stem = exe.trim_end_matches(".exe").to_lowercase();
                if !stem.is_empty() && installed.iter().any(|n| n == &format!("{}.app", stem)) {
                    return Ok(true)
                }
            }
        }
        Ok(false)
    }
    #[cfg(target_os = "windows")]
    {
        for exe in &exe_names {
            if exe.is_empty() { continue }
            if !exe.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ' ') { continue }
            // 注册表 App Paths
            if let Ok(out) = std::process::Command::new("reg")
                .args(["query", &format!("HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\{}", exe)])
                .output() {
                if out.status.success() { return Ok(true) }
            }
            // PATH 中查找
            if let Ok(out) = std::process::Command::new("where").arg(exe).output() {
                if out.status.success() { return Ok(true) }
            }
        }
        Ok(false)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (bundle_ids, exe_names);
        Ok(false)
    }
}

/// 唤醒本机已安装的客户端。命中第一个可用标识即打开，返回是否成功发起。
/// 调用方应在失败时回退到官网，保证始终有可用出口。
#[tauri::command]
async fn open_local_app(bundle_ids: Vec<String>, exe_names: Vec<String>) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let _ = &exe_names; // macOS 仅用 bundle id 唤醒
        for bid in &bundle_ids {
            if bid.is_empty() { continue }
            if !bid.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') { continue }
            if let Ok(out) = std::process::Command::new("mdfind")
                .arg(format!("kMDItemCFBundleIdentifier == '{}'", bid)).output() {
                if !out.stdout.is_empty() {
                    // status() 等待并检查退出码：bundle id 未注册时 open 会返回非 0，
                    // 避免"report 成功但没唤醒"的假阳性。
                    let ok = std::process::Command::new("open").arg("-b").arg(bid).status()
                        .map(|s| s.success()).unwrap_or(false);
                    if ok { return Ok(true) }
                }
            }
        }
        Ok(false)
    }
    #[cfg(target_os = "windows")]
    {
        for exe in &exe_names {
            if exe.is_empty() { continue }
            if !exe.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == ' ') { continue }
            if let Ok(out) = std::process::Command::new("where").arg(exe).output() {
                if out.status.success() {
                    std::process::Command::new("cmd").args(["/C", "start", "", exe]).spawn()
                        .map_err(|e| format!("唤醒客户端失败：{}", e))?;
                    return Ok(true)
                }
            }
        }
        Ok(false)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (bundle_ids, exe_names);
        Ok(false)
    }
}

#[tauri::command]
async fn send_notification(title: String, body: String) -> Result<(), String> {
    // 用系统原生命令发通知，避免引入额外 crate（本机无外网时也能编译）。
    // 转义双引号与反斜杠，防止 AppleScript 注入。
    let esc = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
    let script = format!(
        "display notification \"{}\" with title \"AI 魔方\" subtitle \"{}\"",
        esc(&body), esc(&title)
    );
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("osascript")
            .arg("-e").arg(&script)
            .output()
            .map_err(|e| format!("发送通知失败：{}", e))?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = script;
        Err("当前平台暂未实现系统通知".into())
    }
}

/// Inferbase 单端点拉取（v0.1.432）：失败不抛错，回 {__error, status} 让前端区分
/// 「余额必达」与「用量/交易可选」——可选部分失败要把真实原因显示出来，不静默吞掉。
async fn inferbase_part(client: &reqwest::Client, path: &str, api_key: &str) -> Result<serde_json::Value, String> {
    let url = format!("https://api.inferbase.ai/api/v1/inference/{}", path);
    let resp = client
        .get(url)
        .header("Authorization", format!("Bearer {}", api_key))
        .send()
        .await
        .map_err(|e| format!("请求官方接口失败：{}", e))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let snippet: String = body.chars().take(300).collect();
        return Ok(serde_json::json!({ "__error": snippet, "status": status.as_u16() }));
    }
    Ok(serde_json::from_str::<serde_json::Value>(&body).unwrap_or(serde_json::Value::Null))
}

#[tauri::command]
async fn proxy_usage(provider: String, api_key: String) -> Result<serde_json::Value, String> {
    if api_key.trim().is_empty() {
        return Err("API Key 不能为空".into())
    }
    // Inferbase（v0.1.432）：余额/用量/交易在完整基址 /api/v1/inference 下（相对 /v1 是 404），
    // 一次拉齐三个端点回组合 JSON；credits 失败按其他平台惯例抛错，另两路失败回 __error 标记。
    if provider.as_str() == "inferbase" {
        let client = shared_http_client();
        let credits = inferbase_part(client, "credits", &api_key).await?;
        if credits.get("__error").is_some() {
            let st = credits.get("status").and_then(|s| s.as_u64()).unwrap_or(0);
            let snip = credits.get("__error").and_then(|s| s.as_str()).unwrap_or("");
            return Err(format!("官方接口返回 {}：{}", st, snip));
        }
        let transactions = inferbase_part(client, "credits/transactions", &api_key).await?;
        let usage = inferbase_part(client, "usage", &api_key).await?;
        return Ok(serde_json::json!({
            "credits": credits,
            "transactions": transactions,
            "usage": usage,
        }));
    }
    let (url, need_range): (&str, bool) = match provider.as_str() {
        "openai" => ("https://api.openai.com/v1/organization/usage/completions", true),
        "anthropic" => ("https://api.anthropic.com/v1/usage", false),
        "deepseek" => ("https://api.deepseek.com/user/balance", false),
        "kim" => ("https://api.moonshot.cn/v1/users/me/balance", false),
        // 硅基流动不在此列：其余额接口 /v1/user/info 已于 2026-08-14 被官方下线（HTTP 410），
        // TS 侧 adapters 已同步摘除并给出专属说明，桌面端走到默认分支即「不支持官方只读用量 API」
        "openrouter" => ("https://openrouter.ai/api/v1/auth/key", false),
        _ => return Err(format!("平台 {} 不支持官方只读用量 API", provider)),
    };

    let client = shared_http_client();
    let mut req = client.get(url).header("Authorization", format!("Bearer {}", api_key));
    if need_range {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .as_secs();
        req = req.query(&[("start_time", (now - 30 * 24 * 3600).to_string())]);
    }

    let resp = req.send().await.map_err(|e| format!("请求官方接口失败：{}", e))?;
    let status = resp.status();
    if !status.is_success() {
        // 带上平台返回体片段（如 {"message":"Token is invalid."}），用户一眼能看出是 Key 无效还是权限问题
        let body = resp.text().await.unwrap_or_default();
        let snippet: String = body.chars().take(140).collect();
        return Err(format!("官方接口返回 {}：{}", status.as_u16(), snippet))
    }
    resp.json::<serde_json::Value>()
        .await
        .map_err(|e| format!("解析响应失败：{}", e))
}

/// 本地服务 HTTP 指纹判定：Ollama GET /api/tags 返回 {"models":[...]}
fn fp_ollama(v: &serde_json::Value) -> bool { v.get("models").is_some() }
/// ComfyUI GET /system_stats 返回 {"system":...,"devices":...}
fn fp_comfyui(v: &serde_json::Value) -> bool { v.get("system").is_some() && v.get("devices").is_some() }
/// LM Studio GET /v1/models 返回 OpenAI 格式 {"data":[...]}
fn fp_lmstudio(v: &serde_json::Value) -> bool { v.get("data").is_some() }

/// Qwen3-TTS /health 指纹：status ok 且带 model 字段（只认 status 的话无关 Web 服务也常回 ok）
fn fp_qwentts(v: &serde_json::Value) -> bool {
    v.get("status").and_then(|s| s.as_str()) == Some("ok") && v.get("model").is_some()
}

/// 探测本机正在运行的本地模型服务（Ollama / ComfyUI / LM Studio 等）。
/// 不再仅凭 TCP 端口开放就认定（会把占用 8080/5000 的无关程序误报为本地服务），
/// 而是对每个候选地址发真实 HTTP 请求做指纹校验，只有响应匹配服务特征才返回。
/// 返回实际可连接的网关地址与端口，前端只读展示、不可修改。
#[tauri::command]
async fn detect_local_services() -> Result<Vec<serde_json::Value>, String> {
    use std::time::Duration;

    // 探测专用短超时客户端：本地服务应快速响应，避免无关端口拖慢整体探测
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(1200))
        .connect_timeout(Duration::from_millis(300))
        .build()
        .map_err(|e| format!("初始化探测客户端失败：{}", e))?;

    // (服务名, 指纹路径, 判定函数)：对候选地址依次尝试，命中即确认服务类型
    let fingerprints: &[(&str, &str, fn(&serde_json::Value) -> bool)] = &[
        ("Ollama", "/api/tags", fp_ollama),
        ("ComfyUI", "/system_stats", fp_comfyui),
        ("LM Studio", "/v1/models", fp_lmstudio),
    ];

    // 候选端口：各服务默认端口 + 常见自定义端口（覆盖大多数本机部署习惯）
    let ports: &[u16] = &[
        11434, 11435, 11436, // Ollama 默认及常见自定义
        8188, 8189, 8288,    // ComfyUI 默认及常见自定义
        1234, 1235,          // LM Studio 默认及常见自定义
        5000, 5001, 8000, 8080, 7860, 3000, // 通用本地端口（需指纹命中才返回）
    ];
    // 各端口并行探测：此前串行逐个端口×双主机×三指纹试，最坏要等几十秒，
    // 添加本地模型的表单长时间卡在「正在探测本机服务…」像检测不到服务（v0.1.256 改并行）
    let mut handles = Vec::new();
    for &port in ports {
        let client = client.clone();
        let fps: Vec<(&str, &str, fn(&serde_json::Value) -> bool)> = fingerprints.to_vec();
        handles.push(tauri::async_runtime::spawn(async move {
            for host in ["127.0.0.1", "localhost"] {
                for (service, path, check) in &fps {
                    let url = format!("http://{}:{}{}", host, port, path);
                    if let Ok(resp) = client.get(&url).send().await {
                        if resp.status().is_success() {
                            if let Ok(json) = resp.json::<serde_json::Value>().await {
                                if check(&json) {
                                    let h = if host == "localhost" { "127.0.0.1" } else { host };
                                    return Some(serde_json::json!({
                                        "service": service,
                                        "host": h,
                                        "port": port,
                                        "url": format!("http://{}:{}", h, port),
                                    }));
                                }
                            }
                        }
                    }
                }
            }
            None
        }));
    }
    let mut found: Vec<serde_json::Value> = Vec::new();
    for h in handles {
        if let Ok(Some(v)) = h.await { found.push(v) }
    }
    Ok(found)
}

/// 从 macOS `sysctl -n hw.memsize` 的输出（字节数）解析物理内存 GB
fn parse_memsize_bytes_macos(out: &str) -> Option<f64> {
    let bytes: u64 = out.trim().parse().ok()?;
    Some(bytes as f64 / (1024.0 * 1024.0 * 1024.0))
}

/// 从 Linux /proc/meminfo 的 MemTotal 行解析物理内存 GB（kB → GB）
fn parse_meminfo_linux(out: &str) -> Option<f64> {
    for line in out.lines() {
        if let Some(rest) = line.strip_prefix("MemTotal:") {
            let kb: f64 = rest.split_whitespace().next()?.parse().ok()?;
            return Some(kb / 1024.0 / 1024.0)
        }
    }
    None
}

/// 读取本机物理内存 GB（桌面端）。失败返回 0，前端按 8G 保守档处理。
#[tauri::command]
fn get_system_memory_gb() -> f64 {
    use std::process::Command;
    let out = {
        #[cfg(target_os = "macos")]
        { Command::new("sysctl").args(["-n", "hw.memsize"]).output().ok().and_then(|o| String::from_utf8(o.stdout).ok()).and_then(|s| parse_memsize_bytes_macos(&s)) }
        #[cfg(target_os = "linux")]
        { std::fs::read_to_string("/proc/meminfo").ok().and_then(|s| parse_meminfo_linux(&s)) }
        #[cfg(target_os = "windows")]
        { Command::new("wmic").args(["computersystem", "get", "TotalPhysicalMemory", "/value"]).output().ok().and_then(|o| String::from_utf8(o.stdout).ok()).and_then(|s| s.split('=').nth(1).map(|x| x.trim().to_string())).and_then(|n| n.parse::<u64>().ok()).map(|b| b as f64 / (1024.0*1024.0*1024.0)) }
        #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
        { None::<f64> }
    };
    out.unwrap_or(0.0)
}

// ==================== Qwen3-TTS 本地服务（MLX 后端，仅 Apple 芯片 Mac） ====================
// 首次安装与服务管理：venv 在 ~/.ai-credit-manager/qwen-tts/.venv，模型走 HF 缓存。

/// Qwen3-TTS 本机服务端口（mlx-tts-server 默认 8000 易撞，改用专属端口）
const QWENTTS_PORT: u16 = 18123;
/// MLX 量化版 Base 模型（官方 mlx-tts-server 支持表内 0.6B 克隆档；权重约 1GB）
const QWENTTS_MODEL: &str = "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit";
const QWENTTS_URL: &str = "http://127.0.0.1:18123";

/// Qwen3-TTS 本机目录：~/.ai-credit-manager/qwen-tts（venv + 服务日志）
fn qwentts_dir() -> std::path::PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    std::path::Path::new(&home).join(".ai-credit-manager").join("qwen-tts")
}

fn qwentts_venv_bin() -> std::path::PathBuf {
    qwentts_dir().join(".venv").join("bin")
}

/// HF 缓存里的 MLX 模型是否已下载（snapshot_download 默认缓存位置）
fn qwentts_model_cached() -> bool {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let dir = std::path::Path::new(&home)
        .join(".cache").join("huggingface").join("hub")
        .join("models--mlx-community--Qwen3-TTS-12Hz-0.6B-Base-4bit");
    dir.join("snapshots").exists()
}

/// 检测单个本地服务是否正在运行（HTTP 指纹校验，返回服务实际地址或 null）。
/// key: ollama / comfyui / lmstudio / qwentts
#[tauri::command]
async fn check_local_service(key: String) -> Option<String> {
    use std::time::Duration;
    let (ports, path, check): (&[u16], &str, fn(&serde_json::Value) -> bool) = match key.as_str() {
        "ollama" => (&[11434, 11435, 11436], "/api/tags", fp_ollama),
        "comfyui" => (&[8188, 8189, 8288], "/system_stats", fp_comfyui),
        "lmstudio" => (&[1234, 1235], "/v1/models", fp_lmstudio),
        "qwentts" => (&[QWENTTS_PORT], "/health", fp_qwentts),
        _ => return None,
    };
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(1000))
        .connect_timeout(Duration::from_millis(250))
        .build()
        .ok()?;
    // 各端口并行探测：旧版顺序逐个敲，服务未启动时要挨个等超时（最坏 6 秒以上），
    // 弹窗会长时间停在「正在探测」。并行后按端口优先级取第一个命中。
    let mut handles = Vec::new();
    for &port in ports {
        let client = client.clone();
        let path = path.to_string();
        handles.push(tauri::async_runtime::spawn(async move {
            for host in ["127.0.0.1", "localhost"] {
                let url = format!("http://{}:{}{}", host, port, path);
                if let Ok(resp) = client.get(&url).send().await {
                    if resp.status().is_success() {
                        if let Ok(json) = resp.json::<serde_json::Value>().await {
                            if check(&json) {
                                return Some(port);
                            }
                        }
                    }
                }
            }
            None
        }));
    }
    for h in handles {
        if let Ok(Some(port)) = h.await {
            return Some(format!("http://127.0.0.1:{}", port));
        }
    }
    None
}

/// App 自己启动的本地服务 PID 记录文件路径：~/.ai-credit-manager/local-services.json
fn managed_pids_path() -> std::path::PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    std::path::Path::new(&home).join(".ai-credit-manager").join("local-services.json")
}

/// 读取 App 启动的服务 PID 映射：{ "ollama": 1234, "comfyui": 5678 }
fn load_managed_pids() -> std::collections::HashMap<String, u32> {
    let path = managed_pids_path();
    std::fs::read_to_string(path).ok()
        .and_then(|s| serde_json::from_str::<std::collections::HashMap<String, u32>>(&s).ok())
        .unwrap_or_default()
}

/// 保存 App 启动的服务 PID 映射
fn save_managed_pids(map: &std::collections::HashMap<String, u32>) {
    let path = managed_pids_path();
    if let Some(dir) = path.parent() { let _ = std::fs::create_dir_all(dir); }
    if let Ok(json) = serde_json::to_string(map) { let _ = std::fs::write(path, json); }
}

/// 进程是否处于僵尸态（unix：ps 状态以 Z 开头）。僵尸进程已实际死亡——不占端口、
/// 不耗内存，只剩进程表里一条待父进程回收的记录；kill -0 对僵尸仍返回成功，
/// 不能据此判活。本 App spawn 的服务子进程句柄在记录 PID 后即被丢弃、无人 waitpid，
/// 被终止后正会停在僵尸态：v0.1.497 真机上 stop 因此永远误报「仍有进程未退出」
/// （PID 与托管记录完全一致、端口其实早已释放），v0.1.499 在此定位并修复。
fn pid_is_zombie(pid: u32) -> bool {
    #[cfg(unix)]
    {
        use std::process::Command;
        Command::new("ps").args(["-o", "stat=", "-p", &pid.to_string()]).output()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim_start().starts_with('Z'))
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    { false }
}

/// 判断某进程是否仍在运行（macOS/Linux kill -0 + 僵尸排除；Windows 用 tasklist）
fn pid_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        use std::process::Command;
        let exists = Command::new("kill").arg("-0").arg(pid.to_string()).status().map(|s| s.success()).unwrap_or(false);
        exists && !pid_is_zombie(pid)
    }
    #[cfg(not(unix))]
    {
        use std::process::Command;
        let out = Command::new("tasklist").args(["/FI", &format!("PID eq {}", pid)]).output().ok();
        out.map(|o| String::from_utf8_lossy(&o.stdout).contains(&pid.to_string())).unwrap_or(false)
    }
}

/// 查监听某 TCP 端口的进程 PID 列表（unix 用 lsof；Windows 返回空，走 managed PID 路径）
fn port_listener_pids(port: u16) -> Vec<u32> {
    #[cfg(unix)]
    {
        use std::process::Command;
        match Command::new("lsof").args(["-ti", &format!("tcp:{}", port), "-sTCP:LISTEN"]).output() {
            Ok(o) => String::from_utf8_lossy(&o.stdout)
                .lines().filter_map(|l| l.trim().parse().ok()).collect(),
            Err(_) => Vec::new(),
        }
    }
    #[cfg(not(unix))]
    { Vec::new() }
}

/// 向进程发送信号：force=false 为常规终止（SIGTERM），true 为强制结束（SIGKILL；Windows 恒为 taskkill /F）
fn signal_pid(pid: u32, force: bool) -> bool {
    use std::process::Command;
    #[cfg(unix)]
    {
        let mut cmd = Command::new("kill");
        if force { cmd.arg("-9"); }
        cmd.arg(pid.to_string()).status().map(|s| s.success()).unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        let _ = force;
        Command::new("taskkill").args(["/PID", &pid.to_string(), "/F"]).status().map(|s| s.success()).unwrap_or(false)
    }
}

/// 轮询等待进程退出，最多等 max_ms；返回等待结束时仍存活的 PID
fn wait_pids_exit(pids: &[u32], max_ms: u64) -> Vec<u32> {
    let mut remaining: Vec<u32> = pids.to_vec();
    let mut waited = 0u64;
    while !remaining.is_empty() && waited < max_ms {
        std::thread::sleep(std::time::Duration::from_millis(200));
        waited += 200;
        remaining.retain(|p| pid_alive(*p));
    }
    remaining
}

/// 确认式停止一组进程：先 SIGTERM 并等待退出（≤2s），未退出的 SIGKILL 再等一轮（≤1s）。
/// 返回 (已确认退出的 PID, 其中被强制结束的 PID, 仍存活的 PID)
fn stop_pids_confirmed(pids: &[u32]) -> (Vec<u32>, Vec<u32>, Vec<u32>) {
    for pid in pids { signal_pid(*pid, false); }
    let alive = wait_pids_exit(pids, 2000);
    if alive.is_empty() { return (pids.to_vec(), Vec::new(), Vec::new()); }
    for pid in &alive { signal_pid(*pid, true); }
    let still = wait_pids_exit(&alive, 1000);
    let forced: Vec<u32> = alive.iter().copied().filter(|p| !still.contains(p)).collect();
    let graceful: Vec<u32> = pids.iter().copied().filter(|p| !alive.contains(p)).collect();
    let mut done = graceful;
    done.extend(forced.iter().copied());
    (done, forced, still)
}

/// 读取进程的命令行（ps -o command=）；失败返回空串
fn pid_command(pid: u32) -> String {
    #[cfg(unix)]
    {
        use std::process::Command;
        Command::new("ps").args(["-p", &pid.to_string(), "-o", "command="]).output()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default()
    }
    #[cfg(not(unix))]
    { String::new() }
}

/// Ollama 桌面应用是否在运行（macOS：进程名恰为 Ollama）
fn ollama_app_running() -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        Command::new("pgrep").args(["-x", "Ollama"]).output().map(|o| !o.stdout.is_empty()).unwrap_or(false)
    }
    #[cfg(not(target_os = "macos"))]
    { false }
}

/// 退出 Ollama 桌面应用。必要性：该应用会守护自己的服务进程，应用不退出时，
/// 关开关杀掉的 11434 服务会被它重新拉回来，达不到「关掉就停、不常驻」。
/// 返回退出前它是否在运行。
fn quit_ollama_app() -> bool {
    if !ollama_app_running() { return false; }
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        let _ = Command::new("pkill").args(["-x", "Ollama"]).status();
        let mut waited = 0;
        while ollama_app_running() && waited < 2000 {
            std::thread::sleep(std::time::Duration::from_millis(200));
            waited += 200;
        }
    }
    true
}

/// Ollama CLI 可执行路径：Homebrew（Apple Silicon / Intel）与桌面应用自带 CLI，取第一个存在的
fn ollama_program() -> String {
    for p in ["/opt/homebrew/bin/ollama", "/usr/local/bin/ollama", "/Applications/Ollama.app/Contents/Resources/ollama"] {
        if std::path::Path::new(p).exists() { return p.to_string(); }
    }
    "/opt/homebrew/bin/ollama".to_string()
}

/// 某服务是否由本 App 启动且仍在运行（供前端决定是否显示"停止"按钮）
#[tauri::command]
fn is_service_app_managed(key: String) -> bool {
    load_managed_pids().get(&key).copied().map(pid_alive).unwrap_or(false)
}

/// 启动本机本地模型服务的后台进程（不打开 GUI 窗口，不改系统自启）。
/// Ollama: ollama serve；ComfyUI: venv python main.py --listen 127.0.0.1 --port 8188。
/// 成功启动后记录 PID，仅这些由 App 启动的进程可被 stop_local_service 停止。
#[tauri::command]
fn start_local_service(key: String, launch_desktop: bool) -> Result<String, String> {
    use std::process::{Command, Stdio};
    // Comfy Desktop 拉起模式（设置开关）：不走命令行 venv 路径，改为打开桌面应用，
    // 实例由用户在应用内点开；不记录 managed PID（没有可管理的子进程）。
    if key == "comfyui" && launch_desktop {
        #[cfg(target_os = "macos")]
        {
            for app_name in ["Comfy Desktop", "ComfyUI"] {
                let ok = Command::new("open").args(["-a", app_name]).status().map(|s| s.success()).unwrap_or(false);
                if ok {
                    return Ok(format!("已打开 {}，请在其中打开你的实例；实例启动后本 App 会自动识别", app_name));
                }
            }
            return Err("未找到 Comfy Desktop 应用（已尝试 Comfy Desktop / ComfyUI 两个名称）".to_string());
        }
        #[cfg(not(target_os = "macos"))]
        {
            return Err("拉起 Comfy Desktop 仅支持 macOS".to_string());
        }
    }
    // 若已在运行（无论谁启动），不重复启动
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let (program, args, work_dir, guide): (String, Vec<String>, String, &str) = match key.as_str() {
        "ollama" => (
            ollama_program(),
            vec!["serve".to_string()],
            home.clone(),
            "Ollama 后台服务将在 11434 端口运行",
        ),
        "comfyui" => {
            let py = format!("{}/ComfyUI/venv/bin/python", home);
            let main = format!("{}/ComfyUI/main.py", home);
            if !std::path::Path::new(&py).exists() || !std::path::Path::new(&main).exists() {
                return Err("未找到 ComfyUI（venv 或 main.py 缺失），请确认安装路径为 ~/ComfyUI".to_string())
            }
            (
                py,
                vec![main, "--listen".to_string(), "127.0.0.1".to_string(), "--port".to_string(), "8188".to_string()],
                format!("{}/ComfyUI", home),
                "ComfyUI 后台服务将在 8188 端口运行",
            )
        }
        "lmstudio" => return Err("LM Studio 无 CLI 后台启动方式，请在 LM Studio 应用内手动开启本地服务器".to_string()),
        "qwentts" => {
            // 前置检查：venv 与模型必须已由「首次安装」准备好，否则拒绝并指路（不在开关里现下 1GB）
            let bin = qwentts_venv_bin().join("mlx-tts");
            if !bin.exists() {
                return Err("Qwen3-TTS 未安装：请先到「语音配置 → Qwen3-TTS 本地克隆」点「首次安装」完成准备（约下载 1GB 模型）".to_string());
            }
            if !qwentts_model_cached() {
                return Err("Qwen3-TTS 模型尚未下载：请先到「语音配置 → Qwen3-TTS 本地克隆」点「首次安装」完成下载（约 1GB）".to_string());
            }
            (
                bin.to_string_lossy().to_string(),
                vec!["serve".to_string(), QWENTTS_MODEL.to_string(), "--host".to_string(), "127.0.0.1".to_string(), "--port".to_string(), QWENTTS_PORT.to_string()],
                qwentts_dir().to_string_lossy().to_string(),
                "Qwen3-TTS 本地服务将在 18123 端口运行，模型加载约 5~30 秒",
            )
        }
        _ => return Err("未知服务".to_string()),
    };
    if !std::path::Path::new(&program).exists() {
        return Err(format!("未找到启动程序 {}，请确认已安装", program))
    }
    // Qwen3-TTS 的服务输出写进日志文件（起不来时在语音配置页可看到原因），其他服务沿用静默
    let (mut cmd_out, mut cmd_err) = (Stdio::null(), Stdio::null());
    if key == "qwentts" {
        let log = qwentts_dir().join("server.log");
        if let Some(dir) = log.parent() { let _ = std::fs::create_dir_all(dir); }
        if let Ok(f) = std::fs::File::create(&log) {
            if let Ok(f2) = f.try_clone() { cmd_out = Stdio::from(f); cmd_err = Stdio::from(f2); }
        }
    }
    let child = Command::new(&program)
        .args(&args)
        .current_dir(work_dir)
        .stdin(Stdio::null()).stdout(cmd_out).stderr(cmd_err)
        .spawn()
        .map_err(|e| format!("启动失败：{}", e))?;
    let mut pids = load_managed_pids();
    pids.insert(key.clone(), child.id());
    save_managed_pids(&pids);
    let display = match key.as_str() { "qwentts" => "Qwen3-TTS", _ => key.as_str() };
    Ok(format!("已启动 {} 后台进程（PID {}）。{}", display, child.id(), guide))
}

/// 停止由本 App 启动的本地服务进程；仅处理记录中的 PID，不碰用户手动启动的服务。
/// 确认式：发终止信号后等待进程真的退出，未退出则强制结束，并如实报告结果。
#[tauri::command]
fn stop_local_service(key: String) -> Result<String, String> {
    let mut pids = load_managed_pids();
    let pid = match pids.remove(&key) {
        Some(p) => p,
        None => return Err("该服务不是由本 App 启动的，为不影响其他软件，请在其应用内自行关闭".to_string()),
    };
    save_managed_pids(&pids);
    if !pid_alive(pid) {
        return Ok(format!("服务进程（PID {}）已不在运行，记录已清理", pid));
    }
    let (_done, forced, still) = stop_pids_confirmed(&[pid]);
    if !still.is_empty() {
        return Err(format!("进程 {} 在终止与强制结束信号后仍未退出（这是你自己账户下运行的进程，不需要管理员权限）。请打开「活动监视器」，搜索并强制退出该进程后，再点一次关闭", pid));
    }
    if forced.is_empty() {
        Ok(format!("已停止由本 App 启动的 {} 服务（PID {}，已确认进程退出，内存已释放）", key, pid))
    } else {
        Ok(format!("已停止由本 App 启动的 {} 服务（PID {}，常规终止未退出已强制结束，已确认进程退出，内存已释放）", key, pid))
    }
}

/// 服务默认端口映射（用于按端口定位并停止外部启动的服务进程）
fn service_port(key: &str) -> Option<u16> {
    match key {
        "ollama" => Some(11434),
        "comfyui" => Some(8188),
        "lmstudio" => Some(1234),
        "qwentts" => Some(QWENTTS_PORT),
        _ => None,
    }
}

/// 停止占用服务端口的进程（无论由谁启动），用于关闭开关时真正释放端口与内存。
/// 通过 lsof 精确定位监听该端口的 PID；确认式关闭：SIGTERM 后等待进程退出（≤2s），
/// 未退出的 SIGKILL 强杀再等一轮（≤1s），最后复查端口无监听才算成功；若 App 曾启动该服务则一并清理 PID 记录。
#[tauri::command]
fn stop_service_by_port(key: String) -> Result<String, String> {
    let port = service_port(&key).ok_or_else(|| "未知服务".to_string())?;
    #[cfg(unix)]
    {
        use std::process::Command;
        if Command::new("lsof").arg("-v").output().is_err() {
            return Err("查找端口进程失败：lsof 不可用".to_string());
        }
    }
    // Ollama 先退出桌面应用：它会守护自己的服务进程，不先退出，刚杀掉的服务会被它拉回来
    let app_quit = key == "ollama" && quit_ollama_app();
    let app_note = if app_quit { "；已一并退出 Ollama 应用，防止它把服务重新拉起" } else { "" };
    let pids = port_listener_pids(port);
    if pids.is_empty() {
        // 端口无监听进程，仍需清理 App 的 PID 记录
        let mut m = load_managed_pids();
        m.remove(&key);
        save_managed_pids(&m);
        return Ok(format!("{} 服务端口 {} 当前无进程监听{}", key, port, app_note));
    }
    let (done, forced, still) = stop_pids_confirmed(&pids);
    let mut m = load_managed_pids();
    m.remove(&key);
    save_managed_pids(&m);
    // 最终复查：目标进程须全部退出，且端口上不得再有任何监听进程
    let listeners = port_listener_pids(port);
    if !still.is_empty() || !listeners.is_empty() {
        let mut bad: Vec<u32> = still.iter().copied().chain(listeners.iter().copied()).collect();
        bad.sort_unstable();
        bad.dedup();
        return Err(format!("{} 服务端口 {} 仍有进程未退出（PID {}）。该进程运行在你自己的账户下，不需要管理员权限；请打开「活动监视器」搜索 {} 并强制退出该进程后，再点一次关闭",
            key, port, bad.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(", "), key));
    }
    // Ollama 落定复查：等 1.5 秒确认端口没有被任何守护者重新监听；若又出现则再清一次，
    // 仍清不掉才报错——保证「关开关」返回成功时服务是真的停了，而不是杀完瞬间没人、过会儿又回来
    if key == "ollama" {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        let again = port_listener_pids(port);
        if !again.is_empty() {
            let (_d2, _f2, still2) = stop_pids_confirmed(&again);
            let left = port_listener_pids(port);
            if !still2.is_empty() || !left.is_empty() {
                let mut bad: Vec<u32> = still2.iter().copied().chain(left.iter().copied()).collect();
                bad.sort_unstable();
                bad.dedup();
                return Err(format!("{} 服务端口 {} 上的进程被停止后又重新出现（PID {}），可能有其他守护程序在拉起它，请手动处理",
                    key, port, bad.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(", ")));
            }
        }
    }
    let pid_list = done.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(", ");
    if forced.is_empty() {
        Ok(format!("已停止 {} 服务端口 {} 上的进程（PID {}），已确认进程退出、端口已释放，内存已回收{}", key, port, pid_list, app_note))
    } else {
        Ok(format!("已停止 {} 服务端口 {} 上的进程（PID {}），其中 PID {} 常规终止未退出已强制结束；已确认端口已释放，内存已回收{}",
            key, port, pid_list, forced.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(", "), app_note))
    }
}

/// 开关关闭状态下的遗留进程对账（App 启动时由前端对每个「关着」的服务调用一次）：
/// 保证「开关关了 = 服务不常驻」跨重启也成立。处理三类遗留：
/// 1) 本 App 记录的托管 PID 还活着（App 上次异常退出/被强杀留下的孤儿进程）→ 确认式停止并清记录；
/// 2) 服务端口上命令行确属该服务的监听进程（ollama serve / ComfyUI main.py）→ 确认式停止；
/// 3) Ollama 端口仍被占且桌面应用在跑 → 退出该应用（它在守护服务）后再清一次。
/// 命令行对不上的未知进程不动，只在返回信息里如实说明。返回 (是否动了进程, 说明)。
#[tauri::command]
fn reconcile_local_service(key: String) -> Result<(bool, String), String> {
    let port = match service_port(&key) {
        Some(p) => p,
        None => return Ok((false, "未知服务".to_string())),
    };
    if key == "lmstudio" {
        return Ok((false, "LM Studio 不由本 App 托管".to_string()));
    }
    let mut acted = false;
    let mut notes: Vec<String> = Vec::new();
    // 1) 托管 PID 遗留
    let mut m = load_managed_pids();
    if let Some(pid) = m.remove(&key) {
        save_managed_pids(&m);
        if pid_alive(pid) {
            let (_d, _f, still) = stop_pids_confirmed(&[pid]);
            if still.is_empty() {
                acted = true;
                notes.push(format!("已停止上次遗留的 {} 服务进程（PID {}）", key, pid));
            }
        }
    }
    // 2) 端口上确属该服务的监听进程
    let matches_service = |pid: u32| -> bool {
        let cmd = pid_command(pid).to_lowercase();
        match key.as_str() {
            "ollama" => cmd.contains("ollama") && cmd.contains("serve"),
            "comfyui" => cmd.contains("main.py"),
            "qwentts" => cmd.contains("mlx-tts"),
            _ => false,
        }
    };
    let mut sweep_matching = |acted: &mut bool, notes: &mut Vec<String>| {
        let targets: Vec<u32> = port_listener_pids(port).into_iter().filter(|p| matches_service(*p)).collect();
        if !targets.is_empty() {
            let (_d, _f, still) = stop_pids_confirmed(&targets);
            let killed: Vec<u32> = targets.iter().copied().filter(|p| !still.contains(p)).collect();
            if !killed.is_empty() {
                *acted = true;
                notes.push(format!("已停止占用 {} 端口的 {} 服务进程（PID {}）",
                    port, key, killed.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(", ")));
            }
        }
    };
    sweep_matching(&mut acted, &mut notes);
    // 3) Ollama 应用守护兜底
    if key == "ollama" && !port_listener_pids(port).is_empty() && ollama_app_running() {
        if quit_ollama_app() {
            acted = true;
            notes.push("已退出 Ollama 应用（它在守护 11434 端口的服务）".to_string());
            sweep_matching(&mut acted, &mut notes);
        }
    }
    if !acted && !port_listener_pids(port).is_empty() {
        notes.push(format!("{} 端口被其他进程占用（非 {} 服务本身），未做处理", port, key));
    }
    Ok((acted, notes.join("；")))
}

// ==================== Qwen3-TTS 本地服务：安装 / 状态 / 测试 / 合成 ====================

/// 找一个可用的 Python 3.10+：先试常见版本名与 Homebrew 路径，返回 (程序, 版本号)
fn qwentts_find_python() -> Option<(String, String)> {
    use std::process::Command;
    let candidates = [
        "/opt/homebrew/bin/python3.13", "/opt/homebrew/bin/python3.12", "/opt/homebrew/bin/python3.11",
        "/opt/homebrew/bin/python3.10", "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "python3.13", "python3.12", "python3.11", "python3.10", "python3",
    ];
    for prog in candidates {
        let out = match Command::new(prog).arg("--version").output() {
            Ok(o) => o,
            Err(_) => continue,
        };
        let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        if let Some(v) = text.trim().strip_prefix("Python ") {
            let parts: Vec<u32> = v.split('.').filter_map(|p| p.trim().parse().ok()).collect();
            if parts.len() >= 2 && (parts[0] > 3 || (parts[0] == 3 && parts[1] >= 10)) {
                return Some((prog.to_string(), v.trim().to_string()));
            }
        }
    }
    None
}

/// 运行一条命令并返回 (成功与否, 合并输出尾部约 600 字)，供安装步骤报错时如实呈现原因
fn run_captured(program: &str, args: &[String], work_dir: Option<&str>) -> (bool, String) {
    use std::process::Command;
    let mut cmd = Command::new(program);
    cmd.args(args);
    if let Some(d) = work_dir { cmd.current_dir(d); }
    match cmd.output() {
        Ok(o) => {
            let mut text = format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
            if text.chars().count() > 600 {
                text = text.chars().skip(text.chars().count() - 600).collect();
            }
            (o.status.success(), text.trim().to_string())
        }
        Err(e) => (false, format!("执行失败：{}", e)),
    }
}

/// 只读文件尾部 max_lines 行（v0.1.536）：server.log 无上限增长，为取尾几行整文件
/// 读入会越跑越贵；改为定长尾读（最后 16KB 足够覆盖尾行）。 seek 落点切出的首行
/// 可能是半行，仅在行数富余时丢弃它。
fn read_tail_lines(path: &std::path::Path, max_lines: usize) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    const TAIL_BYTES: u64 = 16 * 1024;
    let mut file = match std::fs::File::open(path) { Ok(f) => f, Err(_) => return Vec::new() };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let start = len.saturating_sub(TAIL_BYTES);
    if file.seek(SeekFrom::Start(start)).is_err() { return Vec::new() }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() { return Vec::new() }
    let text = String::from_utf8_lossy(&buf);
    let mut lines: Vec<&str> = text.lines().collect();
    if start > 0 && lines.len() > max_lines { lines.remove(0); }
    let from = lines.len().saturating_sub(max_lines);
    lines[from..].iter().map(|s| s.to_string()).collect()
}

/// Qwen3-TTS 安装/运行状态：JSON 字符串 {installed, python, pythonOk, modelCached, running, url, lastLog}
#[tauri::command]
async fn qwentts_status() -> Result<String, String> {
    let installed = qwentts_venv_bin().join("mlx-tts").exists();
    let (python, python_ok) = qwentts_find_python()
        .map(|(_, v)| (v, true))
        .unwrap_or_else(|| (String::new(), false));
    let model_cached = qwentts_model_cached();
    let running = check_local_service("qwentts".to_string()).await.is_some();
    let url = if running { Some(QWENTTS_URL.to_string()) } else { None };
    // 服务没在跑时附上日志尾部（起不来时看原因）；在跑时不附，避免 uvicorn 启动行刷屏
    let last_log = if running { String::new() } else {
        let lines = read_tail_lines(&qwentts_dir().join("server.log"), 3);
        let joined = lines.join(" / ");
        if joined.chars().count() > 300 { joined.chars().take(300).collect() } else { joined }
    };
    Ok(serde_json::json!({
        "installed": installed,
        "python": python,
        "pythonOk": python_ok,
        "modelCached": model_cached,
        "running": running,
        "url": url,
        "lastLog": last_log,
    }).to_string())
}

/// Qwen3-TTS 首次安装准备（同步长任务，几分钟）：建 venv → pip 安装 mlx-tts-server → 预下载约 1GB 模型。
/// 每步失败都返回真实原因（Python 版本、网络、磁盘），不静默兜底。
#[tauri::command]
fn qwentts_setup() -> Result<String, String> {
    // 仅 Apple 芯片 Mac：MLX 不支持 Intel；macOS 需 13+
    #[cfg(target_os = "macos")]
    {
        use std::process::Command;
        let arch = Command::new("uname").arg("-m").output().ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
        if arch != "arm64" {
            return Err("Qwen3-TTS 本地服务需要 Apple 芯片 Mac（MLX 只支持 Apple Silicon），当前机器不是 arm64".to_string());
        }
        let ver = Command::new("sw_vers").args(["-productVersion"]).output().ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
        let major: u32 = ver.split('.').next().and_then(|p| p.parse().ok()).unwrap_or(0);
        if major < 13 {
            return Err(format!("Qwen3-TTS 本地服务需要 macOS 13 或以上（MLX 要求），当前为 macOS {}", ver));
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        return Err("Qwen3-TTS 本地服务目前只支持 macOS（MLX 后端）".to_string());
    }
    let (python, version) = qwentts_find_python().ok_or_else(|| {
        "未找到 Python 3.10+：请先安装 Python 3.10 或以上（如 brew install python@3.12，或到 python.org 下载），再点「首次安装」".to_string()
    })?;
    let dir = qwentts_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败：{}", e))?;
    let venv = dir.join(".venv");
    let venv_bin = venv.join("bin");
    let mlx_tts = venv_bin.join("mlx-tts");
    // 1) 建 venv（已有则跳过）
    if !venv_bin.join("python").exists() {
        let (ok, out) = run_captured(&python, &["-m".to_string(), "venv".to_string(), venv.to_string_lossy().to_string()], None);
        if !ok {
            return Err(format!("创建 Python 虚拟环境失败（{}）：{}", python, out));
        }
    }
    // 2) pip 安装 mlx-tts-server（已有则升级校验）
    let pip = venv_bin.join("pip").to_string_lossy().to_string();
    let (ok, out) = run_captured(&pip, &["install".to_string(), "-U".to_string(), "mlx-tts-server".to_string()], None);
    if !ok {
        return Err(format!("安装 mlx-tts-server 失败（可能网络被代理拦截，请换节点再试）：{}", out));
    }
    if !mlx_tts.exists() {
        return Err("安装完成但未找到 mlx-tts 可执行文件，请重试或检查 pip 输出".to_string());
    }
    // 3) 预下载模型（约 1GB；首次启动服务时不再现下）
    let venv_py = venv_bin.join("python").to_string_lossy().to_string();
    let dl_code = "from huggingface_hub import snapshot_download; snapshot_download(repo_id='mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit')";
    let (ok, out) = run_captured(&venv_py, &["-c".to_string(), dl_code.to_string()], None);
    if !ok {
        return Err(format!("下载 Qwen3-TTS 模型失败（约 1GB，可能网络被代理拦截，请换节点再试）：{}", out));
    }
    if !qwentts_model_cached() {
        return Err("模型下载命令已执行，但未在缓存中找到模型文件，请重试".to_string());
    }
    Ok(format!("Qwen3-TTS 已安装就绪（Python {}，模型约 1GB 已下载）。现在可以到「设置 → 本地模型服务」打开 Qwen3-TTS 开关启动服务。", version))
}

/// 测试 Qwen3-TTS 本机服务：GET /health
#[tauri::command]
async fn qwentts_test() -> Result<String, String> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let resp = client.get(format!("{}/health", QWENTTS_URL)).send().await
        .map_err(|e| format!("连接失败（请确认 Qwen3-TTS 服务已启动）：{}", e))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("连接失败（HTTP {}）：{}", status.as_u16(), text.chars().take(160).collect::<String>()));
    }
    let v: serde_json::Value = serde_json::from_str(&text).unwrap_or(serde_json::Value::Null);
    let model = v.get("model").and_then(|m| m.as_str()).unwrap_or(QWENTTS_MODEL);
    Ok(format!("连接成功，Qwen3-TTS 服务可用（模型 {}）", model))
}

/// Qwen3-TTS 合成取消标志：前端「取消」按钮调用 qwentts_cancel_synthesize 置位，
/// 进行中的 qwentts_synthesize 在 select! 里感知后丢弃请求、立刻返回；下一次合成开始时自动复位。
/// 注意：一次只能取消当前正在跑的那次合成；界面上不会并发起两次合成。
static QWENTTS_SYNTH_CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 取消一次正在进行的 Qwen3-TTS 合成（v0.1.428：试听/朗读卡住时可取消）。
#[tauri::command]
fn qwentts_cancel_synthesize() {
    QWENTTS_SYNTH_CANCEL.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Qwen3-TTS 本地克隆合成：POST /v1/audio/clone（multipart：input 文本 + ref_audio 参考音频 + ref_text 原文）。
/// language=auto 由服务端按文本自动识别（传 english 会强制英文）。返回 wav 音频 data URI。
#[tauri::command]
async fn qwentts_synthesize(audio_data_url: String, ref_text: String, text: String) -> Result<String, String> {
    // 新一次合成开始时复位取消标志（上一次取消后残留的 true 不应误杀下一次）
    QWENTTS_SYNTH_CANCEL.store(false, std::sync::atomic::Ordering::SeqCst);
    let (mime, bytes) = parse_data_uri(&audio_data_url)?;
    if text.trim().is_empty() {
        return Err("朗读内容为空".to_string());
    }
    let boundary = format!("----QwenTtsBoundary{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
    let ext = match mime.as_str() { "audio/mpeg" | "audio/mp3" => "mp3", "audio/ogg" => "ogg", "audio/flac" => "flac", "audio/webm" => "webm", "audio/mp4" | "audio/x-m4a" => "m4a", _ => "wav" };
    let mut body: Vec<u8> = Vec::new();
    let mut part = |field: &str, value: &str| {
        body.extend_from_slice(format!("--{}\r\nContent-Disposition: form-data; name=\"{}\"\r\n\r\n{}\r\n", boundary, field, value).as_bytes());
    };
    part("input", &text);
    part("ref_text", &ref_text);
    part("response_format", "wav");
    part("language", "auto");
    part("model", "clone");
    body.extend_from_slice(format!("--{}\r\nContent-Disposition: form-data; name=\"ref_audio\"; filename=\"ref_audio.{}\"\r\nContent-Type: {}\r\n\r\n", boundary, ext, mime).as_bytes());
    body.extend_from_slice(&bytes);
    body.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());
    // 600 秒：首次克隆要加载约 1GB 模型，M1 8GB 上可能超过 3 分钟，旧 180 秒会在加载中途
    // 掐断请求（须与前端 QWENTTS_SYNTH_TIMEOUT_S 保持一致）
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(600))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    // 合成请求与取消标志二选一（v0.1.428）：200ms 一片地轮询，取消标志一立就丢弃
    // 进行中的请求 future，reqwest 随即中断连接，单线程服务端不再被占住；
    // 前端不再干等 600 秒超时。这里不用 tokio::select!——本包 tokio 只开了 time
    // 特性（select! 要 macros 特性，CI 编译不过），timeout 轮询只用已有特性。
    let mut work = Box::pin(async {
        let resp = client.post(format!("{}/v1/audio/clone", QWENTTS_URL))
            .header("Content-Type", format!("multipart/form-data; boundary={}", boundary))
            .body(body).send().await.map_err(|e| format!("合成请求失败（请确认 Qwen3-TTS 服务已启动）：{}", e))?;
        let status = resp.status();
        if !status.is_success() {
            let t = resp.text().await.unwrap_or_default();
            return Err(format!("合成失败（HTTP {}）：{}", status.as_u16(), t.chars().take(200).collect::<String>()));
        }
        let content_type = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
        let bytes = resp.bytes().await.map_err(|e| format!("读取音频失败：{}", e))?;
        // 防止误把 JSON 错误当成音频
        if content_type.contains("application/json") || bytes.starts_with(b"{\"") {
            return Err(format!("合成返回非音频：{}", String::from_utf8_lossy(&bytes).chars().take(200).collect::<String>()));
        }
        Ok::<String, String>(format!("data:audio/wav;base64,{}", base64_encode(&bytes)))
    });
    loop {
        if QWENTTS_SYNTH_CANCEL.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("合成已取消".to_string());
        }
        match tokio::time::timeout(std::time::Duration::from_millis(200), &mut work).await {
            Ok(r) => return r,
            Err(_) => continue,
        }
    }
}

// ==================== 阿里云百炼 TTS 直连 ====================
// 用户只需填 API Key，App 后端直调官方 REST API（规避浏览器 CORS、免部署代理）。

/// 阿里云百炼旧域名（仍可用，无需 WorkspaceId，降低用户配置门槛）
const DASHSCOPE_BASE: &str = "https://dashscope.aliyuncs.com/api/v1/services/audio/tts";

/// 解析声音复刻响应中的 voice_id
fn parse_clone_voice_id(json: &serde_json::Value) -> Option<String> {
    json.get("output")?.get("voice_id")?.as_str().map(|s| s.to_string())
}

/// 解析语音合成响应中的音频 URL（非流式：output.audio.url）
fn parse_synthesize_url(json: &serde_json::Value) -> Option<String> {
    json.get("output")?.get("audio")?.get("url")?.as_str().map(|s| s.to_string())
}

/// 校验测试连接响应是否有效（list_voice 成功即 Key 有效；有 voice_list 或仅 request_id 都算成功）
fn parse_test_ok(json: &serde_json::Value) -> bool {
    json.get("request_id").and_then(|v| v.as_str()).is_some()
}

/// base64 编码字节（无外部依赖）
fn base64_encode(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    let mut i = 0;
    while i < data.len() {
        let b0 = data[i];
        let b1 = if i + 1 < data.len() { data[i + 1] } else { 0 };
        let b2 = if i + 2 < data.len() { data[i + 2] } else { 0 };
        out.push(T[(b0 >> 2) as usize] as char);
        out.push(T[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        out.push(if i + 1 < data.len() { T[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char } else { '=' });
        out.push(if i + 2 < data.len() { T[(b2 & 0x3f) as usize] as char } else { '=' });
        i += 3;
    }
    out
}

/// base64 解码字符串为字节（无外部依赖，与 base64_encode 配套）
fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    let mut buf: u32 = 0;
    let mut bits = 0u32;
    for &c in bytes {
        if c == b'=' { break }
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'\n' | b'\r' | b' ' => continue,
            _ => return Err("非法 base64 字符".into()),
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1u32 << bits) - 1;
        }
    }
    Ok(out)
}

/// 校验 API Key 有效性：调用 list_voice，成功即有效
#[tauri::command]
async fn tts_test_direct(api_key: String) -> Result<String, String> {
    let key = api_key.trim();
    if key.is_empty() { return Err("请先填写 API Key".to_string()) }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let url = format!("{}/customization", DASHSCOPE_BASE);
    let body = serde_json::json!({
        "model": "voice-enrollment",
        "input": { "action": "list_voice", "page_size": 1, "page_index": 0 }
    });
    let resp = client.post(&url)
        .header("Authorization", format!("Bearer {}", key))
        .header("Content-Type", "application/json")
        .json(&body).send().await
        .map_err(|e| format!("连接失败：{}", e))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() { return Err(format!("API Key 无效或未知错误（HTTP {}）：{}", status.as_u16(), text.chars().take(160).collect::<String>())) }
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|_| "响应格式异常".to_string())?;
    if parse_test_ok(&json) { Ok("连接成功，API Key 有效".to_string()) }
    else { Err(format!("校验未通过：{}", text.chars().take(160).collect::<String>())) }
}

/// 声音复刻：POST customization create_voice，audio 为 Data URI
#[tauri::command]
async fn tts_clone_direct(api_key: String, name: String, mime: String, audio_data_url: String) -> Result<String, String> {
    let key = api_key.trim();
    if key.is_empty() { return Err("请先填写 API Key".to_string()) }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(180))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    // prefix 仅允许字母数字、≤10 字符
    let prefix: String = name.chars().filter(|c| c.is_ascii_alphanumeric()).take(10).collect();
    let prefix = if prefix.is_empty() { "voice".to_string() } else { prefix };
    let body = serde_json::json!({
        "model": "voice-enrollment",
        "input": {
            "action": "create_voice",
            "target_model": "cosyvoice-v2",
            "prefix": prefix,
            "audio": audio_data_url,
            "language_hints": ["zh"]
        }
    });
    let url = format!("{}/customization", DASHSCOPE_BASE);
    let resp = client.post(&url)
        .header("Authorization", format!("Bearer {}", key))
        .header("Content-Type", "application/json")
        .json(&body).send().await
        .map_err(|e| format!("克隆请求失败：{}", e))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() { return Err(format!("克隆失败（HTTP {}）：{}", status.as_u16(), text.chars().take(200).collect::<String>())) }
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|_| format!("响应格式异常：{}", text.chars().take(160).collect::<String>()))?;
    parse_clone_voice_id(&json).ok_or_else(|| format!("服务未返回 voice_id：{}", text.chars().take(200).collect::<String>()))
}

/// 语音合成：POST SpeechSynthesizer → 取 audio.url → 下载字节 → 返回 base64（含 data URI）
#[tauri::command]
async fn tts_synthesize_direct(api_key: String, voice: String, text: String) -> Result<String, String> {
    let key = api_key.trim();
    if key.is_empty() { return Err("请先填写 API Key".to_string()) }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let body = serde_json::json!({
        "model": "cosyvoice-v2",
        "input": { "text": text, "voice": voice, "format": "mp3", "sample_rate": 24000 }
    });
    let url = format!("{}/SpeechSynthesizer", DASHSCOPE_BASE);
    let resp = client.post(&url)
        .header("Authorization", format!("Bearer {}", key))
        .header("Content-Type", "application/json")
        .json(&body).send().await
        .map_err(|e| format!("合成请求失败：{}", e))?;
    let status = resp.status();
    let resp_text = resp.text().await.unwrap_or_default();
    if !status.is_success() { return Err(format!("合成失败（HTTP {}）：{}", status.as_u16(), resp_text.chars().take(200).collect::<String>())) }
    let json: serde_json::Value = serde_json::from_str(&resp_text).map_err(|_| "合成响应格式异常".to_string())?;
    let audio_url = parse_synthesize_url(&json).ok_or_else(|| format!("合成未返回音频地址：{}", resp_text.chars().take(200).collect::<String>()))?;
    // 音频地址来自官方接口的已鉴权响应（带签名的临时 OSS 链接，常为 http）：
    // 用媒体下载校验（v0.1.378）——通用代理校验的「http 仅限本机」会误杀它，
    // 曾导致克隆音色合成成功却下载不了音频、被迫回退系统音色。
    let audio_url = validate_media_url(&audio_url)?.to_string();
    let audio = client.get(&audio_url).send().await.map_err(|e| format!("下载音频失败：{}", e))?;
    if !audio.status().is_success() { return Err(format!("下载音频失败（HTTP {}）", audio.status().as_u16())) }
    let bytes = audio.bytes().await.map_err(|e| format!("读取音频失败：{}", e))?;
    Ok(format!("data:audio/mp3;base64,{}", base64_encode(&bytes)))
}

// ==================== Edge 免费音色（微软云端 WSS，桌面端原生实现） ====================
// 桌面 WebView（WKWebView）里 new WebSocket 会抛 SecurityError「The operation is insecure.」
// （应用页面走自定义协议、不是安全上下文），JS 版在桌面端连不上，故桌面端改走原生 WSS；
// 手机端 Chromium WebView 是 https://localhost 安全上下文，仍用 JS 版（core/edgeTts.ts）。

const EDGE_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_GEC_VERSION: &str = "2-143.0.3650.75";

// ---- Sec-MS-GEC v2（微软 2026 年改版：定制 SHA-256 + CS64 校验） ----
// v1 的普通 SHA256 已被服务端拒绝（握手 403）。v2 算法移植自 edge-tts 参考实现（drm.py），
// 已用固定时间戳金标准逐字节对拍（见文件末尾测试 edge_gec_v2_golden）。
const GEC_INITIAL: [u32; 8] = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19];
const GEC_STATE: [u32; 8] = [0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2];
const GEC_SCHEDULE: [u32; 14] = [0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6, 0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564];
const GEC_K: [u32; 64] = [
    0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
    0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
    0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
    0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
    0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
    0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
    0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
    0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
];
const GEC_ADJ: u32 = 0xC9DC06A7;
const GEC_S0ADJ: u32 = 0x059C0B80;
const GEC_S1ADJ: u32 = 0x000B92C0;
const GEC_CS64: [(u32, u32); 14] = [
    (0xE82E91B1, 0xB32700D0), (0x44DE24C6, 0x88DFF51D), (0x3BEB65BC, 0x29514038),
    (0xC89C5933, 0xB328CBDF), (0x8D1EC211, 0xD405B4D5), (0x314EF5D5, 0x26E55F3C),
    (0xE92491B1, 0x607801C6), (0xF0A5B9D5, 0x82B2C1FB), (0x06064CF3, 0xFA51A3DA),
    (0xDA79FA60, 0x207CC464), (0xBED20560, 0x3C3C74F3), (0x89F9C9F8, 0xD2D14B61),
    (0x35FA38C6, 0xBB04A2C1), (0xCB49E3C6, 0xC5626167),
];
const GEC_CS64_FACTOR: u32 = 0x82893933;
const GEC_CS64_ADJ0: u32 = 0xF2F90B1A;
const GEC_CS64_ADJ1: u32 = 0x0B1A0000;

fn gec_sigma0(x: u32) -> u32 { (x >> 7) ^ (x << 25) ^ (x >> 18) ^ (x << 14) ^ (x >> 3) }
fn gec_sigma1(x: u32) -> u32 { (x >> 17) ^ (x << 15) ^ (x >> 19) ^ (x << 13) ^ (x >> 10) }
fn gec_rol16(v: u32) -> u32 { (v << 16) | (v >> 16) }

fn gec_rounds(state: [u32; 8], words: &[u32], first_round: usize) -> [u32; 8] {
    let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h) =
        (state[0], state[1], state[2], state[3], state[4], state[5], state[6], state[7]);
    for i in first_round..64 {
        let k = if first_round == 14 && i == 14 { GEC_ADJ } else { GEC_K[i] };
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = g ^ (e & (f ^ g));
        let t1 = h.wrapping_add(s1).wrapping_add(ch).wrapping_add(k).wrapping_add(words[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) | (c & (a | b));
        let t2 = s0.wrapping_add(maj);
        let na = t1.wrapping_add(t2);
        let ne = d.wrapping_add(t1);
        h = g; g = f; f = e; e = ne; d = c; c = b; b = a; a = na;
    }
    [a, b, c, d, e, f, g, h]
}

fn gec_expand(words: &mut Vec<u32>, first_word: usize) {
    for i in first_word..64 {
        let v = gec_sigma1(words[i - 2])
            .wrapping_add(words[i - 7])
            .wrapping_add(gec_sigma0(words[i - 15]))
            .wrapping_add(words[i - 16]);
        words.push(v);
    }
}

fn gec_sha_init(data7: &[u8]) -> [u32; 8] {
    let mut words: Vec<u32> = vec![0; 14];
    words.push(u32::from_be_bytes([0, data7[0], data7[1], data7[2]]));
    words.push(u32::from_be_bytes([data7[3], data7[4], data7[5], data7[6]]));
    for index in 16..30 {
        let mut value = GEC_SCHEDULE[index - 16];
        if index - 2 >= 14 {
            value = value.wrapping_add(if index == 16 { gec_sigma1(words[index - 2]) ^ GEC_S1ADJ } else { gec_sigma1(words[index - 2]) });
        }
        if index - 7 >= 14 {
            value = value.wrapping_add(words[index - 7]);
        }
        if index - 15 >= 14 {
            value = value.wrapping_add(if index == 29 { gec_sigma0(words[index - 15]) ^ GEC_S0ADJ } else { gec_sigma0(words[index - 15]) });
        }
        words.push(value);
    }
    words.push(
        gec_sigma1(words[28])
            .wrapping_add(words[23])
            .wrapping_add(gec_sigma0(words[15]))
            .wrapping_add(words[14])
            .wrapping_add(GEC_ADJ)
            .wrapping_sub(GEC_K[14]),
    );
    gec_expand(&mut words, 31);
    let working = gec_rounds(GEC_STATE, &words, 14);
    let mut out = [0u32; 8];
    for i in 0..8 {
        out[i] = GEC_INITIAL[i].wrapping_add(working[i]);
    }
    out
}

fn gec_sha_digest(data: &[u8]) -> [u8; 32] {
    let length = 57 + data.len();
    let zeros = (55i64 - length as i64).rem_euclid(64) as usize;
    let mut padded: Vec<u8> = Vec::new();
    padded.extend_from_slice(&data[7..]);
    padded.push(0x80);
    padded.extend(std::iter::repeat(0u8).take(zeros));
    padded.extend_from_slice(&(length as u64).wrapping_mul(8).to_be_bytes());
    let mut state = gec_sha_init(&data[..7]);
    for chunk in padded.chunks_exact(64) {
        let mut words: Vec<u32> = (0..16)
            .map(|i| u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]))
            .collect();
        gec_expand(&mut words, 16);
        let working = gec_rounds(state, &words, 0);
        for i in 0..8 {
            state[i] = state[i].wrapping_add(working[i]);
        }
    }
    let mut out = [0u8; 32];
    for i in 0..8 {
        out[4 * i..4 * i + 4].copy_from_slice(&state[i].to_be_bytes());
    }
    out
}

fn gec_words_le4_even(data: &[u8]) -> Vec<u32> {
    let mut padded = data.to_vec();
    while padded.len() % 4 != 0 {
        padded.push(0);
    }
    let mut words: Vec<u32> = padded
        .chunks_exact(4)
        .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect();
    if words.len() % 2 == 1 {
        words.push(0);
    }
    words
}

fn gec_cs64(data: &[u8], digest: &[u8; 32]) -> (u32, u32) {
    let key_a = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) | 1;
    let key_b = u32::from_le_bytes([digest[4], digest[5], digest[6], digest[7]]) | 1;
    let factors = [key_a.wrapping_mul(GEC_CS64_FACTOR), key_b.wrapping_mul(GEC_CS64_FACTOR)];
    let mut terms: Vec<u32> = GEC_CS64.iter().enumerate().map(|(i, (coef, _))| coef.wrapping_mul(factors[i % 2])).collect();
    let mut offsets: Vec<u32> = GEC_CS64.iter().map(|(_, off)| *off).collect();
    let mut prefixed = vec![0u8];
    prefixed.extend_from_slice(data);
    for (index, word) in gec_words_le4_even(&prefixed).into_iter().enumerate() {
        let mut term = word.wrapping_mul(if index % 2 == 0 { key_a } else { key_b });
        let mut offset = gec_rol16(word).wrapping_mul(if index % 2 == 0 { 0xEF0569FB } else { 0xC31713DB });
        if index == 0 {
            term = term.wrapping_add(GEC_CS64_ADJ0.wrapping_mul(factors[0]));
            offset = offset.wrapping_add(GEC_CS64_ADJ1);
        }
        terms.push(term);
        offsets.push(offset);
    }
    let (mut swap_acc, mut swap_last, mut state, mut acc) = (0u32, 0u32, 0u32, 0u32);
    let mut i = 0;
    while i < terms.len() {
        let (x, y) = (terms[i], terms[i + 1]);
        let mut t = gec_rol16(offsets[i].wrapping_add(x));
        let mut q = t.wrapping_mul(0x76F50F34);
        swap_acc = swap_acc.wrapping_add(gec_rol16(q).wrapping_mul(0xC3EFEA97).wrapping_add(q));
        t = gec_rol16(offsets[i + 1].wrapping_add(y));
        q = t.wrapping_mul(0x1881CE3C);
        swap_last = gec_rol16(q).wrapping_mul(0x35BD1EC9).wrapping_add(q);
        swap_acc = swap_acc.wrapping_add(swap_last);
        state = state.wrapping_mul(key_a).wrapping_add(x);
        state = gec_rol16(state).wrapping_mul(0xCF98B111);
        state = gec_rol16(state).wrapping_mul(0x87085B9F);
        state = gec_rol16(state).wrapping_mul(0x12CEB96D);
        state = gec_rol16(state).wrapping_mul(0x257E1D83);
        acc = acc.wrapping_add(state);
        t = state.wrapping_mul(key_b).wrapping_add(y);
        t = gec_rol16(t).wrapping_mul(0xA27416F5);
        t = gec_rol16(t).wrapping_mul(0xD38396FF);
        state = gec_rol16(gec_rol16(t).wrapping_mul(0x7C932B89)).wrapping_mul(0xBFA49F69);
        acc = acc.wrapping_add(state);
        i += 2;
    }
    (swap_last ^ state, swap_acc ^ acc)
}

/// Sec-MS-GEC v2： "<CS64 十六进制>-<定制 SHA256 十六进制>"（入参为 unix 秒，便于金标准测试）
fn edge_gec_v2_at(unix_secs: u64) -> String {
    let mut ticks = unix_secs as i64 + 11644473600;
    ticks -= ticks % 300;
    let raw = format!("{}{}", ticks * 10_000_000, EDGE_TOKEN);
    let data = raw.as_bytes();
    let digest = gec_sha_digest(data);
    let (c1, c2) = gec_cs64(data, &digest);
    let mut cs = Vec::with_capacity(8);
    cs.extend_from_slice(&c1.to_le_bytes());
    cs.extend_from_slice(&c2.to_le_bytes());
    let cs64: String = cs.iter().map(|b| format!("{:02X}", b)).collect();
    let sha: String = digest.iter().map(|b| format!("{:02X}", b)).collect();
    format!("{}-{}", cs64, sha)
}

fn edge_gec() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    edge_gec_v2_at(secs)
}

/// JS Date 的 UTC 串风格："Tue Nov 24 2026 05:11:00 GMT+0000 (Coordinated Universal Time)"
fn edge_timestamp() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64;
    let days = secs.div_euclid(86400);
    let tod = secs.rem_euclid(86400);
    let (h, mi, s) = (tod / 3600, (tod % 3600) / 60, tod % 60);
    // 1970-01-01 是周四
    let wd = ["Thu", "Fri", "Sat", "Sun", "Mon", "Tue", "Wed"][days.rem_euclid(7) as usize];
    // civil-from-days（Howard Hinnant 算法，已对 1970-01-01 与 2026-11-24 校验）
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mo = if mp < 10 { mp + 3 } else { mp - 9 };
    let yr = if mo <= 2 { y + 1 } else { y };
    let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    format!("{} {} {:02} {} {:02}:{:02}:{:02} GMT+0000 (Coordinated Universal Time)",
        wd, months[(mo - 1) as usize], d, yr, h, mi, s)
}

fn edge_xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

/// 简单 xorshift 随机字节（仅作握手 nonce / 请求 ID，不作安全用途）
fn edge_rand_bytes(n: usize) -> Vec<u8> {
    let mut x = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos()
        ^ ((std::process::id() as u128) << 64) ^ 0x9E3779B97F4A7C15u128;
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        x ^= x << 13; x ^= x >> 7; x ^= x << 17;
        out.push((x & 0xff) as u8);
    }
    out
}

/// Edge 免费音色合成：WSS 直连微软 Edge 朗读接口，返回 data:audio/mp3;base64,...
#[tauri::command]
async fn edge_tts_synthesize(text: String, voice: String) -> Result<String, String> {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    // ConnectionId = uuid4 去横线（与官方客户端一致）；muid Cookie 为匿名客户端标识
    let mut uuid_bytes = edge_rand_bytes(16);
    uuid_bytes[6] = (uuid_bytes[6] & 0x0f) | 0x40;
    uuid_bytes[8] = (uuid_bytes[8] & 0x3f) | 0x80;
    let conn_id: String = uuid_bytes.iter().map(|b| format!("{:02x}", b)).collect();
    let muid: String = edge_rand_bytes(16).iter().map(|b| format!("{:02X}", b)).collect();
    let url = format!("wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken={}&ConnectionId={}&Sec-MS-GEC={}&Sec-MS-GEC-Version={}",
        EDGE_TOKEN, conn_id, edge_gec(), EDGE_GEC_VERSION);
    let req = tokio_tungstenite::tungstenite::http::Request::builder()
        .uri(url.as_str())
        .header("Host", "speech.platform.bing.com")
        .header("Upgrade", "websocket")
        .header("Connection", "Upgrade")
        .header("Sec-WebSocket-Key", base64_encode(&edge_rand_bytes(16)))
        .header("Sec-WebSocket-Version", "13")
        .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0")
        .header("Accept-Encoding", "gzip, deflate, br, zstd")
        .header("Accept-Language", "en-US,en;q=0.9")
        .header("Pragma", "no-cache")
        .header("Cache-Control", "no-cache")
        .header("Cookie", format!("muid={};", muid))
        .header("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold")
        .body(())
        .map_err(|e| format!("Edge 请求构造失败：{}", e))?;
    let (mut ws, _resp) = tokio::time::timeout(std::time::Duration::from_secs(20),
        tokio_tungstenite::connect_async(req))
        .await.map_err(|_| "Edge 音色连接超时".to_string())?
        .map_err(|e| format!("Edge 音色连接失败：{}", e))?;
    let ts = edge_timestamp();
    let req_id: String = edge_rand_bytes(16).iter().map(|b| format!("{:02x}", b)).collect();
    let config_body = serde_json::json!({
        "context": { "synthesis": { "audio": {
            "metadataoptions": { "sentenceBoundaryEnabled": "false", "wordBoundaryEnabled": "false" },
            "outputFormat": "audio-24khz-48kbitrate-mono-mp3"
        } } }
    }).to_string();
    let config = format!("X-Timestamp:{}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{}", ts, config_body);
    let ssml = format!("X-RequestId:{}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:{}\r\nPath:ssml\r\n\r\n<speak version=\"1.0\" xmlns=\"http://www.w3.org/2001/10/synthesis\" xml:lang=\"zh-CN\"><voice name=\"{}\"><prosody pitch=\"+0Hz\" rate=\"+0%\" volume=\"+0%\">{}</prosody></voice></speak>",
        req_id, ts, voice, edge_xml_escape(&text));
    ws.send(Message::Text(config.into())).await.map_err(|e| format!("Edge 发送失败：{}", e))?;
    ws.send(Message::Text(ssml.into())).await.map_err(|e| format!("Edge 发送失败：{}", e))?;
    let mut audio: Vec<u8> = Vec::new();
    let read_loop = async {
        while let Some(msg) = ws.next().await {
            match msg {
                Ok(Message::Binary(data)) => {
                    if data.len() < 2 { continue }
                    let hlen = ((data[0] as usize) << 8) | data[1] as usize;
                    if data.len() < 2 + hlen { continue }
                    let header = String::from_utf8_lossy(&data[2..2 + hlen]).into_owned();
                    if header.contains("Path:audio") { audio.extend_from_slice(&data[2 + hlen..]) }
                }
                Ok(Message::Text(t)) => { if t.to_string().contains("Path:turn.end") { break } }
                Ok(Message::Close(_)) => break,
                Ok(_) => {}
                Err(e) => return Err(format!("Edge 接收失败：{}", e)),
            }
        }
        Ok::<(), String>(())
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), read_loop).await
        .map_err(|_| "Edge 音色合成超时".to_string())??;
    if audio.is_empty() { return Err("Edge 未返回音频".to_string()) }
    Ok(format!("data:audio/mp3;base64,{}", base64_encode(&audio)))
}

// ==================== VoiceStudio 本地语音服务（OpenAI 兼容 :3900） ====================

/// 规范化 VoiceStudio 基址：默认 http://127.0.0.1:3900，去掉末尾斜杠
fn vs_base(endpoint: &str) -> String {
    let e = endpoint.trim();
    if e.is_empty() { "http://127.0.0.1:3900".to_string() } else { e.trim_end_matches('/').to_string() }
}

/// VoiceStudio 基址校验（v0.1.285 SSRF 收口）：本机/局域网或公网 https 才放行
fn vs_base_checked(endpoint: &str) -> Result<String, String> {
    validate_service_url(&vs_base(endpoint))
}

/// 解析 data URI 为 (mime, bytes)
fn parse_data_uri(uri: &str) -> Result<(String, Vec<u8>), String> {
    let (head, data) = uri.split_once(',').ok_or_else(|| "音频不是有效的 Data URI".to_string())?;
    let mime = head.strip_prefix("data:").and_then(|h| h.split(';').next()).unwrap_or("audio/wav").to_string();
    let bytes = base64_decode(data).map_err(|e| format!("音频解码失败：{}", e))?;
    if bytes.is_empty() { return Err("音频数据为空".to_string()) }
    Ok((mime, bytes))
}

/// 测试 VoiceStudio 连接：GET /health
#[tauri::command]
async fn voicestudio_test(endpoint: String, api_key: String) -> Result<String, String> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let mut req = client.get(format!("{}/health", vs_base_checked(&endpoint)?));
    if !api_key.trim().is_empty() { req = req.header("Authorization", format!("Bearer {}", api_key.trim())) }
    let resp = req.send().await.map_err(|e| format!("连接失败（请确认 VoiceStudio 已启动）：{}", e))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() { return Err(format!("连接失败（HTTP {}）：{}", status.as_u16(), text.chars().take(160).collect::<String>())) }
    Ok("连接成功，VoiceStudio 服务可用".to_string())
}

/// 列出 VoiceStudio 已保存的音色：GET /profiles → [{id,name,...}]
#[tauri::command]
async fn voicestudio_list(endpoint: String, api_key: String) -> Result<Vec<serde_json::Value>, String> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(30))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let mut req = client.get(format!("{}/profiles", vs_base_checked(&endpoint)?));
    if !api_key.trim().is_empty() { req = req.header("Authorization", format!("Bearer {}", api_key.trim())) }
    let resp = req.send().await.map_err(|e| format!("请求失败：{}", e))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() { return Err(format!("获取音色失败（HTTP {}）：{}", status.as_u16(), text.chars().take(200).collect::<String>())) }
    // 兼容返回数组或 {profiles:[...]} / {data:[...]}
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|_| format!("响应格式异常：{}", text.chars().take(160).collect::<String>()))?;
    let arr = if let Some(a) = json.as_array() { a.clone() }
        else if let Some(a) = json.get("profiles").and_then(|v| v.as_array()) { a.clone() }
        else if let Some(a) = json.get("data").and_then(|v| v.as_array()) { a.clone() }
        else { vec![] };
    Ok(arr)
}

/// VoiceStudio 克隆：POST /profiles（multipart: name/kind=clone/ref_audio）
#[tauri::command]
async fn voicestudio_clone(endpoint: String, api_key: String, name: String, audio_data_url: String) -> Result<String, String> {
    let (mime, bytes) = parse_data_uri(&audio_data_url)?;
    let boundary = format!("----VoiceStudioBoundary{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
    let ext = match mime.as_str() { "audio/mpeg" | "audio/mp3" => "mp3", "audio/ogg" => "ogg", "audio/flac" => "flac", "audio/webm" => "webm", _ => "wav" };
    let mut body: Vec<u8> = Vec::new();
    let mut part = |field: &str, value: &str| {
        body.extend_from_slice(format!("--{}\r\nContent-Disposition: form-data; name=\"{}\"\r\n\r\n{}\r\n", boundary, field, value).as_bytes());
    };
    part("name", &name);
    part("kind", "clone");
    part("language", "Auto");
    body.extend_from_slice(format!("--{}\r\nContent-Disposition: form-data; name=\"ref_audio\"; filename=\"ref_audio.{}\"\r\nContent-Type: {}\r\n\r\n", boundary, ext, mime).as_bytes());
    body.extend_from_slice(&bytes);
    body.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(180))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let mut req = client.post(format!("{}/profiles", vs_base_checked(&endpoint)?))
        .header("Content-Type", format!("multipart/form-data; boundary={}", boundary));
    if !api_key.trim().is_empty() { req = req.header("Authorization", format!("Bearer {}", api_key.trim())) }
    let resp = req.body(body).send().await.map_err(|e| format!("克隆请求失败：{}", e))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() { return Err(format!("克隆失败（HTTP {}）：{}", status.as_u16(), text.chars().take(200).collect::<String>())) }
    let json: serde_json::Value = serde_json::from_str(&text).map_err(|_| format!("响应格式异常：{}", text.chars().take(160).collect::<String>()))?;
    // 兼容 {id:...} / {profile_id:...} / 直接字符串
    let id = json.get("id").and_then(|v| v.as_str())
        .or_else(|| json.get("profile_id").and_then(|v| v.as_str()))
        .or_else(|| json.as_str())
        .ok_or_else(|| format!("服务未返回音色 ID：{}", text.chars().take(200).collect::<String>()))?;
    Ok(id.to_string())
}

/// VoiceStudio 合成：POST /v1/audio/speech → 返回 data URI
#[tauri::command]
async fn voicestudio_synthesize(endpoint: String, api_key: String, voice: String, text: String) -> Result<String, String> {
    let body = serde_json::json!({
        "model": "tts-1",
        "voice": voice,
        "input": text,
        "response_format": "wav"
    });
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(180))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let mut req = client.post(format!("{}/v1/audio/speech", vs_base_checked(&endpoint)?))
        .header("Content-Type", "application/json");
    if !api_key.trim().is_empty() { req = req.header("Authorization", format!("Bearer {}", api_key.trim())) }
    let resp = req.json(&body).send().await.map_err(|e| format!("合成请求失败：{}", e))?;
    let status = resp.status();
    if !status.is_success() {
        let t = resp.text().await.unwrap_or_default();
        return Err(format!("合成失败（HTTP {}）：{}", status.as_u16(), t.chars().take(200).collect::<String>()))
    }
    let content_type = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
    let bytes = resp.bytes().await.map_err(|e| format!("读取音频失败：{}", e))?;
    // 防止误把 JSON 错误当成音频
    if content_type.contains("application/json") || bytes.starts_with(b"{\"") {
        return Err(format!("合成返回非音频：{}", String::from_utf8_lossy(&bytes).chars().take(200).collect::<String>()))
    }
    let mime = if content_type.contains("audio/") { content_type.split(';').next().unwrap_or("audio/wav").to_string() }
        else if bytes.starts_with(b"ID3") || content_type.contains("mpeg") { "audio/mpeg".to_string() }
        else { "audio/wav".to_string() };
    Ok(format!("data:{};base64,{}", mime, base64_encode(&bytes)))
}

// ==================== 本地模型列表与文件选择 ====================

/// 从 Ollama /api/tags 响应解析模型名列表
fn parse_ollama_models(json: &serde_json::Value) -> Vec<String> {
    json.get("models").and_then(|m| m.as_array()).map(|arr| arr.iter()
        .filter_map(|x| x.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
        .collect()).unwrap_or_default()
}

/// 从 LM Studio /v1/models 响应解析模型 id 列表
fn parse_openai_models(json: &serde_json::Value) -> Vec<String> {
    json.get("data").and_then(|m| m.as_array()).map(|arr| arr.iter()
        .filter_map(|x| x.get("id").and_then(|n| n.as_str()).map(|s| s.to_string()))
        .collect()).unwrap_or_default()
}

/// 支持的本地模型文件扩展名（用于文件选择器过滤与扫描）
const MODEL_FILE_EXTS: &[&str] = &["gguf", "safetensors", "ckpt", "bin", "model", "pth"];

/// 扫描 ComfyUI models 目录下支持的模型文件（递归一层），返回相对 models 的路径
/// 递归收集模型文件（相对名去重，总量上限 5000 条防失控目录）
fn walk_model_files(dir: &std::path::Path, rel: &str, out: &mut Vec<String>, seen: &mut std::collections::HashSet<String>) {
    if out.len() >= 5000 { return; }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for e in entries.flatten() {
            let p = e.path();
            if p.is_dir() {
                let name = e.file_name().to_string_lossy().to_string();
                let next = if rel.is_empty() { name } else { format!("{}/{}", rel, name) };
                walk_model_files(&p, &next, out, seen);
            } else if let Some(ext) = p.extension().and_then(|e| e.to_str()) {
                if MODEL_FILE_EXTS.contains(&ext.to_ascii_lowercase().as_str()) {
                    let name = e.file_name().to_string_lossy().to_string();
                    let rel_name = if rel.is_empty() { name } else { format!("{}/{}", rel, name) };
                    if seen.insert(rel_name.clone()) { out.push(rel_name); }
                }
            }
        }
    }
}

fn scan_comfyui_models() -> Vec<String> {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let root = std::path::Path::new(&home).join("ComfyUI").join("models");
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    walk_model_files(&root, "", &mut out, &mut seen);
    out.sort();
    out
}

/// 从 Comfy Desktop 的 electron-store 配置（config.json）里泛化提取实例目录：
/// 不依赖其字段结构——收集所有「存在的绝对路径」字符串，取其 models 子目录。
/// 配置位置随版本/改名变化，逐个候选尝试。
fn comfy_desktop_models_roots() -> Vec<std::path::PathBuf> {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let app_support = std::path::Path::new(&home).join("Library").join("Application Support");
    let mut roots: Vec<std::path::PathBuf> = Vec::new();
    fn collect_paths(v: &serde_json::Value, acc: &mut Vec<String>) {
        match v {
            serde_json::Value::String(s) => { if s.starts_with('/') { acc.push(s.clone()); } }
            serde_json::Value::Array(a) => { for x in a { collect_paths(x, acc); } }
            serde_json::Value::Object(m) => { for (_, x) in m { collect_paths(x, acc); } }
            _ => {}
        }
    }
    for name in ["Comfy Desktop", "ComfyUI", "Comfy", "comfyui-electron"] {
        let cfg = app_support.join(name).join("config.json");
        let Ok(text) = std::fs::read_to_string(&cfg) else { continue };
        let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else { continue };
        let mut paths = Vec::new();
        collect_paths(&json, &mut paths);
        for p in paths {
            let dir = std::path::PathBuf::from(&p);
            if !dir.is_dir() { continue; }
            if dir.file_name().map(|n| n == "models").unwrap_or(false) {
                if !roots.contains(&dir) { roots.push(dir.clone()); }
            }
            let models = dir.join("models");
            if models.is_dir() && !roots.contains(&models) { roots.push(models); }
        }
    }
    roots
}

/// 解析某 ComfyUI 安装目录下的 extra_model_paths.yaml，返回 (分类, 目录) 列表（仅保留真实存在的目录）
fn extra_model_path_dirs(install_root: &std::path::Path) -> Vec<(String, std::path::PathBuf)> {
    let yaml = install_root.join("extra_model_paths.yaml");
    let Ok(text) = std::fs::read_to_string(&yaml) else { return Vec::new() };
    const CATS: [&str; 18] = ["checkpoints", "loras", "vae", "controlnet", "animatediff_models", "upscale_models", "embeddings", "clip", "unet", "diffusion_models", "text_encoders", "clip_vision", "style_models", "gligen", "hypernetworks", "photomaker", "classifiers", "animatediff_motion_lora"];
    let mut base_path: Option<std::path::PathBuf> = None;
    let mut pairs: Vec<(String, String)> = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') { continue; }
        let Some((k, v)) = line.split_once(':') else { continue };
        let key = k.trim().to_string();
        let val = v.trim().trim_matches(|c| c == '"' || c == '\'').to_string();
        if val.is_empty() { continue; }
        if key == "base_path" { base_path = Some(std::path::PathBuf::from(&val)); }
        else if CATS.contains(&key.as_str()) { pairs.push((key, val)); }
    }
    let mut out = Vec::new();
    for (key, val) in pairs {
        let p = std::path::PathBuf::from(&val);
        let resolved = if p.is_absolute() { p } else if let Some(b) = &base_path { b.join(&p) } else { install_root.join(&p) };
        if resolved.is_dir() { out.push((key, resolved)); }
    }
    out
}

/// 扩展扫描：固定目录 + Comfy Desktop 实例目录 + 各安装目录 extra_model_paths.yaml 指向的分类目录
fn scan_comfyui_models_extended() -> Vec<String> {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let home_root = std::path::Path::new(&home).join("ComfyUI");
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    walk_model_files(&home_root.join("models"), "", &mut out, &mut seen);
    for (cat, dir) in extra_model_path_dirs(&home_root) {
        walk_model_files(&dir, &cat, &mut out, &mut seen);
    }
    for models_root in comfy_desktop_models_roots() {
        walk_model_files(&models_root, "", &mut out, &mut seen);
        if let Some(install_root) = models_root.parent() {
            for (cat, dir) in extra_model_path_dirs(install_root) {
                walk_model_files(&dir, &cat, &mut out, &mut seen);
            }
        }
    }
    out.sort();
    out
}

/// ComfyUI 原生 API 桥接：endpoint 为相对路径（如 "prompt" / "history/<id>" / "view?filename=...&type=output"）。
/// method=POST 时 body_json 为请求体；want_image=true 时把响应二进制转 base64 返回（用于 /view 取图）。
/// 仅允许本机/局域网地址（validate_local_service_url，v0.1.285 起收紧：此前公网 https 也可达）。
#[tauri::command]
async fn comfyui_api(base_url: String, endpoint: String, method: String, body_json: String, want_image: bool) -> Result<String, String> {
    let base = validate_local_service_url(base_url.trim().trim_end_matches('/'))?;
    // endpoint 只允许简单路径与查询串，禁止 //、.. 防止路径穿越
    if endpoint.contains("..") || endpoint.starts_with("//") { return Err("非法端点".into()) }
    let url = format!("{}/{}", base, endpoint.trim_start_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(if want_image { 60 } else { 30 }))
        .redirect(reqwest::redirect::Policy::none())
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let m = method.to_uppercase();
    let mut req = if m == "POST" {
        let v: serde_json::Value = serde_json::from_str(&body_json)
            .map_err(|e| format!("请求体不是合法 JSON：{}", e))?;
        client.post(&url).json(&v)
    } else {
        client.get(&url)
    };
    let resp = req.send().await.map_err(|e| format!("请求失败：{}", e))?;
    let status = resp.status();
    if want_image {
        let bytes = resp.bytes().await.map_err(|e| format!("读取图片失败：{}", e))?;
        if !status.is_success() { return Err(format!("取图失败（HTTP {}）", status.as_u16())) }
        return Ok(base64_encode(&bytes))
    }
    let text = resp.text().await.map_err(|e| format!("读取响应失败：{}", e))?;
    if !status.is_success() { return Err(format!("接口返回 {}：{}", status.as_u16(), text.chars().take(200).collect::<String>())) }
    Ok(text)
}

/// 从 ComfyUI /object_info/CheckpointLoaderSimple 获取实时可用的 checkpoint 列表（比扫目录准确）。
#[tauri::command]
async fn comfyui_checkpoints(base_url: String) -> Result<Vec<String>, String> {
    // validate_local_service_url 已处理尾斜杠（Url 序列化补的尾斜杠会拼出 //object_info 双斜杠被 aiohttp 404）
    let base = validate_local_service_url(base_url.trim().trim_end_matches('/'))?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let resp = client.get(format!("{}/object_info/CheckpointLoaderSimple", base)).send().await
        .map_err(|e| format!("连接 ComfyUI 失败：{}", e))?;
    if !resp.status().is_success() { return Err(format!("ComfyUI 返回 {}", resp.status().as_u16())) }
    let json: serde_json::Value = resp.json().await.map_err(|e| format!("响应格式异常：{}", e))?;
    let names = json.get("CheckpointLoaderSimple")
        .and_then(|v| v.get("input"))
        .and_then(|v| v.get("required"))
        .and_then(|v| v.get("ckpt_name"))
        .and_then(|v| v.get(0))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str().map(str::to_string)).collect::<Vec<_>>())
        .unwrap_or_default();
    if names.is_empty() { return Err("ComfyUI 未报告任何 checkpoint（可能未加载模型）".into()) }
    Ok(names)
}

/// 拉取本地服务已加载/已安装的模型列表，供添加本地模型弹窗选择。
/// key: ollama / comfyui / lmstudio；url 为探测到的服务网关地址。
#[tauri::command]
async fn fetch_local_models(key: String, url: String, scan_extra: bool) -> Result<Vec<String>, String> {
    let base = url.trim().trim_end_matches('/');
    if key == "comfyui" {
        // ComfyUI 无标准已加载模型 API，扫描 models 目录下的模型文件；
        // scan_extra（设置开关）时同时覆盖 Comfy Desktop 实例目录与 extra_model_paths.yaml
        let models = if scan_extra { scan_comfyui_models_extended() } else { scan_comfyui_models() };
        if models.is_empty() {
            return Err(if scan_extra {
                "未在 ~/ComfyUI/models 与 Comfy Desktop 实例目录下找到模型文件（支持 gguf/safetensors/ckpt/bin）".to_string()
            } else {
                "未在 ~/ComfyUI/models 下找到模型文件（支持 gguf/safetensors/ckpt/bin）".to_string()
            })
        }
        return Ok(models)
    }
    let base = validate_local_service_url(base)?;
    let (path, parser): (&str, fn(&serde_json::Value) -> Vec<String>) = match key.as_str() {
        "ollama" => ("/api/tags", parse_ollama_models),
        "lmstudio" => ("/v1/models", parse_openai_models),
        _ => return Err("未知服务".to_string()),
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let resp = client.get(format!("{}{}", base, path)).send().await
        .map_err(|e| format!("拉取模型列表失败：{}", e))?;
    if !resp.status().is_success() { return Err(format!("拉取模型列表失败（HTTP {}）", resp.status().as_u16())) }
    let json: serde_json::Value = resp.json().await.map_err(|e| format!("响应格式异常：{}", e))?;
    Ok(parser(&json))
}

/// 从 Ollama /api/embed 响应解析向量（兼容 embeddings[0] 数组与 embedding 单数组）
fn parse_embed_vector(json: &serde_json::Value) -> Option<Vec<f64>> {
    let arr = json.get("embeddings")
        .and_then(|e| e.get(0))
        .or_else(|| json.get("embedding"))
        .and_then(|v| v.as_array())?;
    arr.iter().map(|n| n.as_f64()).collect()
}

/// 调用本机 Ollama 的嵌入接口生成文本向量（供本地文档问答/RAG 使用）。
/// base_url: 探测到的网关（如 http://127.0.0.1:11434）；model: 嵌入模型名（如 nomic-embed-text）
#[tauri::command]
async fn ollama_embed(base_url: String, model: String, input: String) -> Result<Vec<f64>, String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() { return Err("未配置 Ollama 服务地址".to_string()) }
    let base = validate_local_service_url(base)?;
    if input.trim().is_empty() { return Err("待嵌入文本为空".to_string()) }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(120))
        .build().map_err(|e| format!("客户端错误：{}", e))?;
    let body = serde_json::json!({ "model": model, "input": input });
    let resp = client.post(format!("{}/api/embed", base))
        .header("Content-Type", "application/json")
        .json(&body).send().await
        .map_err(|e| format!("嵌入请求失败：{}", e))?;
    let status = resp.status();
    if !status.is_success() {
        let t = resp.text().await.unwrap_or_default();
        return Err(format!("嵌入失败（HTTP {}）：{}", status.as_u16(), t.chars().take(160).collect::<String>()))
    }
    let json: serde_json::Value = resp.json().await.map_err(|e| format!("响应格式异常：{}", e))?;
    parse_embed_vector(&json).ok_or_else(|| format!("响应中未找到向量：{}", json.to_string().chars().take(160).collect::<String>()))
}

/// 弹出系统文件选择器，让用户选择本地模型文件（不读取内容，仅返回完整路径供前端取文件名）
#[tauri::command]
fn choose_model_file() -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        // AppleScript：允许选择任意文件；模型格式由前端提示
        let script = "POSIX path of (choose file with prompt \"选择本地模型文件（.gguf / .safetensors / .ckpt / .bin）\")";
        let out = std::process::Command::new("osascript")
            .arg("-e").arg(script).output()
            .map_err(|e| format!("打开文件选择器失败：{}", e))?;
        // 用户取消时 osascript 返回非 0 且 stderr 含 -128
        if !out.status.success() { return Ok(None) }
        let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok(if path.is_empty() { None } else { Some(path) })
    }
    #[cfg(not(target_os = "macos"))]
    { Err("当前平台暂不支持系统文件选择，请手动输入模型名".to_string()) }
}

// ================= 桌面外壳：托盘常驻 / 菜单栏迷你窗 / 全局快捷键 / 开机自启 =================
use tauri::menu::{MenuBuilder, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};
use tauri_plugin_autostart::ManagerExt as AutostartManagerExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const TRAY_ID: &str = "acm-tray";
/// App 壳自己管的快捷键（AI 助手 / 迷你窗）：shortcuts_apply 只注销这一批，
/// 不再 unregister_all——翻译助手（v0.1.440）等模块的快捷键分开管理、互不误伤。
static SHELL_SHORTCUTS: std::sync::Mutex<Vec<Shortcut>> = std::sync::Mutex::new(Vec::new());
const MINI_LABEL: &str = "mini";
/// 内嵌浏览器窗口标签：Epic 领取专用（v0.1.397）
const EPIC_BROWSER_LABEL: &str = "epic-browser";
/// 内嵌浏览器领取结果事件名（发给主窗口；与 src/core/epicBrowser.ts 的 EPIC_BROWSER_EVENT 一致）
const EPIC_BROWSER_EVENT: &str = "epic-browser-claim";

/// 内嵌浏览器自动领 Epic 免费游戏用的注入脚本（v0.1.397，实验性质）。
/// 只在 Epic 商店结账页（/store/purchase）运行：轮询找领取按钮并点它，
/// 结果写进 URL hash（#epic-claim=<结果>），open_epic_browser 的轮询线程
/// 读回后发事件给主窗口。按钮文案匹配与 TS 侧的说明对照，改一处要同步另一处
/// （TS 侧不直接复用这段 JS，只解析 hash，见 epicBrowser.ts）。
/// 故意不用远程 IPC 回传：Tauri 默认拦截远程域 invoke，开
/// dangerousRemoteDomainIpcAccess 会让 epicgames.com 的任意 JS 都能调命令。
const AUTO_CLAIM_JS: &str = r##"(function () {
  if (window.__epicAutoClaimInstalled) return;
  window.__epicAutoClaimInstalled = true;
  var POLL_MS = 1000;
  var TIMEOUT_MS = 120000;
  var AFTER_CLICK_MS = 45000;
  function setState(s) {
    try {
      history.replaceState(null, '', location.pathname + location.search + '#epic-claim=' + s);
    } catch (e) { /* 忽略 */ }
  }
  function isPurchasePage() {
    return /(^|\.)epicgames\.com$/.test(location.hostname) && location.pathname.indexOf('/store/purchase') !== -1;
  }
  function visible(el) {
    if (!el) return false;
    var r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    var cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }
  function isClaimButton(el) {
    if (!el || el.disabled) return false;
    var t = (el.innerText || el.textContent || '').trim();
    if (!t) return false;
    return /place order|confirm order/i.test(t)
      || /^\s*get\s*$/i.test(t)
      || /领取|免费获取|免费领取|下单|提交订单|确认购买|确认下单|立即购买/.test(t);
  }
  function findClaimButton() {
    var els = document.querySelectorAll('button, [role="button"], a');
    for (var i = 0; i < els.length; i++) {
      if (visible(els[i]) && isClaimButton(els[i])) return els[i];
    }
    return null;
  }
  function isChallenge() {
    if (document.querySelector('iframe[src*="turnstile"], iframe[src*="captcha"], iframe[src*="challenge"]')) return true;
    var t = document.body ? document.body.innerText || '' : '';
    return /verify you are human|just a moment|attention required|人机验证|请验证你是人类/i.test(t);
  }
  function isLoginPage() {
    return location.pathname.indexOf('/login') !== -1
      || !!document.querySelector('form[action*="login"], input[type="password"]');
  }
  function isSuccess() {
    var t = document.body ? document.body.innerText || '' : '';
    return /thank you for your order|order confirmed|order placed|感谢您的订|订单已确认|已领取|领取成功|successfully claimed/i.test(t)
      || /confirmation|thank-you/i.test(location.pathname + location.search);
  }
  var start = Date.now();
  var clickedAt = 0;
  var timer = setInterval(function () {
    if (!isPurchasePage() && !isLoginPage()) return;
    if (isLoginPage()) { setState('login'); clearInterval(timer); return; }
    if (isChallenge()) { setState('challenge'); clearInterval(timer); return; }
    if (isSuccess()) { setState('claimed'); clearInterval(timer); return; }
    if (clickedAt) {
      if (Date.now() - clickedAt > AFTER_CLICK_MS) { clearInterval(timer); }
      return;
    }
    var btn = findClaimButton();
    if (btn) {
      try { btn.click(); } catch (e) { /* 忽略 */ }
      clickedAt = Date.now();
      setState('clicked');
      return;
    }
    if (Date.now() - start > TIMEOUT_MS) { setState('needs-manual'); clearInterval(timer); }
  }, POLL_MS);
})();"##;

/// 在内嵌浏览器窗口打开 Epic 结账页并尝试自动领取（v0.1.397，实验性质）。
/// 窗口用系统 webview（macOS WKWebView），Cookie 走默认数据存储、跨重启保留：
/// 用户在窗口内登录一次 Epic，以后打开结账页就是已登录态。自动领取靠注入
/// AUTO_CLAIM_JS 点领取按钮；结果经 URL hash 回传，轮询线程发事件给主窗口。
/// Epic/Cloudflare 反自动化检测可能拦住内嵌浏览器，届时事件报 challenge /
/// login / needs-manual / timeout，前端回落到 396 的手动兜底（系统浏览器
/// 直开结账页），绝不静默失败。只允许打开 epicgames.com 的 https 链接。
#[tauri::command]
fn open_epic_browser(app: tauri::AppHandle, url: String, title: String) -> Result<String, String> {
    if url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("链接含非法字符".into());
    }
    let parsed: tauri::Url = url.parse().map_err(|_| "链接格式不正确".to_string())?;
    if parsed.scheme() != "https" {
        return Err("只允许 https 链接".into());
    }
    let host = parsed.host_str().unwrap_or("");
    if host != "epicgames.com" && !host.ends_with(".epicgames.com") {
        return Err("内嵌浏览器只打开 Epic 商店页面".into());
    }
    if let Some(w) = app.get_webview_window(EPIC_BROWSER_LABEL) {
        let _ = w.set_focus();
        let js = format!("window.location.href = {};", serde_json::to_string(&url).unwrap_or_default());
        let _ = w.eval(js);
        return Ok("focused".into());
    }
    let win = tauri::WebviewWindowBuilder::new(
        &app,
        EPIC_BROWSER_LABEL,
        tauri::WebviewUrl::External(parsed),
    )
    .title("Epic 领取 · AI 魔方")
    .inner_size(1120.0, 780.0)
    .build()
    .map_err(|e| format!("打开内嵌浏览器失败：{e}"))?;
    let _ = win.set_focus();
    // 轮询线程：给结账页注入自动领取脚本，并把 URL hash 里的结果发事件给主窗口。
    // 每 2 秒一轮、最多约 200 秒；窗口被用户关了就静默结束。
    let handle = app.clone();
    let checkout_url = url.clone();
    let game_title = title.clone();
    std::thread::spawn(move || {
        let mut injected_for = String::new();
        let mut clicked_reported = false;
        for _ in 0..100 {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let Some(w) = handle.get_webview_window(EPIC_BROWSER_LABEL) else {
                return;
            };
            // 注意：WebviewWindow::url() 返回 Result<Url>（本版 Tauri），不是 Url
            let Ok(cur) = w.url() else { continue; };
            let cur_str = cur.as_str().to_string();
            // 登录页：内嵌浏览器里没登录 Epic，用户需在窗口内登录
            if cur.path().contains("/login") {
                let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
                    "outcome": "login", "title": game_title, "checkoutUrl": checkout_url,
                }));
                return;
            }
            // 下单后跳到确认页：算领取成功
            if clicked_reported && (cur.path().contains("confirmation") || cur.path().contains("thank-you")) {
                let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
                    "outcome": "claimed", "title": game_title, "checkoutUrl": checkout_url,
                }));
                return;
            }
            // 注入脚本写进 hash 的结果
            if let Some(frag) = cur.fragment() {
                if let Some(state) = frag.strip_prefix("epic-claim=") {
                    match state {
                        "claimed" | "challenge" | "login" | "needs-manual" => {
                            let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
                                "outcome": state, "title": game_title, "checkoutUrl": checkout_url,
                            }));
                            return;
                        }
                        "clicked" => {
                            if !clicked_reported {
                                clicked_reported = true;
                                let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
                                    "outcome": "clicked", "title": game_title, "checkoutUrl": checkout_url,
                                }));
                            }
                        }
                        _ => {}
                    }
                }
            }
            // 结账页：注入一次自动领取脚本（换了 URL 就再注入一次）
            if cur.path().contains("/store/purchase") && injected_for != cur_str {
                let _ = w.eval(AUTO_CLAIM_JS);
                injected_for = cur_str;
            }
        }
        // 200 秒还没等到终端结果
        let _ = handle.emit(EPIC_BROWSER_EVENT, serde_json::json!({
            "outcome": "timeout", "title": game_title, "checkoutUrl": checkout_url,
        }));
    });
    Ok("opened".into())
}


/// 签到一键登录抓凭据（v0.1.637）：无痕内嵌窗口开平台官方登录页，用户自己
/// 输账号密码，轮询 cookies_for_url（含 HttpOnly），目标 cookie 出现后只把
/// 凭据经事件发给主窗口并关窗。平台配置硬编码在此（域名白名单），前端只传
/// 平台 id，不能借此开任意站点/读任意 cookie。凭据不写日志。
const CHECKIN_LOGIN_LABEL: &str = "checkin-login";
const CHECKIN_LOGIN_EVENT: &str = "checkin-login-captured";
static CHECKIN_LOGIN_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

struct CheckinLoginCfg {
    title: &'static str,
    login_url: &'static str,
    cookie_url: &'static str,
    /// cookie 可能按 Path 下发，逐个地址探测（643：天翼根路径落应用广场读不到）
    cookie_urls: &'static [&'static str],
    /// cookie 抓不到时读 localStorage 的键（注入脚本桥接回 acm_ls_capture cookie）
    storage_keys: &'static [&'static str],
    mode_whole: bool,
    cookie_names: &'static [&'static str],
    /// 旧版带前缀的 token cookie 名后缀（如 <前缀>raccoon_token）
    cookie_name_suffixes: &'static [&'static str],
    /// 凭据只在当前页路径命中其一后才抓（防登录页游客 token 抢先关窗）
    success_path_prefixes: &'static [&'static str],
    required_any: &'static [&'static str],
    /// whole 模式必须全部包含才抓（DuMate 半套 cookie 会验证失败）
    required_all: &'static [&'static str],
    allowed_hosts: &'static [&'static str],
}

fn checkin_login_cfg(platform: &str) -> Option<CheckinLoginCfg> {
    Some(match platform {
        "doubao" => CheckinLoginCfg { title: "豆包登录 · AI 魔方", login_url: "https://www.doubao.com/chat/", cookie_url: "https://www.doubao.com/chat/", cookie_urls: &["https://www.doubao.com/", "https://www.doubao.com/chat/", "https://doubao.com/", "https://www.doubao.com/passport/", "https://passport.bytedance.com/", "https://www.bytedance.com/", "https://zijieapi.com/"], storage_keys: &[], mode_whole: true, cookie_names: &[], cookie_name_suffixes: &[], success_path_prefixes: &[], required_any: &["sessionid", "sessionid_ss", "sid_tt", "sid_guard", "uid_tt", "uid_tt_ss"], required_all: &[], allowed_hosts: &["doubao.com", "bytedance.com", "zijieapi.com", "feishu.cn", "larksuite.com", "snssdk.com"] },
        "xiaohuanxiong" => CheckinLoginCfg { title: "商汤小浣熊登录 · AI 魔方", login_url: "https://xiaohuanxiong.com/login?product_code=work&redirect_url=%2Fwork%2Fhome", cookie_url: "https://xiaohuanxiong.com/work/home", cookie_urls: &["https://xiaohuanxiong.com/", "https://xiaohuanxiong.com/login?product_code=work&redirect_url=%2Fwork%2Fhome", "https://xiaohuanxiong.com/work/home"], storage_keys: &[], mode_whole: false, cookie_names: &["xhx_token", "raccoon_token"], cookie_name_suffixes: &["raccoon_token"], success_path_prefixes: &["/work"], required_any: &[], required_all: &[], allowed_hosts: &["xiaohuanxiong.com", "sensetime.com", "weixin.qq.com", "qq.com"] },
        "teleagent" => CheckinLoginCfg { title: "天翼 AI 登录 · AI 魔方", login_url: "https://agent.teleai.com.cn/meter/teleagent-login/login", cookie_url: "https://agent.teleai.com.cn/teleagent", cookie_urls: &["https://agent.teleai.com.cn/", "https://agent.teleai.com.cn/teleagent", "https://agent.teleai.com.cn/meter/teleagent-login/login"], storage_keys: &["user_token", "sso_token", "console_token"], mode_whole: false, cookie_names: &["operationToken", "operToken", "x-token", "X-Token"], cookie_name_suffixes: &[], success_path_prefixes: &[], required_any: &[], required_all: &[], allowed_hosts: &["teleai.com.cn", "189.cn", "chinatelecom.com.cn"] },
        "lingxi" => CheckinLoginCfg { title: "WPS 灵犀登录 · AI 魔方", login_url: "https://lingxi.kdocs.cn/", cookie_url: "https://lingxi.kdocs.cn/", cookie_urls: &["https://lingxi.kdocs.cn/", "https://lingxi.wps.cn/", "https://www.wps.cn/", "https://www.kdocs.cn/", "https://account.wps.cn/", "https://kdocs.cn/", "https://wps.cn/", "https://lingxi.kdocs.cn/api/public/v1/tasks"], storage_keys: &[], mode_whole: true, cookie_names: &[], cookie_name_suffixes: &[], success_path_prefixes: &[], required_any: &["wps_sid", "kso_sid"], required_all: &[], allowed_hosts: &["kdocs.cn", "wps.cn", "wps.com", "kingsoft.com"] },
        "dumate" => CheckinLoginCfg { title: "百度 DuMate 登录 · AI 魔方", login_url: "https://console.bce.baidu.com/", cookie_url: "https://console.bce.baidu.com/", cookie_urls: &["https://console.bce.baidu.com/", "https://bce.baidu.com/", "https://console.bce.baidu.com/api/dumate/points/loginBonusInfo", "https://passport.baidu.com/", "https://www.baidu.com/"], storage_keys: &[], mode_whole: true, cookie_names: &[], cookie_name_suffixes: &[], success_path_prefixes: &[], required_any: &["bce-sessionid", "bce-session", "SIGNIN_UC", "bce-login-display-name"], required_all: &["bce-user-info"], allowed_hosts: &["baidu.com"] },
        _ => return None,
    })
}

fn host_allowed(host: &str, allowed: &[&str]) -> bool {
    allowed.iter().any(|d| host == *d || host.ends_with(&format!(".{d}")))
}

fn percent_decode(v: &str) -> String {
    let bytes = v.as_bytes();
    let mut out: Vec<u8> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&v[i + 1..i + 3], 16) {
                out.push(b); i += 3; continue;
            }
        }
        out.push(bytes[i]); i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 692 系统钥匙串密码窗根因：WPS 灵犀登录页会把 WebCrypto 密钥存进
/// IndexedDB，WebKit 用钥匙串里的「<App> WebCrypto Master Key」包裹它。
/// 此前登录窗 incognito 无痕存储，关窗即丢弃 IndexedDB，每次登录页面都
/// 重新生成并存密钥、每次都要读钥匙串主密钥，于是每次弹系统密码窗
/// （App 自身不把密钥存 IndexedDB，设备密钥材料在 localStorage）。
/// 正当解法：macOS 登录/授权窗改用每平台专用的持久 WKWebsiteDataStore
/// （data_store_identifier，macOS 14+），IndexedDB 跨登录保留、页面复用
/// 已存密钥不再反复包裹；开窗先清 cookie 再导航登录页，保住多账号
/// 每次重新登录。非 macOS 无此钥匙串机制，保持 incognito。
fn login_data_store_id(key: &str) -> [u8; 16] {
    match key {
        "lingxi" => *b"acm-login-lingxi",
        "doubao" => *b"acm-login-doubao",
        "dumate" => *b"acm-login-dumate",
        "teleagent" => *b"acm-login-teleag",
        "xiaohuanxiong" => *b"acm-login-xhx\0\0\0",
        "oauth" => *b"acm-oauth-marvis",
        _ => *b"acm-login-other\0",
    }
}

/// 700 多账号隔离：692 每平台一个持久 store 只清 cookie、不清
/// localStorage/IndexedDB，小浣熊页面登录态在 localStorage（697 实证），
/// 第二个账号开登录窗被上个账号 localStorage 自动登录带进去、只能登
/// 一个账号；领取窗同 store 残留旧 token 还会被当新凭据回存串号。
/// 改每账号独立持久 store：标识由平台+账号稳定槽位（账户池账号 id，
/// 新账号登录用前端生成的新槽位、捕获后绑定到账号）确定性哈希，
/// 同账号重启后同一 store、不同账号互不覆盖。持久性不变（IndexedDB
/// 跨登录保留），只是粒度从平台改账号，钥匙串窗不复发；灵犀例外保留
/// 692 平台 store（其 WebCrypto 密钥已在该 store 的 IndexedDB 里，
/// 换新 store 会让页面重新生成密钥、有再弹钥匙串窗的风险），灵犀靠
/// 开窗清 cookie+初始化脚本清 localStorage/sessionStorage 隔离登录态，
/// IndexedDB 不动。macOS<14 无 data_store_identifier API（wry 回落
/// 默认持久 store），等价隔离靠清 cookie+清存储脚本+注入；非 macOS
/// 桌面保持 incognito 每窗隔离。
fn account_data_store_id(platform: &str, slot: &str) -> [u8; 16] {
    // 双路 FNV-1a 64（不同偏移基）拼 16 字节，确定性、无需外部 crate
    let seed = format!("acm-acct:{platform}:{slot}");
    let mut out = [0u8; 16];
    for (half, basis) in [(0usize, 0xcbf29ce484222325u64), (1usize, 0x84222325cbf29ce4u64)] {
        let mut h = basis;
        for b in seed.bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        out[half * 8..half * 8 + 8].copy_from_slice(&h.to_be_bytes());
    }
    out
}

/// 登录窗开窗清存储脚本（700）：只清 localStorage/sessionStorage，
/// 不碰 IndexedDB（灵犀 WebCrypto 密钥在里面，清了会再弹钥匙串窗）。
/// 每窗只清一次（sessionStorage 标记），登录流程中途写的状态不被
/// 后续导航的初始化脚本反复清掉。
const LOGIN_CLEAR_STORAGE_SCRIPT: &str = "(function(){try{if(sessionStorage.getItem('acm_login_cleared'))return;try{localStorage.clear();}catch(e){}try{sessionStorage.clear();}catch(e){}sessionStorage.setItem('acm_login_cleared','1');}catch(e){}})();";

/// 清掉登录窗专用存储里的全部 cookie（只清 cookie，IndexedDB 保留），
/// 保证每次打开都是重新登录、多账号互不串号。须在非主线程调用
/// （cookies() 走主线程派发），调用方放在轮询线程开头。
fn clear_login_cookies(win: &tauri::WebviewWindow) {
    if let Ok(cookies) = win.cookies() {
        for cookie in cookies {
            let _ = win.delete_cookie(cookie);
        }
    }
}

#[tauri::command]
fn open_checkin_login(app: tauri::AppHandle, platform: String, account_slot: Option<String>) -> Result<String, String> {
    let cfg = checkin_login_cfg(&platform).ok_or("该平台不支持登录获取")?;
    let gen = CHECKIN_LOGIN_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    // 684：旧登录窗关闭是异步的（或被用户切到后台未关），固定 label 立刻
    // 重建会报 "a webview with label `checkin-login` already exists" 且再也
    // 打不开。关掉所有旧登录窗，新窗用带代次的唯一 label，互不阻塞。
    for (label, w) in app.webview_windows() {
        if label.starts_with(CHECKIN_LOGIN_LABEL) { let _ = w.close(); }
    }
    let win_label = format!("{CHECKIN_LOGIN_LABEL}-{gen}");
    let parsed: tauri::Url = cfg.login_url.parse().map_err(|_| "登录地址不正确".to_string())?;
    let allowed: Vec<String> = cfg.allowed_hosts.iter().map(|s| s.to_string()).collect();
    // 680：DuMate（百度云控制台）登录页是宽版双栏，右侧扫码区在 1080 窗宽
    // 下被裁切看不到；该平台开 1320 宽并设最小尺寸，其余平台保持原尺寸。
    // 全部登录窗居中打开并允许 Cmd/Ctrl +/- 缩放，页面再宽也能缩完整。
    let (win_w, win_h, min_w, min_h) = if platform == "dumate" {
        (1320.0, 840.0, 1180.0, 700.0)
    } else {
        (1080.0, 760.0, 880.0, 600.0)
    };
    // 692：先开空白页，轮询线程清完 cookie 再导航登录页，避免持久存储里
    // 上个账号的会话被页面自动登录带进去。parsed 在线程里由 login_url 重解析。
    let _ = parsed;
    let blank: tauri::Url = "about:blank".parse().map_err(|_| "登录地址不正确".to_string())?;
    let mut builder = tauri::WebviewWindowBuilder::new(&app, &win_label, tauri::WebviewUrl::External(blank))
        .initialization_script(LOGIN_CLEAR_STORAGE_SCRIPT)
        .title(cfg.title)
        .inner_size(win_w, win_h)
        .min_inner_size(min_w, min_h)
        .center()
        .zoom_hotkeys_enabled(true)
            .on_navigation(move |url| {
            url.as_str() == "about:blank"
                || (url.scheme() == "https"
                && url.host_str().map(|h| allowed.iter().any(|d| h == d || h.ends_with(&format!(".{d}")))).unwrap_or(false))
        });
    #[cfg(target_os = "macos")]
    {
        // 700：有账号槽位且非灵犀 → 每账号独立持久 store；灵犀/无槽位
        // 保留 692 每平台 store（理由见 account_data_store_id 注释）
        let slot = account_slot.as_deref().map(str::trim).filter(|v| !v.is_empty());
        builder = builder.data_store_identifier(match slot {
            Some(slot) if platform != "lingxi" => account_data_store_id(&platform, slot),
            _ => login_data_store_id(&platform),
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = &account_slot;
        builder = builder.incognito(true);
    }
    let win = builder
        .build()
        .map_err(|e| format!("打开登录窗口失败：{e}"))?;
    let _ = win.set_focus();
    let handle = app.clone();
    std::thread::spawn(move || {
        let probe_urls: Vec<tauri::Url> = cfg.cookie_urls.iter()
            .filter_map(|u| u.parse::<tauri::Url>().ok()).collect();
        let login_parsed: Option<tauri::Url> = cfg.login_url.parse().ok();
        // 692：清 cookie（保留 IndexedDB）后才进登录页
        if let Some(w) = handle.get_webview_window(&win_label) {
            clear_login_cookies(&w);
            if let Some(u) = login_parsed.clone() {
                let _ = w.navigate(u);
            }
        }
        let mut last_path = String::new();
        let mut seen_names: Vec<String> = Vec::new();
        // 689 游客基线门：DuMate 的 bce-user-info（csrftoken）与灵犀 kso_sid
        // 在未登录时就会下发，旧逻辑一开窗就满足 required、抢先关窗抓到游客
        // cookie，验证必失败。记录开窗基线里 required cookie 的值，捕获必须
        // 等登录后这些值变化（会话轮换）或新出现；基线本就不满足的平台不受影响。
        let mut baseline: Option<Vec<(String, String)>> = None;
        let mut stable_ticks = 0u32;
        let mut navigated = false;
        // 690 关窗恢复：每轮留最后一份整罐快照，用户登录成功后关窗时
        // 无痕存储随窗消失、探不到了，用快照整罐交前端验证裁决，不白扫。
        let mut last_pairs: Vec<(String, String)> = Vec::new();
        let fail_msg = |last_path: &str, seen: &[String]| -> String {
            let where_ = if last_path.is_empty() { "登录页".to_string() } else { format!("停在 {last_path}") };
            let names = if seen.is_empty() { "还没读到任何登录 Cookie".to_string() }
                else { format!("只读到 Cookie：{}", seen.join("、")) };
            format!("未抓到凭据（{where_}，{names}）。请确认已登录成功并进入应用内页后稍等自动抓取，或按使用说明粘贴凭据兜底")
        };
        // 最多等 5 分钟；用户关窗即明示失败原因
        for tick in 0..300u32 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if CHECKIN_LOGIN_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen { return; }
            let Some(w) = handle.get_webview_window(&win_label) else {
                if let Some(main) = handle.get_webview_window("main") {
                    // 690：已登录证据（uid 出现，或整罐相对游客基线新增了
                    // cookie 名）时关窗不算失败——最后快照整罐发出，前端
                    // 调验证接口裁决；没登录就关窗仍明示失败原因。
                    let logged_evidence = cfg.mode_whole && !last_pairs.is_empty() && (
                        last_pairs.iter().any(|(n, _)| n == "uid")
                        || baseline.as_ref().map(|base| last_pairs.iter().any(|(n, _)| {
                            n != "acm_doc_cookie" && n != "acm_ls_capture" && n != "acm_capture_now"
                                && !base.iter().any(|(bn, _)| bn == n)
                        })).unwrap_or(false));
                    if logged_evidence {
                        let cred = last_pairs.iter()
                            .filter(|(n, _)| n != "acm_ls_capture" && n != "acm_doc_cookie" && n != "acm_capture_now")
                            .map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; ");
                        let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                            "platform": platform, "outcome": "captured", "credential": cred,
                        }));
                    } else {
                        let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                            "platform": platform, "outcome": "closed",
                            "message": format!("登录窗口已关闭，{}", fail_msg(&last_path, &seen_names)),
                        }));
                    }
                }
                return;
            };
            // 当前页 + 配置探测地址一起读（cookie 可能按 Path 下发）
            let mut urls = probe_urls.clone();
            let mut cur_path = String::new();
            if let Ok(cur) = w.url() {
                last_path = format!("{}{}", cur.host_str().unwrap_or(""), cur.path());
                cur_path = cur.path().to_string();
                if cur.scheme() == "https" { urls.push(cur); }
            }
            let mut pairs: Vec<(String, String)> = Vec::new();
            // 690 根因：wry macOS cookies_for_url 只精确匹配 host，父域
            // cookie（wps_sid 在 .wps.cn/.kdocs.cn、bce-sessionid 在
            // .baidu.com）永远探不到，document.cookie 又读不到 HttpOnly，
            // 登录成功也抓不到。改先 cookies() 全量读（含 HttpOnly），
            // 按平台白名单域过滤；cookies_for_url 作补充合并。
            if let Ok(all) = w.cookies() {
                // 同名 cookie 可能同时有父域会话版（.kdocs.cn 的 kso_sid）
                // 与子域游客版，按域长升序先父域后子域去重，父域优先。
                let mut jar: Vec<(String, String, String)> = Vec::new();
                for c in all.iter() {
                    let (n, v) = (c.name().to_string(), c.value().to_string());
                    if v.is_empty() { continue; }
                    let dom = c.domain().unwrap_or("").trim_start_matches('.').to_string();
                    if !dom.is_empty() && !host_allowed(&dom, cfg.allowed_hosts) { continue; }
                    jar.push((n, v, dom));
                }
                jar.sort_by_key(|(_, _, dom)| dom.len());
                for (n, v, _) in jar {
                    if !seen_names.contains(&n) && n != "acm_ls_capture" && n != "acm_doc_cookie" && n != "acm_capture_now" { seen_names.push(n.clone()); }
                    if !pairs.iter().any(|(pn, _)| *pn == n) { pairs.push((n, v)); }
                }
            }
            for u in &urls {
                if let Ok(cookies) = w.cookies_for_url(u.clone()) {
                    for c in cookies.iter() {
                        let (n, v) = (c.name().to_string(), c.value().to_string());
                        if v.is_empty() { continue; }
                        if !seen_names.contains(&n) && n != "acm_ls_capture" && n != "acm_doc_cookie" { seen_names.push(n.clone()); }
                        if !pairs.iter().any(|(pn, _)| *pn == n) { pairs.push((n, v)); }
                    }
                }
            }
            // document.cookie 桥接：绕 cookies_for_url 域名/Path 过滤（非 HttpOnly 部分）
            if tick % 2 == 1 {
                let _ = w.eval("(function(){try{if(document.cookie)document.cookie='acm_doc_cookie='+encodeURIComponent(document.cookie)+'; path=/';}catch(e){}})()");
            }
            if let Some((_, bridge)) = pairs.iter().find(|(n, _)| n == "acm_doc_cookie").cloned() {
                let decoded = percent_decode(&bridge);
                for part in decoded.split(';') {
                    if let Some((n, v)) = part.trim().split_once('=') {
                        if !v.is_empty() && !pairs.iter().any(|(pn, _)| pn == n) {
                            if !seen_names.contains(&n.to_string()) { seen_names.push(n.to_string()); }
                            pairs.push((n.to_string(), v.to_string()));
                        }
                    }
                }
            }
            if !pairs.is_empty() { last_pairs = pairs.clone(); }
            // 690 窗内恢复按钮：自动抓取没触发时用户点它，整罐立刻交验证，
            // 不用关窗重扫。按钮只写标记 cookie，轮询读到即抓。
            if cfg.mode_whole && tick % 3 == 0 {
                let _ = w.eval("(function(){try{if(document.getElementById('acm-capture-btn'))return;var b=document.createElement('button');b.id='acm-capture-btn';b.textContent='已登录，抓取凭据';b.style.cssText='position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:10px 16px;border:0;border-radius:999px;background:#6d28d9;color:#fff;font-size:14px;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.25)';b.onclick=function(){document.cookie='acm_capture_now=1;path=/';b.textContent='抓取中…'};(document.body||document.documentElement).appendChild(b)}catch(e){}})();");
            }
            // localStorage 兜底：注入脚本把 token 写进 acm_ls_capture cookie 桥接回传
            if !cfg.storage_keys.is_empty() && tick % 3 == 2 {
                let keys = cfg.storage_keys.iter().map(|k| format!("'{k}'")).collect::<Vec<_>>().join(",");
                let js = format!(
                    "(function(){{try{{var ks=[{keys}];for(var i=0;i<ks.length;i++){{var v=localStorage.getItem(ks[i]);if(v){{document.cookie='acm_ls_capture='+encodeURIComponent(v)+'; path=/';break;}}}}}}catch(e){{}}}})()"
                );
                let _ = w.eval(&js);
            }
            let credential: Option<String> = if cfg.mode_whole {
                if (cfg.required_any.is_empty() || cfg.required_any.iter().any(|n| pairs.iter().any(|(name, _)| name == n)))
                    && cfg.required_all.iter().all(|n| pairs.iter().any(|(name, _)| name == n)) {
                    Some(pairs.iter().filter(|(n, _)| n != "acm_ls_capture" && n != "acm_doc_cookie")
                        .map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; "))
                } else { None }
            } else {
                cfg.cookie_names.iter().find_map(|n| pairs.iter().find(|(name, _)| name == n).map(|(_, v)| v.clone()))
                    .or_else(|| cfg.cookie_name_suffixes.iter().find_map(|suffix| pairs.iter().find(|(name, _)| name.ends_with(suffix)).map(|(_, v)| v.clone())))
                    .or_else(|| pairs.iter().find(|(name, _)| name == "acm_ls_capture").map(|(_, v)| percent_decode(v)))
            };
            if baseline.is_none() && tick >= 2 {
                baseline = Some(pairs.clone());
            }
            let credential = credential.filter(|_| {
                if !cfg.mode_whole { return true; }
                let Some(base) = &baseline else { return false; };
                let required: Vec<&str> = cfg.required_any.iter().chain(cfg.required_all.iter()).copied().collect();
                if required.is_empty() { return true; }
                // 基线时 required 就已满足 = 游客 cookie 抢先，必须等值变化
                let base_satisfied = (cfg.required_any.is_empty() || cfg.required_any.iter().any(|n| base.iter().any(|(name, _)| name == n)))
                    && cfg.required_all.iter().all(|n| base.iter().any(|(name, _)| name == n));
                if !base_satisfied { return true; }
                let changed = required.iter().any(|n| {
                    let cur = pairs.iter().find(|(name, _)| name == n).map(|(_, v)| v);
                    let old = base.iter().find(|(name, _)| name == n).map(|(_, v)| v);
                    cur.is_some() && cur != old
                });
                if tick >= 90 { return true; } // 兜底：基线抓晚了也不能卡满 5 分钟
                if changed { stable_ticks += 1; } else { stable_ticks = 0; }
                // 值变化后再稳定 2 秒抓，避免登录跳转中途的半套 cookie
                stable_ticks >= 2
            });
            // 682 小浣熊：登录页先有游客 token，只认 cookie 会在微信扫码前抢先
            // 关窗且验证不过；等扫码后跳回 /work 工作台才算抓到。
            let credential = if cfg.success_path_prefixes.is_empty()
                || cfg.success_path_prefixes.iter().any(|prefix| cur_path.starts_with(prefix)) {
                credential
            } else { None };
            // 690：用户点了窗内「已登录，抓取凭据」——整罐立刻发出交前端
            // 验证接口裁决，不再等 required cookie 出现。
            let credential = if cfg.mode_whole && pairs.iter().any(|(n, _)| n == "acm_capture_now") {
                Some(pairs.iter().filter(|(n, _)| n != "acm_ls_capture" && n != "acm_doc_cookie" && n != "acm_capture_now")
                    .map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; "))
            } else { credential };
            if let Some(cred) = credential {
                if let Some(main) = handle.get_webview_window("main") {
                    let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                        "platform": platform, "outcome": "captured", "credential": cred,
                    }));
                }
                let _ = w.close();
                return;
            }
            // 落错页（如天翼应用广场）久等无凭据：自动导航回登录入口换票一次
            if platform == "teleagent" && !navigated && tick >= 10 {
                if let (Ok(cur), Some(login)) = (w.url(), login_parsed.clone()) {
                    if cur.path() != login.path() && !seen_names.is_empty() {
                        navigated = true;
                        let _ = w.navigate(login);
                    }
                }
            }
        }
        if let Some(w) = handle.get_webview_window(&win_label) { let _ = w.close(); }
        if let Some(main) = handle.get_webview_window("main") {
            // 690：超时同关窗恢复——有已登录证据就整罐交前端验证裁决
            let logged_evidence = cfg.mode_whole && !last_pairs.is_empty() && (
                last_pairs.iter().any(|(n, _)| n == "uid")
                || baseline.as_ref().map(|base| last_pairs.iter().any(|(n, _)| {
                    n != "acm_doc_cookie" && n != "acm_ls_capture" && n != "acm_capture_now"
                        && !base.iter().any(|(bn, _)| bn == n)
                })).unwrap_or(false));
            if logged_evidence {
                let cred = last_pairs.iter()
                    .filter(|(n, _)| n != "acm_ls_capture" && n != "acm_doc_cookie" && n != "acm_capture_now")
                    .map(|(n, v)| format!("{n}={v}")).collect::<Vec<_>>().join("; ");
                let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                    "platform": platform, "outcome": "captured", "credential": cred,
                }));
            } else {
                let _ = main.emit(CHECKIN_LOGIN_EVENT, serde_json::json!({
                    "platform": platform, "outcome": "timeout",
                    "message": format!("登录超时（5 分钟），{}", fail_msg(&last_path, &seen_names)),
                }));
            }
        }
    });
    Ok("opened".into())
}



/// 695 小浣熊一键手动领取窗：每日 300 改手动滑块领取，滑块由用户本人过。
/// 打开该账号已登录的小浣熊工作台：先清 cookie（逐账号隔离、防串号），
/// 再注入池里该账号的登录 cookie（只认 xhx_token / *raccoon_token，
/// 域名写死 xiaohuanxiong.com，前端不能借此开任意站/种任意 cookie），
/// 导航工作台，用户点「领取积分」过滑块。前端轮询状态接口检测到账后
/// 调 close_xhx_manual_claim 关窗；用户自己关窗/10 分钟超时经事件回报，
/// 前端最后一查定性，关窗未领不误报。凭据不写日志。
const XHX_MANUAL_LABEL: &str = "xhx-manual-claim";
const XHX_MANUAL_EVENT: &str = "xhx-manual-claim-closed";
static XHX_MANUAL_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[derive(serde::Deserialize)]
struct XhxManualCookie {
    name: String,
    value: String,
}

#[tauri::command]
fn open_xhx_manual_claim(app: tauri::AppHandle, label: String, cookies: Vec<XhxManualCookie>, account_slot: Option<String>) -> Result<String, String> {
    if cookies.is_empty() || cookies.iter().any(|c| {
        !(c.name == "xhx_token" || c.name.ends_with("raccoon_token"))
            || c.value.is_empty()
            || c.value.chars().any(|ch| ch == ';' || ch.is_whitespace() || ch.is_control())
    }) {
        return Err("小浣熊登录凭据不合法，请在账户池重新登录后再领取".into());
    }
    let gen = XHX_MANUAL_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    for (win_label, w) in app.webview_windows() {
        if win_label.starts_with(XHX_MANUAL_LABEL) { let _ = w.close(); }
    }
    let win_label = format!("{XHX_MANUAL_LABEL}-{gen}");
    let allowed: Vec<String> = ["xiaohuanxiong.com", "sensetime.com", "weixin.qq.com", "qq.com", "aliyun.com", "aliyuncs.com", "alicdn.com"]
        .iter().map(|s| s.to_string()).collect();
    // 697：695 只种 HttpOnly cookie，页面 JS 读不到 token 仍显示未登录
    // 要扫码。初始化脚本在页面 JS 前把 token 写进 localStorage/
    // sessionStorage/document.cookie 常见键名（网页端以 Bearer 调接口），
    // 首次注入先清旧账号存储逐账号隔离；探针 cookie 回报是否仍未登录。
    // 699：领取无直达 URL，开窗自动点「领取积分」直达滑块（滑块本人过），
    // 游客态不点、回报 guest 明示凭据失效。
    let token_json = serde_json::to_string(&cookies[0].value).unwrap_or_else(|_| "\"\"".into());
    let init_script = format!(
        "(function(){{try{{if(!/(^|\\.)xiaohuanxiong\\.com$/.test(location.hostname))return;\
         var t={token_json};var flag='acm_xhx_injected';\
         if(sessionStorage.getItem(flag)!==t){{try{{localStorage.clear();}}catch(e){{}}\
         sessionStorage.setItem(flag,t);}}\
         var ks=['xhx_token','raccoon_token','token','access_token','accessToken','auth_token','Authorization'];\
         for(var i=0;i<ks.length;i++){{try{{localStorage.setItem(ks[i],t);sessionStorage.setItem(ks[i],t);}}catch(e){{}}}}\
         try{{document.cookie='xhx_token='+t+'; Path=/; Secure; SameSite=Lax';}}catch(e){{}}\
         var tries=0;var iv=setInterval(function(){{try{{tries++;\
         var tx=(document.body&&document.body.innerText)||'';\
         var guest=/注册\\/登录/.test(tx)&&!/领取积分|积分余额|退出登录/.test(tx);\
         if(guest){{document.cookie='acm_xhx_probe=guest; Path=/; Secure; SameSite=Lax';clearInterval(iv);return;}}\
         var els=document.querySelectorAll('button,a,[role=button]');\
         for(var j=0;j<els.length;j++){{var et=(els[j].innerText||'').trim();\
         if(et==='领取积分'||et==='立即领取'){{els[j].click();\
         document.cookie='acm_xhx_probe=logged; Path=/; Secure; SameSite=Lax';clearInterval(iv);return;}}}}\
         if(tries>20)clearInterval(iv);}}catch(e){{}}}},1000);\
         }}catch(e){{}}}})();"
    );
    let blank: tauri::Url = "about:blank".parse().map_err(|_| "领取地址不正确".to_string())?;
    let mut builder = tauri::WebviewWindowBuilder::new(&app, &win_label, tauri::WebviewUrl::External(blank))
        .initialization_script(&init_script)
        .title(format!("商汤小浣熊领取 · {label}"))
        .inner_size(1180.0, 820.0)
        .min_inner_size(880.0, 600.0)
        .center()
        .zoom_hotkeys_enabled(true)
        .on_navigation(move |url| {
            url.as_str() == "about:blank"
                || (url.scheme() == "https"
                    && url.host_str().map(|h| allowed.iter().any(|d| h == d || h.ends_with(&format!(".{d}")))).unwrap_or(false))
        });
    #[cfg(target_os = "macos")]
    {
        // 700：领取窗与该账号登录窗同一独立 store，逐账号互不踢；
        // 无槽位（旧前端）回落 692 平台 store
        let slot = account_slot.as_deref().map(str::trim).filter(|v| !v.is_empty());
        builder = builder.data_store_identifier(match slot {
            Some(slot) => account_data_store_id("xiaohuanxiong", slot),
            None => login_data_store_id("xiaohuanxiong"),
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = &account_slot;
        builder = builder.incognito(true);
    }
    let win = builder.build().map_err(|e| format!("打开领取窗口失败：{e}"))?;
    let _ = win.set_focus();
    let handle = app.clone();
    std::thread::spawn(move || {
        // 清旧 cookie 后注入本账号登录 cookie，回读确认生效再进工作台
        // （逐账号隔离；697 cookie 非 HttpOnly，页面 JS 要读 token）
        if let Some(w) = handle.get_webview_window(&win_label) {
            clear_login_cookies(&w);
            for c in &cookies {
                let cookie = tauri::webview::Cookie::build((c.name.clone(), c.value.clone()))
                    .domain("xiaohuanxiong.com")
                    .path("/")
                    .secure(true)
                    .http_only(false)
                    .build();
                let _ = w.set_cookie(cookie);
            }
            // set_cookie 在 WKWebView 异步落盘，导航抢先会以游客态加载
            for _ in 0..30u32 {
                let ok = w.cookies().map(|cs| cs.iter().any(|c| {
                    (c.name() == "xhx_token" || c.name().ends_with("raccoon_token"))
                        && c.value() == cookies[0].value
                })).unwrap_or(false);
                if ok { break; }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            if let Ok(u) = "https://xiaohuanxiong.com/work/home".parse::<tauri::Url>() {
                let _ = w.navigate(u);
            }
        }
        // 最多等 10 分钟；轮询探针/新 token，关窗/超时回报前端定性。
        // 697 兜底：窗内扫码登录后 token 变化，关窗事件带新凭据回存池。
        let injected = cookies[0].value.clone();
        let mut fresh_cred: Option<String> = None;
        let mut guest_sent = false;
        for _ in 0..600u32 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if XHX_MANUAL_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen { return; }
            let Some(w) = handle.get_webview_window(&win_label) else {
                if let Some(main) = handle.get_webview_window("main") {
                    let _ = main.emit(XHX_MANUAL_EVENT, serde_json::json!({
                        "outcome": "closed", "credential": fresh_cred,
                    }));
                }
                return;
            };
            if let Ok(cs) = w.cookies() {
                for c in &cs {
                    if c.name() == "acm_xhx_probe" && c.value() == "guest" && !guest_sent {
                        guest_sent = true;
                        if let Some(main) = handle.get_webview_window("main") {
                            let _ = main.emit(XHX_MANUAL_EVENT, serde_json::json!({ "outcome": "guest" }));
                        }
                    }
                    if (c.name() == "xhx_token" || c.name().ends_with("raccoon_token"))
                        && !c.value().is_empty() && c.value() != injected {
                        fresh_cred = Some(format!("{}={}", c.name(), c.value()));
                    }
                }
            }
        }
        if let Some(w) = handle.get_webview_window(&win_label) { let _ = w.close(); }
        if let Some(main) = handle.get_webview_window("main") {
            let _ = main.emit(XHX_MANUAL_EVENT, serde_json::json!({
                "outcome": "timeout", "credential": fresh_cred,
            }));
        }
    });
    Ok("opened".into())
}

#[tauri::command]
fn close_xhx_manual_claim(app: tauri::AppHandle) -> Result<String, String> {
    // 不推进代次：轮询线程发现窗没了回报 closed，前端队列靠它继续下一个
    for (win_label, w) in app.webview_windows() {
        if win_label.starts_with(XHX_MANUAL_LABEL) { let _ = w.close(); }
    }
    Ok("closed".into())
}


/// OAuth 回调拦截（v0.1.638 Marvis）：无痕窗口开 QQ/微信授权页，回调跳回
/// Marvis 域名时在导航前拦截并阻止（code 一次性，不能让服务端消费），
/// 把回调 URL 经事件发主窗口换 token。只允许写死的授权域与回调域。
const OAUTH_CAPTURE_LABEL: &str = "oauth-capture";
static OAUTH_CAPTURE_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[tauri::command]
fn open_oauth_capture(app: tauri::AppHandle, url: String, callback_host: String, callback_path: String, title: String) -> Result<String, String> {
    let parsed: tauri::Url = url.parse().map_err(|_| "授权地址不正确".to_string())?;
    let host = parsed.host_str().unwrap_or("");
    if parsed.scheme() != "https" || !matches!(host, "graph.qq.com" | "open.weixin.qq.com") {
        return Err("只允许 QQ/微信官方授权页".into());
    }
    if callback_host != "yybadaccess.3g.qq.com" || callback_path != "marvis_oauth" {
        return Err("回调地址不在白名单".into());
    }
    let gen = OAUTH_CAPTURE_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    if let Some(w) = app.get_webview_window(OAUTH_CAPTURE_LABEL) { let _ = w.close(); }
    let nav_app = app.clone();
    let cb_host = callback_host.clone();
    let cb_path = callback_path.clone();
    // 692：与签到登录窗同口径——macOS 专用持久 data store（IndexedDB 跨
    // 授权保留，避免页面反复存 WebCrypto 密钥弹钥匙串窗），先空白页清
    // cookie 再导航授权页；非 macOS 保持 incognito。
    let blank: tauri::Url = "about:blank".parse().map_err(|_| "授权地址不正确".to_string())?;
    let mut builder = tauri::WebviewWindowBuilder::new(&app, OAUTH_CAPTURE_LABEL, tauri::WebviewUrl::External(blank))
        .title(title)
        .inner_size(900.0, 720.0)
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Marvis/1.60.3300.408 Chrome/152.0.7977.130 Electron/44.7.0 Safari/537.36")
        .on_navigation(move |url| {
            if url.as_str() == "about:blank" { return true; }
            if url.scheme() != "https" { return false; }
            let h = url.host_str().unwrap_or("");
            if h == cb_host && url.path().contains(&cb_path) {
                if let Some(main) = nav_app.get_webview_window("main") {
                    let _ = main.emit("oauth-callback-captured", serde_json::json!({
                        "outcome": "ok", "url": url.to_string(),
                    }));
                }
                let close_app = nav_app.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(300));
                    if let Some(w) = close_app.get_webview_window(OAUTH_CAPTURE_LABEL) { let _ = w.close(); }
                });
                return false;
            }
            matches!(h, "graph.qq.com" | "open.weixin.qq.com")
                || h.ends_with(".qq.com") || h.ends_with(".weixin.qq.com")
        });
    #[cfg(target_os = "macos")]
    {
        builder = builder.data_store_identifier(login_data_store_id("oauth"));
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.incognito(true);
    }
    let win = builder
        .build()
        .map_err(|e| format!("打开授权窗口失败：{e}"))?;
    let _ = win.set_focus();
    let handle = app.clone();
    std::thread::spawn(move || {
        // 692：清 cookie（保留 IndexedDB）后才进授权页
        if let Some(w) = handle.get_webview_window(OAUTH_CAPTURE_LABEL) {
            clear_login_cookies(&w);
            let _ = w.navigate(parsed);
        }
        for _ in 0..300 {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if OAUTH_CAPTURE_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen { return; }
            if handle.get_webview_window(OAUTH_CAPTURE_LABEL).is_none() {
                // 正常拦截后也会关窗；前端已 resolve 时重复事件会被忽略（监听已解除）
                if let Some(main) = handle.get_webview_window("main") {
                    let _ = main.emit("oauth-callback-captured", serde_json::json!({
                        "outcome": "closed", "error": "授权窗口已关闭，可重试",
                    }));
                }
                return;
            }
        }
        if let Some(w) = handle.get_webview_window(OAUTH_CAPTURE_LABEL) { let _ = w.close(); }
    });
    Ok("opened".into())
}

/// 图标显示模式：both（Dock+菜单栏）/ dock（仅 Dock，关主窗即退出）/ menubar（仅菜单栏）
static ICON_MODE: OnceLock<std::sync::Mutex<String>> = OnceLock::new();

fn icon_mode() -> String {
    ICON_MODE
        .get_or_init(|| std::sync::Mutex::new("both".to_string()))
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "both".to_string())
}

fn set_icon_mode(mode: &str) {
    if let Ok(mut g) = ICON_MODE.get_or_init(|| std::sync::Mutex::new("both".to_string())).lock() {
        *g = mode.to_string();
    }
}

/// 迷你窗闲置自动关闭：代次（每次显示 +1，旧计时作废）/ 鼠标悬停中 / 已有交互
static MINI_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static MINI_HOVER: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static MINI_INTERACTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 迷你窗显示后启动闲置计时：无任何交互、且鼠标不在窗口上时，约 5 秒后自动隐藏。
/// 鼠标悬停会清零计时；一旦有交互（前端上报）本次显示不再自动关闭。
fn arm_mini_autohide(app: tauri::AppHandle) {
    use std::sync::atomic::Ordering;
    let gen = MINI_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    MINI_INTERACTED.store(false, Ordering::SeqCst);
    MINI_HOVER.store(false, Ordering::SeqCst);
    std::thread::spawn(move || {
        let mut idle_ms: u64 = 0;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(250));
            if MINI_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            if MINI_INTERACTED.load(Ordering::SeqCst) {
                return;
            }
            let Some(w) = app.get_webview_window(MINI_LABEL) else { return };
            if !w.is_visible().unwrap_or(false) {
                return;
            }
            if MINI_HOVER.load(Ordering::SeqCst) {
                idle_ms = 0;
                continue;
            }
            idle_ms += 250;
            if idle_ms >= 5000 {
                let _ = w.hide();
                return;
            }
        }
    });
}

/// 前端上报：鼠标是否悬停在迷你窗上
#[tauri::command]
fn mini_hover(inside: bool) {
    MINI_HOVER.store(inside, std::sync::atomic::Ordering::SeqCst);
}

/// 前端上报：用户在迷你窗内有操作（点击/按键），本次显示取消自动关闭
#[tauri::command]
fn mini_interacted() {
    MINI_INTERACTED.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// 前端下发图标显示模式：both / dock / menubar
#[tauri::command]
fn icon_display_apply(app: tauri::AppHandle, mode: String) {
    set_icon_mode(&mode);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_visible(mode != "dock");
    }
    #[cfg(target_os = "macos")]
    {
        let policy = if mode == "menubar" {
            tauri::ActivationPolicy::Accessory
        } else {
            tauri::ActivationPolicy::Regular
        };
        let _ = app.set_activation_policy(policy);
    }
}

// ===== 本地统一网关：OpenAI 兼容代理（仅监听 127.0.0.1，真实 Key 只存进程内存） =====
// 前端在保险箱解锁后把「模型 id → 上游账户列表」路由表下发到这里；本地工具（Cursor 等）
// 以 http://127.0.0.1:<port>/v1 + 网关令牌调用，按模型名路由到真实账户；
// 上游报错（401/403/429/5xx）或连接失败时自动换下一个账户重试（故障转移）。
// gateway_stop 会清掉路由与令牌；应用退出后内存路由自然消失，不落盘。

#[derive(serde::Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GatewayRouteIn {
    base_url: String,
    api_key: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct GatewayStatus {
    running: bool,
    port: u16,
    route_count: usize,
    model_count: usize,
    requests: u64,
}

struct GatewayInner {
    running: bool,
    port: u16,
    token: String,
    routes: std::collections::HashMap<String, Vec<GatewayRouteIn>>,
    requests: u64,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

static GATEWAY: OnceLock<std::sync::Mutex<GatewayInner>> = OnceLock::new();

fn gateway_inner() -> &'static std::sync::Mutex<GatewayInner> {
    GATEWAY.get_or_init(|| std::sync::Mutex::new(GatewayInner {
        running: false,
        port: 0,
        token: String::new(),
        routes: std::collections::HashMap::new(),
        requests: 0,
        stop: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
    }))
}

fn gateway_blocking_client() -> &'static reqwest::blocking::Client {
    static CLIENT: OnceLock<reqwest::blocking::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::blocking::Client::builder()
            .user_agent("ai-credit-manager-gateway/0.1")
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(180))
            .build()
            .expect("初始化网关 HTTP 客户端失败")
    })
}

#[tauri::command]
fn gateway_set_routes(routes: std::collections::HashMap<String, Vec<GatewayRouteIn>>) -> Result<usize, String> {
    let mut g = gateway_inner().lock().map_err(|_| "网关状态锁定失败".to_string())?;
    let models = routes.len();
    g.routes = routes;
    Ok(models)
}

#[tauri::command]
fn gateway_start(port: u16, token: String) -> Result<String, String> {
    if token.trim().is_empty() {
        return Err("网关令牌为空，先在设置里生成令牌".to_string());
    }
    let stop;
    {
        let mut g = gateway_inner().lock().map_err(|_| "网关状态锁定失败".to_string())?;
        if g.running && g.port == port {
            g.token = token;
            return Ok(format!("网关已在运行：http://127.0.0.1:{}/v1", port));
        }
        if g.running {
            g.stop.store(true, std::sync::atomic::Ordering::SeqCst);
            g.running = false;
        }
        stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        g.stop = stop.clone();
        g.port = port;
        g.token = token;
    }
    let listener = std::net::TcpListener::bind(("127.0.0.1", port))
        .map_err(|e| format!("端口 {} 绑定失败：{}", port, e))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    {
        let mut g = gateway_inner().lock().map_err(|_| "网关状态锁定失败".to_string())?;
        g.running = true;
    }
    std::thread::spawn(move || {
        while !stop.load(std::sync::atomic::Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => {
                    // v0.1.560 同病同修（屏幕助手回环通道根因）：macOS 上 accept
                    // 出的连接继承监听的 O_NONBLOCK，gateway_handle_conn 的阻塞
                    // 读首读 WouldBlock 就会丢连接（客户端发得快时靠竞态侥幸能
                    // 通、慢一点就断）。恢复阻塞失败就丢弃这条连接，不带病处理。
                    if stream.set_nonblocking(false).is_ok() {
                        std::thread::spawn(move || gateway_handle_conn(stream));
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(std::time::Duration::from_millis(120));
                }
                Err(_) => break,
            }
        }
    });
    Ok(format!("网关已开启：http://127.0.0.1:{}/v1", port))
}

#[tauri::command]
fn gateway_stop() -> Result<(), String> {
    let mut g = gateway_inner().lock().map_err(|_| "网关状态锁定失败".to_string())?;
    g.stop.store(true, std::sync::atomic::Ordering::SeqCst);
    g.running = false;
    g.routes.clear();
    g.token.clear();
    Ok(())
}

#[tauri::command]
fn gateway_status() -> GatewayStatus {
    match gateway_inner().lock() {
        Ok(g) => GatewayStatus {
            running: g.running,
            port: g.port,
            route_count: g.routes.values().map(|v| v.len()).sum(),
            model_count: g.routes.len(),
            requests: g.requests,
        },
        Err(_) => GatewayStatus { running: false, port: 0, route_count: 0, model_count: 0, requests: 0 },
    }
}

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
fn der_len(out: &mut Vec<u8>, len: usize) {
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
fn der_tlv(tag: u8, content: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    der_len(&mut out, content.len());
    out.extend_from_slice(content);
    out
}
fn der_seq(parts: &[Vec<u8>]) -> Vec<u8> {
    let mut content = Vec::new();
    for p in parts { content.extend_from_slice(p); }
    der_tlv(0x30, &content)
}
fn der_oid(bytes: &[u8]) -> Vec<u8> { der_tlv(0x06, bytes) }
fn der_int(bytes: &[u8]) -> Vec<u8> {
    // 正整数：高位为 1 时补 0x00 前缀
    let mut content = Vec::new();
    if bytes.first().map(|b| b & 0x80 != 0).unwrap_or(false) { content.push(0); }
    content.extend_from_slice(bytes);
    der_tlv(0x02, &content)
}

/// unix 秒 → GeneralizedTime（YYYYMMDDHHMMSSZ），civil-from-days 算法
fn der_generalized_time(unix_secs: i64) -> Vec<u8> {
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
fn remote_tls_generate_cert() -> Result<(Vec<u8>, Vec<u8>), String> {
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

struct RemoteTlsIdentity {
    fingerprint: String,
    server_config: std::sync::Arc<rustls::ServerConfig>,
}

fn remote_tls_file() -> Option<std::path::PathBuf> {
    app_data_root().map(|r| r.join("local-store").join("remote-tls.json"))
}

fn remote_tls_build(cert_der: Vec<u8>, key_der: Vec<u8>) -> Result<RemoteTlsIdentity, String> {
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
fn remote_tls_identity() -> Result<std::sync::Arc<RemoteTlsIdentity>, String> {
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
fn remote_tls_fingerprint() -> Result<String, String> {
    Ok(remote_tls_identity()?.fingerprint.clone())
}


/// rustls Server/Client 连接的统一面（ConnectionCommon 的 Deref 目标
/// 按 Side 分型，泛型 bound 写不顺，用小 trait 收口泵与握手需要的面）
trait TlsConnLike: Send {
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
struct TlsDuplex {
    read_rx: std::sync::Arc<std::sync::Mutex<std::sync::mpsc::Receiver<Vec<u8>>>>,
    read_buf: std::sync::Arc<std::sync::Mutex<(Vec<u8>, usize)>>,
    write_tx: std::sync::Arc<std::sync::Mutex<Option<std::sync::mpsc::SyncSender<Vec<u8>>>>>,
    read_timeout: std::sync::Arc<std::sync::Mutex<Option<std::time::Duration>>>,
    /// 底层 socket 句柄（只用于设 nodelay/写超时），Arc 共享给克隆体
    sock: std::sync::Arc<std::net::TcpStream>,
}

fn tls_pump<C: TlsConnLike>(mut conn: C, mut sock: std::net::TcpStream,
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
    fn spawn<C: TlsConnLike + 'static>(conn: C, sock: std::net::TcpStream) -> std::io::Result<TlsDuplex> {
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
    fn shutdown(&self) {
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
enum RemoteStream {
    Plain(std::net::TcpStream),
    Tls(TlsDuplex),
}

impl RemoteStream {
    fn try_clone(&self) -> std::io::Result<RemoteStream> {
        match self {
            RemoteStream::Plain(s) => Ok(RemoteStream::Plain(s.try_clone()?)),
            RemoteStream::Tls(t) => Ok(RemoteStream::Tls(t.clone())),
        }
    }
    fn set_read_timeout(&self, d: Option<std::time::Duration>) -> std::io::Result<()> {
        match self {
            RemoteStream::Plain(s) => s.set_read_timeout(d),
            RemoteStream::Tls(t) => {
                if let Ok(mut g) = t.read_timeout.lock() { *g = d; }
                Ok(())
            }
        }
    }
    fn set_write_timeout(&self, d: Option<std::time::Duration>) -> std::io::Result<()> {
        match self {
            RemoteStream::Plain(s) => s.set_write_timeout(d),
            RemoteStream::Tls(t) => t.sock.set_write_timeout(d),
        }
    }
    fn set_nodelay(&self, v: bool) -> std::io::Result<()> {
        match self {
            RemoteStream::Plain(s) => s.set_nodelay(v),
            RemoteStream::Tls(t) => t.sock.set_nodelay(v),
        }
    }
    fn shutdown(&self, how: std::net::Shutdown) -> std::io::Result<()> {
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
fn tls_handshake<C: TlsConnLike>(conn: &mut C, sock: &mut std::net::TcpStream) -> Result<(), String> {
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
struct PinVerifier {
    expected: Option<String>,
    captured: std::sync::Arc<std::sync::Mutex<Option<String>>>,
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
fn remote_plain_allowed(allow_plain: bool, device_tls_seen: bool, via_tls: bool) -> bool {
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
struct RemoteDeviceIn {
    id: String,
    #[serde(rename = "tokenHash")]
    token_hash: String,
    /// 711：该设备已完成 TLS 迁移（经 TLS 鉴权成功过）——明文闩锁
    #[serde(rename = "tlsSeen", default)]
    tls_seen: bool,
}

#[derive(Clone)]
struct RemoteDeviceState {
    token_hash: String,
    tls_seen: bool,
}

#[derive(Clone)]
struct RemotePairSlot {
    status: String,
    result: String,
    /// 704 SEC-04：发起方一次性状态密钥的 sha256（旧手机为空 = 不校验，
    /// 结果信封化后旧路径也只对旧手机明文兼容）
    secret_hash: String,
    created: std::time::Instant,
    /// paired 结果首次被取走时刻：60 秒宽限后清结果（防重复轮询取令牌）
    delivered: Option<std::time::Instant>,
}

struct RemoteInner {
    running: bool,
    port: u16,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    devices: std::collections::HashMap<String, RemoteDeviceState>,
    /// 711：是否允许旧版明文直连（前端设置下发；关 = 只收 TLS）
    allow_plain: bool,
    /// 711：本轮运行明文连接计数（设置卡明示旧设备还在明文连）
    plain_connections: u64,
    pairs: std::collections::HashMap<String, RemotePairSlot>,
    responders: std::collections::HashMap<String, std::sync::mpsc::Sender<String>>,
    seq: u64,
    /// 704 SEC-23：配对请求按来源 IP 限速的时间戳表
    pair_attempts: std::collections::HashMap<std::net::IpAddr, Vec<std::time::Instant>>,
}

fn remote_inner() -> &'static std::sync::Mutex<RemoteInner> {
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

static REMOTE_APP: OnceLock<tauri::AppHandle> = OnceLock::new();

fn remote_emit(event: &str, payload: serde_json::Value) {
    if let Some(app) = REMOTE_APP.get() {
        let _ = app.emit(event, payload);
    }
}

fn remote_sha256_hex(text: &str) -> String {
    use sha2::Digest;
    let digest = sha2::Sha256::digest(text.as_bytes());
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

/// 704 SEC-03：远程监听只收私网来源（RFC1918 / Tailscale CGNAT 100.64/10 /
/// 回环 / 链路本地 / IPv6 ULA·链路本地·回环）。公网来源连接直接丢弃，
/// 即使端口被路由暴露也不提供服务。198.18/15（Clash TUN）不在内。
fn remote_is_private_ip(ip: std::net::IpAddr) -> bool {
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

fn remote_hex_bytes(hex: &str) -> Option<Vec<u8>> {
    if hex.len() % 2 != 0 { return None; }
    (0..hex.len()).step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
        .collect()
}

/// 704：HMAC-SHA256 设备证明校验。密钥 = 存量 tokenHash 字节（Mac 不存
/// 令牌本体也能验），消息绑定 deviceId|时间戳|载荷哈希，±120 秒窗防重放。
fn remote_verify_proof(token_hash: &str, device_id: &str, payload_hash: &str, ts_ms: i64, proof: &str) -> bool {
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
enum RemoteAuth { Ok, Bad, PlainLatched }

/// 设备鉴权统一口径：新客户端 HMAC 证明优先；旧客户端令牌本体兼容
/// （升级过渡）。payload_hash 为本次载荷的 sha256 hex。
/// 711 闩锁：设备经 TLS 鉴权成功即记 tls_seen（事件通知前端落盘），
/// 之后明文鉴权一律 PlainLatched 拒绝；明文鉴权成功发事件供设置卡
/// 明示「旧设备还在明文连」并记审计（前端节流）。
fn remote_device_auth(device_id: &str, token: &str, proof: &str, ts_ms: i64, payload_hash: &str, via_tls: bool) -> RemoteAuth {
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
struct RemoteStatus {
    running: bool,
    port: u16,
    device_count: usize,
    /// 711：本机 TLS 证书指纹（空 = 证书生成失败，设置卡明示）
    tls_fingerprint: String,
    allow_plain: bool,
    plain_connections: u64,
}

/// 704 SEC-03 绑定收敛：只绑回环 + 私网/Tailscale 接口地址，不再 0.0.0.0
/// 全网卡。接口枚举不到（非 unix）时回落 0.0.0.0，但 accept 层仍按
/// remote_is_private_ip 过滤来源，公网来源一律丢弃。
fn remote_bind_addrs(port: u16) -> Vec<std::net::SocketAddr> {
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

fn remote_spawn_listener(listener: std::net::TcpListener, stop: std::sync::Arc<std::sync::atomic::AtomicBool>) {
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
fn remote_conn_entry(mut stream: std::net::TcpStream, peer_ip: std::net::IpAddr) {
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
fn remote_start(app: tauri::AppHandle, port: u16, allow_plain: Option<bool>) -> Result<String, String> {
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
fn remote_stop() -> Result<(), String> {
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
fn remote_status() -> RemoteStatus {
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
fn remote_set_devices(devices: Vec<RemoteDeviceIn>) -> Result<usize, String> {
    let mut g = remote_inner().lock().map_err(|_| "远程服务状态锁定失败".to_string())?;
    g.devices = devices.into_iter().map(|d| (d.id, RemoteDeviceState { token_hash: d.token_hash, tls_seen: d.tls_seen })).collect();
    Ok(g.devices.len())
}

/** 前端对配对请求的决议（awaiting-confirm / paired+result / rejected / locked / bad-code / expired） */
#[tauri::command]
fn remote_pair_resolve(pairing_id: String, status: String, result: String) -> Result<bool, String> {
    let mut g = remote_inner().lock().map_err(|_| "远程服务状态锁定失败".to_string())?;
    match g.pairs.get_mut(&pairing_id) {
        Some(slot) => { slot.status = status; slot.result = result; Ok(true) }
        None => Ok(false),
    }
}

/** 前端处理完一条远程密文消息后回填响应（信封 JSON 原样回给手机） */
#[tauri::command]
fn remote_respond(req_id: String, envelope: String) -> Result<bool, String> {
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
fn remote_pick_lan_ip(candidates: &[std::net::Ipv4Addr]) -> Option<std::net::Ipv4Addr> {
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
fn remote_interface_ips() -> Vec<std::net::Ipv4Addr> {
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
fn remote_local_ip() -> String {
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
struct RemoteIface {
    name: String,
    ipv4: Option<std::net::Ipv4Addr>,
    mac: Option<[u8; 6]>,
}

/** 枚举本机网卡（getifaddrs 一次遍历，AF_INET 与链路层条目按接口名合并）：
 * 链路层地址 macOS/BSD 走 AF_LINK（sockaddr_dl，sdl_data 前 nlen 字节是
 * 接口名、其后 alen 字节是地址），Linux 走 AF_PACKET（sockaddr_ll）。
 * 跳过回环接口的硬件地址（lo 的伪地址唤不醒任何东西）。 */
#[cfg(unix)]
fn remote_interface_list() -> Vec<RemoteIface> {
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
fn remote_pick_mac(ifaces: &[RemoteIface], lan_ip: Option<std::net::Ipv4Addr>) -> Option<String> {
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
fn remote_local_mac() -> String {
    #[cfg(unix)]
    {
        let ifaces = remote_interface_list();
        let lan = remote_pick_lan_ip(&remote_interface_ips());
        if let Some(m) = remote_pick_mac(&ifaces, lan) { return m; }
    }
    String::new()
}

fn remote_handle_conn(mut stream: RemoteStream, peer_ip: std::net::IpAddr, via_tls: bool) {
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

struct ScreenInner {
    state: String, // off / starting / live / permission-missing / error
    message: String,
    width: u32,
    height: u32,
    screen_recording: Option<bool>,
    ax_trusted: Option<bool>,
    control_allowed: bool,
    keys: std::collections::HashMap<String, [u8; 32]>,
    viewers: Vec<(String, u64, std::sync::mpsc::SyncSender<std::sync::Arc<Vec<u8>>>)>,
    input_tx: Option<std::sync::mpsc::Sender<String>>,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
    child_alive: bool,
    stderr_tail: String,
    /// 本轮（自上次手动开启起）已自动重启次数与最近一次退出原因（v0.1.554）
    restart_count: u32,
    last_exit: String,
    seq: u64,
    generation: u64,
}

fn screen_inner() -> &'static std::sync::Mutex<ScreenInner> {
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

fn screen_child() -> &'static std::sync::Mutex<Option<std::sync::Arc<std::sync::Mutex<std::process::Child>>>> {
    static CHILD: OnceLock<std::sync::Mutex<Option<std::sync::Arc<std::sync::Mutex<std::process::Child>>>>> = OnceLock::new();
    CHILD.get_or_init(|| std::sync::Mutex::new(None))
}

#[derive(serde::Serialize)]
struct ScreenCastStatus {
    state: String,
    message: String,
    width: u32,
    height: u32,
    screen_recording: Option<bool>,
    ax_trusted: Option<bool>,
    viewers: usize,
}

fn screen_status_snapshot() -> ScreenCastStatus {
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

fn screen_emit_status() {
    let s = screen_status_snapshot();
    remote_emit("screen-cast-status", serde_json::json!({
        "state": s.state, "message": s.message, "width": s.width, "height": s.height,
        "screenRecording": s.screen_recording, "axTrusted": s.ax_trusted, "viewers": s.viewers,
    }));
}

/// 定位屏幕捕获小助手 acm-screencast（定位口径与 biometric_helper_path 一致）
fn screencast_helper_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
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

fn screen_write_frame(stream: &mut impl std::io::Write, kind: u8, payload: &[u8]) -> bool {
    use std::io::Write;
    let total = (payload.len() + 1) as u32;
    let mut head = [0u8; 5];
    head[..4].copy_from_slice(&total.to_be_bytes());
    head[4] = kind;
    stream.write_all(&head).is_ok() && stream.write_all(payload).is_ok() && stream.flush().is_ok()
}

fn screen_read_exact(stream: &mut impl std::io::Read, buf: &mut [u8]) -> std::io::Result<()> {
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
fn screen_helper_conn(stream: std::net::TcpStream, generation: u64) {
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
const SCREEN_RESTART_MAX: u32 = 3;

/// 自动重启策略（纯函数，可单测）：已自动重启 restarts_done 次后再次异常
/// 退出，还要不要重启、等多久。超过上限返回 None——不无限拉活一个必然
/// 崩溃的助手，转而把退出原因留在错误文案里让用户处理。
fn screen_restart_decision(restarts_done: u32) -> Option<std::time::Duration> {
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
fn screen_handle_unexpected_exit(generation: u64, status: std::process::ExitStatus) {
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
fn screen_cast_start(app: tauri::AppHandle) -> Result<String, String> {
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
fn screen_spawn_helper(app: &tauri::AppHandle) -> Result<String, String> {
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

fn screen_stop_internal() {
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
fn screen_cast_stop() -> Result<(), String> {
    screen_stop_internal();
    Ok(())
}

#[tauri::command]
fn screen_cast_status() -> ScreenCastStatus {
    screen_status_snapshot()
}

#[derive(serde::Deserialize)]
struct ScreenKeyIn {
    #[serde(rename = "deviceId")]
    device_id: String,
    #[serde(rename = "keyB64")]
    key_b64: String,
}

/// 前端把已配对设备的共享密钥（raw base64）下发到 Rust 内存，供帧通道封帧。
/// 密钥只活在内存里：关屏幕远程即清（screen_stop_internal），永不落盘/进日志。
#[tauri::command]
fn remote_screen_set_keys(keys: Vec<ScreenKeyIn>) -> Result<usize, String> {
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
fn remote_screen_set_control(allowed: bool) -> Result<(), String> {
    let mut g = screen_inner().lock().map_err(|_| "屏幕远程状态锁定失败".to_string())?;
    g.control_allowed = allowed;
    Ok(())
}

// ---------- 帧通道 AES-GCM 封帧 ----------
// 记录格式：[u32 BE 总长][u8 kind][12B IV][密文]；IV = [方向字节][u64 BE 计数][3B 0]，
// 方向 M=Mac→手机 / P=手机→Mac，两方向计数空间隔离，计数基数取会话随机起点。
fn screen_seal(key: &[u8; 32], dir: u8, counter: &mut u64, kind: u8, plaintext: &[u8]) -> Option<Vec<u8>> {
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

fn screen_unseal(key: &[u8; 32], payload: &[u8]) -> Option<Vec<u8>> {
    use aes_gcm::aead::{Aead, Payload};
    use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
    if payload.len() < 12 + 16 { return None; }
    let (iv, ct) = payload.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key).ok()?;
    cipher.decrypt(Nonce::from_slice(iv), Payload { msg: ct, aad: &[] }).ok()
}

fn screen_counter_base() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(0x9e3779b97f4a7c15)
}

/// 屏幕长连接：鉴权（令牌哈希）→ 状态/密钥检查 → 转帧通道。
/// 下行：小助手的视频帧逐帧密封后写给手机；上行：手机的输入 JSON 解封后
/// 转交小助手（仅观看档丢弃）。连接全程有真实状态回执（status 记录）。
fn remote_screen_conn(mut stream: RemoteStream, device_id: String, token: String, proof: String, ts_ms: i64, via_tls: bool) {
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
fn chrono_like_stamp() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    format!("{}", secs)
}

fn screen_frame_conn(mut stream: RemoteStream, key: [u8; 32], device_id: String, view_only_init: bool) {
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

// ================= 随身桌面 ID+密码连接（v0.1.616） =================
// 桌面作主控的真正远程：输对端 9 位 ID + 连接密码即可连（未配对设备也行），
// 寻址走局域网 UDP 发现（信令服务 cube.xandr.asia 的 register/lookup 由前端
// 先查、查不到回落局域网发现）；握手密码不上线——双方以
// SHA256("acm-desktop-pwd:"+id+":"+password) 为材料、加双向随机 nonce 派生
// 会话密钥，主控回 proof=SHA256(会话密钥||"proof")，被控端校验通过才开
// 与手机共用的帧通道（screen_frame_conn，AES-GCM 逐帧密封、输入回传注入）。
// 失败 proof 计数锁定防在线爆破；本机 ID/密码由前端下发，Rust 只存哈希材料。

struct DesktopSelf {
    id: String,
    pwd_material: [u8; 32],
    has_password: bool,
    pending: std::collections::HashMap<String, (String, std::time::Instant)>,
    fails: u32,
    locked_until: Option<std::time::Instant>,
}

fn desktop_self() -> &'static std::sync::Mutex<DesktopSelf> {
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

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    use sha2::Digest;
    let d = sha2::Sha256::digest(data);
    let mut out = [0u8; 32];
    out.copy_from_slice(&d);
    out
}

fn hex_encode(data: &[u8]) -> String {
    data.iter().map(|b| format!("{:02x}", b)).collect()
}

fn hex_decode(s: &str) -> Option<Vec<u8>> {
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

fn desktop_pwd_material(id: &str, password: &str) -> [u8; 32] {
    sha256_bytes(format!("acm-desktop-pwd:{}:{}", id, password).as_bytes())
}

fn desktop_session_key(material: &[u8; 32], client_nonce: &[u8], server_nonce: &[u8]) -> [u8; 32] {
    let mut buf = Vec::with_capacity(32 + client_nonce.len() + server_nonce.len());
    buf.extend_from_slice(material);
    buf.extend_from_slice(client_nonce);
    buf.extend_from_slice(server_nonce);
    sha256_bytes(&buf)
}

fn desktop_proof(key: &[u8; 32]) -> String {
    let mut buf = Vec::with_capacity(37);
    buf.extend_from_slice(key);
    buf.extend_from_slice(b"proof");
    hex_encode(&sha256_bytes(&buf))
}

fn desktop_random_hex(bytes: usize) -> String {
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
fn remote_desktop_set_self(id: String, password: String) -> Result<(), String> {
    let mut g = desktop_self().lock().map_err(|_| "随身桌面状态锁定失败".to_string())?;
    g.id = id.trim().to_string();
    g.has_password = !password.is_empty();
    g.pwd_material = desktop_pwd_material(&g.id, &password);
    g.pending.clear();
    Ok(())
}

/// 局域网发现应答线程：只回答与本机 ID 完全匹配的查询（不广播自身存在）。
fn desktop_discovery_responder(port: u16, stop: std::sync::Arc<std::sync::atomic::AtomicBool>) {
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
fn remote_desktop_discover(id: String) -> Result<Option<String>, String> {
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
fn remote_desktop_hello(mut stream: RemoteStream, json: &serde_json::Value, via_tls: bool) {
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
fn remote_desktop_screen_conn(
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
struct DesktopClient {
    input_tx: Option<std::sync::mpsc::Sender<String>>,
    stop: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

fn desktop_client() -> &'static std::sync::Mutex<DesktopClient> {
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
fn desktop_connect_transport(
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

fn desktop_http_exchange(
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

fn desktop_err_message(status: u16, body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(m) = v.get("error").and_then(|e| e.get("message")).and_then(|m| m.as_str()) {
            return m.to_string();
        }
    }
    format!("对端返回 {}：{}", status, body.chars().take(120).collect::<String>())
}

#[derive(serde::Serialize)]
struct DesktopConnectResult {
    id: String,
    width: u32,
    height: u32,
    state: String,
    /// 711：本次是否 TLS 加密直连 + 对端证书指纹（前端钉扎落盘）
    tls: bool,
    fingerprint: String,
}

/// 桌面作主控连接对端：hello 握手 → proof → 帧通道；帧经事件推给前端
/// WebCodecs 解码，输入经 remote_desktop_input 密封回传。
#[tauri::command]
fn remote_desktop_connect(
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
fn remote_desktop_input(json: String) -> Result<(), String> {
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
fn remote_desktop_disconnect() -> Result<(), String> {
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

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() { return None; }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn gateway_write(stream: &mut impl std::io::Write, status: u16, reason: &str, content_type: &str, body: &[u8]) {
    use std::io::Write;
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        status, reason, content_type, body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn gateway_err_json(stream: &mut impl std::io::Write, status: u16, reason: &str, msg: &str) {
    let body = serde_json::json!({ "error": { "message": msg, "type": "gateway_error" } }).to_string();
    gateway_write(stream, status, reason, "application/json", body.as_bytes());
}

fn gateway_handle_conn(mut stream: std::net::TcpStream) {
    use std::io::{Read, Write};
    let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(180)));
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
    let mut authorization = String::new();
    let mut expect_continue = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            match key.as_str() {
                "content-length" => content_length = val.parse().unwrap_or(0),
                "authorization" => authorization = val,
                "expect" => expect_continue = val.eq_ignore_ascii_case("100-continue"),
                _ => {}
            }
        }
    }
    if expect_continue {
        let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
        let _ = stream.flush();
    }
    let mut body: Vec<u8> = buf.split_off(head_end);
    while body.len() < content_length {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
        if body.len() > 33_554_432 { return; }
    }
    body.truncate(content_length);

    let (token, routes_snapshot) = {
        let g = match gateway_inner().lock() { Ok(g) => g, Err(_) => return };
        (g.token.clone(), g.routes.clone())
    };
    if path.starts_with("/v1/") {
        if token.is_empty() || authorization != format!("Bearer {}", token) {
            gateway_err_json(&mut stream, 401, "Unauthorized", "网关令牌不正确（Authorization: Bearer <令牌>）");
            return;
        }
    } else if path == "/" || path == "/health" {
        let body = serde_json::json!({ "ok": true, "service": "ai-credit-manager gateway" }).to_string();
        gateway_write(&mut stream, 200, "OK", "application/json", body.as_bytes());
        return;
    } else {
        gateway_err_json(&mut stream, 404, "Not Found", "路径不存在");
        return;
    }

    if method == "GET" && path == "/v1/models" {
        let data: Vec<serde_json::Value> = routes_snapshot.keys()
            .map(|id| serde_json::json!({ "id": id, "object": "model", "owned_by": "ai-credit-manager" }))
            .collect();
        let body = serde_json::json!({ "object": "list", "data": data }).to_string();
        gateway_write(&mut stream, 200, "OK", "application/json", body.as_bytes());
        return;
    }
    if !(method == "POST" && path == "/v1/chat/completions") {
        gateway_err_json(&mut stream, 404, "Not Found", "仅支持 GET /v1/models 与 POST /v1/chat/completions");
        return;
    }

    let req_json: serde_json::Value = serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null);
    let model = req_json.get("model").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let want_stream = req_json.get("stream").and_then(|v| v.as_bool()).unwrap_or(false);
    let candidates = match routes_snapshot.get(&model) {
        Some(list) if !list.is_empty() => list.clone(),
        _ => {
            gateway_err_json(&mut stream, 404, "Not Found", &format!("模型 {} 未注册路由（开启网关时按账户引擎目录注册）", model));
            return;
        }
    };
    if let Ok(mut g) = gateway_inner().lock() { g.requests += 1; }

    let client = gateway_blocking_client();
    let mut last_err = String::new();
    for (idx, route) in candidates.iter().enumerate() {
        let url = format!("{}/chat/completions", route.base_url.trim_end_matches('/'));
        let resp = client.post(&url)
            .header("Authorization", format!("Bearer {}", route.api_key))
            .header("Content-Type", "application/json")
            .body(body.clone())
            .send();
        let mut resp = match resp {
            Ok(r) => r,
            Err(e) => { last_err = format!("连接上游失败：{}", e); continue; }
        };
        let status = resp.status();
        let failover_worthy = status.as_u16() == 401 || status.as_u16() == 403 || status.as_u16() == 429 || status.is_server_error();
        if failover_worthy && idx + 1 < candidates.len() {
            last_err = format!("上游返回 {}", status);
            continue;
        }
        let reason = status.canonical_reason().unwrap_or("");
        let content_type = resp.headers().get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()).unwrap_or("application/json").to_string();
        if want_stream || content_type.contains("text/event-stream") {
            let head = format!(
                "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nConnection: close\r\nCache-Control: no-cache\r\n\r\n",
                status.as_u16(), reason, content_type
            );
            if stream.write_all(head.as_bytes()).is_err() { return; }
            let mut rbuf = [0u8; 8192];
            loop {
                match resp.read(&mut rbuf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if stream.write_all(&rbuf[..n]).is_err() { return; }
                        let _ = stream.flush();
                    }
                    Err(_) => break,
                }
            }
            let _ = stream.flush();
        } else {
            match resp.bytes() {
                Ok(bytes) => gateway_write(&mut stream, status.as_u16(), reason, &content_type, &bytes),
                Err(e) => gateway_err_json(&mut stream, 502, "Bad Gateway", &format!("读取上游响应失败：{}", e)),
            }
        }
        return;
    }
    gateway_err_json(&mut stream, 502, "Bad Gateway", &format!("所有上游账户均不可用：{}", last_err));
}

/// 最近一次托盘图标的物理矩形（x, y, w, h）：迷你窗据此定位到图标正下方弹出
static TRAY_RECT: OnceLock<std::sync::Mutex<Option<(i32, i32, i32, i32)>>> = OnceLock::new();

fn tray_rect_store() -> &'static std::sync::Mutex<Option<(i32, i32, i32, i32)>> {
    TRAY_RECT.get_or_init(|| std::sync::Mutex::new(None))
}

pub(crate) fn show_main_window(app: &tauri::AppHandle, section: Option<&str>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        if let Some(s) = section {
            let _ = w.emit("acm-navigate", s);
        }
    }
}

fn toggle_mini_window(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window(MINI_LABEL) {
        if w.is_visible().unwrap_or(false) {
            MINI_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let _ = w.hide();
        } else {
            // 定位：优先贴托盘图标正下方弹出（与图标水平居中对齐）；从未点过托盘
            // （快捷键呼出）时退回主显示器右上角。全部用物理像素计算——逻辑宽度
            // 直接相减会在 Retina 屏上让窗口溢出屏幕右缘、右侧数据被切掉。
            if let Ok(Some(monitor)) = w.primary_monitor() {
                let scale = monitor.scale_factor();
                let mon_w = monitor.size().width as i32;
                let mon_h = monitor.size().height as i32;
                let win_w = w.outer_size().map(|s| s.width as i32).unwrap_or((348.0 * scale) as i32);
                let win_h = w.outer_size().map(|s| s.height as i32).unwrap_or((470.0 * scale) as i32);
                let edge = (8.0 * scale) as i32;
                let gap = (4.0 * scale) as i32;
                let anchored = tray_rect_store().lock().ok().and_then(|g| *g);
                let (x, y) = match anchored {
                    Some((rx, ry, rw, rh)) => {
                        let cx = rx + rw / 2;
                        let x = (cx - win_w / 2).clamp(edge, (mon_w - win_w - edge).max(edge));
                        // 图标在屏幕上半部（macOS 菜单栏）→ 窗口在其下方；下半部（Windows 任务栏）→ 窗口在其上方
                        let y = if ry + rh / 2 <= mon_h / 2 { ry + rh + gap } else { (ry - win_h - gap).max(edge) };
                        (x, y)
                    }
                    None => ((mon_w - win_w - (12.0 * scale) as i32).max(0), (32.0 * scale) as i32),
                };
                let _ = w.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)));
            }
            let _ = w.show();
            let _ = w.set_focus();
            arm_mini_autohide(app.clone());
        }
    }
}

/// 前端下发快捷键设置：先注销壳自己之前注册的那批，再按开关与自定义组合重新注册（设置页动态生效）
#[tauri::command]
fn shortcuts_apply(app: tauri::AppHandle, enabled: bool, ai: Option<String>, mini: Option<String>) -> Result<(), String> {
    let gs = app.global_shortcut();
    if let Ok(mut store) = SHELL_SHORTCUTS.lock() {
        for sc in store.drain(..) {
            let _ = gs.unregister(sc);
        }
    }
    if !enabled {
        return Ok(());
    }
    let parse = |s: Option<String>| -> Result<Option<Shortcut>, String> {
        match s {
            None => Ok(None),
            // 不拼上游解析原文（muda 的英文报错含仓库链接，不给用户看）
            Some(v) => v
                .parse::<Shortcut>()
                .map(Some)
                .map_err(|_| format!("「{v}」不是有效的快捷键组合，请重新录入")),
        }
    };
    if let Some(sc) = parse(ai)? {
        let h = app.clone();
        gs.on_shortcut(sc, move |_app, _s, event| {
            if event.state == ShortcutState::Pressed {
                show_main_window(&h, Some("ai"));
            }
        })
        .map_err(|_| "注册 AI 助手快捷键失败（可能被其他应用占用）".to_string())?;
        if let Ok(mut store) = SHELL_SHORTCUTS.lock() {
            store.push(sc);
        }
    }
    if let Some(sc) = parse(mini)? {
        let h = app.clone();
        gs.on_shortcut(sc, move |_app, _s, event| {
            if event.state == ShortcutState::Pressed {
                toggle_mini_window(&h);
            }
        })
        .map_err(|_| "注册迷你窗快捷键失败（可能被其他应用占用）".to_string())?;
        if let Ok(mut store) = SHELL_SHORTCUTS.lock() {
            store.push(sc);
        }
    }
    Ok(())
}

/// 显示主窗口并（可选）跳转到指定页签（迷你窗/托盘/快捷键共用）
#[tauri::command]
fn show_main(app: tauri::AppHandle, section: Option<String>) {
    show_main_window(&app, section.as_deref());
}

/// 迷你窗「刷新余额」（v0.1.587）：只给主窗口发事件请其代刷，不显示主窗口；
/// 保险箱会话只在主窗口，结果由主窗口写回本机键供迷你窗读。
#[tauri::command]
fn mini_refresh_balances(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.emit("acm-refresh-balances", ());
    }
}

#[tauri::command]
fn mini_hide(app: tauri::AppHandle) {
    MINI_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if let Some(w) = app.get_webview_window(MINI_LABEL) {
        let _ = w.hide();
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    if update_close_gate(&app, "exit") {
        return;
    }
    app.exit(0);
}

/// 待安装更新的关窗闸门（v0.1.474）：前端把已下载更新选了「稍后」后经
/// update_close_arm 布防。此后主窗口关闭（隐藏进托盘 / dock 模式退出）、
/// 托盘退出、quit_app 都先被拦下并向主窗口广播 update-close-requested
/// （payload 为原动作 "hide" | "exit"），由前端等进行中的任务（邮件删除/
/// 同步等）结束后再执行安装（安装自带重启）；装不了或不装时前端调
/// update_close_proceed 放行原动作。Rust 只管拦截与放行，不懂更新状态。
static UPDATE_CLOSE_ARMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static UPDATE_CLOSE_BYPASS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
fn update_close_arm(armed: bool) {
    update_diag("gate-arm", &format!("armed={armed}"));
    UPDATE_CLOSE_ARMED.store(armed, std::sync::atomic::Ordering::SeqCst);
}

#[tauri::command]
fn update_close_proceed(app: tauri::AppHandle, action: String) {
    update_diag("gate-proceed", &format!("action={action}"));
    UPDATE_CLOSE_ARMED.store(false, std::sync::atomic::Ordering::SeqCst);
    UPDATE_CLOSE_BYPASS.store(true, std::sync::atomic::Ordering::SeqCst);
    if action == "exit" {
        app.exit(0);
    } else if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
    UPDATE_CLOSE_BYPASS.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// 关窗/退出意图先过闸门：已布防且非放行中时广播给前端并返回 true（已拦截）
fn update_close_gate(app: &tauri::AppHandle, action: &str) -> bool {
    if UPDATE_CLOSE_ARMED.load(std::sync::atomic::Ordering::SeqCst)
        && !UPDATE_CLOSE_BYPASS.load(std::sync::atomic::Ordering::SeqCst)
    {
        update_diag("gate-triggered", &format!("action={action}"));
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.emit("update-close-requested", action);
        }
        return true;
    }
    false
}

/// Mac 系统毛玻璃增强（v0.1.294）：液态玻璃风格开启时给主窗口挂系统
/// NSVisualEffectView（Sidebar 材质）作底材，前端再把壳/侧边栏底色调透让它透上来；
/// 关闭即撤除。窗口透明由 tauri.macos.conf.json 的 transparent + macOSPrivateApi 保证。
/// 非 macOS 平台为空操作（CSS 液态玻璃在所有平台都有效，系统底材只是 Mac 的增强）。
#[tauri::command]
fn set_window_glass(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        if let Some(w) = app.get_webview_window("main") {
            if enabled {
                let effects = EffectsBuilder::new()
                    .effect(Effect::Sidebar)
                    .state(EffectState::Active)
                    .build();
                let _ = w.set_effects(Some(effects));
            } else {
                let _ = w.set_effects(None);
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, enabled);
    }
    Ok(())
}

#[tauri::command]
fn autostart_is_enabled(app: tauri::AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn autostart_set(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let m = app.autolaunch();
    if enabled { m.enable() } else { m.disable() }.map_err(|e| e.to_string())
}

/// 静默启动标记文件（app 数据目录）：存在=开启。Rust 在 webview 加载前就要
/// 做显隐决定，读不了前端 localStorage，故用标记文件存这个设备级偏好。
fn silent_start_flag_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("silent_start.flag"))
}

fn silent_start_enabled(app: &tauri::AppHandle) -> bool {
    silent_start_flag_path(app).map(|p| p.exists()).unwrap_or(false)
}

#[tauri::command]
fn silent_start_get(app: tauri::AppHandle) -> bool {
    silent_start_enabled(&app)
}

#[tauri::command]
fn silent_start_set(app: tauri::AppHandle, enabled: bool) -> Result<(), String> {
    let path = silent_start_flag_path(&app).ok_or("无法定位应用数据目录")?;
    if enabled {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        std::fs::write(&path, b"1").map_err(|e| e.to_string())?;
        // 自启项若是旧版本注册的（不带 --autostart 参数），重写一次让参数生效
        let m = app.autolaunch();
        if m.is_enabled().unwrap_or(false) {
            let _ = m.disable();
            let _ = m.enable();
        }
    } else if path.exists() {
        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 本次进程是否由开机自启拉起（自启注册时带 --autostart 参数，手动打开没有）
fn launched_from_autostart() -> bool {
    std::env::args().any(|a| a == "--autostart")
}

fn setup_desktop_shell(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.handle().clone();

    // 上一进程若为装更新而退出（退出前落了待确认标记且布防了重启脚本），
    // 本进程即是被拉起的新版：据标记在 diag 里补 install-done 并清标记，
    // 让「装完没回来」这类问题在日志里闭环可查（v0.1.500）。
    confirm_pending_install(&app.package_info().version.to_string());

    // 主窗口默认隐藏创建（tauri.conf visible:false）：普通启动立刻显示；
    // 开机自启 + 静默启动开启时不显示，只常驻托盘/菜单栏（v0.1.298）
    if let Some(main) = app.get_webview_window("main") {
        if !(launched_from_autostart() && silent_start_enabled(&handle)) {
            let _ = main.show();
        }
    }

    // 主窗口关闭行为随图标模式：菜单栏常驻（both/menubar）时隐藏到托盘；仅 Dock 时关窗即退出
    if let Some(main) = app.get_webview_window("main") {
        let main_for_event = main.clone();
        let handle_for_event = handle.clone();
        main.on_window_event(move |event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // 待安装更新已布防（v0.1.474）：先拦下交给前端（等任务结束装更新），
                // 前端放行或装完重启前窗口保持原样
                let action = if icon_mode() == "dock" { "exit" } else { "hide" };
                if update_close_gate(&handle_for_event, action) {
                    api.prevent_close();
                    return;
                }
                if icon_mode() == "dock" {
                    handle_for_event.exit(0);
                } else {
                    api.prevent_close();
                    let _ = main_for_event.hide();
                }
            }
        });
    }

    // 迷你窗：隐藏创建，点托盘图标或快捷键时在右上角切换显隐
    let mini = tauri::WebviewWindowBuilder::new(app.handle(), MINI_LABEL, tauri::WebviewUrl::App("index.html#/mini".into()))
        .title("AI 魔方 · 速览")
        .inner_size(348.0, 470.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .build()?;
    let mini_for_event = mini.clone();
    let handle_for_mini = handle.clone();
    mini.on_window_event(move |event| {
        match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = mini_for_event.hide();
            }
            // 点击窗口之外（桌面 / 其他应用 / 主窗口）→ 收起，原生弹出层行为。
            // 延迟 200ms 并校验代次：点托盘图标切换时由切换逻辑先处理，避免刚关又开。
            tauri::WindowEvent::Focused(false) => {
                let gen = MINI_GEN.load(std::sync::atomic::Ordering::SeqCst);
                let app = handle_for_mini.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(200));
                    if MINI_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen {
                        return;
                    }
                    if let Some(w) = app.get_webview_window(MINI_LABEL) {
                        if w.is_visible().unwrap_or(false) && !w.is_focused().unwrap_or(false) {
                            let _ = w.hide();
                        }
                    }
                });
            }
            _ => {}
        }
    });

    // 托盘菜单（右键）：打开主窗口 / AI 助手 / 今日签到 / 退出
    let menu = MenuBuilder::new(app.handle())
        .item(&MenuItem::with_id(app.handle(), "open-main", "打开主窗口", true, None::<&str>)?)
        .item(&MenuItem::with_id(app.handle(), "open-ai", "AI 助手", true, None::<&str>)?)
        .item(&MenuItem::with_id(app.handle(), "open-checkin", "今日签到", true, None::<&str>)?)
        .separator()
        .item(&MenuItem::with_id(app.handle(), "quit", "退出 AI 魔方", true, None::<&str>)?)
        .build()?;

    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("AI 魔方")
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open-main" => show_main_window(app, None),
            "open-ai" => show_main_window(app, Some("ai")),
            "open-checkin" => show_main_window(app, Some("checkin")),
            "quit" => {
                if !update_close_gate(app, "exit") {
                    app.exit(0);
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, rect, .. } = event {
                // 记住托盘图标位置，迷你窗据此定位到图标正下方
                let app = tray.app_handle();
                let scale = app
                    .get_webview_window(MINI_LABEL)
                    .and_then(|w| w.primary_monitor().ok().flatten())
                    .map(|m| m.scale_factor())
                    .unwrap_or(2.0);
                let p: tauri::PhysicalPosition<i32> = rect.position.to_physical(scale);
                let s: tauri::PhysicalSize<u32> = rect.size.to_physical(scale);
                if let Ok(mut g) = tray_rect_store().lock() {
                    *g = Some((p.x, p.y, s.width as i32, s.height as i32));
                }
                toggle_mini_window(app);
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;

    // 全局快捷键：Cmd/Ctrl+Shift+A 呼出 AI 助手；Cmd/Ctrl+Shift+M 切换迷你窗
    #[cfg(target_os = "macos")]
    let mods = Modifiers::SUPER | Modifiers::SHIFT;
    #[cfg(not(target_os = "macos"))]
    let mods = Modifiers::CONTROL | Modifiers::SHIFT;
    let h1 = handle.clone();
    app.global_shortcut().on_shortcut(Shortcut::new(Some(mods), Code::KeyA), move |_app, _sc, event| {
        if event.state == ShortcutState::Pressed {
            show_main_window(&h1, Some("ai"));
        }
    })?;
    let h2 = handle;
    app.global_shortcut().on_shortcut(Shortcut::new(Some(mods), Code::KeyM), move |_app, _sc, event| {
        if event.state == ShortcutState::Pressed {
            toggle_mini_window(&h2);
        }
    })?;
    // 记录壳的默认快捷键，shortcuts_apply 重注册时只注销这一批
    if let Ok(mut store) = SHELL_SHORTCUTS.lock() {
        store.push(Shortcut::new(Some(mods), Code::KeyA));
        store.push(Shortcut::new(Some(mods), Code::KeyM));
    }
    Ok(())
}

pub fn run() {
    // v0.1.712（SEC-26）：应用标识变更存量迁移必须赶在 Builder/WebView
    // 打开新标识存储之前，把旧标识目录 merge-copy 过来（见模块注释）。
    identifier_migration::run_before_builder();
    // v0.1.447：进程级安装 rustls CryptoProvider（ring）。不装的话任何
    // ClientConfig::builder() 都 panic（邮箱 TLS 握手真机必崩的总根源）；
    // 装一次全局生效：邮箱 IMAP、reqwest、tokio-tungstenite 等所有走
    // rustls 的路径都受益。必须赶在任何 TLS 使用之前，故放 run() 首行。
    mail_imap::ensure_crypto_provider();
    // v0.1.462：panic 落盘钩子（写翻译助手 diag.log）：任何线程 panic 先留
    // 位置与消息再走默认钩子，「打开翻译助手闪退」若源于 panic 下次可定位。
    translator::install_diag_panic_hook();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--autostart"])))
        .register_uri_scheme_protocol("acmplugin", |_app, request| plugin_frame_response(request))
        .setup(|app| setup_desktop_shell(app))
        .invoke_handler(tauri::generate_handler![proxy_usage, call_provider_api, call_provider_transcribe, send_notification, open_url, open_protocol_url, open_mic_settings, open_speech_settings, biometric_available, biometric_auth, choose_save_dir, write_file_to_dir, write_binary_to_dir, sync_file_read, sync_file_write, local_store_read, local_store_write, local_store_delete, persistence_backup_read, persistence_backup_write, persistence_backup_delete, identifier_migration::identifier_migration_status, identifier_migration::identifier_migration_ack, icloud_drive_dir, video_thumb, media_thumb, asset_scope_allow, gallery_scan, photos_library_dir, update_fast_install, update_fast_download, update_install_downloaded, update_close_arm, update_close_proceed, update_diag_note, update_diag_read, update_diag_dir, photos_db_assets, photos_access_probe, is_app_installed, open_local_app, detect_local_services, get_system_memory_gb, check_local_service, start_local_service, stop_local_service, is_service_app_managed, qwentts_status, qwentts_setup, qwentts_test, qwentts_synthesize, qwentts_cancel_synthesize, tts_test_direct, tts_clone_direct, tts_synthesize_direct, edge_tts_synthesize, voicestudio_test, voicestudio_list, voicestudio_clone, voicestudio_synthesize, fetch_local_models, choose_model_file, ollama_embed, stop_service_by_port, reconcile_local_service, comfyui_api, comfyui_checkpoints, show_main, mini_hide, mini_refresh_balances, quit_app, set_window_glass, autostart_is_enabled, autostart_set, silent_start_get, silent_start_set, shortcuts_apply, mini_hover, mini_interacted, icon_display_apply, gateway_set_routes, gateway_start, gateway_stop, gateway_status, remote_start, remote_stop, remote_status, remote_tls_fingerprint, remote_set_devices, remote_pair_resolve, remote_respond, remote_local_ip, screen_cast_start, screen_cast_stop, screen_cast_status, remote_screen_set_keys, remote_screen_set_control, remote_desktop_set_self, remote_desktop_discover, remote_desktop_connect, remote_desktop_input, remote_desktop_disconnect, plugin_http, plugin_http_b64, plugin_http_media, plugin_frame_put, plugin_frame_remove, plugin_process_start, plugin_process_stop, plugin_process_running, plugin_process_output, skill_install, agent_detect, agent_launch_app, agent_account_probe, agent_account_create_dir, agent_account_delete_dir, agent_dsh_account_patch, agent_which, agent_agy_setup_entry, agent_agy_unlock_keychain, agent_agy_ensure_search_list, agent_list_sessions, agent_git_info, agent_worktree_add, agent_worktree_diff, agent_worktree_merge, agent_worktree_remove, agent_run_start, agent_run_poll, agent_run_stop, agent_vault_scan, agent_vault_baseline, agent_vault_poll, agent_vault_list, agent_vault_restore, agent_vault_delete_entries, agent_vault_prune, agent_vault_stats, agent_vault_delete_baseline, agent_attachment_write, agent_project_import, agent_task_result_list, open_external_path, mcp_start, mcp_write, mcp_read, mcp_stop, mcp_running, mcp_logs, list_media_apps, list_installed_apps, open_media_external, open_epic_browser, open_checkin_login, open_xhx_manual_claim, close_xhx_manual_claim, open_oauth_capture, dlna::dlna_discover, dlna::dlna_play, dlna::dlna_pause, dlna::dlna_resume, dlna::dlna_stop, mail_imap::mail_imap_connect, mail_imap::mail_imap_cancel_connect, mail_imap::mail_imap_disconnect, mail_imap::mail_imap_list_folders, mail_imap::mail_imap_fetch_headers, mail_imap::mail_imap_fetch_message, mail_imap::mail_imap_fetch_structure, mail_imap::mail_imap_fetch_sections, mail_imap::mail_imap_store_flags, mail_imap::mail_imap_delete_messages, mail_imap::mail_imap_folder_counts, mail_imap::mail_imap_idle_start, mail_imap::mail_imap_idle_stop, mail_imap::mail_imap_search_all, mail_imap::mail_oauth_listen_start, mail_imap::mail_oauth_listen_result, mail_imap::mail_oauth_listen_stop, translator::translator_permissions, translator::translator_diag_note, translator::translator_request_accessibility, translator::translator_request_screen, translator::translator_open_settings, translator::translator_shortcuts_apply, translator::translator_get_selection, translator::translator_clipboard_write, translator::translator_clipboard_read, translator::translator_paste_text, translator::translator_show_pop, translator::translator_update_pop, translator::translator_show_input, translator::translator_pop_payload, translator::translator_hide_pop, translator::translator_pop_set_on_top, translator::translator_pop_geom_save, translator::translator_start_capture, translator::translator_capture_finish, translator::translator_capture_cancel, translator::agent_ax_trusted, translator::agent_app_probe, translator::agent_activate_app, translator::agent_paste_deliver])
        .build(tauri::generate_context!())
        .expect("error while running tauri application");
    // macOS：主窗口隐藏到菜单栏常驻后，点击 Dock 图标只会发来 Reopen 事件；
    // 不接住它，点 Dock 就毫无反应、只能去点菜单栏图标（Ethan 实机反馈，v0.1.313 修）。
    app.run(|app_handle, event| {
        // 待安装更新已布防时，⌘Q / 应用菜单「退出」也必须过关窗闸门（v0.1.495 补）：
        // 此前闸门只接了红 X 关窗、托盘退出、quit_app 三路，⌘Q 走 ExitRequested
        // 直退出、绕过闸门，选了「稍后」关窗安装也永不触发。布防中拦下并广播
        // 给前端（前端装完自带重启，或放行时先解除布防，不会死循环）。
        if let tauri::RunEvent::ExitRequested { api, .. } = &event {
            if update_close_gate(app_handle, "exit") {
                api.prevent_exit();
            }
        }
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            show_main_window(app_handle, None);
        }
        let _ = &event;
    });
}

#[cfg(test)]
mod local_service_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn edge_gec_v2_golden() {
        // 金标准来自 edge-tts 参考实现（drm.py）在同时间戳的输出，逐字节对拍
        assert_eq!(edge_gec_v2_at(1764042000), "1ABB96183A2C256D-73B639A3F44394AE3242A9C6C8F2630C9D2E0665AD6F71D066E6B2DE285DA1FC");
        assert_eq!(edge_gec_v2_at(1764000000), "BB2B3ADE6A8DD1F3-B07567543B86F99C3539F563D8D3368C59A22CAF50BF1E35F42DA34792F80A76");
        assert_eq!(edge_gec_v2_at(1700000000), "2CD23A2CA0B2595A-F3C846C370E05F9CC83ACC5F995C5F5D87A4D0F14CE8936A0F902E64099E38A2");
    }

    #[test]
    fn ollama_fingerprint_matches_only_ollama_shape() {
        assert!(fp_ollama(&json!({"models": [{"name": "llama3"}]})));
        assert!(!fp_ollama(&json!({"status": "ok"})));
        assert!(!fp_ollama(&json!({})));
    }

    #[test]
    fn comfyui_fingerprint_requires_system_and_devices() {
        assert!(fp_comfyui(&json!({"system": {}, "devices": []})));
        assert!(!fp_comfyui(&json!({"system": {}}))); // 缺 devices 不算
        assert!(!fp_comfyui(&json!({"hello": "world"})));
    }

    #[test]
    fn lmstudio_fingerprint_matches_openai_models_shape() {
        assert!(fp_lmstudio(&json!({"data": [{"id": "m"}]})));
        assert!(!fp_lmstudio(&json!({"models": []}))); // Ollama 形状不算 LM Studio
        assert!(!fp_lmstudio(&json!({})));
    }

    /// v0.1.499 回归钉测：复刻真机故障——App spawn 的服务子进程在记录 PID 后句柄被
    /// 丢弃、无人 waitpid；进程被 SIGKILL 后停在僵尸态，此时 pid_alive 必须判死，
    /// 否则 stop_pids_confirmed / stop_service_by_port 会永远误报「仍有进程未退出」。
    #[cfg(unix)]
    #[test]
    fn killed_unreaped_child_is_not_alive() {
        use std::process::{Command, Stdio};
        let child = Command::new("sleep").arg("30")
            .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .spawn().expect("spawn sleep");
        let pid = child.id();
        drop(child); // 与 start_local_service 一致：只记 PID，句柄立即丢弃
        assert!(pid_alive(pid), "刚启动的子进程应判活");
        signal_pid(pid, true);
        let mut dead = false;
        for _ in 0..25 {
            if !pid_alive(pid) { dead = true; break; }
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        assert!(dead, "被 SIGKILL 且未被回收的子进程（僵尸态）不应再被 pid_alive 判为存活");
        assert!(pid_is_zombie(pid) || !pid_alive(pid));
    }

    #[test]
    fn parse_macos_memsize() {
        let bytes_16g = 16u64 * 1024 * 1024 * 1024;
        assert_eq!(parse_memsize_bytes_macos(&bytes_16g.to_string()), Some(16.0));
        assert_eq!(parse_memsize_bytes_macos("17179869184\n"), Some(16.0));
        assert_eq!(parse_memsize_bytes_macos("invalid"), None);
    }

    #[test]
    fn parse_linux_meminfo() {
        let meminfo = "MemTotal:       16384256 kB\nMemFree:         1234567 kB\n";
        let gb = parse_meminfo_linux(meminfo).unwrap();
        assert!(gb > 15.0 && gb < 17.0, "解析结果 {} 应接近 16GB", gb);
        assert_eq!(parse_meminfo_linux("no mem here"), None);
    }

    #[test]
    fn parse_embed_vector_ok() {
        let j = serde_json::json!({"model":"nomic-embed-text","embeddings":[[0.1, -0.2, 0.3]]});
        let v = parse_embed_vector(&j).unwrap();
        assert_eq!(v.len(), 3);
        assert!((v[1] + 0.2).abs() < 1e-9);
        let j2 = serde_json::json!({"embedding":[1.0, 2.0]});
        assert_eq!(parse_embed_vector(&j2).unwrap().len(), 2);
        assert!(parse_embed_vector(&serde_json::json!({})).is_none());
    }

    #[test]
    fn parse_ollama_models_ok() {
        let j = serde_json::json!({"models":[{"name":"llama3:latest"},{"name":"qwen2.5:7b"}]});
        assert_eq!(parse_ollama_models(&j), vec!["llama3:latest", "qwen2.5:7b"]);
        assert!(parse_ollama_models(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn parse_openai_models_ok() {
        let j = serde_json::json!({"data":[{"id":"model-a"},{"id":"model-b"}]});
        assert_eq!(parse_openai_models(&j), vec!["model-a", "model-b"]);
        assert!(parse_openai_models(&serde_json::json!({"data":[]})).is_empty());
    }

    #[test]
    fn service_port_ok() {
        assert_eq!(service_port("ollama"), Some(11434));
        assert_eq!(service_port("comfyui"), Some(8188));
        assert_eq!(service_port("lmstudio"), Some(1234));
        assert_eq!(service_port("unknown"), None);
    }

    #[test]
    fn parse_clone_voice_id_ok() {
        let j = serde_json::json!({"request_id":"x","output":{"voice_id":"cosyvoice-v2-abc-123"}});
        assert_eq!(parse_clone_voice_id(&j), Some("cosyvoice-v2-abc-123".to_string()));
        assert_eq!(parse_clone_voice_id(&serde_json::json!({"output":{}})), None);
    }

    #[test]
    fn parse_synthesize_url_ok() {
        let j = serde_json::json!({"output":{"audio":{"url":"https://oss.example/a.wav"},"finish_reason":"stop"}});
        assert_eq!(parse_synthesize_url(&j), Some("https://oss.example/a.wav".to_string()));
        assert_eq!(parse_synthesize_url(&serde_json::json!({"output":{"audio":{"data":""}}})), None);
    }

    #[test]
    fn parse_test_ok_requires_request_id() {
        assert!(parse_test_ok(&serde_json::json!({"request_id":"req-1","output":{"voice_list":[]}})));
        assert!(!parse_test_ok(&serde_json::json!({"error":"bad key"})));
    }

    #[test]
    fn base64_encode_standard() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
    }

    #[test]
    fn qwentts_fingerprint_requires_status_ok_and_model() {
        assert!(fp_qwentts(&json!({"status": "ok", "model": "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit", "uptime": 42.0})));
        assert!(!fp_qwentts(&json!({"status": "ok"}))); // 缺 model 不算（无关 Web 服务也常回 status ok）
        assert!(!fp_qwentts(&json!({"status": "error", "model": "x"})));
        assert!(!fp_qwentts(&json!({})));
    }

    #[test]
    fn local_service_ports_are_distinct() {
        assert_eq!(service_port("ollama"), Some(11434));
        assert_eq!(service_port("comfyui"), Some(8188));
        assert_eq!(service_port("lmstudio"), Some(1234));
        assert_eq!(service_port("qwentts"), Some(18123));
        assert_eq!(service_port("unknown"), None);
    }

    #[test]
    fn unrelated_services_do_not_match_any_fingerprint() {
        // 占用 8080/5000 的无关 Web 服务响应，不应被误判为任何本地模型服务
        for body in [json!({"status": "ok"}), json!({"hello": "world"}), json!({"version": "1.0"})] {
            assert!(!fp_ollama(&body) && !fp_comfyui(&body) && !fp_lmstudio(&body) && !fp_qwentts(&body));
        }
    }
}

#[cfg(test)]
mod update_relaunch_tests {
    use super::*;

    #[test]
    fn shell_single_quote_wraps_and_escapes() {
        assert_eq!(shell_single_quote("/Applications/AI Cube.app"), "'/Applications/AI Cube.app'");
        assert_eq!(shell_single_quote("a'b"), "'a'\\''b'");
        assert_eq!(shell_single_quote(""), "''");
    }

    #[test]
    fn relaunch_script_carries_all_slots_and_no_placeholder_left() {
        let s = build_relaunch_script(
            4242,
            "/Applications/AI Cube.app",
            "/Users/x/.ai-credit-manager/update/diag.log",
            "0.1.500",
            "com.aicube.update.relaunch.4242",
        );
        assert!(s.contains("OLD_PID=4242"));
        assert!(s.contains("BUNDLE='/Applications/AI Cube.app'"));
        assert!(s.contains("DIAG='/Users/x/.ai-credit-manager/update/diag.log'"));
        assert!(s.contains("EXPECT='0.1.500'"));
        assert!(s.contains("LABEL='com.aicube.update.relaunch.4242'"));
        assert!(!s.contains("__ACM_"), "占位符必须全部替换干净");
        // 关键行为必须在脚本里：等 PID 带上限与僵尸判定、版本核对、
        // open 重试 5 次逐次记退出码、成败事件、launchd 自摘
        assert!(s.contains("relaunch-script-start"));
        assert!(s.contains("relaunch-wait-done"));
        assert!(s.contains("relaunch-version-check"));
        assert!(s.contains("relaunch-attempt n=$n exit=$code"));
        assert!(s.contains("relaunch-ok"));
        assert!(s.contains("relaunch-fail"));
        assert!(s.contains("-le 5"));
        assert!(s.contains("\"$st\" = \"Z\""));
        assert!(s.contains("remove \"$LABEL\""));
        // 日志行格式与 Rust update_diag 对齐：UTC 时间戳 + 事件 + 详情
        assert!(s.contains("date -u '+%Y-%m-%d %H:%M:%SZ'"));
    }

    #[test]
    fn sess_decode_cwd_candidates_examples() {
        // v0.1.519（③）：任务书钉死的两个例子 + 非编码名不解
        assert_eq!(sess_decode_cwd_candidates("--Users-andre--"), vec!["/Users/andre".to_string()]);
        assert_eq!(sess_decode_cwd_candidates("--root--"), vec!["/".to_string(), "/root".to_string()]);
        assert!(sess_decode_cwd_candidates("sessions").is_empty());
        assert!(sess_decode_cwd_candidates("").is_empty());
        // 根目录候选按存在性挑："/" 在任何 unix 上都存在
        assert_eq!(sess_cwd_from_dirname("--root--"), "/");
        // 不存在的解码结果不冒充工作目录
        assert_eq!(sess_cwd_from_dirname("--no-such-dir-zzz--"), "");
    }

    #[test]
    fn sess_dsh_zstd_fixture_extracts_title_and_cwd() {
        // v0.1.519（③）：真 zstd 小夹具（只含假数据）——头部流式解压后能提出
        // 会话 id / cwd / 首条用户输入标题（截断 40 字、来源 first-input）
        let jsonl = concat!(
            "{\"type\":\"session\",\"sessionId\":\"00000000-1111-2222-3333-444444444444\",\"cwd\":\"/tmp/fake-proj\"}\n",
            "{\"type\":\"user_input\",\"text\":\"帮我给登录页加一个记住我选项顺便把按钮样式也调一下这是第十个字之后的填充内容继续填充\"}\n",
            "{\"type\":\"final\",\"text\":\"done\"}\n",
        );
        let compressed = zstd::stream::encode_all(jsonl.as_bytes(), 3).expect("zstd 压缩夹具应成功");
        let dir = std::env::temp_dir().join(format!("acm-sess-test-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("session.v4.jsonl.zstd");
        std::fs::write(&file, &compressed).expect("写夹具应成功");
        let lines = sess_read_archive_head_lines(&file, 160, 256 * 1024);
        assert!(lines.len() >= 2, "应解出至少前两行，实际 {} 行", lines.len());
        let (id, title, title_source, cwd) = sess_dsh_extract(&lines);
        assert_eq!(id, "00000000-1111-2222-3333-444444444444");
        assert_eq!(cwd, "/tmp/fake-proj");
        assert_eq!(title_source, "first-input");
        assert!(title.starts_with("帮我给登录页加一个记住我选项"), "标题应取自首条输入，实际：{}", title);
        assert!(title.chars().count() <= 41, "首条输入标题应截断到 40 字上下，实际 {} 字", title.chars().count());
        let _ = std::fs::remove_dir_all(&dir);
        // 坏存档（不是 zstd）不许 panic、返回空行走兜底
        let bad = dir.join("bad.jsonl.zstd");
        let _ = std::fs::create_dir_all(&dir);
        std::fs::write(&bad, b"this is not zstd at all").expect("写坏夹具应成功");
        assert!(sess_read_archive_head_lines(&bad, 10, 1024).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn local_store_path_whitelist() {
        // 白名单内的名字落到 ~/.ai-credit-manager/local-store/ 对应文件
        for (name, file) in [
            ("agents-settings", "agents-settings.json"),
            ("agents-tasks", "agents-tasks.json"),
            ("agents-ledger", "agents-ledger.json"),
            ("agents-vault-prune-log", "agents-vault-prune-log.json"),
            ("agents-draft", "agents-draft.json"),
            ("agents-hidden-sessions", "agents-hidden-sessions.json"),
            ("vault-keepalive", "vault-keepalive.json"),
            ("device-key", "device-key.json"),
            ("prefs", "prefs.json"),
        ] {
            let p = local_store_path(name).expect("HOME 应已设置");
            assert!(p.ends_with(file), "{} 应落到 {}", name, file);
            assert!(p.to_string_lossy().contains("local-store"));
        }
        // 白名单外一律拒绝（防任意路径读写）
        assert!(local_store_path("../etc/passwd").is_err());
        assert!(local_store_path("agents").is_err());
        assert!(local_store_path("").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn sensitive_file_write_is_owner_only() {
        // 705 SEC-14：敏感文件落盘 0600、目录 0700，存量宽松文件读路径收紧
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(format!("acm-perm-test-{}", std::process::id()));
        let dir = base.join("local-store");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&dir).expect("建目录");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).expect("放宽目录");
        let path = dir.join("vault-keepalive.json");
        write_sensitive_file_atomic(&path, "cipher").expect("原子写");
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(std::fs::metadata(&base).unwrap().permissions().mode() & 0o777, 0o700);
        // 存量宽松文件：restrict_sensitive_path 收紧
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).expect("放宽文件");
        restrict_sensitive_path(&path);
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn parse_short_version_reads_plist_xml() {
        let plist = "<?xml version=\"1.0\"?><plist><dict>\
            <key>CFBundleShortVersionString</key><string>0.1.500</string>\
            <key>CFBundleVersion</key><string>0.1.500</string></dict></plist>";
        assert_eq!(parse_short_version(plist).as_deref(), Some("0.1.500"));
        assert_eq!(parse_short_version("<dict></dict>"), None);
        assert_eq!(parse_short_version(""), None);
    }

    #[test]
    fn judge_pending_install_confirmed_stale_and_garbage() {
        let marker = "{\"version\":\"0.1.500\",\"armed_at\":1795761300}";
        assert_eq!(
            judge_pending_install(marker, "0.1.500"),
            Some(("0.1.500".to_string(), PendingInstallVerdict::Confirmed))
        );
        assert_eq!(
            judge_pending_install(marker, "0.1.499"),
            Some(("0.1.500".to_string(), PendingInstallVerdict::Stale))
        );
        assert_eq!(judge_pending_install("not json", "0.1.500"), None);
        assert_eq!(judge_pending_install("{\"armed_at\":1}", "0.1.500"), None);
    }
}

#[cfg(test)]
mod agent_vault_tests {
    use super::*;

    #[test]
    fn copy_outcome_truth_table() {
        // 与前端 core/agentVault.ts 的 apfsCopyOutcome 同一真值表
        assert_eq!(vault_copy_outcome(true, true), "cloned");
        assert_eq!(vault_copy_outcome(true, false), "copied");
        assert_eq!(vault_copy_outcome(false, true), "copied");
        assert_eq!(vault_copy_outcome(false, false), "copied");
    }

    #[test]
    fn copy_file_roundtrip_and_fallback() {
        // 沙箱/CI 非 APFS 环境下走普通复制回落，内容必须一致（真机 APFS 走克隆路径）
        let dir = std::env::temp_dir().join(format!("acm-vault-test-{}", vault_now_ms()));
        std::fs::create_dir_all(&dir).unwrap();
        let src = dir.join("a.txt");
        let dst = dir.join("sub").join("a.txt");
        std::fs::write(&src, b"hello vault").unwrap();
        std::fs::create_dir_all(dst.parent().unwrap()).unwrap();
        let how = vault_copy_file(&src, &dst).unwrap();
        assert!(how == "cloned" || how == "copied");
        assert_eq!(std::fs::read(&dst).unwrap(), b"hello vault");
        // 目标已存在时也能覆盖成功（克隆路径会先删目标）
        std::fs::write(&src, b"v2").unwrap();
        assert!(vault_copy_file(&src, &dst).is_ok());
        assert_eq!(std::fs::read(&dst).unwrap(), b"v2");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dir_bytes_sums_recursively() {
        let dir = std::env::temp_dir().join(format!("acm-vault-bytes-{}", vault_now_ms()));
        std::fs::create_dir_all(dir.join("x/y")).unwrap();
        std::fs::write(dir.join("a.bin"), vec![0u8; 100]).unwrap();
        std::fs::write(dir.join("x/y/b.bin"), vec![0u8; 23]).unwrap();
        assert_eq!(vault_dir_bytes(&dir), 123);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod agent_attachment_tests {
    use super::*;

    #[test]
    fn task_id_and_filename_validation() {
        assert!(agent_task_id_ok("task-123_abc"));
        assert!(!agent_task_id_ok(""));
        assert!(!agent_task_id_ok("../task"));
        assert!(!agent_task_id_ok("task/id"));
        assert!(safe_filename("报告.pdf").is_ok());
        assert!(safe_filename("../报告.pdf").is_err());
        assert!(safe_filename("a/b.pdf").is_err());
        assert!(safe_filename("a\\b.pdf").is_err());
    }

    #[test]
    fn project_safe_join_rejects_traversal() {
        let base = std::path::Path::new("/tmp/acm-project");
        assert_eq!(
            agent_safe_join(base, std::path::Path::new("src/main.rs")).unwrap(),
            base.join("src").join("main.rs")
        );
        assert!(agent_safe_join(base, std::path::Path::new("../secret.txt")).is_err());
        assert!(agent_safe_join(base, std::path::Path::new("/etc/passwd")).is_err());
        assert!(agent_safe_join(base, std::path::Path::new("a\\..\\secret.txt")).is_err());
        assert!(agent_safe_join(base, std::path::Path::new("")).is_err());
    }
}

#[cfg(test)]
mod write_dir_guard_tests {
    use super::*;

    fn tmp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("acm-guard-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::canonicalize(&dir).unwrap()
    }

    #[test]
    fn dir_within_allowed_prefix_and_rejects_outside() {
        let allowed = tmp_dir("allowed");
        let outside = tmp_dir("outside");
        let list = vec![allowed.clone()];
        assert!(dir_within_allowed(allowed.to_str().unwrap(), &list).is_ok());
        let sub = allowed.join("sub");
        std::fs::create_dir_all(&sub).unwrap();
        assert!(dir_within_allowed(sub.to_str().unwrap(), &list).is_ok());
        // 尚不存在的子目录（sync 建目录）以祖先判定放行
        assert!(dir_within_allowed(allowed.join("new/nested").to_str().unwrap(), &list).is_ok());
        assert!(dir_within_allowed(outside.to_str().unwrap(), &list).is_err());
        assert!(dir_within_allowed("relative/path", &list).is_err());
        assert!(dir_within_allowed(allowed.join("../outside").to_str().unwrap(), &list).is_err());
        let _ = std::fs::remove_dir_all(&allowed);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn sensitive_dirs_rejected_even_when_allowed() {
        let base = tmp_dir("sens");
        let ssh = base.join(".ssh");
        std::fs::create_dir_all(&ssh).unwrap();
        assert!(is_sensitive_path(&ssh));
        assert!(dir_within_allowed(ssh.to_str().unwrap(), &[base.clone()]).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn checked_open_path_rejects_executables_and_missing() {
        let base = tmp_dir("open");
        let doc = base.join("报告.pdf");
        std::fs::write(&doc, b"x").unwrap();
        assert!(checked_open_path(doc.to_str().unwrap()).is_ok());
        assert!(checked_open_path(base.to_str().unwrap()).is_ok());
        let script = base.join("run.sh");
        std::fs::write(&script, b"#!/bin/sh\n").unwrap();
        assert!(checked_open_path(script.to_str().unwrap()).is_err());
        assert!(checked_open_path(base.join("不存在.pdf").to_str().unwrap()).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}

#[cfg(test)]
mod update_signature_tests {
    use super::*;

    // minisign-verify 官方文档示例向量：公钥/签名对明文 "test" 验签通过
    const DOC_PK_B64: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXkKUldRZjZMUkNHQTlpNTNtbFllY080SXpUNTFUR1Bwdld1Y05TQ2gxQ0JNMFFUYUxuNzNZN0dGTzMK";
    const DOC_SIG_B64: &str = "dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZSBmcm9tIG1pbmlzaWduIHNlY3JldCBrZXkKUlVRZjZMUkNHQTlpNTU5cjNnN1YxcU55SkRBcEdpcDhNZnFjYWRJZ1Q5Q3VoVjNFTWhIb04xbUdUa1VpZEYvejdTcmxRZ1hkeThvZmpiN2JOSkp5bERPb2NyQ284S0x6WndvPQp0cnVzdGVkIGNvbW1lbnQ6IHRpbWVzdGFtcDoxNjMzNzAwODM1CWZpbGU6dGVzdAlwcmVoYXNoZWQKd0xNRGp5OUZMQXV4WjNxNE5sRXZrZ3R5aHJyMGd0VHU2S0M0S0JKZElUYmJPZUFpMXpCSVlvMHY0aVRndDhqSnBJaWRSSm5wOTRBQlFrSkFnQW9vQlE9PQo=";

    #[test]
    fn minisign_doc_vector_verifies_and_tamper_rejected() {
        assert!(verify_minisign(DOC_PK_B64, b"test", DOC_SIG_B64).is_ok());
        assert!(verify_minisign(DOC_PK_B64, b"test!", DOC_SIG_B64).is_err());
        assert!(verify_minisign(DOC_PK_B64, b"test", "not-base64!!").is_err());
        assert!(verify_minisign("bad", b"test", DOC_SIG_B64).is_err());
    }

    #[test]
    fn builtin_pubkey_parses_from_tauri_conf() {
        // 内置公钥必须能从 tauri.conf.json 读出且可被 minisign 解析
        let pk_b64 = updater_pubkey_b64().expect("tauri.conf 应带 updater pubkey");
        let pk_text = decode_b64_text(&pk_b64).expect("pubkey 应为 base64 文本");
        assert!(minisign_verify::PublicKey::decode(&pk_text).is_ok());
    }

    #[test]
    fn validate_update_path_shape() {
        let ok = validate_update_path(
            "releases/download/v0.1.702/macOS-arm64-AI.Cube.app.tar.gz",
            "macOS-arm64-AI.Cube.app.tar.gz",
            Some("0.1.702"),
        );
        assert_eq!(ok.as_deref(), Ok("0.1.702"));
        // 版本不一致、文件名不一致、路径穿越、异形路径一律拒绝
        assert!(validate_update_path("releases/download/v0.1.701/x.tar.gz", "x.tar.gz", Some("0.1.702")).is_err());
        assert!(validate_update_path("releases/download/v0.1.702/y.tar.gz", "x.tar.gz", None).is_err());
        assert!(validate_update_path("releases/download/v0.1.702/../x.tar.gz", "x.tar.gz", None).is_err());
        assert!(validate_update_path("releases/latest/download/x.tar.gz", "x.tar.gz", None).is_err());
        assert!(validate_update_path("releases/download/v0.1.702/x.tar.gz", "../x.tar.gz", None).is_err());
        assert!(validate_update_path("releases/download/v0.1.702/x.tar.gz", "a/b.tar.gz", None).is_err());
    }

    #[test]
    fn verify_downloaded_package_rejects_outside_dir_and_missing_meta() {
        // 更新目录外的文件：哪怕存在也拒绝
        let outside = std::env::temp_dir().join(format!("acm-outside-{}.tar.gz", std::process::id()));
        std::fs::write(&outside, b"fake").unwrap();
        let name = outside.file_name().unwrap().to_string_lossy().to_string();
        assert!(verify_downloaded_package(&outside, &name, None).is_err());
        let _ = std::fs::remove_file(&outside);
        // 更新目录内但无校验记录侧车：拒绝（旧版待安装包走重新下载/官方通道）
        let dir = update_tmp_dir();
        std::fs::create_dir_all(&dir).unwrap();
        let inside = dir.join("acm-test-nometa.app.tar.gz");
        std::fs::write(&inside, b"fake").unwrap();
        let _ = std::fs::remove_file(update_meta_path(&inside));
        assert!(verify_downloaded_package(&inside, "acm-test-nometa.app.tar.gz", None).is_err());
        let _ = std::fs::remove_file(&inside);
        // 不存在的文件：拒绝
        assert!(verify_downloaded_package(&dir.join("nope.app.tar.gz"), "nope.app.tar.gz", None).is_err());
    }
}
