use super::*;
use crate::config::DesktopCliOptions;
use crate::notifications::NoopUiBridge;
use im_fixture::spawn_fake_im;

mod asset_cache;
mod asset_delivery;
mod asset_transfer;
mod boot_context;
mod bundle_switch;
mod client_deadlines;
mod cold_start;
mod deep_links;
mod history;
mod http_contract;
mod im_fixture;
#[cfg(unix)]
mod local_work;
mod media_proxy;
#[cfg(unix)]
mod network_fixture;
mod offline_startup;
mod pairing;
mod refresh;
mod session_lifecycle;
mod sidebar;
#[cfg(unix)]
mod solo_network;
mod solo_recovery;
mod startup_deep_links;
mod startup_progress;
mod terminal;
mod transfer_fixture;
mod websocket;
mod workspace_files;
mod workspace_switch;
