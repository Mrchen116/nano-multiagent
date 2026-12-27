#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Err(err) = crewden_desktop::run_from_env() {
        let raw_args: Vec<String> = std::env::args().collect();
        let cli = crewden_desktop::config::DesktopCliOptions::parse_from(raw_args.iter().cloned()).ok();
        let paths = cli.as_ref().and_then(|opts| crewden_desktop::config::DesktopPaths::resolve(opts).ok());
        let log_path = crewden_desktop::config::append_host_log(paths.as_ref(), "FATAL", &err);
        let unattended = cli
            .as_ref()
            .map(crewden_desktop::config::DesktopCliOptions::is_unattended)
            .unwrap_or_else(|| {
                crewden_desktop::config::DesktopCliOptions::has_unattended_flag(&raw_args)
            });
        if !unattended {
            crewden_desktop::config::show_fatal_startup_dialog(&err, &log_path);
        }
        eprintln!("Crewden Desktop error: {} (log: {})", err, log_path.display());
        std::process::exit(1);
    }
}
