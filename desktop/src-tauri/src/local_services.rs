// v0.1.714 DUP-04 大文件拆分：系统打开/权限面板、官方用量代理、本地服务探测与内存。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

/// 打开客户端协议链接（v0.1.413：游戏链接直达桌面客户端）。
/// 只放行 steam:// 与 com.epicgames.launcher:// 两个 scheme，其余一律拒绝；
/// 校验不含空白与控制字符，杜绝 cmd/shell 元字符注入面。
/// 返回是否成功发起：macOS 下 `open <url>` 在没有应用注册该 scheme 时返回非 0，
/// 调用方据此回落浏览器；Windows 的 rundll32 退出码不可靠，基本总返回 true，
/// 属尽力而为（Ethan 在 Mac 上，macOS 路径是实测主线）。
#[tauri::command]
pub(crate) async fn open_protocol_url(url: String) -> Result<bool, String> {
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
pub(crate) async fn open_mic_settings() -> Result<(), String> {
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
pub(crate) async fn open_speech_settings() -> Result<(), String> {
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
pub(crate) async fn is_app_installed(bundle_ids: Vec<String>, exe_names: Vec<String>) -> Result<bool, String> {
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
pub(crate) async fn open_local_app(bundle_ids: Vec<String>, exe_names: Vec<String>) -> Result<bool, String> {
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
pub(crate) async fn send_notification(title: String, body: String) -> Result<(), String> {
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
pub(crate) async fn inferbase_part(client: &reqwest::Client, path: &str, api_key: &str) -> Result<serde_json::Value, String> {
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
pub(crate) async fn proxy_usage(provider: String, api_key: String) -> Result<serde_json::Value, String> {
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
pub(crate) fn fp_ollama(v: &serde_json::Value) -> bool { v.get("models").is_some() }
/// ComfyUI GET /system_stats 返回 {"system":...,"devices":...}
pub(crate) fn fp_comfyui(v: &serde_json::Value) -> bool { v.get("system").is_some() && v.get("devices").is_some() }
/// LM Studio GET /v1/models 返回 OpenAI 格式 {"data":[...]}
pub(crate) fn fp_lmstudio(v: &serde_json::Value) -> bool { v.get("data").is_some() }

/// Qwen3-TTS /health 指纹：status ok 且带 model 字段（只认 status 的话无关 Web 服务也常回 ok）
pub(crate) fn fp_qwentts(v: &serde_json::Value) -> bool {
    v.get("status").and_then(|s| s.as_str()) == Some("ok") && v.get("model").is_some()
}

/// 探测本机正在运行的本地模型服务（Ollama / ComfyUI / LM Studio 等）。
/// 不再仅凭 TCP 端口开放就认定（会把占用 8080/5000 的无关程序误报为本地服务），
/// 而是对每个候选地址发真实 HTTP 请求做指纹校验，只有响应匹配服务特征才返回。
/// 返回实际可连接的网关地址与端口，前端只读展示、不可修改。
#[tauri::command]
pub(crate) async fn detect_local_services() -> Result<Vec<serde_json::Value>, String> {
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
pub(crate) fn parse_memsize_bytes_macos(out: &str) -> Option<f64> {
    let bytes: u64 = out.trim().parse().ok()?;
    Some(bytes as f64 / (1024.0 * 1024.0 * 1024.0))
}

/// 从 Linux /proc/meminfo 的 MemTotal 行解析物理内存 GB（kB → GB）
pub(crate) fn parse_meminfo_linux(out: &str) -> Option<f64> {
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
pub(crate) fn get_system_memory_gb() -> f64 {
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

