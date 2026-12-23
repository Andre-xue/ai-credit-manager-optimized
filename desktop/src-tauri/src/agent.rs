// v0.1.714 DUP-04 大文件拆分：Agent 工作台检测与多账户凭据目录（含 Antigravity 钥匙串）。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ---------------- Agent 工作台（v0.1.507） ----------------
// 宿主派活的桌面能力层：① 检测本机已装 Agent（桌面 .app / CLI）；
// ② CLI 型 Agent 真派活：spawn 子进程（新进程组、环境变量注入、输出缓冲轮询、停止杀进程组）；
// ③ 桌面型 Agent 按需打开（open -a / open -b，只打开不强杀）；
// ④ 文件保险箱：工作目录基线镜像 + 运行中 diff 把被改/被删文件的上一版沉入保险箱 + 一键还原。
// 保险箱只存本机 ~/.ai-credit-manager/agent-vault/，不进云同步/备份。

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentProbeIn {
    pub(crate) id: String,
    #[serde(default)]
    pub(crate) app_names: Vec<String>,
    #[serde(default)]
    pub(crate) bundle_ids: Vec<String>,
    #[serde(default)]
    pub(crate) cli_names: Vec<String>,
}

#[derive(serde::Serialize)]
pub(crate) struct AgentDetectOut {
    pub(crate) id: String,
    pub(crate) installed: bool,
    pub(crate) via: String,
    pub(crate) path: String,
    /// v0.1.509：桌面应用与 CLI 命令双通道分开回报（档位判定要用）
    #[serde(rename = "appPath")]
    pub(crate) app_path: String,
    #[serde(rename = "cliPath")]
    pub(crate) cli_path: String,
    #[serde(rename = "cliVersion")]
    pub(crate) cli_version: String,
}

/// HOME 下常见 CLI 落点（纯函数，单测钉住）：GUI 进程 PATH 不全，官方脚本
/// 安装型 Agent 的落点必须逐个收进来，否则装完也检测不到（v0.1.580：
/// Kimi Code 官方脚本装到 ~/.kimi-code/bin，此前不在清单、装完仍报未安装；
/// agy 官方脚本落 ~/.local/bin，已在清单）。
pub(crate) fn agent_cli_home_dirs(home: &std::path::Path) -> Vec<std::path::PathBuf> {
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

pub(crate) fn agent_cli_dirs() -> Vec<std::path::PathBuf> {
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

pub(crate) fn agent_cli_name_ok(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

/// 快速解析 CLI：只查已知 bin 目录（v0.1.582 首屏探测用，不起 shell）。
pub(crate) fn agent_resolve_cli_fast(name: &str) -> Option<std::path::PathBuf> {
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
pub(crate) fn agent_shell_which_batch(names: &[String]) -> std::collections::HashMap<String, std::path::PathBuf> {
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
pub(crate) fn agent_resolve_cli(name: &str) -> Option<std::path::PathBuf> {
    if let Some(p) = agent_resolve_cli_fast(name) { return Some(p); }
    agent_shell_which_batch(&[name.to_string()]).remove(name)
}

pub(crate) fn agent_app_path(name: &str) -> Option<std::path::PathBuf> {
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

pub(crate) fn agent_detect_finish(mut out: AgentDetectOut) -> AgentDetectOut {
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
pub(crate) fn agent_detect_one_fast(p: &AgentProbeIn) -> AgentDetectOut {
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

pub(crate) fn agent_mdfind_app(bundle_ids: &[String]) -> String {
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
pub(crate) fn agent_detect(probes: Vec<AgentProbeIn>, mode: Option<String>) -> Vec<AgentDetectOut> {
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
pub(crate) fn agent_child_path(cmd_path: &std::path::Path) -> std::ffi::OsString {
    let mut dirs = agent_cli_dirs();
    if let Some(parent) = cmd_path.parent() {
        let p = parent.to_path_buf();
        dirs.retain(|d| d != &p);
        dirs.insert(0, p);
    }
    std::env::join_paths(dirs).unwrap_or_default()
}

/// 版本行像不像报错（env:/error 开头、No such file 等）：像就绝不把原文当版本号回显
pub(crate) fn agent_version_line_ok(line: &str) -> bool {
    let l = line.trim();
    if l.is_empty() { return false }
    let low = l.to_lowercase();
    !(low.starts_with("env:") || low.starts_with("error")
        || low.contains("no such file or directory") || low.contains("permission denied"))
}

/// 无头三家（dsh/codex/agy）的版本行：界面如实展示，headless 接口随版本变，失败靠降档兜底。
/// v0.1.511（③）：与派活同口径补 PATH（此前裸跑，dsh 这种 env node 脚本必报 env: node，
/// 报错行还被当成版本号显示在 Agent 管理里）；退出非零或输出像报错一律返回空串。
pub(crate) fn agent_cli_version(path: &std::path::Path, name: &str) -> String {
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
pub(crate) struct AgentAccountProbeIn {
    pub(crate) entry_id: String,
    pub(crate) agent_id: String,
    /// "native" = 用户原生凭据目录；"isolated" = ~/.ai-credit-manager/agents/creds/<agent>/<entry>
    pub(crate) cred_dir: String,
    /// 原生目录相对 HOME 的路径（注册表写死，如 ".dsh" / ".gemini/antigravity-cli"）
    pub(crate) native_home: String,
    /// 登录态探测文件（相对凭据目录，如 ".credentials.yaml" / "auth.json"）
    pub(crate) probe_file: String,
    /// 探测文件缺失时的语义："no" = 确定未登录；"unknown" = 读不到（如登录存在系统钥匙串）
    pub(crate) missing_means: String,
    /// v0.1.512（④）：多段相对探测路径（如 ".gemini/antigravity-cli"）；非空时优先于
    /// probe_file，存在性按文件或目录都算
    #[serde(default)]
    pub(crate) probe_path: String,
    /// 探测目标存在时的语义："unknown" = 存在也只证明跑过、不证明已登录（agy 的状态
    /// 目录在登录前就会被建出来，真令牌在系统钥匙串里读不到），登录态留给派活实证
    #[serde(default)]
    pub(crate) probe_exists_means: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentAccountStatusOut {
    pub(crate) entry_id: String,
    pub(crate) dir_path: String,
    pub(crate) dir_exists: bool,
    /// "yes" | "no" | "unknown"
    pub(crate) login: String,
}

/// 路径段安全校验：只许字母数字与 - _ .，且不能是 "." / ".."，防目录穿越
pub(crate) fn agent_safe_segment(seg: &str) -> bool {
    !seg.is_empty() && seg.len() <= 80 && seg != "." && seg != ".."
        && seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

pub(crate) fn agent_account_dir(agent_id: &str, entry_id: &str, cred_dir: &str, native_home: &str) -> Option<std::path::PathBuf> {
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
pub(crate) fn agent_account_probe(probes: Vec<AgentAccountProbeIn>) -> Vec<AgentAccountStatusOut> {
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
pub(crate) fn agent_which(name: String) -> String {
    if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return String::new();
    }
    agent_resolve_cli(&name).map(|p| p.to_string_lossy().to_string()).unwrap_or_default()
}

/// 为新账户条目建隔离凭据目录；Codex 额外预置「凭据存文件」配置，登录才会落进本目录的 auth.json
#[tauri::command]
pub(crate) fn agent_account_create_dir(agent_id: String, entry_id: String) -> Result<String, String> {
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
pub(crate) fn agent_account_delete_dir(agent_id: String, entry_id: String) -> Result<String, String> {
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
pub(crate) fn agent_agy_paths(home: &std::path::Path, entry_id: &str) -> Option<(std::path::PathBuf, std::path::PathBuf, std::path::PathBuf, std::path::PathBuf)> {
    if !agent_safe_segment(entry_id) { return None }
    let agent_root = home.join(".ai-credit-manager").join("agents").join("creds").join("antigravity");
    let dir = agent_root.join(entry_id);
    let kc_dir = dir.join("Library").join("Keychains");
    let kc_link = kc_dir.join("login.keychain-db");
    let kc_real = kc_dir.join("agy.keychain-db");
    let kcpass = agent_root.join(format!("{entry_id}.kcpass"));
    Some((dir, kc_link, kc_real, kcpass))
}

pub(crate) fn agent_agy_kcpass_path(entry_id: &str) -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    agent_agy_paths(&home, entry_id).map(|(_, _, _, p)| p)
}

/// login.keychain-db 链接路径（agy 按 HOME 打开的那把钥匙串名）
pub(crate) fn agent_agy_keychain_path(entry_id: &str) -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    agent_agy_paths(&home, entry_id).map(|(_, kc, _, _)| kc)
}

/// agy.keychain-db 真实文件路径（App 建串/解锁只走这条）
pub(crate) fn agent_agy_keychain_real_path(entry_id: &str) -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    agent_agy_paths(&home, entry_id).map(|(_, _, kc, _)| kc)
}

/// 条目 HOME 下 agy 令牌文件的路径（与登录态探测同口径：状态目录
/// .gemini/antigravity-cli 下的 antigravity-oauth-token）。只查存在性、绝不读内容；
/// 解锁失败时用它判断条目是否登录过——没登录过才许重建钥匙串，已有登录的不许动。
pub(crate) fn agent_agy_token_path(entry_id: &str) -> Option<std::path::PathBuf> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    agent_agy_paths(&home, entry_id).map(|(dir, _, _, _)| dir.join(".gemini").join("antigravity-cli").join("antigravity-oauth-token"))
}

/// 条目钥匙串的形态（v0.1.526）：真实文件 agy.keychain-db 与 login 链接的关系。
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub(crate) enum AgyKcState {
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
pub(crate) fn agent_agy_kc_state(real_ino: Option<u64>, link_ino: Option<u64>) -> AgyKcState {
    match (real_ino, link_ino) {
        (Some(r), Some(l)) if r == l => AgyKcState::Ready,
        (Some(_), None) => AgyKcState::LinkMissing,
        (Some(_), Some(_)) => AgyKcState::Legacy,
        (None, Some(_)) => AgyKcState::Legacy,
        (None, None) => AgyKcState::Absent,
    }
}

/// 采集条目钥匙串的当前形态：两处路径各取跟随链接的 metadata.ino 喂判定函数。
pub(crate) fn agent_agy_kc_state_now(real: &std::path::Path, link: &std::path::Path) -> AgyKcState {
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
pub(crate) fn agent_agy_make_link(real: &std::path::Path, link: &std::path::Path) -> Result<(), String> {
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
pub(crate) fn agent_agy_truncate(s: &str, max_chars: usize) -> String {
    let trimmed = s.trim();
    if trimmed.chars().count() <= max_chars { return trimmed.to_string() }
    let head: String = trimmed.chars().take(max_chars).collect();
    format!("{head}…")
}

/// 拼解锁失败诊断串（纯函数，可单测）：每步一行「步骤名：该步系统输出首行」，
/// 输出为空写「（无输出）」；每行再截断到 200 字，保证整串能完整进报错区。
pub(crate) fn agent_agy_format_diag(steps: &[(String, String)]) -> String {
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
pub(crate) fn agent_agy_try_unlock(helper: &std::path::Path, real: &std::path::Path, link: &std::path::Path, pw: &str) -> Result<(), String> {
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

pub(crate) fn agent_agy_load_or_make_password(entry_id: &str) -> Result<String, String> {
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
pub(crate) fn agy_keychain_helper_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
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
pub(crate) fn agent_agy_keychain_helper(helper: &std::path::Path, action: &str, kc: &std::path::Path, pw: &str) -> (bool, String) {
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
pub(crate) const AGY_SEARCH_LIST_DBNAME: &str = "Library/Keychains/login.keychain";

/// 合并时插入的单条 dict（缩进与系统自写格式一致：dict 在 array 内两级
/// tab、键值三级 tab）。GUID 是 login 串的固定 GUID、SubserviceType 6，
/// 与真机 plist 里系统自写的每条记录同格式。
pub(crate) const AGY_SEARCH_LIST_DICT: &str = "\t\t<dict>\n\t\t\t<key>DbName</key>\n\t\t\t<string>~/Library/Keychains/login.keychain</string>\n\t\t\t<key>GUID</key>\n\t\t\t<string>{87191ca3-0fc9-11d4-849a-000502b52122}</string>\n\t\t\t<key>SubserviceType</key>\n\t\t\t<integer>6</integer>\n\t\t</dict>\n";

/// 新建 com.apple.security.plist 的全文模板（v0.1.537）：与 2026-11-29
/// 真机手工直写并当场验通的内容逐字一致——写入后以条目 HOME 查搜索列表
/// 立刻含条目自己的 login.keychain-db，agy 直进登录、无任何弹窗。
pub(crate) const AGY_SEARCH_LIST_PLIST_FRESH: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n<plist version=\"1.0\">\n<dict>\n\t<key>DLDBSearchList</key>\n\t<array>\n\t\t<dict>\n\t\t\t<key>DbName</key>\n\t\t\t<string>~/Library/Keychains/login.keychain</string>\n\t\t\t<key>GUID</key>\n\t\t\t<string>{87191ca3-0fc9-11d4-849a-000502b52122}</string>\n\t\t\t<key>SubserviceType</key>\n\t\t\t<integer>6</integer>\n\t\t</dict>\n\t</array>\n</dict>\n</plist>\n";

/// 纯函数（可单测）：由条目现有 plist 内容算出登记后的内容。
/// - None（文件不存在）→ 全新模板；
/// - 已含 login 串登记 → 原样返回（幂等，调用方据此跳过重写）；
/// - 有 DLDBSearchList 数组但缺本条 → 只在该数组末尾插入本条 dict，
///   文件里已有条目与其余内容逐字保留；
/// - 结构认不出（无 DLDBSearchList / 无数组收尾）→ None，调用方如实
///   报错、绝不覆盖原文件。
pub(crate) fn agent_agy_search_list_merged(existing: Option<&str>) -> Option<String> {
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
pub(crate) fn agent_agy_register_in_search_list(entry_dir: &std::path::Path) -> (bool, String) {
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
pub(crate) fn agent_agy_create_keychain(helper: &std::path::Path, entry_dir: &std::path::Path, real: &std::path::Path, link: &std::path::Path, pw: &str) -> Result<(), String> {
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
pub(crate) fn agent_agy_setup_entry(app: tauri::AppHandle, entry_id: String) -> Result<String, String> {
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
pub(crate) fn agent_agy_unlock_keychain(app: tauri::AppHandle, entry_id: String) -> Result<(), String> {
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
pub(crate) fn agent_agy_ensure_search_list(app: tauri::AppHandle, entry_id: String) -> bool {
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

