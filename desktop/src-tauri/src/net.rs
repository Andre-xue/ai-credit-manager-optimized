// v0.1.714 DUP-04 大文件拆分：网络与供应商 API（共享 HTTP 客户端、URL/IP 校验、call_provider_*）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;


/// 进程级共享 HTTP Client：复用 TLS 连接池，避免每次调用重新握手（性能）。
/// v0.1.285 起禁用重定向：云端请求带会话令牌/自定义头，reqwest 跟随重定向时不会剥离
/// 自定义头，3xx 跳到内网/第三方会同时构成 SSRF 与凭据外泄面；官方端点本就不应重定向。
pub(crate) fn shared_http_client() -> &'static reqwest::Client {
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

pub(crate) fn shared_provider_client() -> &'static reqwest::Client {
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
pub(crate) fn validate_proxy_url(raw: &str) -> Result<reqwest::Url, String> {
    validate_proxy_url_opts(raw, false)
}

pub(crate) fn validate_proxy_url_opts(raw: &str, allow_remote_http: bool) -> Result<reqwest::Url, String> {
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
pub(crate) fn validate_media_url(raw: &str) -> Result<reqwest::Url, String> {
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
pub(crate) fn is_public_ip(ip: &std::net::IpAddr) -> bool {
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
pub(crate) async fn validate_resolved_public(u: &reqwest::Url) -> Result<(), String> {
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
pub(crate) fn is_internal_ip(ip: &std::net::IpAddr) -> bool {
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
pub(crate) fn is_local_host(host: &str) -> bool {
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
pub(crate) fn validate_local_service_url(raw: &str) -> Result<String, String> {
    let u = reqwest::Url::parse(raw).map_err(|_| "URL 格式不合法".to_string())?;
    if u.scheme() != "https" && u.scheme() != "http" { return Err("仅允许 http(s) 协议".into()) }
    let host = u.host_str().ok_or_else(|| "URL 缺少主机".to_string())?;
    if !is_local_host(host) { return Err("本地服务地址只允许本机或局域网地址".into()) }
    Ok(u.to_string().trim_end_matches('/').to_string())
}

/// 通用服务地址校验（VoiceStudio 等用户自填端点）：本机/局域网走本地规则，公网走 validate_proxy_url。
pub(crate) fn validate_service_url(raw: &str) -> Result<String, String> {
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
pub(crate) async fn call_provider_api(url: String, api_key: String, body_json: String, method: String, headers_json: Option<String>) -> Result<String, String> {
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

    let resp = req.send().await.map_err(|e| reqwest_error_text(&e, &url))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| format!("读取响应失败：{}", e))?;
    if !status.is_success() {
        // 错误里带上实际请求的 URL 与请求体，便于定位 415 等兼容性问题（不含 api_key）
        let method = req::method_name(&m);
        return Err(format!("接口返回 {} [{} {} body={}]：{}",
            status.as_u16(), method, url.split(['?', '#']).next().unwrap_or(&url),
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
pub(crate) async fn call_provider_transcribe(url: String, api_key: String, model: String, file_name: String, mime: String, file_base64: String) -> Result<String, String> {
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
        .send().await.map_err(|e| reqwest_error_text(&e, &url))?;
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

