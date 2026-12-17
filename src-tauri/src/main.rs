// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(windows)]
    {
        let mut args = std::env::args_os().skip(1);
        if args.next().is_some_and(|arg| arg == "--zapret-worker") {
            std::process::exit(nico_lib::run_zapret_worker(&args.collect::<Vec<_>>()));
        }
    }
    nico_lib::run()
}
