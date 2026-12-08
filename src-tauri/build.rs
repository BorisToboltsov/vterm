fn main() {
    // tauri-build links the Windows app manifest only into binaries, so the
    // package's *test* binaries die at load with STATUS_ENTRYPOINT_NOT_FOUND:
    // Tauri's code imports comctl32 v6 entry points, and without the manifest
    // the loader binds the v5 comctl32, which lacks them
    // (tauri-apps/tauri#13419). Fixed upstream in tauri-build 2.8.0 by linking
    // the resource into every target — but that line is welded to tauri 2.13
    // (exact tauri-utils pins), which vterm cannot take yet: tauri-plugin-dialog
    // pulls rfd 0.17 → gtk-sys 0.18 against tauri 2.13's gtk 0.19, a native
    // links conflict. Until the plugin catches up, we do what the upstream fix
    // does, just from our own build script: tauri-build embeds no manifest of
    // its own, and the same default manifest goes into every target of this
    // package — binaries and tests alike.
    tauri_build::try_build(
        tauri_build::Attributes::default()
            .windows_attributes(tauri_build::WindowsAttributes::new_without_app_manifest()),
    )
    .expect("failed to run tauri-build");

    #[cfg(windows)]
    link_manifest_into_every_target();
}

/// Tauri's default app manifest (`windows-app-manifest.xml` in tauri-build),
/// verbatim: the common-controls v6 dependency the code's imports need.
#[cfg(windows)]
const APP_MANIFEST: &str = r#"<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <dependency>
    <dependentAssembly>
      <assemblyIdentity
        type="win32"
        name="Microsoft.Windows.Common-Controls"
        version="6.0.0.0"
        processorArchitecture="*"
        publicKeyToken="6595b64144ccf1df"
        language="*"
      />
    </dependentAssembly>
  </dependency>
</assembly>
"#;

/// Embed [`APP_MANIFEST`] as the RT_MANIFEST resource of every target of the
/// package — the same call the upstream fix makes (`compile_for_everything`
/// instead of `compile`), so `cargo test` on Windows loads as cleanly as the
/// app binary.
#[cfg(windows)]
fn link_manifest_into_every_target() {
    let manifest =
        std::path::Path::new(&std::env::var("OUT_DIR").expect("OUT_DIR is set by cargo"))
            .join("windows-app-manifest.xml");
    std::fs::write(&manifest, APP_MANIFEST).expect("write the app manifest");
    embed_resource::compile_for_everything(manifest, embed_resource::NONE);
}
