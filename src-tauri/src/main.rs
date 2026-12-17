// Entry point Windows: menjalankan aplikasi Tauri.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    sqlsan_lib::run()
}
