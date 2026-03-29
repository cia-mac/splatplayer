use std::fs;
use std::path::Path;
use tauri_plugin_dialog::DialogExt;

/// Open a native folder picker dialog. Returns the selected path or null.
#[tauri::command]
async fn pick_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog()
        .file()
        .set_title("Select folder containing .ply sequence")
        .pick_folder(move |folder_path| {
            let result = folder_path.map(|p| p.to_string());
            let _ = tx.send(result);
        });
    rx.recv()
        .map_err(|e| format!("Dialog error: {}", e))
}

/// Scan a directory for .ply files and return sorted filenames.
#[tauri::command]
fn scan_directory(path: String) -> Result<Vec<String>, String> {
    let dir = Path::new(&path);
    if !dir.is_dir() {
        return Err(format!("Not a directory: {}", path));
    }

    let mut ply_files: Vec<String> = fs::read_dir(dir)
        .map_err(|e| format!("Failed to read directory: {}", e))?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.file_name().to_string_lossy().to_string();
            if name.to_lowercase().ends_with(".ply") && entry.file_type().ok()?.is_file() {
                Some(name)
            } else {
                None
            }
        })
        .collect();

    ply_files.sort();
    Ok(ply_files)
}

/// Read a PLY file and return its raw bytes.
#[tauri::command]
fn read_ply_file(path: String) -> Result<Vec<u8>, String> {
    let file_path = Path::new(&path);
    if !file_path.exists() {
        return Err(format!("File not found: {}", path));
    }
    if !file_path
        .extension()
        .map_or(false, |ext| ext.eq_ignore_ascii_case("ply"))
    {
        return Err("Not a .ply file".to_string());
    }

    fs::read(file_path).map_err(|e| format!("Failed to read file: {}", e))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![pick_folder, scan_directory, read_ply_file])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
