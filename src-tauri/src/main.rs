// No console window on Windows release builds
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    fs,
    io::Cursor,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering::SeqCst},
        Mutex,
    },
    time::{Duration, Instant},
};

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use lofty::{file::TaggedFileExt, prelude::*, probe::Probe, tag::ItemKey};
use serde::{Deserialize, Serialize};
use tauri::{
    image::Image,
    ipc::Response,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewWindow, WindowEvent,
};
use tauri_plugin_dialog::DialogExt;

const WIN_W: f64 = 294.0; // 360x560 layout scaled by 0.8167 (zoom)
const ZOOM: f64 = WIN_W / 360.0;
const EXTS: [&str; 3] = ["mp3", "m4a", "opus"];
const MAX_AUDIO: u64 = 250 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Default)]
struct Track {
    file: String,
    title: String,
    artist: String,
    album: String,
    track: u32,
    disc: u32,
    year: u32,
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct Library {
    folder: Option<String>,
    tracks: Vec<Track>,
}

#[derive(Default)]
struct Shared {
    shown: AtomicBool,
    busy: AtomicBool, // a native dialog is open: do not close the window on focus loss
    gen: AtomicU64,   // cancels a pending hide when the window is reopened
    last_hide: Mutex<Option<Instant>>,
    tray_rect: Mutex<Option<(f64, f64, f64, f64)>>, // x, y, w, h in physical pixels
}

/* ---------------- library ---------------- */

fn lib_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    fs::create_dir_all(&dir).ok()?;
    Some(dir.join("library.json"))
}

fn read_lib(app: &AppHandle) -> Library {
    lib_path(app)
        .and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn write_lib(app: &AppHandle, lib: &Library) {
    if let (Some(p), Ok(b)) = (lib_path(app), serde_json::to_vec(lib)) {
        let _ = fs::write(p, b);
    }
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            walk(&p, out);
        } else if p
            .extension()
            .and_then(|x| x.to_str())
            .map(|x| EXTS.contains(&x.to_lowercase().as_str()))
            .unwrap_or(false)
        {
            out.push(p);
        }
    }
}

fn read_track(p: &Path) -> Track {
    let mut t = Track {
        file: p.to_string_lossy().into_owned(),
        title: p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
        artist: "Unknown artist".into(),
        album: "Unknown album".into(),
        track: 0,
        disc: 1,
        year: 0,
    };
    if let Ok(probe) = Probe::open(p) {
        if let Ok(tf) = probe.read() {
            if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
                if let Some(v) = tag.title() {
                    t.title = v.into_owned();
                }
                if let Some(v) = tag.get_string(&ItemKey::AlbumArtist).or(tag.artist().as_deref()) {
                    t.artist = v.to_string();
                }
                if let Some(v) = tag.album() {
                    t.album = v.into_owned();
                }
                t.track = tag.track().unwrap_or(0);
                t.disc = tag.disk().unwrap_or(1);
                t.year = tag.year().unwrap_or(0);
            }
        }
    }
    t
}

fn scan_blocking(app: &AppHandle, folder: PathBuf) -> Library {
    let mut files = Vec::new();
    walk(&folder, &mut files);
    let mut tracks = Vec::with_capacity(files.len());
    for (i, f) in files.iter().enumerate() {
        tracks.push(read_track(f));
        if i % 25 == 0 {
            let _ = app.emit("progress", i + 1);
        }
    }
    let lib = Library { folder: Some(folder.to_string_lossy().into_owned()), tracks };
    write_lib(app, &lib);
    lib
}

async fn scan(app: AppHandle, folder: PathBuf) -> Result<Library, String> {
    tauri::async_runtime::spawn_blocking(move || scan_blocking(&app, folder))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_library(app: AppHandle) -> Library {
    read_lib(&app)
}

#[tauri::command]
async fn choose_folder(app: AppHandle, st: tauri::State<'_, Shared>) -> Result<Option<Library>, String> {
    st.busy.store(true, SeqCst);
    let picked = app.dialog().file().set_title("Choose your music folder").blocking_pick_folder();
    st.busy.store(false, SeqCst);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_focus();
    }
    match picked {
        Some(fp) => {
            let path = fp.into_path().map_err(|e| e.to_string())?;
            Ok(Some(scan(app.clone(), path).await?))
        }
        None => Ok(None),
    }
}

#[tauri::command]
async fn rescan(app: AppHandle) -> Result<Option<Library>, String> {
    match read_lib(&app).folder {
        Some(f) => Ok(Some(scan(app.clone(), PathBuf::from(f)).await?)),
        None => Ok(None),
    }
}

/* ---------------- covers ---------------- */

fn to_data_url(bytes: Vec<u8>) -> String {
    // shrink to 480 px JPEG to keep memory low; fall back to the raw picture if it cannot be decoded
    if let Ok(img) = image::load_from_memory(&bytes) {
        let img = if img.width() > 480 || img.height() > 480 {
            img.resize(480, 480, image::imageops::FilterType::Triangle)
        } else {
            img
        };
        let mut out = Vec::new();
        if image::DynamicImage::ImageRgb8(img.to_rgb8())
            .write_to(&mut Cursor::new(&mut out), image::ImageFormat::Jpeg)
            .is_ok()
        {
            return format!("data:image/jpeg;base64,{}", B64.encode(out));
        }
    }
    format!("data:image/jpeg;base64,{}", B64.encode(bytes))
}

fn find_cover(file: &str) -> Option<String> {
    let p = Path::new(file);
    if let Ok(tf) = Probe::open(p).and_then(|pr| pr.read()) {
        if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
            if let Some(pic) = tag.pictures().first() {
                return Some(to_data_url(pic.data().to_vec()));
            }
        }
    }
    // no embedded picture: cover.jpg / folder.jpg ... next to the file
    let dir = p.parent()?;
    for n in ["cover", "folder", "front", "album", "albumart"] {
        for e in ["jpg", "jpeg", "png"] {
            if let Ok(b) = fs::read(dir.join(format!("{n}.{e}"))) {
                return Some(to_data_url(b));
            }
        }
    }
    None
}

#[tauri::command]
async fn cover(file: String) -> Option<String> {
    tauri::async_runtime::spawn_blocking(move || find_cover(&file)).await.ok().flatten()
}

/* ---------------- audio bytes (played from a Blob in the page) ---------------- */

#[tauri::command]
async fn audio_data(file: String) -> Result<Response, String> {
    let len = fs::metadata(&file).map_err(|e| e.to_string())?.len();
    if len > MAX_AUDIO {
        return Err("file too large".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(file))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(Response::new(bytes))
}

/* ---------------- tray icon state ---------------- */

fn default_icon(playing: bool) -> Image<'static> {
    let bytes: &[u8] = if playing {
        include_bytes!("../trayicons/playing.png")
    } else {
        include_bytes!("../trayicons/paused.png")
    };
    Image::from_bytes(bytes).expect("embedded tray icon")
}

#[tauri::command]
fn set_state(app: AppHandle, playing: bool, title: String, artist: String, icon: Option<String>) {
    let Some(tray) = app.tray_by_id("main") else { return };
    // `icon` = cover + play/pause badge drawn by the page (PNG data URL); otherwise the plain round icon
    let img = icon
        .and_then(|d| {
            let b64 = d.split(',').nth(1)?.to_string();
            let bytes = B64.decode(b64).ok()?;
            Image::from_bytes(&bytes).ok().map(|i| i.to_owned())
        })
        .unwrap_or_else(|| default_icon(playing));
    let _ = tray.set_icon(Some(img));
    let tip = if title.is_empty() { "MuTray".to_string() } else { format!("{title} — {artist}") };
    let _ = tray.set_tooltip(Some(tip));
}

/* ---------------- window: placement, open/close with animation ---------------- */

fn place(app: &AppHandle, win: &WebviewWindow) {
    let st = app.state::<Shared>();
    let size = win.outer_size().unwrap_or(tauri::PhysicalSize::new(294, 457));
    let (w, h) = (size.width as i32, size.height as i32);
    let rect = *st.tray_rect.lock().unwrap();

    let monitor = match rect {
        Some((ix, iy, _, _)) => app.monitor_from_point(ix, iy).ok().flatten(),
        None => None,
    }
    .or_else(|| app.primary_monitor().ok().flatten());
    let Some(m) = monitor else { return };
    let (mx, my) = (m.position().x, m.position().y);
    let (mw, mh) = (m.size().width as i32, m.size().height as i32);
    let margin = (14.0 * m.scale_factor()) as i32;

    let (x, y) = match rect {
        Some((ix, iy, iw, ih)) => {
            let x = (ix + iw / 2.0) as i32 - w / 2;
            let y = if iy > (my + mh / 2) as f64 {
                iy as i32 - h - margin // taskbar at the bottom: just above it
            } else {
                (iy + ih) as i32 + margin // taskbar at the top
            };
            (x, y)
        }
        None => (mx + mw - w - margin, my + mh - h - margin - (48.0 * m.scale_factor()) as i32),
    };
    let x = x.clamp(mx + margin, (mx + mw - w - margin).max(mx + margin));
    let _ = win.set_position(PhysicalPosition::new(x, y));
}

fn open_window(app: &AppHandle) {
    let st = app.state::<Shared>();
    let Some(win) = app.get_webview_window("main") else { return };
    if st.shown.swap(true, SeqCst) {
        let _ = win.set_focus();
        return;
    }
    st.gen.fetch_add(1, SeqCst);
    place(app, &win);
    let _ = win.show();
    let _ = win.set_focus();
    let _ = app.emit("anim", "in"); // the page plays the slide + fade
}

fn close_window(app: &AppHandle) {
    let st = app.state::<Shared>();
    if !st.shown.swap(false, SeqCst) {
        return;
    }
    *st.last_hide.lock().unwrap() = Some(Instant::now());
    let g = st.gen.fetch_add(1, SeqCst) + 1;
    let _ = app.emit("anim", "out");
    let app2 = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(170));
        let st = app2.state::<Shared>();
        if st.gen.load(SeqCst) == g && !st.shown.load(SeqCst) {
            if let Some(w) = app2.get_webview_window("main") {
                let _ = w.hide();
            }
        }
    });
}

#[tauri::command]
fn show_window(app: AppHandle) {
    open_window(&app);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

fn on_tray(tray: &tauri::tray::TrayIcon, event: TrayIconEvent) {
    let app = tray.app_handle();
    let st = app.state::<Shared>();

    // remember where the icon is, to place the window right above it
    let rect = match &event {
        TrayIconEvent::Click { rect, .. }
        | TrayIconEvent::Enter { rect, .. }
        | TrayIconEvent::Move { rect, .. }
        | TrayIconEvent::Leave { rect, .. } => Some(*rect),
        _ => None,
    };
    if let Some(r) = rect {
        let p = r.position.to_physical::<f64>(1.0);
        let s = r.size.to_physical::<f64>(1.0);
        *st.tray_rect.lock().unwrap() = Some((p.x, p.y, s.width, s.height));
    }

    if let TrayIconEvent::Click { button, button_state: MouseButtonState::Up, .. } = event {
        match button {
            MouseButton::Left => {
                let _ = app.emit("toggle", ()); // play / pause
            }
            MouseButton::Right => {
                if st.shown.load(SeqCst) {
                    close_window(app);
                } else {
                    let recent = st
                        .last_hide
                        .lock()
                        .unwrap()
                        .map(|t| t.elapsed() < Duration::from_millis(300))
                        .unwrap_or(false);
                    if !recent {
                        open_window(app);
                    }
                }
            }
            _ => {}
        }
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| open_window(app)))
        .plugin(tauri_plugin_dialog::init())
        .manage(Shared::default())
        .invoke_handler(tauri::generate_handler![
            get_library,
            choose_folder,
            rescan,
            cover,
            audio_data,
            set_state,
            show_window,
            quit_app
        ])
        .setup(|app| {
            let win = app.get_webview_window("main").expect("main window");
            let _ = win.set_zoom(ZOOM);

            let h = app.handle().clone();
            win.on_window_event(move |e| match e {
                WindowEvent::Focused(false) => {
                    if !h.state::<Shared>().busy.load(SeqCst) {
                        close_window(&h);
                    }
                }
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    close_window(&h);
                }
                _ => {}
            });

            TrayIconBuilder::with_id("main")
                .icon(default_icon(false))
                .tooltip("MuTray")
                .show_menu_on_left_click(false)
                .on_tray_icon_event(|tray, event| on_tray(tray, event))
                .build(app)?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running MuTray");
}
