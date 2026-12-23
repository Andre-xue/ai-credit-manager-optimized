// v0.1.714 DUP-04 大文件拆分：MCP stdio 桥、写文件目录白名单、生物识别、文件/图库命令。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ---------------- MCP 服务器 stdio 桥（v0.1.264） ----------------
// 本地 MCP 服务器就是普通子进程：JSON-RPC 按行走 stdin/stdout。
// 前端用 mcp_write 写入一行请求、用 mcp_read 轮询取走新到的 stdout 行（无需 Tauri 事件）。

pub(crate) struct McpProc {
    pub(crate) child: std::process::Child,
    pub(crate) stdin: std::process::ChildStdin,
    pub(crate) lines: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    pub(crate) logs: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
}

pub(crate) fn mcp_procs() -> &'static std::sync::Mutex<std::collections::HashMap<String, McpProc>> {
    static PROCS: OnceLock<std::sync::Mutex<std::collections::HashMap<String, McpProc>>> = OnceLock::new();
    PROCS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

pub(crate) fn mcp_drain<R: std::io::Read + Send + 'static>(stream: R, buf: std::sync::Arc<std::sync::Mutex<Vec<String>>>, cap: usize) {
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

pub(crate) fn app_data_root() -> Option<std::path::PathBuf> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
    Some(std::path::PathBuf::from(home).join(".ai-credit-manager"))
}

pub(crate) fn allowed_dirs_file() -> Option<std::path::PathBuf> {
    app_data_root().map(|r| r.join("local-store").join("allowed-dirs.json"))
}

pub(crate) fn load_allowed_dirs() -> Vec<std::path::PathBuf> {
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
pub(crate) fn register_allowed_dir(dir: &str) {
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
pub(crate) fn is_sensitive_path(canon: &std::path::Path) -> bool {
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
pub(crate) fn dir_within_allowed(dir: &str, allowed: &[std::path::PathBuf]) -> Result<std::path::PathBuf, String> {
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
pub(crate) fn checked_write_dir(dir: &str) -> Result<std::path::PathBuf, String> {
    dir_within_allowed(dir, &load_allowed_dirs())
}

/// open_external_path 收敛（SEC-10）：只打开真实存在的文件/目录，
/// 拒绝可执行/脚本/App 包（打开即运行）与敏感目录内文件。
pub(crate) fn checked_open_path(path: &str) -> Result<std::path::PathBuf, String> {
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
pub(crate) fn open_external_path(path: String) -> Result<(), String> {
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
pub(crate) fn mcp_audit_log(id: &str, command: &str, args: &[String]) {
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
pub(crate) fn mcp_start(id: String, command: String, args: Vec<String>) -> Result<u32, String> {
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
pub(crate) fn mcp_write(id: String, line: String) -> Result<(), String> {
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
pub(crate) fn mcp_read(id: String) -> Vec<String> {
    let map = match mcp_procs().lock() { Ok(m) => m, Err(_) => return Vec::new() };
    match map.get(&id) {
        Some(entry) => entry.lines.lock().map(|mut v| std::mem::take(&mut *v)).unwrap_or_default(),
        None => Vec::new(),
    }
}

#[tauri::command]
pub(crate) fn mcp_stop(id: String) -> Result<(), String> {
    let mut map = mcp_procs().lock().map_err(|_| "MCP 进程表锁定失败".to_string())?;
    if let Some(mut entry) = map.remove(&id) {
        let _ = entry.child.kill();
        let _ = entry.child.wait();
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn mcp_running(id: String) -> bool {
    let mut map = match mcp_procs().lock() { Ok(m) => m, Err(_) => return false };
    match map.get_mut(&id) {
        Some(entry) => matches!(entry.child.try_wait(), Ok(None)),
        None => false,
    }
}

#[tauri::command]
pub(crate) fn mcp_logs(id: String) -> String {
    let map = match mcp_procs().lock() { Ok(m) => m, Err(_) => return String::new() };
    match map.get(&id) {
        Some(entry) => entry.logs.lock().map(|v| v.join("\n")).unwrap_or_default(),
        None => String::new(),
    }
}

/// 官方只读用量代理：仅允许白名单官方端点，绕过桌面端 CORS 限制。
/// 不接收任意 URL，防止被用作开放代理（SSRF）；不存储任何凭证。
/// 定位 Touch ID helper 二进制（开发态与打包态）
pub(crate) fn biometric_helper_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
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
pub(crate) async fn biometric_available(app: tauri::AppHandle) -> Result<bool, String> {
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
pub(crate) async fn biometric_auth(app: tauri::AppHandle) -> Result<bool, String> {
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
pub(crate) async fn choose_save_dir() -> Result<Option<String>, String> {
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
pub(crate) fn safe_filename(filename: &str) -> Result<String, String> {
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
pub(crate) fn icloud_drive_dir() -> Option<String> {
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
pub(crate) async fn video_thumb(path: String) -> Result<String, String> {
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
pub(crate) async fn media_thumb(path: String) -> Result<String, String> {
    video_thumb(path).await
}

/// asset 协议运行时 scope 登记（v0.1.571，安全审计修复 3/4）：tauri.conf.json 的
/// assetProtocol 静态 scope 已从 $HOME/** 收窄为空，WebView 经 asset: 能读到的
/// 本地文件只剩经本命令登记过的——前端在 convertFileSrc 打开文件前登记单个
/// 文件（图库大图/悬停视频、文件管理待播视频），在图库扫描与文件管理根目录
/// 就绪时登记整个目录。登记面只覆盖用户正在用的来源，不再整片开放主目录。
#[tauri::command]
pub(crate) fn asset_scope_allow(app: tauri::AppHandle, path: String, is_dir: bool) -> Result<(), String> {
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
pub(crate) struct GalleryItem {
    pub(crate) path: String,
    pub(crate) size: u64,
    pub(crate) mtime: u64,
}

/// 图库扫描（v0.1.339）：递归列出一个文件夹内的图片/视频文件（路径/大小/修改时间秒），
/// 跳过隐藏项，深度 ≤5、总量 ≤5000，供 AI 图库按日期分组展示
#[tauri::command]
pub(crate) fn gallery_scan(dir: String) -> Result<Vec<GalleryItem>, String> {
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
pub(crate) fn find_photos_library_package() -> Option<std::path::PathBuf> {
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
pub(crate) fn photos_library_dir() -> Option<String> {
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
pub(crate) fn run_photos_sqlite(db: &std::path::Path, sql: &str) -> Result<String, String> {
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

pub(crate) const PHOTOS_SQL_FULL: &str = "SELECT ZFILENAME AS name, ZDIRECTORY AS dir, CAST(ZDATECREATED AS INTEGER) AS created, ZKIND AS kind, COALESCE(ZVIDEODURATION, 0) AS dur FROM ZASSET WHERE ZTRASHEDSTATE = 0 AND ZHIDDEN = 0 LIMIT 80000";
pub(crate) const PHOTOS_SQL_MIN: &str = "SELECT ZFILENAME AS name, ZDIRECTORY AS dir, CAST(ZDATECREATED AS INTEGER) AS created, ZKIND AS kind FROM ZASSET WHERE ZTRASHEDSTATE = 0 LIMIT 80000";

/// 照片数据库全量资产（v0.1.347，Ethan 选 B 方案）：读 Photos.sqlite 列出全部照片/视频，
/// 逐项核对 originals 里有没有本地原文件——没有的就是只在 iCloud 云端的项（local=false）。
#[tauri::command]
pub(crate) fn photos_db_assets() -> Result<serde_json::Value, String> {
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
pub(crate) fn photos_access_probe() -> Result<String, String> {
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

/// 将文本文件写入指定目录
#[tauri::command]
pub(crate) async fn write_file_to_dir(dir: String, filename: String, content: String) -> Result<String, String> {
    use std::io::Write;
    let path = checked_write_dir(&dir)?.join(safe_filename(&filename)?);
    let mut f = std::fs::File::create(&path).map_err(|e| format!("创建文件失败：{}", e))?;
    f.write_all(content.as_bytes()).map_err(|e| format!("写入失败：{}", e))?;
    Ok(path.to_string_lossy().to_string())
}

/// 写二进制文件到指定目录（content 为 base64），用于 docx / 图片等
#[tauri::command]
pub(crate) async fn write_binary_to_dir(dir: String, filename: String, content_base64: String) -> Result<String, String> {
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
pub(crate) async fn sync_file_read(dir: String, filename: String) -> Result<Option<String>, String> {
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
pub(crate) async fn sync_file_write(dir: String, filename: String, content: String) -> Result<String, String> {
    use std::io::Write;
    let checked = checked_write_dir(&dir)?;
    std::fs::create_dir_all(&checked).map_err(|e| format!("创建目录失败：{}", e))?;
    let path = checked.join(safe_filename(&filename)?);
    let mut f = std::fs::File::create(&path).map_err(|e| format!("创建文件失败：{}", e))?;
    f.write_all(content.as_bytes()).map_err(|e| format!("写入失败：{}", e))?;
    Ok(path.to_string_lossy().to_string())
}

