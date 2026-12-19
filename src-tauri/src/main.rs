// Entry point Windows: menjalankan aplikasi Tauri.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Mode askpass untuk tunnel SSH: `ssh` memanggil biner ini saat meminta
    // password, dan kita hanya mencetak nilainya ke stdout. Password datang dari
    // environment proses `ssh` (bukan argumen, bukan berkas), dan mode ini tidak
    // pernah membuka jendela.
    if let Ok(rahasia) = std::env::var("SQLSAN_SSH_ASKPASS_SECRET") {
        println!("{rahasia}");
        return;
    }
    // Argumen baris perintah diurai sebelum jendela dibuka: argumen yang salah
    // harus berhenti dengan pesan yang jelas, bukan membuka jendela kosong.
    let args: Vec<String> = std::env::args().skip(1).collect();
    match sqlsan_lib::cli::parse(&args) {
        Ok(sqlsan_lib::cli::Parsed::None) => sqlsan_lib::run(None),
        Ok(sqlsan_lib::cli::Parsed::Connect(a)) => sqlsan_lib::run(Some(a)),
        Ok(sqlsan_lib::cli::Parsed::Help) => println!("{}", sqlsan_lib::cli::USAGE),
        Err(msg) => std::process::exit(sqlsan_lib::cli::report_error(&msg)),
    }
}
