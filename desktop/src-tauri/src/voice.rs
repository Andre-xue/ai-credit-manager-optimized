// v0.1.714 DUP-04 大文件拆分：本地语音服务（Qwen3-TTS、百炼 TTS、Edge 音色、VoiceStudio）与本地服务启停。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ==================== Qwen3-TTS 本地服务（MLX 后端，仅 Apple 芯片 Mac） ====================
// 首次安装与服务管理：venv 在 ~/.ai-credit-manager/qwen-tts/.venv，模型走 HF 缓存。

/// Qwen3-TTS 本机服务端口（mlx-tts-server 默认 8000 易撞，改用专属端口）
pub(crate) const QWENTTS_PORT: u16 = 18123;
/// MLX 量化版 Base 模型（官方 mlx-tts-server 支持表内 0.6B 克隆档；权重约 1GB）
pub(crate) const QWENTTS_MODEL: &str = "mlx-community/Qwen3-TTS-12Hz-0.6B-Base-4bit";
pub(crate) const QWENTTS_URL: &str = "http://127.0.0.1:18123";

/// Qwen3-TTS 本机目录：~/.ai-credit-manager/qwen-tts（venv + 服务日志）
pub(crate) fn qwentts_dir() -> std::path::PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    std::path::Path::new(&home).join(".ai-credit-manager").join("qwen-tts")
}

pub(crate) fn qwentts_venv_bin() -> std::path::PathBuf {
    qwentts_dir().join(".venv").join("bin")
}

/// HF 缓存里的 MLX 模型是否已下载（snapshot_download 默认缓存位置）
pub(crate) fn qwentts_model_cached() -> bool {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let dir = std::path::Path::new(&home)
        .join(".cache").join("huggingface").join("hub")
        .join("models--mlx-community--Qwen3-TTS-12Hz-0.6B-Base-4bit");
    dir.join("snapshots").exists()
}

/// 检测单个本地服务是否正在运行（HTTP 指纹校验，返回服务实际地址或 null）。
/// key: ollama / comfyui / lmstudio / qwentts
#[tauri::command]
pub(crate) async fn check_local_service(key: String) -> Option<String> {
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
pub(crate) fn managed_pids_path() -> std::path::PathBuf {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    std::path::Path::new(&home).join(".ai-credit-manager").join("local-services.json")
}

/// 读取 App 启动的服务 PID 映射：{ "ollama": 1234, "comfyui": 5678 }
pub(crate) fn load_managed_pids() -> std::collections::HashMap<String, u32> {
    let path = managed_pids_path();
    std::fs::read_to_string(path).ok()
        .and_then(|s| serde_json::from_str::<std::collections::HashMap<String, u32>>(&s).ok())
        .unwrap_or_default()
}

/// 保存 App 启动的服务 PID 映射
pub(crate) fn save_managed_pids(map: &std::collections::HashMap<String, u32>) {
    let path = managed_pids_path();
    if let Some(dir) = path.parent() { let _ = std::fs::create_dir_all(dir); }
    if let Ok(json) = serde_json::to_string(map) { let _ = std::fs::write(path, json); }
}

/// 进程是否处于僵尸态（unix：ps 状态以 Z 开头）。僵尸进程已实际死亡——不占端口、
/// 不耗内存，只剩进程表里一条待父进程回收的记录；kill -0 对僵尸仍返回成功，
/// 不能据此判活。本 App spawn 的服务子进程句柄在记录 PID 后即被丢弃、无人 waitpid，
/// 被终止后正会停在僵尸态：v0.1.497 真机上 stop 因此永远误报「仍有进程未退出」
/// （PID 与托管记录完全一致、端口其实早已释放），v0.1.499 在此定位并修复。
pub(crate) fn pid_is_zombie(pid: u32) -> bool {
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
pub(crate) fn pid_alive(pid: u32) -> bool {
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
pub(crate) fn port_listener_pids(port: u16) -> Vec<u32> {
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
pub(crate) fn signal_pid(pid: u32, force: bool) -> bool {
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
pub(crate) fn wait_pids_exit(pids: &[u32], max_ms: u64) -> Vec<u32> {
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
pub(crate) fn stop_pids_confirmed(pids: &[u32]) -> (Vec<u32>, Vec<u32>, Vec<u32>) {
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
pub(crate) fn pid_command(pid: u32) -> String {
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
pub(crate) fn ollama_app_running() -> bool {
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
pub(crate) fn quit_ollama_app() -> bool {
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
pub(crate) fn ollama_program() -> String {
    for p in ["/opt/homebrew/bin/ollama", "/usr/local/bin/ollama", "/Applications/Ollama.app/Contents/Resources/ollama"] {
        if std::path::Path::new(p).exists() { return p.to_string(); }
    }
    "/opt/homebrew/bin/ollama".to_string()
}

/// 某服务是否由本 App 启动且仍在运行（供前端决定是否显示"停止"按钮）
#[tauri::command]
pub(crate) fn is_service_app_managed(key: String) -> bool {
    load_managed_pids().get(&key).copied().map(pid_alive).unwrap_or(false)
}

/// 启动本机本地模型服务的后台进程（不打开 GUI 窗口，不改系统自启）。
/// Ollama: ollama serve；ComfyUI: venv python main.py --listen 127.0.0.1 --port 8188。
/// 成功启动后记录 PID，仅这些由 App 启动的进程可被 stop_local_service 停止。
#[tauri::command]
pub(crate) fn start_local_service(key: String, launch_desktop: bool) -> Result<String, String> {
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
pub(crate) fn stop_local_service(key: String) -> Result<String, String> {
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
pub(crate) fn service_port(key: &str) -> Option<u16> {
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
pub(crate) fn stop_service_by_port(key: String) -> Result<String, String> {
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
pub(crate) fn reconcile_local_service(key: String) -> Result<(bool, String), String> {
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
pub(crate) fn qwentts_find_python() -> Option<(String, String)> {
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
pub(crate) fn run_captured(program: &str, args: &[String], work_dir: Option<&str>) -> (bool, String) {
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
pub(crate) fn read_tail_lines(path: &std::path::Path, max_lines: usize) -> Vec<String> {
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
pub(crate) async fn qwentts_status() -> Result<String, String> {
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
pub(crate) fn qwentts_setup() -> Result<String, String> {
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
pub(crate) async fn qwentts_test() -> Result<String, String> {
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
pub(crate) static QWENTTS_SYNTH_CANCEL: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 取消一次正在进行的 Qwen3-TTS 合成（v0.1.428：试听/朗读卡住时可取消）。
#[tauri::command]
pub(crate) fn qwentts_cancel_synthesize() {
    QWENTTS_SYNTH_CANCEL.store(true, std::sync::atomic::Ordering::SeqCst);
}

/// Qwen3-TTS 本地克隆合成：POST /v1/audio/clone（multipart：input 文本 + ref_audio 参考音频 + ref_text 原文）。
/// language=auto 由服务端按文本自动识别（传 english 会强制英文）。返回 wav 音频 data URI。
#[tauri::command]
pub(crate) async fn qwentts_synthesize(audio_data_url: String, ref_text: String, text: String) -> Result<String, String> {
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
pub(crate) const DASHSCOPE_BASE: &str = "https://dashscope.aliyuncs.com/api/v1/services/audio/tts";

/// 解析声音复刻响应中的 voice_id
pub(crate) fn parse_clone_voice_id(json: &serde_json::Value) -> Option<String> {
    json.get("output")?.get("voice_id")?.as_str().map(|s| s.to_string())
}

/// 解析语音合成响应中的音频 URL（非流式：output.audio.url）
pub(crate) fn parse_synthesize_url(json: &serde_json::Value) -> Option<String> {
    json.get("output")?.get("audio")?.get("url")?.as_str().map(|s| s.to_string())
}

/// 校验测试连接响应是否有效（list_voice 成功即 Key 有效；有 voice_list 或仅 request_id 都算成功）
pub(crate) fn parse_test_ok(json: &serde_json::Value) -> bool {
    json.get("request_id").and_then(|v| v.as_str()).is_some()
}

/// base64 编码字节（无外部依赖）
pub(crate) fn base64_encode(data: &[u8]) -> String {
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
pub(crate) fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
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
pub(crate) async fn tts_test_direct(api_key: String) -> Result<String, String> {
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
pub(crate) async fn tts_clone_direct(api_key: String, name: String, mime: String, audio_data_url: String) -> Result<String, String> {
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
pub(crate) async fn tts_synthesize_direct(api_key: String, voice: String, text: String) -> Result<String, String> {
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

pub(crate) const EDGE_TOKEN: &str = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
pub(crate) const EDGE_GEC_VERSION: &str = "2-143.0.3650.75";

// ---- Sec-MS-GEC v2（微软 2026 年改版：定制 SHA-256 + CS64 校验） ----
// v1 的普通 SHA256 已被服务端拒绝（握手 403）。v2 算法移植自 edge-tts 参考实现（drm.py），
// 已用固定时间戳金标准逐字节对拍（见文件末尾测试 edge_gec_v2_golden）。
pub(crate) const GEC_INITIAL: [u32; 8] = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19];
pub(crate) const GEC_STATE: [u32; 8] = [0xFD9FBEA2, 0x91243CE7, 0xBE499094, 0xCD2E1E0A, 0x6C006F49, 0x04BD35AB, 0xFEB0A7E4, 0x03EFFBD2];
pub(crate) const GEC_SCHEDULE: [u32; 14] = [0xEB24BF9E, 0x1558691F, 0xA0C09EE2, 0x0CFA32BA, 0xA622EE8C, 0xD1DD9491, 0xC0DD25A0, 0xF9E70AB6, 0xF0C31573, 0x7058CE4E, 0x7188E606, 0x00E5AB33, 0xD258B060, 0x72766564];
pub(crate) const GEC_K: [u32; 64] = [
    0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
    0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
    0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
    0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
    0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
    0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
    0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
    0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
];
pub(crate) const GEC_ADJ: u32 = 0xC9DC06A7;
pub(crate) const GEC_S0ADJ: u32 = 0x059C0B80;
pub(crate) const GEC_S1ADJ: u32 = 0x000B92C0;
pub(crate) const GEC_CS64: [(u32, u32); 14] = [
    (0xE82E91B1, 0xB32700D0), (0x44DE24C6, 0x88DFF51D), (0x3BEB65BC, 0x29514038),
    (0xC89C5933, 0xB328CBDF), (0x8D1EC211, 0xD405B4D5), (0x314EF5D5, 0x26E55F3C),
    (0xE92491B1, 0x607801C6), (0xF0A5B9D5, 0x82B2C1FB), (0x06064CF3, 0xFA51A3DA),
    (0xDA79FA60, 0x207CC464), (0xBED20560, 0x3C3C74F3), (0x89F9C9F8, 0xD2D14B61),
    (0x35FA38C6, 0xBB04A2C1), (0xCB49E3C6, 0xC5626167),
];
pub(crate) const GEC_CS64_FACTOR: u32 = 0x82893933;
pub(crate) const GEC_CS64_ADJ0: u32 = 0xF2F90B1A;
pub(crate) const GEC_CS64_ADJ1: u32 = 0x0B1A0000;

pub(crate) fn gec_sigma0(x: u32) -> u32 { (x >> 7) ^ (x << 25) ^ (x >> 18) ^ (x << 14) ^ (x >> 3) }
pub(crate) fn gec_sigma1(x: u32) -> u32 { (x >> 17) ^ (x << 15) ^ (x >> 19) ^ (x << 13) ^ (x >> 10) }
pub(crate) fn gec_rol16(v: u32) -> u32 { (v << 16) | (v >> 16) }

pub(crate) fn gec_rounds(state: [u32; 8], words: &[u32], first_round: usize) -> [u32; 8] {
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

pub(crate) fn gec_expand(words: &mut Vec<u32>, first_word: usize) {
    for i in first_word..64 {
        let v = gec_sigma1(words[i - 2])
            .wrapping_add(words[i - 7])
            .wrapping_add(gec_sigma0(words[i - 15]))
            .wrapping_add(words[i - 16]);
        words.push(v);
    }
}

pub(crate) fn gec_sha_init(data7: &[u8]) -> [u32; 8] {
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

pub(crate) fn gec_sha_digest(data: &[u8]) -> [u8; 32] {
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

pub(crate) fn gec_words_le4_even(data: &[u8]) -> Vec<u32> {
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

pub(crate) fn gec_cs64(data: &[u8], digest: &[u8; 32]) -> (u32, u32) {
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
pub(crate) fn edge_gec_v2_at(unix_secs: u64) -> String {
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

pub(crate) fn edge_gec() -> String {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    edge_gec_v2_at(secs)
}

/// JS Date 的 UTC 串风格："Tue Nov 24 2026 05:11:00 GMT+0000 (Coordinated Universal Time)"
pub(crate) fn edge_timestamp() -> String {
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

pub(crate) fn edge_xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

/// 简单 xorshift 随机字节（仅作握手 nonce / 请求 ID，不作安全用途）
pub(crate) fn edge_rand_bytes(n: usize) -> Vec<u8> {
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
pub(crate) async fn edge_tts_synthesize(text: String, voice: String) -> Result<String, String> {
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
pub(crate) fn vs_base(endpoint: &str) -> String {
    let e = endpoint.trim();
    if e.is_empty() { "http://127.0.0.1:3900".to_string() } else { e.trim_end_matches('/').to_string() }
}

/// VoiceStudio 基址校验（v0.1.285 SSRF 收口）：本机/局域网或公网 https 才放行
pub(crate) fn vs_base_checked(endpoint: &str) -> Result<String, String> {
    validate_service_url(&vs_base(endpoint))
}

/// 解析 data URI 为 (mime, bytes)
pub(crate) fn parse_data_uri(uri: &str) -> Result<(String, Vec<u8>), String> {
    let (head, data) = uri.split_once(',').ok_or_else(|| "音频不是有效的 Data URI".to_string())?;
    let mime = head.strip_prefix("data:").and_then(|h| h.split(';').next()).unwrap_or("audio/wav").to_string();
    let bytes = base64_decode(data).map_err(|e| format!("音频解码失败：{}", e))?;
    if bytes.is_empty() { return Err("音频数据为空".to_string()) }
    Ok((mime, bytes))
}

/// 测试 VoiceStudio 连接：GET /health
#[tauri::command]
pub(crate) async fn voicestudio_test(endpoint: String, api_key: String) -> Result<String, String> {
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
pub(crate) async fn voicestudio_list(endpoint: String, api_key: String) -> Result<Vec<serde_json::Value>, String> {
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
pub(crate) async fn voicestudio_clone(endpoint: String, api_key: String, name: String, audio_data_url: String) -> Result<String, String> {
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
pub(crate) async fn voicestudio_synthesize(endpoint: String, api_key: String, voice: String, text: String) -> Result<String, String> {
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

