fn main() {
    // tauri-build 2.13 does not emit `rerun-if-changed` for the bundle icons, so
    // swapping files under icons/ alone leaves the old exe/window/tray icon in
    // place. Track the whole directory so an icon change always rebuilds.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
