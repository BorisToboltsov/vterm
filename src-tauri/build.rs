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
    let dir = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("OUT_DIR is set by cargo"));
    std::fs::write(dir.join("windows-app-manifest.xml"), APP_MANIFEST)
        .expect("write the app manifest");
    // The resource compiler takes an .rc script, not the manifest itself (a raw
    // .xml makes rc.exe parse it as RC source, RC2135); `1 24 "…"` is the
    // canonical ID-1 RT_MANIFEST line. embed-resource runs the compiler with
    // the script's directory as the working one, so the bare name resolves.
    std::fs::write(
        dir.join("windows-app-manifest.rc"),
        "1 24 \"windows-app-manifest.xml\"\r\n",
    )
    .expect("write the manifest resource script");
    let embedded = embed_resource::compile_for_everything(
        dir.join("windows-app-manifest.rc"),
        embed_resource::NONE,
    );
    // `NotWindows` can't happen under `cfg(windows)`; `NotAttempted`/`Failed`
    // mean the runner can't compile a resource — the app would then ship
    // without the manifest, so say it loudly instead of building on silently.
    if !matches!(embedded, embed_resource::CompilationResult::Ok) {
        panic!("embedding the Windows app manifest failed: {embedded:?}");
    }
}
