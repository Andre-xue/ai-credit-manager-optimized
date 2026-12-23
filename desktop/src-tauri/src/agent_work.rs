// v0.1.714 DUP-04 大文件拆分：Agent 会话导入、赛马 worktree、派活运行、文件保险箱、附件与项目交付。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ---------------- 导入会话：读各 CLI 本地会话存档（v0.1.512 ①） ----------------
// 只读元信息：会话 id / 标题 / 工作目录 / 时间。标题优先取存档自带字段，没有就取首条
// 用户输入截断并标注来源；解析不出的存档计入 skipped、不糊原始报错给界面。

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentSessionHomeIn {
    pub(crate) entry_id: String,
    pub(crate) entry_label: String,
    pub(crate) home_path: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentSessionOut {
    pub(crate) entry_id: String,
    pub(crate) entry_label: String,
    pub(crate) session_id: String,
    pub(crate) title: String,
    /// "archive" = 存档自带标题；"first-input" = 取首条用户输入；"none" = 无标题可取
    pub(crate) title_source: String,
    pub(crate) cwd: String,
    pub(crate) created_at: i64,
    pub(crate) updated_at: i64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentSessionListOut {
    pub(crate) sessions: Vec<AgentSessionOut>,
    pub(crate) skipped: u32,
}

pub(crate) fn sess_mtime_ms(p: &std::path::Path) -> i64 {
    std::fs::metadata(p).ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub(crate) fn sess_read_head_lines(p: &std::path::Path, max_lines: usize, max_bytes: usize) -> Vec<String> {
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
pub(crate) fn sess_read_zstd_head_lines(p: &std::path::Path, max_lines: usize, max_bytes: usize) -> Vec<String> {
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
pub(crate) fn sess_read_archive_head_lines(p: &std::path::Path, max_lines: usize, max_bytes: usize) -> Vec<String> {
    if p.to_string_lossy().ends_with(".zstd") {
        sess_read_zstd_head_lines(p, max_lines, max_bytes)
    } else {
        sess_read_head_lines(p, max_lines, max_bytes)
    }
}

/// DSH 存档按工作目录分组存放，父目录名是 cwd 的编码：'/' 换成 '-'、首尾各加一对 '-'。
/// 解码候选（纯函数，单测覆盖）：--Users-andre-- → /Users/andre；--root-- 是根目录
/// 的编码（今晚 headless 在 / 下跑出的存档实证），候选 ["/", "/root"] 由调用方按存在性挑。
pub(crate) fn sess_decode_cwd_candidates(name: &str) -> Vec<String> {
    let inner = match name.strip_prefix("--").and_then(|s| s.strip_suffix("--")) {
        Some(s) if !s.is_empty() => s,
        _ => return vec![],
    };
    if inner == "root" { return vec!["/".to_string(), "/root".to_string()] }
    vec![format!("/{}", inner.replace('-', "/"))]
}

/// 从存档父目录名兜底解工作目录：候选里第一个真实存在的目录才算数，
/// 一个都不存在就返回空（宁可显示「没记工作目录」，不拿解码猜测冒充）。
pub(crate) fn sess_cwd_from_dirname(parent_name: &str) -> String {
    for cand in sess_decode_cwd_candidates(parent_name) {
        if std::path::Path::new(&cand).is_dir() { return cand }
    }
    String::new()
}

pub(crate) fn sess_truncate(s: &str, max_chars: usize) -> String {
    let t = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().count() <= max_chars { t } else { format!("{}…", t.chars().take(max_chars).collect::<String>()) }
}

/// 解析 ISO8601（YYYY-MM-DDTHH:MM:SS(.fff)Z）为毫秒；失败返回 0（调用方退回文件时间）
pub(crate) fn sess_parse_iso_ms(s: &str) -> i64 {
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

pub(crate) fn sess_uuid_from_name(p: &std::path::Path) -> Option<String> {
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
pub(crate) fn sess_codex_user_text(v: &serde_json::Value) -> Option<String> {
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

pub(crate) fn sess_parse_codex_file(p: &std::path::Path, entry: &AgentSessionHomeIn, skipped: &mut u32) -> Option<AgentSessionOut> {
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

pub(crate) fn sess_collect_jsonl(dir: &std::path::Path, depth: usize, out: &mut Vec<std::path::PathBuf>) {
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
pub(crate) fn sess_text_of(v: &serde_json::Value) -> Option<String> {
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
pub(crate) fn sess_dsh_user_text(v: &serde_json::Value) -> Option<String> {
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
pub(crate) fn sess_dsh_extract(lines: &[String]) -> (String, String, String, String) {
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

pub(crate) fn sess_parse_dsh_dir(dir: &std::path::Path, entry: &AgentSessionHomeIn) -> Option<AgentSessionOut> {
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

pub(crate) fn sess_parse_dsh_file(p: &std::path::Path, entry: &AgentSessionHomeIn) -> Option<AgentSessionOut> {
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

pub(crate) fn sess_looks_like_session_id(name: &str) -> bool {
    name.len() >= 8 && name.len() <= 80
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        && name.chars().filter(|c| c.is_ascii_digit()).count() >= 2
}

pub(crate) fn sess_walk_dsh(dir: &std::path::Path, depth: usize, entry: &AgentSessionHomeIn, out: &mut Vec<AgentSessionOut>, skipped: &mut u32) {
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
pub(crate) fn agent_list_sessions(agent_id: String, homes: Vec<AgentSessionHomeIn>) -> AgentSessionListOut {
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

pub(crate) fn agent_git_run(repo: &std::path::Path, args: &[&str]) -> Result<String, String> {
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
pub(crate) struct AgentGitInfoOut {
    pub(crate) is_repo: bool,
    pub(crate) branch: String,
}

#[tauri::command]
pub(crate) fn agent_git_info(dir: String) -> AgentGitInfoOut {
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

pub(crate) fn agent_branch_ok(branch: &str) -> bool {
    !branch.is_empty() && branch.len() <= 120
        && branch.split('/').all(|seg| agent_safe_segment(seg))
}

#[tauri::command]
pub(crate) fn agent_worktree_add(repo: String, branch: String, path: String) -> Result<(), String> {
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
pub(crate) struct AgentWorktreeDiffOut {
    pub(crate) stat: String,
    pub(crate) diff: String,
    pub(crate) changed_files: Vec<String>,
}

#[tauri::command]
pub(crate) fn agent_worktree_diff(worktree: String) -> Result<AgentWorktreeDiffOut, String> {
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
pub(crate) fn agent_worktree_merge(repo: String, branch: String) -> Result<String, String> {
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
pub(crate) struct AgentWorktreeRemoveOut {
    pub(crate) worktree_removed: bool,
    pub(crate) branch_deleted: bool,
    pub(crate) note: String,
}

#[tauri::command]
pub(crate) fn agent_worktree_remove(repo: String, path: String, branch: String) -> AgentWorktreeRemoveOut {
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
pub(crate) fn agent_launch_app(app_names: Vec<String>, bundle_ids: Vec<String>) -> Result<bool, String> {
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

pub(crate) struct AgentRun {
    pub(crate) child: std::process::Child,
    pub(crate) output: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    pub(crate) exit_code: Option<i32>,
}

pub(crate) fn agent_runs() -> &'static std::sync::Mutex<std::collections::HashMap<String, AgentRun>> {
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
pub(crate) fn agent_login_shell_env() -> &'static Vec<(String, String)> {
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
pub(crate) fn agent_run_start(run_id: String, command: String, args: Vec<String>, cwd: String, env_pairs: Vec<(String, String)>) -> Result<u32, String> {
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
pub(crate) struct AgentRunPoll {
    pub(crate) lines: Vec<String>,
    pub(crate) next: usize,
    pub(crate) running: bool,
    pub(crate) exit_code: Option<i32>,
}

#[tauri::command]
pub(crate) fn agent_run_poll(run_id: String, cursor: usize) -> AgentRunPoll {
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
pub(crate) fn agent_run_stop(run_id: String) -> Result<(), String> {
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

pub(crate) const VAULT_SKIP_DIRS: &[&str] = &[".git", "node_modules", ".next", "dist", "build", "target", ".venv", "__pycache__", ".svn", ".hg", "Pods", ".gradle"];
pub(crate) const VAULT_MAX_FILE: u64 = 64 * 1024 * 1024;

pub(crate) fn agent_vault_root() -> std::path::PathBuf {
    let home = std::env::var_os("HOME").map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("."));
    home.join(".ai-credit-manager").join("agent-vault")
}

pub(crate) fn vault_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: OnceLock<std::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

pub(crate) fn vault_now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// APFS 克隆复制的回落判定（纯函数，与前端 core/agentVault.ts 的 apfsCopyOutcome 同一口径）：
/// 只有 macOS 才尝试克隆；克隆成功记 "cloned"，其余一律回落普通复制记 "copied"。
pub(crate) fn vault_copy_outcome(is_macos: bool, clone_ok: bool) -> &'static str {
    if is_macos && clone_ok { "cloned" } else { "copied" }
}

/// 复制文件：macOS 上优先 APFS 克隆复制（cp -c，写时复制、近零成本），失败回落普通复制。
/// 基线镜像/镜像刷新/还原都走这里。返回值是实际用的方式（"cloned" | "copied"）。
pub(crate) fn vault_copy_file(src: &std::path::Path, dst: &std::path::Path) -> Result<&'static str, String> {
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
pub(crate) fn vault_dir_bytes(dir: &std::path::Path) -> u64 {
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
pub(crate) struct VaultEntry {
    pub(crate) id: String,
    pub(crate) task_id: String,
    pub(crate) agent_id: String,
    pub(crate) agent_name: String,
    pub(crate) task_title: String,
    pub(crate) original_path: String,
    pub(crate) stored_rel: String,
    pub(crate) size: u64,
    pub(crate) created_at: i64,
    pub(crate) kind: String,
}

pub(crate) fn vault_index_path() -> std::path::PathBuf { agent_vault_root().join("index.json") }

pub(crate) fn vault_load_index() -> Vec<VaultEntry> {
    let p = vault_index_path();
    match std::fs::read_to_string(&p) {
        Ok(s) => serde_json::from_str(&s).unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

pub(crate) fn vault_save_index(entries: &[VaultEntry]) -> Result<(), String> {
    let root = agent_vault_root();
    std::fs::create_dir_all(&root).map_err(|e| format!("创建保险箱目录失败：{}", e))?;
    let s = serde_json::to_string_pretty(entries).map_err(|e| e.to_string())?;
    std::fs::write(vault_index_path(), s).map_err(|e| format!("写入保险箱索引失败：{}", e))
}

/// 递归收集工作目录文件：rel 路径 -> (size, mtime 秒)。跳过版本控制/依赖等大目录、符号链接与超大文件。
pub(crate) fn vault_walk(workdir: &std::path::Path) -> (std::collections::HashMap<String, (u64, i64)>, u32) {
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

pub(crate) fn vault_task_dir(task_id: &str) -> std::path::PathBuf {
    let safe: String = task_id.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').collect();
    agent_vault_root().join("tasks").join(safe)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VaultScanOut { files: u32, bytes: u64, skipped: u32 }

#[tauri::command]
pub(crate) fn agent_vault_scan(workdir: String) -> Result<VaultScanOut, String> {
    let dir = std::path::PathBuf::from(&workdir);
    if !dir.is_dir() { return Err("工作目录不存在".into()); }
    let (map, skipped) = vault_walk(&dir);
    let bytes: u64 = map.values().map(|v| v.0).sum();
    Ok(VaultScanOut { files: map.len() as u32, bytes, skipped })
}

#[tauri::command]
pub(crate) fn agent_vault_baseline(task_id: String, agent_id: String, agent_name: String, task_title: String, workdir: String) -> Result<VaultScanOut, String> {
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

pub(crate) const AGENT_ATTACHMENT_MAX_BYTES: usize = 8 * 1024 * 1024;
pub(crate) const AGENT_PROJECT_MAX_BYTES: u64 = 200 * 1024 * 1024;
pub(crate) const AGENT_PROJECT_MAX_FILES: u32 = 5000;
pub(crate) const AGENT_RESULT_LIST_CAP: usize = 200;

pub(crate) fn agent_task_id_ok(task_id: &str) -> bool {
    !task_id.is_empty() && task_id.len() <= 128
        && task_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub(crate) fn agent_workdir_path(workdir: &str) -> Result<std::path::PathBuf, String> {
    let dir = std::path::PathBuf::from(workdir);
    if !dir.is_dir() { return Err("工作目录不存在，请先填写有效工作目录".into()); }
    dir.canonicalize().map_err(|e| format!("工作目录不可用：{}", e))
}

pub(crate) fn agent_attachment_root(workdir: &std::path::Path, task_id: &str) -> Result<std::path::PathBuf, String> {
    if !agent_task_id_ok(task_id) { return Err("任务编号不合法".into()); }
    Ok(workdir.join(".ai-cube").join("attachments").join(task_id))
}

pub(crate) fn agent_result_dir_path(workdir: &std::path::Path, task_id: &str) -> Result<std::path::PathBuf, String> {
    if !agent_task_id_ok(task_id) { return Err("任务编号不合法".into()); }
    Ok(workdir.join("AI-Cube-Result").join(task_id))
}

pub(crate) fn ensure_agent_task_dirs(workdir: &std::path::Path, task_id: &str) -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
    let root = agent_attachment_root(workdir, task_id)?;
    let result = agent_result_dir_path(workdir, task_id)?;
    std::fs::create_dir_all(&root).map_err(|e| format!("创建附件目录失败：{}", e))?;
    std::fs::create_dir_all(&result).map_err(|e| format!("创建结果目录失败：{}", e))?;
    Ok((root, result))
}

pub(crate) fn agent_unique_file_path(dir: &std::path::Path, filename: &str) -> Result<std::path::PathBuf, String> {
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

pub(crate) fn agent_relative_path(workdir: &std::path::Path, path: &std::path::Path) -> String {
    path.strip_prefix(workdir).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentAttachmentWriteOut { path: String, relative_path: String, size: u64 }

#[tauri::command]
pub(crate) fn agent_attachment_write(task_id: String, workdir: String, filename: String, content_base64: String) -> Result<AgentAttachmentWriteOut, String> {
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

pub(crate) fn agent_safe_join(base: &std::path::Path, rel: &std::path::Path) -> Result<std::path::PathBuf, String> {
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
pub(crate) struct AgentProjectImportOut {
    pub(crate) path: String,
    pub(crate) relative_path: String,
    pub(crate) source_name: String,
    pub(crate) file_count: u32,
    pub(crate) total_bytes: u64,
    pub(crate) skipped: u32,
}

pub(crate) fn agent_project_dest(workdir: &std::path::Path, task_id: &str) -> Result<std::path::PathBuf, String> {
    let (root, _) = ensure_agent_task_dirs(workdir, task_id)?;
    let dest = root.join("project");
    if dest.exists() {
        if !dest.starts_with(&root) { return Err("项目目标目录不合法".into()); }
        std::fs::remove_dir_all(&dest).map_err(|e| format!("清理旧项目副本失败：{}", e))?;
    }
    std::fs::create_dir_all(&dest).map_err(|e| format!("创建项目副本目录失败：{}", e))?;
    Ok(dest)
}

pub(crate) fn agent_import_project_folder(source: &std::path::Path, dest: &std::path::Path) -> Result<(u32, u64, u32), String> {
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

pub(crate) fn agent_import_project_zip(source: &std::path::Path, dest: &std::path::Path) -> Result<(u32, u64, u32), String> {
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
pub(crate) fn agent_project_import(task_id: String, workdir: String, source_path: String, source_kind: String) -> Result<AgentProjectImportOut, String> {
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
pub(crate) struct AgentTaskResultFile { relative_path: String, path: String, size: u64 }

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AgentTaskResultListOut {
    pub(crate) dir: String,
    pub(crate) relative_dir: String,
    pub(crate) total: u32,
    pub(crate) total_bytes: u64,
    pub(crate) files: Vec<AgentTaskResultFile>,
}

#[tauri::command]
pub(crate) fn agent_task_result_list(task_id: String, workdir: String) -> Result<AgentTaskResultListOut, String> {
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
pub(crate) struct VaultPollOut { backed_up: u32, entries: Vec<VaultEntry> }

pub(crate) fn vault_store_entry(tdir: &std::path::Path, meta: &serde_json::Value, rel: &str, original_path: &str, kind: &str, index: &mut Vec<VaultEntry>) -> Option<VaultEntry> {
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
pub(crate) fn agent_vault_poll(task_id: String) -> Result<VaultPollOut, String> {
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
pub(crate) fn agent_vault_list() -> Vec<VaultEntry> {
    let mut entries = vault_load_index();
    entries.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    entries
}

#[tauri::command]
pub(crate) fn agent_vault_restore(entry_id: String) -> Result<String, String> {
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
pub(crate) fn agent_vault_delete_entries(ids: Vec<String>) -> Result<u32, String> {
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
pub(crate) fn agent_vault_prune(retention_days: i64, cap_bytes: u64) -> Result<u32, String> {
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
pub(crate) struct VaultBaselineInfo {
    pub(crate) task_id: String,
    pub(crate) task_title: String,
    pub(crate) agent_name: String,
    pub(crate) created_at: i64,
    pub(crate) baseline_bytes: u64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VaultStatsOut {
    pub(crate) total_bytes: u64,
    pub(crate) baselines: Vec<VaultBaselineInfo>,
}

/// 保险箱占用统计（二期）：整库总字节 + 每任务基线镜像占用。
/// 版本条目的占用前端已有（agent_vault_list），这里只补基线与总量。
#[tauri::command]
pub(crate) fn agent_vault_stats() -> VaultStatsOut {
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
pub(crate) fn agent_vault_delete_baseline(task_id: String) -> Result<u64, String> {
    let _guard = vault_lock().lock().map_err(|_| "保险箱锁定失败".to_string())?;
    let tdir = vault_task_dir(&task_id);
    if !tdir.is_dir() { return Ok(0); }
    let freed = vault_dir_bytes(&tdir);
    std::fs::remove_dir_all(&tdir).map_err(|e| format!("清理基线失败：{}", e))?;
    Ok(freed)
}

/// v0.1.511（⑤）：DSH 账号路线覆盖层——headless 档案的默认模型路线是 deepseek-official
/// （API Key 路线），账号登录用户的派活必须逐次用 --patch 传入本覆盖层把默认模型
/// 改到 deepseek-account（内容与用户 desktop 档案里的同名条目一致）。覆盖层只写 App
/// 自己目录 ~/.ai-credit-manager/agents/，绝不改用户 ~/.dsh 或隔离目录的档案文件。
pub(crate) const DSH_ACCOUNT_PATCH_YML: &str = "- id: agent-default-model\n  name: \"@deepseek-ai/dsh-agent-default-model\"\n  config:\n    provider: \"deepseek-account\"\n    model: \"deepseek-flash\"\n";

#[tauri::command]
pub(crate) fn agent_dsh_account_patch() -> Result<String, String> {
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

