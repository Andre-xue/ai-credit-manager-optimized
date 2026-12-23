// v0.1.714 DUP-04 大文件拆分：Skill 库一键装。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ---------------- Skill 库一键装（v0.1.622） ----------------
// 下载 GitHub 仓库 zipball，找出含 SKILL.md 的技能目录，审权限（脚本/联网/凭据字样）
// 后真写入对应工具的技能目录。dry_run 只审不写，前端确认后才真装。
// 安全边界：工具→目录白名单写死；repo 形状校验；zip 路径穿越/符号链接/大小上限全拦。

pub(crate) fn skill_target_dir(tool: &str) -> Option<&'static str> {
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

pub(crate) fn skill_repo_ok(repo: &str) -> bool {
    let parts: Vec<&str> = repo.split('/').collect();
    parts.len() == 2 && parts.iter().all(|p| {
        !p.is_empty() && p.len() <= 64
            && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
            && *p != "." && *p != ".."
    })
}

pub(crate) const SKILL_RISK_PATTERNS: &[(&str, &str)] = &[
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
pub(crate) fn skill_zip_url(repo: &str, branch: &str) -> String {
    let b = branch.trim();
    if b.is_empty() || b == "HEAD" || !b.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | '/'))
        || b.split('/').any(|seg| seg.is_empty() || seg == "." || seg == "..") {
        return format!("https://codeload.github.com/{repo}/zip/HEAD");
    }
    format!("https://codeload.github.com/{repo}/zip/refs/heads/{b}")
}

#[tauri::command]
pub(crate) async fn skill_install(repo: String, tool: String, dry_run: bool, branch: Option<String>) -> Result<String, String> {
    let branch = branch.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || skill_install_blocking(&repo, &tool, dry_run, &branch))
        .await
        .map_err(|e| format!("安装任务异常结束：{e}"))?
}

pub(crate) fn skill_install_blocking(repo: &str, tool: &str, dry_run: bool, branch: &str) -> Result<String, String> {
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

