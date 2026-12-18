//! Siapa yang boleh membaca berkas sandi (Windows).
//!
//! Pendekatannya DAFTAR-PUTIH, bukan daftar-hitam: setiap ACE yang mengizinkan
//! harus terbukti milik pengguna saat ini, SYSTEM, atau Administrators. Pemilik
//! berkas TIDAK dipercaya otomatis: pemilik selalu punya hak baca dan ubah-izin
//! secara implisit, jadi berkas yang dibuat akun lain (mis. di folder yang bisa
//! ditulis bersama) harus jadi temuan, bukan dianggap aman.
//!
//! Security descriptor dibaca lewat API Windows lalu diubah menjadi SDDL, karena
//! SDDL memakai SID, bukan nama grup yang dilokalkan.
//!
//! Keadaan yang dibedakan dengan sengaja:
//! - semua ACE allow terbukti aman, pemilik adalah pengguna/SYSTEM/Administrators,
//!   dan DACL-nya terbaca -> tanpa peringatan,
//! - ada ACE di luar himpunan aman, pemilik akun lain, ACE yang tidak bisa
//!   dinilai, DACL NULL, atau informasi DACL tidak ada -> peringatan yang menyebut
//!   sebabnya,
//! - pemeriksaan gagal (deskripsi keamanan atau SID pengguna tidak terbaca) ->
//!   peringatan bahwa izin tidak bisa dipastikan.
//!
//! Keadaan aman tidak pernah disimpulkan dari data yang tidak lengkap.

/// Hasil analisis satu security descriptor.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AclReport {
    /// SID yang mengizinkan akses tetapi tidak terbukti aman.
    pub unexpected: Vec<String>,
    /// Pemilik berkas bukan pengguna saat ini, SYSTEM, atau Administrators.
    pub foreign_owner: Option<String>,
    /// Ada ACE yang bentuknya tidak dikenali (bersyarat, objek, audit).
    pub unknown_ace: bool,
    /// DACL tidak ada sama sekali: semua orang punya akses penuh.
    pub no_dacl: bool,
    /// SDDL tidak memuat bagian DACL sama sekali: bukan "aman", tapi tidak diketahui.
    pub missing_dacl_info: bool,
}

impl AclReport {
    pub fn is_safe(&self) -> bool {
        self.unexpected.is_empty()
            && self.foreign_owner.is_none()
            && !self.unknown_ace
            && !self.no_dacl
            && !self.missing_dacl_info
    }
}

/// SID yang selalu aman: SYSTEM dan Administrators.
const TRUSTED: [&str; 4] = ["SY", "S-1-5-18", "BA", "S-1-5-32-544"];

/// Nama yang dipakai untuk alias SDDL yang paling sering muncul, supaya pesan
/// tidak menampilkan kode seperti "WD" atau "BU".
pub fn alias_name(sid: &str) -> Option<&'static str> {
    let name = match sid.trim().to_ascii_uppercase().as_str() {
        "WD" | "S-1-1-0" => "Everyone",
        "BU" | "S-1-5-32-545" => "Users",
        "AU" | "S-1-5-11" => "Authenticated Users",
        "AN" | "S-1-5-7" => "Anonymous logon",
        "IU" | "S-1-5-4" => "Interactive users",
        "AC" | "S-1-15-2-1" => "All application packages",
        "RC" | "S-1-5-12" => "Restricted code",
        "SY" | "S-1-5-18" => "SYSTEM",
        "BA" | "S-1-5-32-544" => "Administrators",
        _ => return None,
    };
    Some(name)
}

fn is_trusted(sid: &str) -> bool {
    TRUSTED.iter().any(|t| t.eq_ignore_ascii_case(sid.trim()))
}

/// Analisis security descriptor. `owner_sid` dan `user_sid` adalah SID dalam
/// bentuk teks; `user_sid` kosong berarti tidak diketahui (pemanggil seharusnya
/// sudah gagal lebih dulu, bukan meneruskan string kosong).
pub fn analyze(sddl: &str, owner_sid: &str, user_sid: &str) -> AclReport {
    let mut report = AclReport::default();

    // Pemilik diperiksa, bukan dipercaya: hanya pengguna sendiri, SYSTEM, atau
    // Administrators. Pemilik akun lain selalu punya hak baca dan ubah-izin.
    let owner = owner_sid.trim();
    let owner_ok = !owner.is_empty()
        && (is_trusted(owner) || (!user_sid.trim().is_empty() && owner.eq_ignore_ascii_case(user_sid.trim())));
    if !owner_ok {
        report.foreign_owner = Some(owner.to_string());
    }

    let dacl = match sddl.find("D:") {
        Some(i) => &sddl[i + 2..],
        None => {
            // Tidak ada bagian DACL: bukan "kosong", tapi tidak diketahui.
            report.missing_dacl_info = true;
            return report;
        }
    };
    if dacl.contains("NO_ACCESS_CONTROL") {
        report.no_dacl = true;
        return report;
    }
    for ace in dacl.split('(').skip(1) {
        let body = match ace.split(')').next() {
            Some(b) => b,
            None => continue,
        };
        let parts: Vec<&str> = body.split(';').collect();
        let kind = parts[0];
        if kind == "D" {
            // ACE deny tidak memberi akses
            continue;
        }
        // Hanya ACE allow sederhana enam medan yang bisa dinilai. Bentuk lain
        // (XA/XD bersyarat, OA/OD objek, RA/RU audit) tidak dinilai: pada ACE
        // bersyarat, medan terakhir adalah kondisinya, bukan SID.
        if kind != "A" || parts.len() != 6 {
            report.unknown_ace = true;
            continue;
        }
        let sid = parts[5].trim();
        if sid.is_empty() {
            report.unknown_ace = true;
            continue;
        }
        let safe = is_trusted(sid) || (!user_sid.trim().is_empty() && sid.eq_ignore_ascii_case(user_sid.trim()));
        // Pemilik yang sudah dilaporkan sebagai pemilik asing tidak diulang di
        // daftar ACE, supaya SID-nya tidak disebut dua kali dalam satu pesan.
        let already_reported_as_owner = report
            .foreign_owner
            .as_deref()
            .map(|o| o.eq_ignore_ascii_case(sid))
            .unwrap_or(false);
        if !safe && !already_reported_as_owner && !report.unexpected.iter().any(|s| s == sid) {
            report.unexpected.push(sid.to_string());
        }
    }
    report
}

/// Teks peringatan untuk satu laporan, atau None bila aman. `name_of` dipakai
/// untuk mencari nama principal; hasil None berarti hanya SID yang ditampilkan.
pub fn warning_text(report: &AclReport, name_of: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    if report.is_safe() {
        return None;
    }
    let label = |sid: &str| match name_of(sid) {
        Some(n) => format!("{n} ({sid})"),
        None => sid.to_string(),
    };
    // Semua alasan dikumpulkan lebih dulu, termasuk pemilik: fakta pemilik tidak
    // boleh hilang hanya karena ada masalah DACL lain.
    let mut reasons: Vec<String> = Vec::new();
    if let Some(owner) = &report.foreign_owner {
        reasons.push(format!(
            "the file is owned by another account ({}), which can read it and change its permissions",
            label(owner)
        ));
    }
    if report.no_dacl {
        reasons.push("it has no access list at all, so every account can read it".to_string());
    }
    if report.missing_dacl_info {
        reasons.push(
            "its access list could not be read, so SQLsan cannot confirm who can read it".to_string(),
        );
    }
    if !report.unexpected.is_empty() {
        let list = report
            .unexpected
            .iter()
            .map(|s| label(s))
            .collect::<Vec<_>>()
            .join(", ");
        reasons.push(format!("it can be read by {list}"));
    }
    if report.unknown_ace {
        reasons.push(
            "it has an access entry SQLsan cannot evaluate (conditional or object ACE)".to_string(),
        );
    }
    Some(format!(
        "The password file is not limited to your account: {}. Restrict it, or recreate it in a folder only you can write to, for example: icacls \"file\" /inheritance:r /grant:r \"%USERNAME%:R\"",
        reasons.join("; ")
    ))
}

/// Pemeriksaan izin satu berkas. Di luar Windows hasilnya selalu galat, supaya
/// pemanggil tidak pernah menyimpulkan "aman" dari pemeriksaan yang tidak ada.
#[cfg(windows)]
pub fn check(path: &str) -> Result<AclReport, String> {
    let (sddl, owner_sid) = read_security(path)?;
    // Kegagalan membaca SID pengguna tidak boleh disamarkan: hasilnya Err, dan
    // pemanggil melaporkan "izin tidak bisa dipastikan".
    let user_sid = current_user_sid()?;
    Ok(analyze(&sddl, &owner_sid, &user_sid))
}

#[cfg(not(windows))]
pub fn check(_path: &str) -> Result<AclReport, String> {
    Err("permission checks are only implemented on Windows".to_string())
}

/// Nama principal untuk sebuah SID, bila bisa dicari. Alias SDDL yang umum
/// ditangani lebih dulu, karena LookupAccountSidW hanya menerima SID lengkap.
#[cfg(windows)]
pub fn sid_name(sid: &str) -> Option<String> {
    if let Some(name) = alias_name(sid) {
        return Some(name.to_string());
    }
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Security::Authorization::ConvertStringSidToSidW;
    use windows::Win32::Security::{LookupAccountSidW, PSID, SID_NAME_USE};

    let wide: Vec<u16> = sid.encode_utf16().chain(std::iter::once(0)).collect();
    let mut psid = PSID(std::ptr::null_mut());
    unsafe {
        ConvertStringSidToSidW(PCWSTR(wide.as_ptr()), &mut psid).ok()?;
    }
    let mut name = [0u16; 256];
    let mut domain = [0u16; 256];
    let mut name_len = name.len() as u32;
    let mut domain_len = domain.len() as u32;
    let mut kind = SID_NAME_USE::default();
    let ok = unsafe {
        LookupAccountSidW(
            PCWSTR::null(),
            psid,
            Some(PWSTR(name.as_mut_ptr())),
            &mut name_len,
            Some(PWSTR(domain.as_mut_ptr())),
            &mut domain_len,
            &mut kind,
        )
    };
    unsafe {
        let _ = windows::Win32::Foundation::LocalFree(Some(windows::Win32::Foundation::HLOCAL(
            psid.0,
        )));
    }
    ok.ok()?;
    let n = String::from_utf16_lossy(&name[..name_len as usize]);
    let d = String::from_utf16_lossy(&domain[..domain_len as usize]);
    if d.is_empty() {
        Some(n)
    } else {
        Some(format!("{d}\\{n}"))
    }
}

#[cfg(not(windows))]
pub fn sid_name(sid: &str) -> Option<String> {
    alias_name(sid).map(|s| s.to_string())
}

/// SDDL (pemilik + DACL) dan SID pemilik berkas.
#[cfg(windows)]
fn read_security(path: &str) -> Result<(String, String), String> {
    use std::os::windows::ffi::OsStrExt;

    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{LocalFree, ERROR_SUCCESS, HLOCAL};
    use windows::Win32::Security::Authorization::{
        ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW,
        GetNamedSecurityInfoW, SE_FILE_OBJECT,
    };
    use windows::Win32::Security::{
        ACL, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    };

    let wide: Vec<u16> = std::ffi::OsStr::new(path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut owner = PSID(std::ptr::null_mut());
    let mut dacl: *mut ACL = std::ptr::null_mut();
    let mut sd = PSECURITY_DESCRIPTOR(std::ptr::null_mut());
    let info = windows::Win32::Security::OBJECT_SECURITY_INFORMATION(
        OWNER_SECURITY_INFORMATION.0 | DACL_SECURITY_INFORMATION.0,
    );
    let rc = unsafe {
        GetNamedSecurityInfoW(
            PCWSTR(wide.as_ptr()),
            SE_FILE_OBJECT,
            info,
            Some(&mut owner),
            None,
            Some(&mut dacl),
            None,
            &mut sd,
        )
    };
    if rc != ERROR_SUCCESS {
        return Err(format!("GetNamedSecurityInfoW failed with code {}", rc.0));
    }
    let mut owner_text = PWSTR::null();
    let owner_sid = if unsafe { ConvertSidToStringSidW(owner, &mut owner_text) }.is_ok() {
        unsafe { owner_text.to_string().unwrap_or_default() }
    } else {
        String::new()
    };
    let mut sddl_text = PWSTR::null();
    let conv = unsafe {
        ConvertSecurityDescriptorToStringSecurityDescriptorW(sd, 1, info, &mut sddl_text, None)
    };
    let sddl = if conv.is_ok() {
        unsafe { sddl_text.to_string().unwrap_or_default() }
    } else {
        String::new()
    };
    unsafe {
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        if !owner_text.is_null() {
            let _ = LocalFree(Some(HLOCAL(owner_text.0 as *mut core::ffi::c_void)));
        }
        if !sddl_text.is_null() {
            let _ = LocalFree(Some(HLOCAL(sddl_text.0 as *mut core::ffi::c_void)));
        }
    }
    if sddl.is_empty() {
        return Err("the security descriptor could not be read as SDDL".to_string());
    }
    if owner_sid.is_empty() {
        return Err("the owner SID could not be read".to_string());
    }
    Ok((sddl, owner_sid))
}

/// SID pengguna yang menjalankan proses ini.
#[cfg(windows)]
fn current_user_sid() -> Result<String, String> {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows::Win32::Security::{GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut token = HANDLE::default();
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }
        .map_err(|e| e.to_string())?;
    // Buffer harus selaras untuk TOKEN_USER (pointer + u32): pakai u64, bukan u8.
    let mut buf = [0u64; 32];
    let mut needed: u32 = 0;
    let res = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
            (buf.len() * std::mem::size_of::<u64>()) as u32,
            &mut needed,
        )
    };
    unsafe {
        let _ = CloseHandle(token);
    }
    res.map_err(|e| e.to_string())?;
    let user = unsafe { &*(buf.as_ptr() as *const TOKEN_USER) };
    let mut text = PWSTR::null();
    unsafe { ConvertSidToStringSidW(user.User.Sid, &mut text) }.map_err(|e| e.to_string())?;
    let sid = unsafe { text.to_string() }.unwrap_or_default();
    unsafe {
        let _ = windows::Win32::Foundation::LocalFree(Some(windows::Win32::Foundation::HLOCAL(
            text.0 as *mut core::ffi::c_void,
        )));
    }
    if sid.is_empty() {
        return Err("the current user SID could not be read".to_string());
    }
    Ok(sid)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: &str = "S-1-5-21-1-2-3-1001";
    const OTHER: &str = "S-1-5-21-9-9-9-1002";

    fn no_names(_sid: &str) -> Option<String> {
        None
    }

    #[test]
    fn acl_tertutup_tanpa_peringatan() {
        let sddl = format!("O:{ME}D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;{ME})");
        let r = analyze(&sddl, ME, ME);
        assert!(r.is_safe(), "{r:?}");
        assert!(warning_text(&r, &no_names).is_none());
    }

    #[test]
    fn pemilik_akun_lain_adalah_temuan() {
        // P1-1: pemilik TIDAK dipercaya otomatis. Berkas yang dibuat akun lain
        // (dengan dirinya sebagai pemilik) tidak boleh dianggap aman.
        let sddl = format!("O:{OTHER}D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;{ME})");
        let r = analyze(&sddl, OTHER, ME);
        assert_eq!(r.foreign_owner.as_deref(), Some(OTHER));
        assert!(!r.is_safe());
        let msg = warning_text(&r, &no_names).unwrap();
        assert!(msg.contains("owned by another account"), "{msg}");
        assert!(msg.contains(OTHER), "{msg}");
    }

    #[test]
    fn pemilik_system_atau_administrators_aman() {
        for owner in ["SY", "BA", "S-1-5-18", "S-1-5-32-544"] {
            let sddl = format!("O:{owner}D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;{ME})");
            let r = analyze(&sddl, owner, ME);
            assert!(r.is_safe(), "pemilik {owner}: {r:?}");
        }
    }

    #[test]
    fn sddl_tanpa_bagian_dacl_tidak_dianggap_aman() {
        // P1-2: "tidak ada informasi DACL" bukan "DACL kosong".
        let sddl = format!("O:{ME}");
        let r = analyze(&sddl, ME, ME);
        assert!(r.missing_dacl_info);
        assert!(!r.is_safe());
        let msg = warning_text(&r, &no_names).unwrap();
        assert!(msg.contains("access list could not be read"), "{msg}");
    }

    #[test]
    fn dacl_kosong_tanpa_ace_tetap_aman() {
        let sddl = format!("O:{ME}D:");
        let r = analyze(&sddl, ME, ME);
        assert!(r.is_safe(), "{r:?}");
        let sddl2 = format!("O:{ME}D:AI");
        assert!(analyze(&sddl2, ME, ME).is_safe());
    }

    #[test]
    fn grup_domain_selalu_di_luar_himpunan_aman() {
        let sddl = format!("O:{ME}D:AI(A;;FR;;;S-1-5-21-9-9-9-513)");
        let r = analyze(&sddl, ME, ME);
        assert_eq!(r.unexpected, vec!["S-1-5-21-9-9-9-513"]);
        assert!(!r.is_safe());
    }

    #[test]
    fn principal_bawaan_windows_yang_tidak_aman_dilaporkan() {
        for sid in ["AN", "IU", "AC", "RC", "WD", "BU", "AU", "S-1-5-7", "S-1-15-2-1"] {
            let sddl = format!("O:{ME}D:AI(A;;FR;;;{sid})");
            let r = analyze(&sddl, ME, ME);
            assert_eq!(r.unexpected, vec![sid.to_string()], "SID {sid}");
        }
    }

    #[test]
    fn ace_bersyarat_dan_objek_dianggap_tidak_dikenal() {
        let xa = format!("O:{ME}D:AI(XA;;FR;;;{ME};(Member_of{{SID(S-1-1-0)}}))");
        assert!(analyze(&xa, ME, ME).unknown_ace);
        let oa = format!("O:{ME}D:AI(OA;;FR;ab721a53-1e2f-11d0-9819-00aa0040529b;;;{ME})");
        assert!(analyze(&oa, ME, ME).unknown_ace);
        let xd = format!("O:{ME}D:AI(XD;;FR;;;{ME};(Member_of{{SID(S-1-1-0)}}))");
        assert!(analyze(&xd, ME, ME).unknown_ace);
    }

    #[test]
    fn hanya_ace_tak_ternilai_punya_pesan_sendiri() {
        let sddl = format!("O:{ME}D:AI(XA;;FR;;;{ME};(Member_of{{SID(S-1-1-0)}}))");
        let r = analyze(&sddl, ME, ME);
        assert!(r.unexpected.is_empty());
        let msg = warning_text(&r, &no_names).unwrap();
        assert!(msg.contains("cannot evaluate"), "{msg}");
        assert!(!msg.contains("can be read by"), "{msg}");
    }

    #[test]
    fn deny_tidak_memberi_akses() {
        let sddl = format!("O:{ME}D:AI(D;;FR;;;WD)(A;;FA;;;SY)");
        assert!(analyze(&sddl, ME, ME).is_safe());
    }

    #[test]
    fn dacl_null_berarti_semua_orang() {
        let sddl = format!("O:{ME}D:NO_ACCESS_CONTROL");
        let r = analyze(&sddl, ME, ME);
        assert!(r.no_dacl);
        assert!(!r.is_safe());
        assert!(warning_text(&r, &no_names).unwrap().contains("no access list at all"));
    }

    #[test]
    fn beberapa_alasan_muncul_bersama() {
        // pemilik akun lain + ACE asing + ACE yang tidak bisa dinilai
        let sddl = format!(
            "O:{OTHER}D:AI(A;;FR;;;WD)(A;;FA;;;SY)(XA;;FR;;;{ME};(Member_of{{SID(S-1-1-0)}}))"
        );
        let r = analyze(&sddl, OTHER, ME);
        assert_eq!(r.foreign_owner.as_deref(), Some(OTHER));
        assert_eq!(r.unexpected, vec!["WD"]);
        assert!(r.unknown_ace);
        let msg = warning_text(&r, &no_names).unwrap();
        assert!(msg.contains("owned by another account"), "{msg}");
        assert!(msg.contains("can be read by WD"), "{msg}");
        assert!(msg.contains("cannot evaluate"), "{msg}");
    }

    #[test]
    fn pemilik_disebut_walau_dacl_tidak_terbaca() {
        // P2-1: fakta pemilik tidak boleh hilang saat informasi DACL tidak ada
        let sddl = format!("O:{OTHER}");
        let r = analyze(&sddl, OTHER, ME);
        assert!(r.missing_dacl_info);
        let msg = warning_text(&r, &no_names).unwrap();
        assert!(msg.contains("owned by another account"), "{msg}");
        assert!(msg.contains(OTHER), "{msg}");
        assert!(msg.contains("access list could not be read"), "{msg}");
    }

    #[test]
    fn pemilik_tidak_disebut_dua_kali() {
        // satu-satunya ACE milik pemilik asing: SID-nya hanya muncul sekali
        let sddl = format!("O:{OTHER}D:AI(A;;FA;;;{OTHER})");
        let r = analyze(&sddl, OTHER, ME);
        assert_eq!(r.foreign_owner.as_deref(), Some(OTHER));
        assert!(r.unexpected.is_empty(), "unexpected: {:?}", r.unexpected);
        let msg = warning_text(&r, &no_names).unwrap();
        assert_eq!(msg.matches(OTHER).count(), 1, "pesan: {msg}");
    }

    #[test]
    fn nama_alias_dipakai_untuk_pesan() {
        assert_eq!(alias_name("WD"), Some("Everyone"));
        assert_eq!(alias_name("bu"), Some("Users"));
        assert_eq!(alias_name("AU"), Some("Authenticated Users"));
        assert_eq!(alias_name("AN"), Some("Anonymous logon"));
        assert_eq!(alias_name("IU"), Some("Interactive users"));
        assert_eq!(alias_name("AC"), Some("All application packages"));
        assert_eq!(alias_name("RC"), Some("Restricted code"));
        assert_eq!(alias_name("SY"), Some("SYSTEM"));
        assert_eq!(alias_name("BA"), Some("Administrators"));
        assert_eq!(alias_name(OTHER), None);
    }

    #[test]
    fn pesan_memakai_nama_bila_tersedia() {
        let sddl = format!("O:{ME}D:AI(A;;FR;;;WD)");
        let r = analyze(&sddl, ME, ME);
        let msg = warning_text(&r, &|sid| alias_name(sid).map(|s| s.to_string())).unwrap();
        assert!(msg.contains("Everyone (WD)"), "{msg}");
    }

    #[test]
    fn sid_pengguna_kosong_tidak_membuat_pemilik_dipercaya() {
        // kalau SID pengguna tidak diketahui, pemilik bukan SYSTEM/BA harus tetap temuan
        let sddl = format!("O:{ME}D:AI(A;;FA;;;SY)");
        let r = analyze(&sddl, ME, "");
        assert_eq!(r.foreign_owner.as_deref(), Some(ME));
        assert!(!r.is_safe());
    }
}
