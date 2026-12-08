fn main() {
    // The Windows app manifest is linked into every target of the package —
    // binaries and tests alike — by tauri-build 2.8.0 itself (tauri-apps/tauri
    // #13419); before that line was reachable we embedded it ourselves (see
    // #235, retired together with the 2.12.x workaround).
    tauri_build::build()
}
