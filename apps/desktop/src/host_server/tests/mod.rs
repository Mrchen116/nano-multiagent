use super::*;
use crate::config::DesktopCliOptions;
use crate::notifications::NoopUiBridge;
use im_fixture::spawn_fake_im;
use super::asset_cache::{StaticAssetBundleKey, StaticAssetCacheKey};
use super::auth_routes::forward_im_auth_establish;
use super::boot_context::inject_desktop_boot_script;
use super::diagnostics::build_context_payload;
use super::html_preview::inject_local_html_preview_bridge;
use super::im_proxy::{
    WINDOWS_INSPECTION_RPC_SECS, WINDOWS_CONFIG_ACK_SECS, IM_RESPONSE_MARGIN_SECS,
    is_html_preview_proxy_path, has_single_nonempty_preview_token, is_video_stream_proxy_path,
    has_only_nonempty_query_param,
};
use super::solo_clone::patch_cloned_agent_config;
use super::startup_page::render_seed_preparation_html;
use super::static_files::{
    CACHE_CONTROL_NO_STORE, CACHE_CONTROL_IMMUTABLE_ASSET, cache_control_for_frontend_asset,
    cache_control_for_trajectory_asset,
};
use super::trajectory::{TrajectoryPrepareBody, authorize_chat_attachment};
use super::workspaces::build_workspaces_snapshot;

mod asset_cache;
mod asset_delivery;
mod asset_transfer;
mod boot_context;
mod bundle_switch;
mod client_deadlines;
mod cold_start;
mod deep_links;
mod directory_picker;
mod history;
mod http_contract;
mod im_fixture;
mod local_bridge_fast_path;
mod local_bridge_receipt_safety;
#[cfg(unix)]
mod local_work;
mod media_proxy;
#[cfg(unix)]
mod network_fixture;
mod notification_preferences;
mod oauth_relay;
mod offline_startup;
mod pairing;
mod refresh;
mod session_lifecycle;
mod sidebar;
mod solo_export;
#[cfg(unix)]
mod solo_network;
mod solo_recovery;
mod startup_deep_links;
mod startup_progress;
mod terminal;
mod terminal_flow;
mod transfer_fixture;
mod websocket;
mod workspace_files;
mod workspace_switch;
