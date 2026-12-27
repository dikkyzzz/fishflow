use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::path::PathBuf;
use std::process::Command;

const MAX_PROOF_FILE_BYTES: usize = 2 * 1024 * 1024;

fn sanitize_file_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        "bukti".to_string()
    } else {
        trimmed.chars().take(160).collect()
    }
}

fn write_temp_proof_bytes(name: &str, data_base64: &str) -> Result<PathBuf, String> {
    if data_base64.len() > MAX_PROOF_FILE_BYTES * 2 {
        return Err("Ukuran file bukti melebihi batas".into());
    }
    let bytes = STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|_| "Data file bukti tidak valid".to_string())?;
    if bytes.is_empty() || bytes.len() > MAX_PROOF_FILE_BYTES {
        return Err("Ukuran file bukti melebihi batas 2 MB".into());
    }
    let dir = std::env::temp_dir().join("fishflow-proofs");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Gagal membuat folder bukti: {e}"))?;
    let safe_name = sanitize_file_name(name);
    let path = dir.join(format!("{}-{}", uuid_suffix(), safe_name));
    std::fs::write(&path, &bytes).map_err(|e| format!("Gagal menyimpan file bukti: {e}"))?;
    Ok(path)
}

fn uuid_suffix() -> String {
    use rand::Rng;
    let n: u64 = rand::thread_rng().gen();
    format!("{n:016x}")
}

fn open_path_or_url(target: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("rundll32")
            .arg("url.dll,FileProtocolHandler")
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Gagal membuka: {e}"))
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Gagal membuka: {e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Gagal membuka: {e}"))
    }
}

#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("Hanya tautan http/https yang diizinkan".into());
    }
    open_path_or_url(trimmed)
}

#[tauri::command]
pub fn open_proof_file(name: String, data_base64: String) -> Result<(), String> {
    let path = write_temp_proof_bytes(&name, &data_base64)?;
    open_path_or_url(&path.to_string_lossy())
}

#[tauri::command]
pub fn save_proof_file(name: String, data_base64: String, dest_path: String) -> Result<(), String> {
    let path = write_temp_proof_bytes(&name, &data_base64)?;
    let dest = PathBuf::from(dest_path);
    if dest.as_os_str().is_empty() {
        return Err("Lokasi simpan tidak valid".into());
    }
    std::fs::copy(&path, &dest).map_err(|e| format!("Gagal menyimpan file bukti: {e}"))?;
    Ok(())
}
