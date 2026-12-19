; Hook NSIS untuk SQLsan.
;
; Yang dilakukan di sini hanya memberi tahu, tidak menghapus: kredensial
; koneksi di Windows Credential Manager dan berkas connections.json sengaja
; dibiarkan, karena kalau pengguna memasang SQLsan lagi datanya masih dipakai.
; Menghapus tanpa izin lebih buruk daripada memberi tahu.
;
; PENTING soal pencopotan senyap (Intune, winget, skrip perusahaan): NSIS tetap
; menampilkan MessageBox dalam mode /S kecuali diberi /SD, dan tidak ada siapa
; pun untuk menekannya, jadi prosesnya menggantung selamanya. Karena itu setiap
; dialog di bawah berada di jalur interaktif saja (IfSilent), dan jalur senyap
; menulis keterangan yang sama ke berkas, tanpa dialog dan tanpa membuka jendela
; Credential Manager.

; Template NSIS Tauri sudah memuat MUI2, jadi tidak di-include ulang di sini.

; Q-3: kotak bawaan template hanya menghapus profil WebView2, bukan data
; aplikasi. Labelnya diganti supaya tidak menjanjikan lebih dari yang dikerjakan.
; Kalau template memakai nama LangString yang berbeda, label bawaan tetap
; terpasang dan keterangan jujurnya ada di dialog PREUNINSTALL di bawah.
LangString deleteAppDataCheckbox ${LANG_ENGLISH} "Delete display cache only (WebView2 profile). Connection settings and saved passwords are kept."
LangString deleteAppDataCheckbox ${LANG_INDONESIAN} "Hapus cache tampilan saja (profil WebView2). Pengaturan koneksi dan sandi tersimpan tetap disimpan."

!macro NSIS_HOOK_PREUNINSTALL
  ; Mode senyap: tidak ada dialog sama sekali. Keterangan ditulis ke berkas di
  ; %TEMP% supaya administrator tetap bisa membacanya sesudah pencopotan.
  IfSilent sqlsan_preuninstall_silent

  MessageBox MB_YESNO|MB_ICONINFORMATION \
    "Uninstalling SQLsan does not remove everything.$\r$\n$\r$\nWhat is left behind:$\r$\n  - Connection settings: $APPDATA\SQLsan\connections.json (host, port, user, database, SSH key path, in plain text)$\r$\n  - Saved passwords: entries named $\"SQLsan$\" in Windows Credential Manager$\r$\n$\r$\nNeither is deleted automatically, because a later install reuses them.$\r$\n$\r$\nOpen Windows Credential Manager now?" \
    /SD IDNO IDNO sqlsan_preuninstall_skip_creds
  nsExec::Exec 'rundll32.exe keymgr.dll,KRShowKeyMgr'
  sqlsan_preuninstall_skip_creds:

  MessageBox MB_YESNO|MB_ICONQUESTION \
    "Open the folder that holds the connection settings so you can delete it yourself?" \
    /SD IDNO IDNO sqlsan_preuninstall_done
  ExecShell "open" "$APPDATA\SQLsan"
  Goto sqlsan_preuninstall_done

  sqlsan_preuninstall_silent:
  ; Berkas keterangan, bukan dialog. Ditulis sebelum apa pun dihapus.
  FileOpen $9 "$TEMP\SQLsan-uninstall-notice.txt" w
  FileWrite $9 "SQLsan was uninstalled. The following were left in place:$\r$\n"
  FileWrite $9 "  - Connection settings: $APPDATA\SQLsan\connections.json (host, port, user, database, SSH key path, in plain text)$\r$\n"
  FileWrite $9 "  - Saved passwords: entries named $\"SQLsan$\" in Windows Credential Manager$\r$\n"
  FileWrite $9 "Nothing was deleted automatically. Open Windows Credential Manager (Control Panel > Credential Manager > Windows Credentials) to review the saved passwords.$\r$\n"
  FileClose $9

  sqlsan_preuninstall_done:
!macroend
