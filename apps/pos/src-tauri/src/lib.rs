use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use tauri::Manager;
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

/// Holds the embedded server's child process so it can be killed when the
/// app exits — otherwise it would keep running (and holding the port and
/// the SQLite file) after the window closes.
struct ServerProcess(Mutex<Option<CommandChild>>);

fn spawn_embedded_server(app: &tauri::AppHandle) {
    let app_data_dir = match app.path().app_data_dir() {
        Ok(dir) => dir,
        Err(err) => {
            log::error!("could not resolve app data dir, embedded server not started: {err}");
            return;
        }
    };
    if let Err(err) = std::fs::create_dir_all(&app_data_dir) {
        log::error!("could not create app data dir {app_data_dir:?}: {err}");
        return;
    }

    let sidecar = match app.shell().sidecar("node") {
        Ok(cmd) => cmd,
        Err(err) => {
            // Expected in `tauri dev` unless the resources/binaries have been
            // built via `npm run build:desktop` first — the LAN dev flow
            // (`npm run dev`) still works independently of this.
            log::warn!("embedded server sidecar unavailable, skipping ({err})");
            return;
        }
    };

    let resource_dir = app.path().resource_dir().unwrap_or_default();
    let server_entry = resource_dir.join("resources/server/apps/server/dist/standalone.js");
    if !server_entry.exists() {
        log::warn!("embedded server bundle not found at {server_entry:?}, skipping (run `npm run build:desktop` first)");
        return;
    }

    // A previous run that was force-killed (Task Manager, a crash, power
    // loss mid-shutdown on older builds) can leave its server still holding
    // the port — possibly an OLDER version after an upgrade. Stop it, but
    // only if it is provably our own bundled node.exe (exact path match);
    // anything else on the port is left alone and logged.
    #[cfg(windows)]
    if let Some(expected) = bundled_node_path() {
        process_guard::stop_orphaned_server(EMBEDDED_SERVER_PORT, &expected);
    }

    let (mut rx, child) = match sidecar
        .args([server_entry.to_string_lossy().to_string()])
        .env("APP_DATA_DIR", app_data_dir.to_string_lossy().to_string())
        .spawn()
    {
        Ok(result) => result,
        Err(err) => {
            log::error!("failed to spawn embedded server: {err}");
            return;
        }
    };

    // Tie the server's lifetime to this app at the OS level: it joins a
    // Windows Job Object that kills everything in it when the app's last
    // handle to the job closes — which happens even if the app is
    // force-killed or crashes, when none of the exit handlers below run.
    #[cfg(windows)]
    process_guard::kill_with_app(child.pid());

    tauri::async_runtime::spawn(async move {
        use tauri_plugin_shell::process::CommandEvent;
        while let Some(event) = rx.recv().await {
            match event {
                // The server keeps its own rotating log file (APP_DATA_DIR/logs),
                // so its ordinary output is only echoed here at debug level;
                // anything it writes to stderr is still recorded.
                CommandEvent::Stdout(line) => log::debug!("[server] {}", String::from_utf8_lossy(&line)),
                CommandEvent::Stderr(line) => log::warn!("[server] {}", String::from_utf8_lossy(&line)),
                CommandEvent::Error(err) => log::error!("[server] error: {err}"),
                CommandEvent::Terminated(payload) => {
                    log::warn!("[server] exited: {payload:?}");
                    break;
                }
                _ => {}
            }
        }
    });

    app.manage(ServerProcess(Mutex::new(Some(child))));
}

const EMBEDDED_SERVER_ADDR: &str = "127.0.0.1:4317";
#[cfg(windows)]
const EMBEDDED_SERVER_PORT: u16 = 4317;

/// The node.exe this install ships as its sidecar (next to app.exe).
#[cfg(windows)]
fn bundled_node_path() -> Option<std::path::PathBuf> {
    std::env::current_exe().ok()?.parent().map(|dir| dir.join("node.exe"))
}

/// Windows-only process safety for the embedded server (production hardening M7).
#[cfg(windows)]
mod process_guard {
    use std::ffi::c_void;
    use std::path::Path;
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, MIB_TCPTABLE_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
    };
    use windows_sys::Win32::Networking::WinSock::AF_INET;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, TerminateProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_SET_QUOTA, PROCESS_SYNCHRONIZE, PROCESS_TERMINATE,
    };

    /// The job handle is deliberately never closed: Windows closes it when
    /// this process ends (however it ends), and that is what kills the server.
    static SERVER_JOB: OnceLock<isize> = OnceLock::new();

    pub fn kill_with_app(pid: u32) {
        unsafe {
            let job = *SERVER_JOB.get_or_init(|| {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return 0;
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    CloseHandle(job);
                    return 0;
                }
                job as isize
            });
            if job == 0 {
                log::error!("could not create the job object that ties the embedded server to the app");
                return;
            }
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process.is_null() {
                log::error!("could not open the embedded server process (pid {pid}) to tie it to the app");
                return;
            }
            if AssignProcessToJobObject(job as HANDLE, process) == 0 {
                log::error!("could not tie the embedded server (pid {pid}) to the app's lifetime");
            } else {
                log::info!("embedded server (pid {pid}) will be stopped by Windows if the app ever exits");
            }
            CloseHandle(process);
        }
    }

    /// The pid listening on this TCP port (IPv4), if any.
    fn listening_pid(port: u16) -> Option<u32> {
        unsafe {
            let mut size: u32 = 0;
            GetExtendedTcpTable(std::ptr::null_mut(), &mut size, 0, AF_INET as u32, TCP_TABLE_OWNER_PID_LISTENER, 0);
            if size == 0 {
                return None;
            }
            // u32 elements keep the buffer aligned for the table's u32 fields.
            let mut buffer = vec![0u32; (size as usize).div_ceil(4) + 1];
            if GetExtendedTcpTable(
                buffer.as_mut_ptr() as *mut c_void,
                &mut size,
                0,
                AF_INET as u32,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            ) != 0
            {
                return None;
            }
            let table = &*(buffer.as_ptr() as *const MIB_TCPTABLE_OWNER_PID);
            let rows: &[MIB_TCPROW_OWNER_PID] =
                std::slice::from_raw_parts(table.table.as_ptr(), table.dwNumEntries as usize);
            rows.iter()
                .find(|row| u16::from_be((row.dwLocalPort & 0xffff) as u16) == port)
                .map(|row| row.dwOwningPid)
        }
    }

    fn normalize(path: &str) -> String {
        path.trim_start_matches(r"\\?\").replace('/', r"\").to_lowercase()
    }

    pub fn stop_orphaned_server(port: u16, expected_exe: &Path) {
        let Some(pid) = listening_pid(port) else { return };
        if pid == std::process::id() {
            return;
        }
        unsafe {
            let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | PROCESS_SYNCHRONIZE, 0, pid);
            if process.is_null() {
                log::warn!("port {port} is in use by pid {pid}, which could not be inspected; leaving it alone");
                return;
            }
            let mut buffer = [0u16; 1024];
            let mut length = buffer.len() as u32;
            if QueryFullProcessImageNameW(process, 0, buffer.as_mut_ptr(), &mut length) != 0 {
                let path = String::from_utf16_lossy(&buffer[..length as usize]);
                if normalize(&path) == normalize(&expected_exe.to_string_lossy()) {
                    log::warn!("stopping an orphaned embedded server (pid {pid}) left over from a previous run");
                    TerminateProcess(process, 1);
                    WaitForSingleObject(process, 5000);
                } else {
                    log::error!("port {port} is held by another program ({path}, pid {pid}); not touching it");
                }
            }
            CloseHandle(process);
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyRequest {
    method: String,
    path: String,
    #[serde(default)]
    body: Option<serde_json::Value>,
    #[serde(default)]
    access_token: Option<String>,
}

#[derive(serde::Serialize)]
struct ProxyResponse {
    status: u16,
    body: serde_json::Value,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxyBinaryResponse {
    status: u16,
    content_type: Option<String>,
    body_base64: String,
}

/// Hand-rolled, dependency-free HTTP/1.1 client over a plain blocking
/// TcpStream — deliberately not `reqwest` (tried first; adding it, even
/// completely unused by a given run, reproducibly broke the window close
/// button: WindowEvent::CloseRequested would fire but the app would never
/// proceed to actually exit, confirmed by logging every RunEvent to a file
/// across several isolated tests). Talks to our own embedded server —
/// Content-Length responses are read as-is, and a chunked one (pdfkit's
/// `doc.pipe(res)`, used for every PDF this app opens, has no
/// Content-Length to give upfront) is unwrapped by `dechunk` below — so a
/// minimal client asking for `Connection: close` and reading to EOF is
/// sufficient without needing a real HTTP client crate at all. Returns the
/// raw response body as bytes (not a String) — the header/body split
/// happens on the byte buffer itself, before any UTF-8 conversion, so a
/// binary body (a PDF) is never at risk of the lossy-UTF8 corruption that
/// would come from converting the whole response including a binary body
/// to a Rust String.
///
/// Explicit connect/read/write timeouts (absent until now): a plain
/// `TcpStream::connect`/`read_to_end` has no timeout at all, so if the
/// embedded server ever accepted a connection but hung before finishing a
/// response (a slow PDF render, a stuck request ahead of it, anything),
/// this call — and therefore the IPC command awaiting it, and therefore
/// the button that triggered it — would hang forever with zero visible
/// feedback. Every other network client in this codebase already has a
/// timeout (see escPosClient.ts, windowsPrintClient.ts); this one didn't.
fn blocking_http_request_raw(
    method: &str,
    path: &str,
    body: &[u8],
    content_type: Option<&str>,
    accept: &str,
    access_token: Option<&str>,
) -> Result<(u16, Option<String>, Vec<u8>), String> {
    use std::io::{Read, Write};
    use std::net::TcpStream;
    use std::time::Duration;

    let addr = EMBEDDED_SERVER_ADDR
        .parse()
        .map_err(|e| format!("invalid embedded server address {EMBEDDED_SERVER_ADDR}: {e}"))?;
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(3))
        .map_err(|e| format!("Couldn't connect to the POS service: {e}"))?;
    stream
        .set_read_timeout(Some(Duration::from_secs(20)))
        .map_err(|e| e.to_string())?;
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .map_err(|e| e.to_string())?;

    let mut head = format!(
        "{method} /api/v1{path} HTTP/1.1\r\nHost: {EMBEDDED_SERVER_ADDR}\r\nConnection: close\r\nAccept: {accept}\r\n"
    );
    if let Some(token) = access_token {
        head.push_str(&format!("Authorization: Bearer {token}\r\n"));
    }
    if !body.is_empty() {
        if let Some(ct) = content_type {
            head.push_str(&format!("Content-Type: {ct}\r\n"));
        }
    }
    head.push_str(&format!("Content-Length: {}\r\n\r\n", body.len()));

    let mut request_bytes = head.into_bytes();
    request_bytes.extend_from_slice(body);

    stream.write_all(&request_bytes).map_err(|e| e.to_string())?;
    // Deliberately NOT shutting down the write half here: half-closing
    // immediately after writing a POST body (with `Connection: close` sent)
    // reproducibly made Express return nothing at all — confirmed with raw
    // sockets independent of this Rust code, so it's a real server/Node
    // interaction, not a client bug — even though the identical pattern
    // works fine for a bodyless GET. Just wait for the server to close its
    // end (it will, since we sent `Connection: close`) and read to EOF.

    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).map_err(|e| e.to_string())?;

    let delimiter_at = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "malformed HTTP response: no header/body delimiter".to_string())?;
    let head_str = String::from_utf8_lossy(&raw[..delimiter_at]).to_string();
    let raw_body = &raw[delimiter_at + 4..];

    let status = head_str
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| format!("could not parse HTTP status line from response: {head_str:?}"))?;
    let response_content_type = head_str
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.trim().eq_ignore_ascii_case("content-type").then(|| value.trim().to_string())
        });
    // pdfkit streams the PDF straight into the response (doc.pipe(res)) with
    // no Content-Length known upfront, so Node sends it chunked — a JSON
    // response never hits this (Express's res.json() always knows its full
    // length ahead of time and sets Content-Length instead), which is why
    // this went unnoticed until a PDF endpoint was routed through here.
    let is_chunked = head_str
        .lines()
        .any(|line| line.split_once(':').is_some_and(|(name, value)| {
            name.trim().eq_ignore_ascii_case("transfer-encoding") && value.to_ascii_lowercase().contains("chunked")
        }));
    let resp_body = if is_chunked { dechunk(raw_body) } else { raw_body.to_vec() };

    Ok((status, response_content_type, resp_body))
}

/// Strips HTTP/1.1 chunked transfer-encoding framing (hex size + CRLF
/// before each chunk, CRLF after, a final "0\r\n\r\n") down to the raw
/// content bytes it wraps.
fn dechunk(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut pos = 0;
    while pos < data.len() {
        let Some(line_end_offset) = data[pos..].windows(2).position(|w| w == b"\r\n") else {
            break;
        };
        let line_end = pos + line_end_offset;
        let size_line = String::from_utf8_lossy(&data[pos..line_end]);
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let Ok(size) = usize::from_str_radix(size_hex, 16) else {
            break;
        };
        if size == 0 {
            break; // terminating chunk
        }
        let chunk_start = line_end + 2;
        let chunk_end = (chunk_start + size).min(data.len());
        out.extend_from_slice(&data[chunk_start..chunk_end]);
        pos = chunk_end + 2; // skip the CRLF that follows each chunk's data
    }
    out
}

const BASE64_ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Standard base64 encoding, hand-rolled to avoid pulling in a crate for it
/// (see the note on blocking_http_request_raw above re: staying dependency-
/// free) — this is what lets a binary PDF response cross the Tauri IPC
/// bridge to JS at all, since IPC payloads are JSON (see proxy_api_request_binary).
fn base64_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0];
        let b1 = chunk.get(1).copied();
        let b2 = chunk.get(2).copied();
        out.push(BASE64_ALPHABET[(b0 >> 2) as usize] as char);
        out.push(BASE64_ALPHABET[(((b0 & 0x03) << 4) | (b1.unwrap_or(0) >> 4)) as usize] as char);
        out.push(match b1 {
            Some(b1) => BASE64_ALPHABET[(((b1 & 0x0f) << 2) | (b2.unwrap_or(0) >> 6)) as usize] as char,
            None => '=',
        });
        out.push(match b2 {
            Some(b2) => BASE64_ALPHABET[(b2 & 0x3f) as usize] as char,
            None => '=',
        });
    }
    out
}

/// Inverse of base64_encode, hand-rolled for the same reason — this is what
/// lets a binary upload (a menu item photo) cross the Tauri IPC bridge
/// *inbound*, since IPC payloads are JSON: the frontend base64-encodes the
/// file before calling proxy_api_upload, this decodes it back to real bytes
/// before handing them to blocking_http_request_raw as the request body.
fn base64_decode(data: &str) -> Result<Vec<u8>, String> {
    fn char_value(c: u8) -> Result<u8, String> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            other => Err(format!("invalid base64 character: {}", other as char)),
        }
    }
    let values: Vec<u8> = data
        .bytes()
        .filter(|&b| b != b'\n' && b != b'\r' && b != b'=')
        .map(char_value)
        .collect::<Result<_, _>>()?;

    let mut out = Vec::with_capacity(values.len() * 3 / 4 + 3);
    for chunk in values.chunks(4) {
        let b0 = chunk[0];
        let b1 = chunk.get(1).copied().unwrap_or(0);
        let b2 = chunk.get(2).copied();
        let b3 = chunk.get(3).copied();
        out.push((b0 << 2) | (b1 >> 4));
        if let Some(b2) = b2 {
            out.push((b1 << 4) | (b2 >> 2));
        }
        if let (Some(b2), Some(b3)) = (b2, b3) {
            out.push((b2 << 6) | b3);
        }
    }
    Ok(out)
}

/// Proxies API calls to the embedded server through this Rust-side blocking
/// client instead of the WebView's fetch(). This exists because Chromium's
/// network stack refuses ALL requests — including loopback ones to
/// 127.0.0.1 — whenever Windows reports no active network adapter (verified
/// via Chrome DevTools Protocol's offline emulation, which reproduces the
/// same network-service-level block a real "Wi-Fi off" state triggers): a
/// plain `fetch()` call from the frontend fails there regardless of the
/// actual target. This client is independent of the WebView entirely, so
/// it's what makes the desktop app's API calls (login included) actually
/// work with no network connection — the whole point of the standalone
/// build. apps/pos/src/lib/apiClient.ts calls this via `invoke` instead of
/// `fetch` whenever running inside Tauri.
#[tauri::command]
async fn proxy_api_request(req: ProxyRequest) -> Result<ProxyResponse, String> {
    let body_bytes = req.body.as_ref().map(|v| v.to_string().into_bytes()).unwrap_or_default();
    let (status, _content_type, resp_body) = tauri::async_runtime::spawn_blocking(move || {
        blocking_http_request_raw(
            &req.method,
            &req.path,
            &body_bytes,
            Some("application/json"),
            "application/json",
            req.access_token.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())??;

    if resp_body.is_empty() {
        return Ok(ProxyResponse { status, body: serde_json::Value::Null });
    }
    let body: serde_json::Value = serde_json::from_slice(&resp_body).unwrap_or(serde_json::Value::Null);
    Ok(ProxyResponse { status, body })
}

/// Same as proxy_api_request, but for endpoints that return a binary body
/// (receipt/bill/report PDFs) instead of JSON — see receiptPdf.ts, which
/// calls this via `invoke` instead of `fetch` whenever running inside
/// Tauri, for the same offline reason documented on proxy_api_request. The
/// body crosses the Tauri IPC bridge as base64 since IPC payloads are JSON;
/// the frontend decodes it back into a Blob.
#[tauri::command]
async fn proxy_api_request_binary(req: ProxyRequest) -> Result<ProxyBinaryResponse, String> {
    let body_bytes = req.body.as_ref().map(|v| v.to_string().into_bytes()).unwrap_or_default();
    let (status, content_type, resp_body) = tauri::async_runtime::spawn_blocking(move || {
        blocking_http_request_raw(
            &req.method,
            &req.path,
            &body_bytes,
            Some("application/json"),
            "*/*",
            req.access_token.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(ProxyBinaryResponse { status, content_type, body_base64: base64_encode(&resp_body) })
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProxyUploadRequest {
    method: String,
    path: String,
    content_type: String,
    body_base64: String,
    #[serde(default)]
    access_token: Option<String>,
}

/// The upload-direction counterpart to proxy_api_request/proxy_api_request_binary
/// — those two only ever send a JSON body; this sends an arbitrary binary
/// one (currently: a manager uploading a menu item photo) with a real
/// Content-Type, for the same offline reason documented on
/// proxy_api_request. apps/pos/src/lib/menuImages.ts calls this via `invoke`
/// instead of `fetch` whenever running inside Tauri.
#[tauri::command]
async fn proxy_api_upload(req: ProxyUploadRequest) -> Result<ProxyResponse, String> {
    let body_bytes = base64_decode(&req.body_base64)?;
    let (status, _content_type, resp_body) = tauri::async_runtime::spawn_blocking(move || {
        blocking_http_request_raw(
            &req.method,
            &req.path,
            &body_bytes,
            Some(&req.content_type),
            "application/json",
            req.access_token.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())??;

    if resp_body.is_empty() {
        return Ok(ProxyResponse { status, body: serde_json::Value::Null });
    }
    let body: serde_json::Value = serde_json::from_slice(&resp_body).unwrap_or(serde_json::Value::Null);
    Ok(ProxyResponse { status, body })
}

/// Opens one more POS window in this already-running app — what every
/// launch of the shortcut after the first one does. All windows share this
/// process's single embedded server (and so the one database): a second
/// app.exe would instead try to start its own server on the same port, and
/// its orphan check would stop the first window's live one.
fn open_pos_window(app: &tauri::AppHandle) {
    static NEXT_WINDOW: AtomicUsize = AtomicUsize::new(2);
    let Some(mut config) = app.config().app.windows.first().cloned() else {
        log::error!("no window config found, could not open another POS window");
        return;
    };
    // "pos-*" is granted the same capabilities as "main" (capabilities/default.json).
    config.label = format!("pos-{}", NEXT_WINDOW.fetch_add(1, Ordering::Relaxed));
    let app = app.clone();
    // Built off the calling thread: the single-instance callback runs inside
    // a Windows message handler, and building a webview there can deadlock.
    tauri::async_runtime::spawn(async move {
        match tauri::WebviewWindowBuilder::from_config(&app, &config).and_then(|builder| builder.build()) {
            Ok(window) => {
                log::info!("opened POS window {}", config.label);
                let _ = window.set_focus();
            }
            Err(err) => log::error!("failed to open another POS window: {err}"),
        }
    });
}

fn kill_embedded_server(app_handle: &tauri::AppHandle) {
    if let Some(state) = app_handle.try_state::<ServerProcess>() {
        if let Some(child) = state.0.lock().unwrap().take() {
            log::info!("app exiting, stopping embedded server");
            let _ = child.kill();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Must be registered before any other plugin/setup. Launching the
        // shortcut again while the app is running does not limit staff to
        // one POS: the new launch hands off to the running app, which opens
        // another POS window (open_pos_window), and then exits before the
        // rest of `run()` — including spawn_embedded_server, which would
        // otherwise start a second server fighting the first for port 4317.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            open_pos_window(app);
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![proxy_api_request, proxy_api_request_binary, proxy_api_upload])
        .on_window_event(|window, event| {
            // Passively allowing the default close (just acknowledging the
            // event without calling api.prevent_close()) turned out to be
            // unreliable in practice — sometimes the window would visibly
            // disappear (moved off-screen, resized to 0x0 — the same thing
            // Windows does for a real minimize) without the process ever
            // actually exiting, confirmed by logging every RunEvent to a
            // file across many test runs: CloseRequested fires, then
            // nothing else ever does. Driving the shutdown ourselves
            // instead of waiting on Tauri's default post-CloseRequested
            // behavior removes that race entirely: kill the sidecar and
            // explicitly request exit right here, synchronously.
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let app_handle = window.app_handle();
                // Other POS windows still open: close just this one. They
                // share the embedded server, so it must keep running.
                // Destroyed from here because windows are not allowed to
                // destroy themselves from JS (not in core:default).
                if app_handle.webview_windows().keys().any(|label| label != window.label()) {
                    let _ = window.destroy();
                    return;
                }
                kill_embedded_server(app_handle);
                app_handle.exit(0);
            }
        })
        .setup(|app| {
            // Logs in the INSTALLED app too (production hardening H2) — not just
            // dev builds: a rotating desktop.log in the app's log folder
            // (%LOCALAPPDATA%\com.bitbladi.pos\logs), 2 MB per file, the last
            // few kept. The embedded server writes its own rotating log next
            // to the database (see apps/server/src/lib/logger.ts).
            {
                use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
                let mut logging = tauri_plugin_log::Builder::default()
                    .level(log::LevelFilter::Info)
                    .clear_targets()
                    .target(Target::new(TargetKind::LogDir { file_name: Some("desktop".into()) }))
                    .max_file_size(2_000_000)
                    .rotation_strategy(RotationStrategy::KeepSome(5));
                if cfg!(debug_assertions) {
                    logging = logging.target(Target::new(TargetKind::Stdout));
                }
                app.handle().plugin(logging.build())?;
            }
            // Registers the installed app in the Windows Run registry key so
            // it launches automatically on login/boot — a normal restaurant
            // computer that gets rebooted should reach the login screen with
            // no manual step. Idempotent (checks is_enabled first), so this
            // is safe to run on every single launch. A `debug_assertions`
            // build (plain `tauri dev`) skips this — nobody wants a raw dev
            // build silently claiming a spot in their Windows startup list.
            if !cfg!(debug_assertions) {
                use tauri_plugin_autostart::ManagerExt;
                let autostart = app.autolaunch();
                match autostart.is_enabled() {
                    Ok(false) => {
                        if let Err(err) = autostart.enable() {
                            log::error!("failed to enable autostart: {err}");
                        }
                    }
                    Err(err) => log::error!("failed to check autostart state: {err}"),
                    Ok(true) => {}
                }
            }
            spawn_embedded_server(app.handle());
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            // Window-level events (e.g. WindowEvent::Destroyed) are not a
            // reliable place to run cleanup — they can race with the whole
            // app tearing down before an async child-process kill completes.
            // RunEvent::ExitRequested fires at the app level as the standard
            // last chance to clean up before the process actually exits,
            // regardless of what caused the exit (the window's close
            // button, the last window closing, or an explicit app.exit()).
            if let tauri::RunEvent::ExitRequested { .. } = event {
                kill_embedded_server(app_handle);
            }
        });
}
