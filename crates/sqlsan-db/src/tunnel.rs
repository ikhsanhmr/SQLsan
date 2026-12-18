//! SSH tunnel dan penerusan port lokal.
//!
//! SQLsan memakai klien `ssh` bawaan sistem (Windows 10/11 sudah punya OpenSSH).
//! Autentikasi hanya private key: tanpa itu `ssh` akan menanyakan password di
//! terminal, yang tidak ada di aplikasi GUI.

use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use crate::config::SshConfig;
use crate::error::{DbError, DbResult};

pub struct TunnelHandle {
    child: Child,
    pub local_port: u16,
    pub command_line: String,
}

impl TunnelHandle {
    pub fn is_alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }
}

impl Drop for TunnelHandle {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Cari port TCP kosong di 127.0.0.1.
pub fn pick_free_port() -> DbResult<u16> {
    let l = TcpListener::bind("127.0.0.1:0")?;
    let p = l.local_addr()?.port();
    drop(l);
    Ok(p)
}

pub fn wait_for_port(port: u16, timeout: Duration) -> DbResult<()> {
    let start = Instant::now();
    while start.elapsed() < timeout {
        let addr = format!("127.0.0.1:{}", port).parse().unwrap();
        if TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_ok() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(200));
    }
    Err(DbError::Msg(format!(
        "local port {} not ready after {} seconds",
        port,
        timeout.as_secs()
    )))
}

/// Alamat tujuan forward untuk spesifikasi `-L`.
///
/// `ssh` membaca spesifikasi forward sebagai `host:port:host:port`, jadi remote
/// host IPv6 tanpa kurung siku membuat spesifikasi ambigu: "::1" menghasilkan
/// "127.0.0.1:3306:::1:5432" yang ditolak ssh ("bad local forwarding
/// specification"). Alamat IPv6 tanpa kurung dibungkus di sini, bukan dibebankan
/// ke pengguna. Nilai yang sudah bertanda kurung atau bukan IPv6 dibiarkan.
///
/// Catatan: "2001:db8::1:3306" memang alamat IPv6 yang sah (bukan host+port),
/// jadi ia dibungkus sebagai alamat. Port remote punya kolomnya sendiri.
fn forward_host(remote: &str) -> String {
    let v = remote.trim();
    if v.starts_with('[') || !is_ipv6_literal(v) {
        return v.to_string();
    }
    format!("[{v}]")
}

fn is_ipv6_literal(v: &str) -> bool {
    if !v.contains(':') {
        return false;
    }
    if v.matches("::").count() > 1 {
        return false;
    }
    let parts: Vec<&str> = v.split(':').collect();
    if parts.len() < 3 {
        return false;
    }
    parts
        .iter()
        .all(|p| p.is_empty() || (p.len() <= 4 && p.chars().all(|c| c.is_ascii_hexdigit())))
}

/// Bangun argumen `ssh` untuk tunnel. Dipisah supaya bisa diuji tanpa menjalankan ssh.
pub fn ssh_args(ssh: &SshConfig, local_port: u16) -> Vec<String> {
    vec![
        "-N".into(),
        "-o".into(),
        "BatchMode=yes".into(),
        "-o".into(),
        "ExitOnForwardFailure=yes".into(),
        "-o".into(),
        "StrictHostKeyChecking=accept-new".into(),
        "-o".into(),
        "ServerAliveInterval=30".into(),
        "-i".into(),
        ssh.private_key_path.clone(),
        "-p".into(),
        ssh.port.to_string(),
        "-L".into(),
        format!(
            "127.0.0.1:{}:{}:{}",
            local_port,
            forward_host(&ssh.remote_host),
            ssh.remote_port
        ),
        // "--" menutup penguraian opsi: tujuan setelahnya selalu dibaca sebagai
        // tujuan, sekalipun suatu saat validate() dilonggarkan.
        "--".into(),
        format!("{}@{}", ssh.user, ssh.host),
    ]
}

pub fn start_ssh_tunnel(ssh: &SshConfig) -> DbResult<TunnelHandle> {
    if ssh.private_key_path.trim().is_empty() {
        return Err(DbError::Msg(
            "SSH tunnel needs a private key file (SQLsan does not store SSH passwords)".into(),
        ));
    }
    let local_port = if ssh.local_port == 0 {
        pick_free_port()?
    } else {
        ssh.local_port
    };
    let args = ssh_args(ssh, local_port);
    let mut child = Command::new(ssh_binary())
        .args(&args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| {
            DbError::Msg(format!(
                "failed to start ssh ({}). Make sure the OpenSSH Client is installed.",
                e
            ))
        })?;
    match wait_for_port(local_port, Duration::from_secs(15)) {
        Ok(()) => Ok(TunnelHandle {
            child,
            local_port,
            command_line: format!("ssh {}", args.join(" ")),
        }),
        Err(e) => {
            let mut err = String::new();
            if let Some(mut s) = child.stderr.take() {
                let _ = s.read_to_string(&mut err);
            }
            let _ = child.kill();
            let _ = child.wait();
            Err(DbError::Msg(format!(
                "SSH tunnel failed: {}{}",
                e,
                if err.trim().is_empty() {
                    String::new()
                } else {
                    format!(" - {}", err.trim())
                }
            )))
        }
    }
}

/// Penerusan port lokal sederhana (TCP proxy). Dipakai untuk menguji jalur
/// "koneksi lewat port lokal tunnel" tanpa server SSH sungguhan.
pub struct LocalForwardHandle {
    stop: Arc<AtomicBool>,
    pub local_port: u16,
}

impl Drop for LocalForwardHandle {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

pub fn start_local_forward(target_host: &str, target_port: u16) -> DbResult<LocalForwardHandle> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    listener.set_nonblocking(true)?;
    let local_port = listener.local_addr()?.port();
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let target = format!("{}:{}", target_host, target_port);
    thread::spawn(move || {
        while !stop2.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((client, _)) => {
                    let target = target.clone();
                    thread::spawn(move || {
                        if let Ok(server) = TcpStream::connect(&target) {
                            let _ = proxy(client, server);
                        }
                    });
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(20));
                }
                Err(_) => break,
            }
        }
    });
    Ok(LocalForwardHandle { stop, local_port })
}

fn proxy(client: TcpStream, server: TcpStream) -> std::io::Result<()> {
    let mut c1 = client.try_clone()?;
    let mut s1 = server.try_clone()?;
    let a = thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match c1.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if s1.write_all(&buf[..n]).is_err() {
                        break;
                    }
                }
            }
        }
        let _ = s1.shutdown(Shutdown::Both);
    });
    let mut c2 = client;
    let mut s2 = server;
    let mut buf = [0u8; 8192];
    loop {
        match s2.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if c2.write_all(&buf[..n]).is_err() {
                    break;
                }
            }
        }
    }
    let _ = c2.shutdown(Shutdown::Both);
    let _ = a.join();
    Ok(())
}

/// Path ssh yang dipakai. Di Windows, `CreateProcess` mencari di folder aplikasi
/// lebih dulu, jadi `ssh.exe` palsu di folder SQLsan bisa dijalankan dan menerima
/// kredensial. Pakai lokasi resmi OpenSSH lebih dulu, baru PATH.
pub fn ssh_binary() -> std::ffi::OsString {
    if cfg!(windows) {
        if let Ok(root) = std::env::var("SystemRoot") {
            let p = std::path::Path::new(&root)
                .join("System32")
                .join("OpenSSH")
                .join("ssh.exe");
            if p.exists() {
                return p.into_os_string();
            }
        }
    }
    std::ffi::OsString::from("ssh")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssh_args_contains_forward_and_key() {
        let ssh = SshConfig {
            host: "bastion.example".into(),
            port: 2222,
            user: "tunnel".into(),
            private_key_path: "/keys/id_ed25519".into(),
            remote_host: "10.0.0.5".into(),
            remote_port: 3306,
            local_port: 0,
        };
        let a = ssh_args(&ssh, 15000);
        assert!(a.contains(&"127.0.0.1:15000:10.0.0.5:3306".to_string()));
        assert!(a.contains(&"/keys/id_ed25519".to_string()));
        assert!(a.contains(&"tunnel@bastion.example".to_string()));
        assert!(a.contains(&"BatchMode=yes".to_string()));
    }

    #[test]
    fn ssh_args_put_double_dash_before_the_destination() {
        let ssh = SshConfig {
            host: "bastion.example".into(),
            port: 22,
            user: "tunnel".into(),
            private_key_path: "/keys/id_ed25519".into(),
            remote_host: "10.0.0.5".into(),
            remote_port: 3306,
            local_port: 0,
        };
        let a = ssh_args(&ssh, 15000);
        let i = a
            .iter()
            .position(|x| x == "--")
            .expect("argv harus memuat --");
        assert_eq!(
            a.get(i + 1).map(String::as_str),
            Some("tunnel@bastion.example")
        );
        assert_eq!(
            i,
            a.len() - 2,
            "-- harus tepat sebelum tujuan, sebagai argumen terakhir kedua"
        );
    }

    #[test]
    fn normal_profile_still_produces_the_same_argv() {
        let ssh = SshConfig {
            host: "bastion.example".into(),
            port: 2222,
            user: "tunnel".into(),
            private_key_path: "/keys/id_ed25519".into(),
            remote_host: "10.0.0.5".into(),
            remote_port: 3306,
            local_port: 0,
        };
        let a = ssh_args(&ssh, 15000);
        assert_eq!(
            a,
            vec![
                "-N",
                "-o",
                "BatchMode=yes",
                "-o",
                "ExitOnForwardFailure=yes",
                "-o",
                "StrictHostKeyChecking=accept-new",
                "-o",
                "ServerAliveInterval=30",
                "-i",
                "/keys/id_ed25519",
                "-p",
                "2222",
                "-L",
                "127.0.0.1:15000:10.0.0.5:3306",
                "--",
                "tunnel@bastion.example",
            ]
        );
    }

    fn ssh_with_remote(remote: &str) -> SshConfig {
        SshConfig {
            host: "bastion.example".into(),
            port: 22,
            user: "tunnel".into(),
            private_key_path: "/keys/id_ed25519".into(),
            remote_host: remote.into(),
            remote_port: 5432,
            local_port: 0,
        }
    }

    fn forward_arg(remote: &str) -> String {
        let a = ssh_args(&ssh_with_remote(remote), 15000);
        a[a.iter().position(|x| x == "-L").expect("-L ada") + 1].clone()
    }

    #[test]
    fn ipv6_remote_host_gets_brackets() {
        assert_eq!(forward_arg("::1"), "127.0.0.1:15000:[::1]:5432");
        assert_eq!(
            forward_arg("2001:db8::1"),
            "127.0.0.1:15000:[2001:db8::1]:5432"
        );
    }

    #[test]
    fn ipv6_remote_host_already_bracketed_is_left_alone() {
        assert_eq!(forward_arg("[::1]"), "127.0.0.1:15000:[::1]:5432");
    }

    #[test]
    fn ambiguous_ipv6_with_port_like_tail_is_treated_as_an_address() {
        // 2001:db8::1:3306 adalah alamat IPv6 yang sah, bukan host:port.
        assert_eq!(
            forward_arg("2001:db8::1:3306"),
            "127.0.0.1:15000:[2001:db8::1:3306]:5432"
        );
    }

    #[test]
    fn plain_hostnames_and_host_with_port_are_not_bracketed() {
        assert_eq!(forward_arg("db.example"), "127.0.0.1:15000:db.example:5432");
        assert_eq!(
            forward_arg("db.example:3306"),
            "127.0.0.1:15000:db.example:3306:5432"
        );
    }

    #[test]
    fn local_forward_pipes_bytes() {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        thread::spawn(move || {
            if let Ok((mut s, _)) = l.accept() {
                let mut b = [0u8; 16];
                if let Ok(n) = s.read(&mut b) {
                    let _ = s.write_all(&b[..n]);
                }
            }
        });
        let fwd = start_local_forward("127.0.0.1", port).unwrap();
        let mut c = TcpStream::connect(("127.0.0.1", fwd.local_port)).unwrap();
        c.write_all(b"halo").unwrap();
        let mut buf = [0u8; 4];
        c.read_exact(&mut buf).unwrap();
        assert_eq!(&buf, b"halo");
    }
}
