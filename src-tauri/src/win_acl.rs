//! Siapa yang boleh membaca berkas sandi (Windows).
//!
//! Pendekatannya DAFTAR-PUTIH, bukan daftar-hitam: setiap ACE yang mengizinkan
//! harus terbukti milik pemilik berkas, pengguna saat ini, SYSTEM, atau
//! Administrators. Apa pun selain itu memicu peringatan, termasuk SID grup
//! domain yang berbeda di setiap domain, dan ACE yang bentuknya tidak dikenali.
//! Daftar-hitam tidak pernah bisa dilengkapi, jadi arahnya dibalik.
//!
//! Security descriptor dibaca lewat API Windows lalu diubah menjadi SDDL, karena
//! SDDL memakai SID, bukan nama grup yang dilokalkan.
//!
//! Tiga keadaan dibedakan dengan sengaja:
//! - semua ACE allow terbukti aman -> tanpa peringatan,
//! - ada ACE di luar himpunan aman, atau ada ACE yang tidak dikenali -> peringatan
//!   yang menyebut SID (dan namanya bila bisa dicari),
//! - pemeriksaan gagal -> peringatan bahwa izin tidak bisa dipastikan.
//! Keadaan aman tidak pernah disimpulkan dari pemeriksaan yang gagal.

/// Hasil analisis satu DACL.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AclReport {
    /// SID yang mengizinkan akses tetapi tidak terbukti aman.
    pub unexpected: Vec<String>,
    /// Benar bila ada ACE yang bentuknya tidak dikenali (bersyarat, objek, dsb).
    pub unknown_ace: bool,
    /// Benar bila DACL tidak ada sama sekali: semua orang punya akses penuh.
    pub no_dacl: bool,
}

impl AclReport {
    pub fn is_safe(&self) -> bool {
        self.unexpected.is_empty() && !self.unknown_ace && !self.no_dacl
    }
}

/// SID yang selalu aman: SYSTEM dan Administrators (dalam bentuk alias SDDL).
const SAFE_ALIASES: [&str; 2] = ["SY", "BA"];

fn is_safe_sid(sid: &str, safe_sids: &[String]) -> bool {
    let sid = sid.trim();
    SAFE_ALIASES.iter().any(|a| a.eq_ignore_ascii_case(sid))
        || safe_sids.iter().any(|s| s.eq_ignore_ascii_case(sid))
}

/// Analisis SDDL (bagian DACL) terhadap himpunan SID yang dianggap aman
/// (pemilik berkas dan pengguna saat ini; SYSTEM dan Administrators sudah
/// ditangani di dalam).
pub fn analyze(sddl: &str, safe_sids: &[String]) -> AclReport {
    let mut report = AclReport::default();
    let dacl = match sddl.find("D:") {
        Some(i) => &sddl[i + 2..],
        None => "",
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
        // (XA/XD bersyarat, OA/OD objek, RA/RU audit) tidak dikenali: pada ACE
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
        if !is_safe_sid(sid, safe_sids) && !report.unexpected.iter().any(|s| s == sid) {
            report.unexpected.push(sid.to_string());
        }
    }
    report
}

/// Pemeriksaan izin satu berkas. Di luar Windows hasilnya selalu galat, supaya
/// pemanggil tidak pernah menyimpulkan "aman" dari pemeriksaan yang tidak ada.
#[cfg(windows)]
pub fn check(path: &str) -> Result<AclReport, String> {
    let (sddl, owner_sid) = read_security(path)?;
    let user_sid = current_user_sid().unwrap_or_default();
    let mut safe = vec![owner_sid];
    if !user_sid.is_empty() {
        safe.push(user_sid);
    }
    Ok(analyze(&sddl, &safe))
}

#[cfg(not(windows))]
pub fn check(_path: &str) -> Result<AclReport, String> {
    Err("permission checks are only implemented on Windows".to_string())
}

/// Nama principal untuk sebuah SID, bila bisa dicari. Dipakai hanya untuk pesan.
#[cfg(windows)]
pub fn sid_name(sid: &str) -> Option<String> {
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
pub fn sid_name(_sid: &str) -> Option<String> {
    None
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
    use windows::Win32::Security::{
        GetTokenInformation, TokenUser, TOKEN_QUERY, TOKEN_USER,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    let mut token = HANDLE::default();
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }
        .map_err(|e| e.to_string())?;
    let mut buf = [0u8; 256];
    let mut needed: u32 = 0;
    let res = unsafe {
        GetTokenInformation(
            token,
            TokenUser,
            Some(buf.as_mut_ptr() as *mut core::ffi::c_void),
            buf.len() as u32,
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

    // Pemilik dan pengguna saat ini pada pengujian ini.
    fn safe() -> Vec<String> {
        vec!["S-1-5-21-1-2-3-1001".to_string()]
    }

    #[test]
    fn acl_tertutup_tanpa_peringatan() {
        // pemilik + SYSTEM + Administrators
        let sddl = "O:S-1-5-21-1-2-3-1001D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FR;;;S-1-5-21-1-2-3-1001)";
        let r = analyze(sddl, &safe());
        assert!(r.is_safe(), "{r:?}");
    }

    #[test]
    fn grup_domain_selalu_di_luar_himpunan_aman() {
        // Domain Users: SID berbeda di setiap domain, jadi tidak boleh lolos
        let sddl = "D:AI(A;;FR;;;S-1-5-21-9-9-9-513)";
        let r = analyze(sddl, &safe());
        assert_eq!(r.unexpected, vec!["S-1-5-21-9-9-9-513"]);
        assert!(!r.is_safe());
    }

    #[test]
    fn principal_bawaan_windows_yang_tidak_aman_dilaporkan() {
        for sid in [
            "AN",             // ANONYMOUS LOGON
            "IU",             // INTERACTIVE
            "AC",             // ALL APPLICATION PACKAGES
            "RC",             // RESTRICTED CODE
            "WD",             // Everyone
            "BU",             // Users
            "AU",             // Authenticated Users
            "S-1-5-7",        // Anonymous
            "S-1-15-2-1",     // ALL APPLICATION PACKAGES
        ] {
            let sddl = format!("D:AI(A;;FR;;;{sid})");
            let r = analyze(&sddl, &safe());
            assert_eq!(r.unexpected, vec![sid.to_string()], "SID {sid}");
        }
    }

    #[test]
    fn ace_bersyarat_dan_objek_dianggap_tidak_dikenal() {
        // XA: medan terakhir adalah kondisi, bukan SID
        let xa = "D:AI(XA;;FR;;;S-1-5-21-1-2-3-1001;(Member_of{SID(S-1-1-0)}))";
        assert!(analyze(xa, &safe()).unknown_ace, "ACE bersyarat harus dianggap tidak dikenal");
        let oa = "D:AI(OA;;FR;ab721a53-1e2f-11d0-9819-00aa0040529b;;;S-1-5-21-1-2-3-1001)";
        assert!(analyze(oa, &safe()).unknown_ace, "ACE objek harus dianggap tidak dikenal");
        let xd = "D:AI(XD;;FR;;;S-1-5-21-1-2-3-1001;(Member_of{SID(S-1-1-0)}))";
        assert!(analyze(xd, &safe()).unknown_ace);
    }

    #[test]
    fn deny_tidak_memberi_akses() {
        let sddl = "D:AI(D;;FR;;;WD)(A;;FA;;;SY)";
        assert!(analyze(sddl, &safe()).is_safe());
    }

    #[test]
    fn dacl_kosong_tanpa_ace_aman() {
        assert!(analyze("D:", &safe()).is_safe());
        assert!(analyze("D:AI", &safe()).is_safe());
    }

    #[test]
    fn dacl_null_berarti_semua_orang() {
        let r = analyze("D:NO_ACCESS_CONTROL", &safe());
        assert!(r.no_dacl);
        assert!(!r.is_safe());
    }

    #[test]
    fn pemilik_di_luar_himpunan_aman_dilaporkan() {
        // ACE untuk SID yang bukan pemilik, bukan pengguna, bukan SY/BA
        let sddl = "D:AI(A;;FA;;;S-1-5-21-7-7-7-1002)";
        let r = analyze(sddl, &safe());
        assert_eq!(r.unexpected, vec!["S-1-5-21-7-7-7-1002"]);
    }

    #[test]
    fn pemilik_yang_dikenal_diterima() {
        let sddl = "D:AI(A;;FA;;;S-1-5-21-1-2-3-1001)";
        assert!(analyze(sddl, &safe()).is_safe());
    }
}
