use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rand::RngCore;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

static OAUTH_CANCELLED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthCallbackResult {
    pub code: String,
    pub code_verifier: String,
    pub redirect_uri: String,
}

fn random_urlsafe(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    URL_SAFE_NO_PAD.encode(buf)
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 3);
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char)
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn url_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                if let Ok(val) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
                out.push(bytes[i]);
                i += 1;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn open_in_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        Command::new("rundll32")
            .arg("url.dll,FileProtocolHandler")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Gagal membuka browser: {e}"))
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Gagal membuka browser: {e}"))
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Gagal membuka browser: {e}"))
    }
}

/// Runs OAuth 2.0 Authorization Code + PKCE flow with a loopback redirect listener on 127.0.0.1.
/// This follows RFC 8252 for native desktop applications with public (non-confidential) clients.
pub fn run_google_pkce_flow(
    client_id: &str,
    timeout_secs: u64,
    auth_endpoint_override: Option<&str>,
) -> Result<OAuthCallbackResult, String> {
    let client_id = client_id.trim();
    if client_id.is_empty() {
        return Err("Client ID Google belum diisi".into());
    }

    OAUTH_CANCELLED.store(false, Ordering::SeqCst);
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Tidak dapat membuka port lokal untuk login Google: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Gagal membaca port lokal: {e}"))?
        .port();

    let redirect_uri = format!("http://127.0.0.1:{port}/oauth-callback");

    let code_verifier = random_urlsafe(64);
    let digest = Sha256::digest(code_verifier.as_bytes());
    let code_challenge = URL_SAFE_NO_PAD.encode(digest);
    let state = random_urlsafe(32);

    let auth_base = auth_endpoint_override
        .unwrap_or("https://accounts.google.com/o/oauth2/v2/auth");

    let auth_url = format!(
        "{}?client_id={}&redirect_uri={}&response_type=code&scope={}&code_challenge={}&code_challenge_method=S256&state={}&prompt=select_account",
        auth_base,
        url_encode(client_id),
        url_encode(&redirect_uri),
        url_encode("openid email profile"),
        url_encode(&code_challenge),
        url_encode(&state),
    );

    if std::env::var("TASKFLOW_OAUTH_OPEN_BROWSER").as_deref() == Ok("0") {
        // Automated E2E mode: hand the authorization URL to the test harness instead of opening a browser window.
        if let Ok(url_file) = std::env::var("TASKFLOW_OAUTH_URL_FILE") {
            std::fs::write(&url_file, auth_url.as_bytes())
                .map_err(|e| format!("Gagal menulis URL OAuth ke file uji: {e}"))?;
        }
    } else {
        open_in_browser(&auth_url)?;
    }

    listener
        .set_nonblocking(true)
        .map_err(|e| format!("Gagal mengatur listener login: {e}"))?;

    let start = Instant::now();
    let timeout = Duration::from_secs(timeout_secs.max(30));

    while start.elapsed() < timeout {
        if OAUTH_CANCELLED.load(Ordering::SeqCst) {
            return Err("Login Google dibatalkan oleh pengguna".into());
        }
        match listener.accept() {
            Ok((mut stream, _)) => {
                // On Windows (Winsock), accepted sockets inherit the listener's non-blocking flag.
                // Switch back to blocking mode with timeouts so multi-segment HTTP headers are read fully
                // before responding (prevents TCP RST / connection-aborted in the browser).
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
                let mut reader = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
                let mut first_line = String::new();
                if reader.read_line(&mut first_line).is_err() || first_line.is_empty() {
                    continue;
                }
                // Drain headers so browser connection is clean
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
                        break;
                    }
                }
                let _ = reader.read(&mut [0u8; 0]);

                let parts: Vec<&str> = first_line.split_whitespace().collect();
                if parts.len() < 2 {
                    continue;
                }
                let target = parts[1];
                if !target.starts_with("/oauth-callback") {
                    let body = b"<html><body><p>Endpoint login FishFlow tidak cocok.</p></body></html>";
                    let resp = format!(
                        "HTTP/1.1 404 Not Found\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.write_all(body);
                    continue;
                }

                let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
                let mut code: Option<String> = None;
                let mut returned_state: Option<String> = None;
                let mut error_param: Option<String> = None;

                for pair in query.split('&') {
                    let mut kv = pair.splitn(2, '=');
                    let k = kv.next().unwrap_or("");
                    let v = url_decode(kv.next().unwrap_or(""));
                    match k {
                        "code" => code = Some(v),
                        "state" => returned_state = Some(v),
                        "error" => error_param = Some(v),
                        _ => {}
                    }
                }

                let success_body = r#"<!doctype html><html><head><meta charset="utf-8"><title>Login Google Berhasil</title>
<style>body{font-family:'Segoe UI',sans-serif;background:#fafafa;color:#18181b;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.card{background:#fff;border:1px solid #e4e4e7;border-radius:16px;padding:32px 40px;max-width:420px;text-align:center;box-shadow:0 8px 30px rgba(0,0,0,.06)}
h1{font-size:20px;margin:0 0 10px}p{font-size:14px;color:#52525b;line-height:1.6;margin:0}</style></head>
<body><div class="card"><h1>Login Google Berhasil</h1><p>Silakan tutup tab browser ini dan kembali ke aplikasi <strong>FishFlow</strong>. Papan grup Anda siap digunakan.</p></div></body></html>"#;

                let error_body = r#"<!doctype html><html><head><meta charset="utf-8"><title>Login Google Dibatalkan</title>
<style>body{font-family:'Segoe UI',sans-serif;background:#fafafa;color:#18181b;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.card{background:#fff;border:1px solid #fecaca;border-radius:16px;padding:32px 40px;max-width:420px;text-align:center}
h1{font-size:20px;margin:0 0 10px;color:#dc2626}p{font-size:14px;color:#52525b;line-height:1.6;margin:0}</style></head>
<body><div class="card"><h1>Login Tidak Selesai</h1><p>Login Google dibatalkan atau terjadi kesalahan. Silakan tutup tab ini dan coba lagi di aplikasi FishFlow.</p></div></body></html>"#;

                let body_to_send = if code.is_some() && error_param.is_none() {
                    success_body
                } else {
                    error_body
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body_to_send.as_bytes().len(),
                    body_to_send
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
                let _ = stream.shutdown(std::net::Shutdown::Write);

                if let Some(err) = error_param {
                    return Err(format!("Login Google dibatalkan: {err}"));
                }
                if returned_state.as_deref() != Some(state.as_str()) {
                    return Err("Verifikasi state OAuth tidak cocok (keamanan)".into());
                }
                let code = code.ok_or_else(|| "Kode OAuth Google tidak ditemukan di callback".to_string())?;

                return Ok(OAuthCallbackResult {
                    code,
                    code_verifier,
                    redirect_uri,
                });
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(80));
            }
            Err(e) => return Err(format!("Kesalahan saat menunggu login Google: {e}")),
        }
    }

    Err("Waktu login Google habis (timeout). Silakan coba lagi.".into())
}

#[tauri::command]
pub async fn start_google_oauth(
    client_id: String,
    timeout_secs: Option<u64>,
) -> Result<OAuthCallbackResult, String> {
    let timeout = timeout_secs.unwrap_or(180);
    let auth_override = std::env::var("TASKFLOW_GOOGLE_AUTH_ENDPOINT").ok();
    tauri::async_runtime::spawn_blocking(move || {
        run_google_pkce_flow(&client_id, timeout, auth_override.as_deref())
    })
    .await
    .map_err(|e| format!("Proses login terhenti: {e}"))?
}

#[tauri::command]
pub fn cancel_google_oauth() {
    OAUTH_CANCELLED.store(true, Ordering::SeqCst);
}
