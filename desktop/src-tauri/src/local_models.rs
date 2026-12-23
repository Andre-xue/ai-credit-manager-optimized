// v0.1.714 DUP-04 大文件拆分：本地模型列表与文件选择。
// 原 lib.rs 对应段落整块移入本模块，逻辑与注释原样保留；跨模块引用经
// crate 根的 pub(crate) 再导出互通（use crate::*），行为不变。
use crate::*;

// ==================== 本地模型列表与文件选择 ====================

/// 从 Ollama /api/tags 响应解析模型名列表
pub(crate) fn parse_ollama_models(json: &serde_json::Value) -> Vec<String> {
    json.get("models").and_then(|m| m.as_array()).map(|arr| arr.iter()
        .filter_map(|x| x.get("name").and_then(|n| n.as_str()).map(|s| s.to_string()))
        .collect()).unwrap_or_default()
}

/// 从 LM Studio /v1/models 响应解析模型 id 列表
pub(crate) fn parse_openai_models(json: &serde_json::Value) -> Vec<String> {
    json.get("data").and_then(|m| m.as_array()).map(|arr| arr.iter()
        .filter_map(|x| x.get("id").and_then(|n| n.as_str()).map(|s| s.to_string()))
        .collect()).unwrap_or_default()
}

/// 支持的本地模型文件扩展名（用于文件选择器过滤与扫描）
pub(crate) const MODEL_FILE_EXTS: &[&str] = &["gguf", "safetensors", "ckpt", "bin", "model", "pth"];

/// 扫描 ComfyUI models 目录下支持的模型文件（递归一层），返回相对 models 的路径
/// 递归收集模型文件（相对名去重，总量上限 5000 条防失控目录）
pub(crate) fn walk_model_files(dir: &std::path::Path, rel: &str, out: &mut Vec<String>, seen: &mut std::collections::HashSet<String>) {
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

pub(crate) fn scan_comfyui_models() -> Vec<String> {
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
pub(crate) fn comfy_desktop_models_roots() -> Vec<std::path::PathBuf> {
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
pub(crate) fn extra_model_path_dirs(install_root: &std::path::Path) -> Vec<(String, std::path::PathBuf)> {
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
pub(crate) fn scan_comfyui_models_extended() -> Vec<String> {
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
pub(crate) async fn comfyui_api(base_url: String, endpoint: String, method: String, body_json: String, want_image: bool) -> Result<String, String> {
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
pub(crate) async fn comfyui_checkpoints(base_url: String) -> Result<Vec<String>, String> {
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
pub(crate) async fn fetch_local_models(key: String, url: String, scan_extra: bool) -> Result<Vec<String>, String> {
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
pub(crate) fn parse_embed_vector(json: &serde_json::Value) -> Option<Vec<f64>> {
    let arr = json.get("embeddings")
        .and_then(|e| e.get(0))
        .or_else(|| json.get("embedding"))
        .and_then(|v| v.as_array())?;
    arr.iter().map(|n| n.as_f64()).collect()
}

/// 调用本机 Ollama 的嵌入接口生成文本向量（供本地文档问答/RAG 使用）。
/// base_url: 探测到的网关（如 http://127.0.0.1:11434）；model: 嵌入模型名（如 nomic-embed-text）
#[tauri::command]
pub(crate) async fn ollama_embed(base_url: String, model: String, input: String) -> Result<Vec<f64>, String> {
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
pub(crate) fn choose_model_file() -> Result<Option<String>, String> {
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

