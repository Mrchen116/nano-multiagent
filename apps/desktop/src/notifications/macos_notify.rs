#![allow(deprecated)]
use super::dismiss::{DeliveredNotificationMeta, DismissFilter};
use crate::host_server::{handle_deep_link_url, HostSharedState};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{define_class, msg_send, sel, ClassType};
use objc2_app_kit::{NSApplicationDidFinishLaunchingNotification, NSApplicationLaunchUserNotificationKey};
use objc2_foundation::{
    NSBundle, NSDictionary, NSNotification, NSNotificationCenter, NSObject, NSObjectProtocol,
    NSString, NSUserNotification, NSUserNotificationCenter, NSUserNotificationCenterDelegate,
};
use std::sync::{OnceLock, RwLock, Weak};

static HOST: OnceLock<RwLock<Weak<HostSharedState>>> = OnceLock::new();
static MAC_DELEGATE_INIT: OnceLock<()> = OnceLock::new();

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "CrewdenDesktopNotificationDelegate"]
    struct CrewdenNotificationDelegate;

    impl CrewdenNotificationDelegate {
        // AppKit supplies cold clicks in the launch notification before regular activations.
        #[unsafe(method(applicationLaunched:))]
        fn application_launched(&self, launch: &NSNotification) {
            if let Some(info) = launch.userInfo() {
                if let Some(value) = info.objectForKey(unsafe { NSApplicationLaunchUserNotificationKey }) {
                    if let Some(notification) = value.downcast_ref::<NSUserNotification>() {
                        activate(notification);
                    }
                }
            }
        }
    }

    unsafe impl NSObjectProtocol for CrewdenNotificationDelegate {}

    unsafe impl NSUserNotificationCenterDelegate for CrewdenNotificationDelegate {
        #[unsafe(method(userNotificationCenter:didActivateNotification:))]
        fn did_activate(
            &self,
            center: &NSUserNotificationCenter,
            notification: &NSUserNotification,
        ) {
            activate(notification);
            center.removeDeliveredNotification(notification);
        }
    }
);

impl CrewdenNotificationDelegate {
    fn new() -> Retained<Self> {
        unsafe { msg_send![Self::class(), new] }
    }
}

pub(crate) fn bundle_identifier() -> Option<String> {
    NSBundle::mainBundle()
        .bundleIdentifier()
        .map(|id| id.to_string())
}

fn user_info_string(notification: &NSUserNotification, key: &str) -> Option<String> {
    let value = notification.userInfo()?.objectForKey(&NSString::from_str(key))?;
    Some(value.downcast_ref::<NSString>()?.to_string())
}

fn notification_link(notification: &NSUserNotification) -> Option<String> {
    user_info_string(notification, "notification_link")
}

fn delivered_meta(notification: &NSUserNotification) -> Option<DeliveredNotificationMeta> {
    let raw_link = notification_link(notification)?;
    let (scope, route) = crate::config::parse_notification_link(&raw_link).ok()??;
    Some(DeliveredNotificationMeta {
        scope,
        route,
        kind: user_info_string(notification, "notification_kind"),
        request_id: user_info_string(notification, "permission_request_id"),
        permission_tag: None,
    })
}

fn activate(notification: &NSUserNotification) {
    if let (Some(link), Some(host)) = (
        notification_link(notification),
        HOST.get().and_then(|h| h.read().unwrap().upgrade()),
    ) {
        handle_deep_link_url(&host, &link);
    }
}

pub fn clear_stale(scope: Option<&str>) {
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return;
    }
    let center = NSUserNotificationCenter::defaultUserNotificationCenter();
    if scope.is_none() {
        center.removeAllDeliveredNotifications();
        return;
    }
    let delivered = center.deliveredNotifications();
    for i in 0..delivered.count() {
        let notification = delivered.objectAtIndex(i);
        if !super::matches_notification_scope(notification_link(&notification).as_deref(), scope) {
            center.removeDeliveredNotification(&notification);
        }
    }
}

pub(crate) fn dismiss_matching(filter: &DismissFilter) {
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return;
    }
    let center = NSUserNotificationCenter::defaultUserNotificationCenter();
    let delivered = center.deliveredNotifications();
    for i in 0..delivered.count() {
        let notification = delivered.objectAtIndex(i);
        if let Some(meta) = delivered_meta(&notification) {
            if filter.matches(&meta) {
                center.removeDeliveredNotification(&notification);
            }
        }
    }
}

/// Return non-sensitive route/kind/request_id metadata for currently delivered macOS banners
/// (never includes notification title, body, or account scope).
pub(crate) fn delivered_notification_summaries() -> Vec<serde_json::Value> {
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return Vec::new();
    }
    let center = NSUserNotificationCenter::defaultUserNotificationCenter();
    let delivered = center.deliveredNotifications();
    let mut out = Vec::with_capacity(delivered.count());
    for i in 0..delivered.count() {
        let notification = delivered.objectAtIndex(i);
        if let Some(meta) = delivered_meta(&notification) {
            out.push(serde_json::json!({
                "route": meta.route,
                "kind": meta.kind,
                "request_id": meta.request_id,
            }));
        }
    }
    out
}

pub fn install_click_handler(host: Weak<HostSharedState>) {
    // Never swizzle NSBundle: only post native Notification Center banners when running inside
    // a real `.app` bundle (where CFBundleIdentifier is set).
    let main_bundle = NSBundle::mainBundle();
    if main_bundle.bundleIdentifier().is_none() {
        return;
    }
    *HOST.get_or_init(RwLock::default).write().unwrap() = host;
    MAC_DELEGATE_INIT.get_or_init(|| {
        let delegate = CrewdenNotificationDelegate::new();
        unsafe {
            NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
                &delegate,
                sel!(applicationLaunched:),
                Some(NSApplicationDidFinishLaunchingNotification),
                None,
            );
        }
        let proto = ProtocolObject::from_retained(delegate);
        let center = NSUserNotificationCenter::defaultUserNotificationCenter();
        unsafe {
            center.setDelegate(Some(&proto));
        }
        // Intentionally leak the singleton delegate so unretained NSUserNotificationCenter.delegate stays valid for process lifetime.
        std::mem::forget(proto);
    });
}

pub fn send_native_notification(
    title: &str,
    body: &str,
    link: &str,
    kind: &str,
    request_id: Option<&str>,
) {
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return;
    }
    let notif = NSUserNotification::new();
    let ns_title = NSString::from_str(title);
    let ns_body = NSString::from_str(body);
    let key_route = NSString::from_str("notification_link");
    let val_route = NSString::from_str(link);
    let key_kind = NSString::from_str("notification_kind");
    let val_kind = NSString::from_str(kind);
    notif.setTitle(Some(&ns_title));
    notif.setInformativeText(Some(&ns_body));
    let route_any: Retained<AnyObject> = Retained::into_super(Retained::into_super(val_route));
    let kind_any: Retained<AnyObject> = Retained::into_super(Retained::into_super(val_kind));
    let dict = if let Some(req_id) = request_id.map(str::trim).filter(|s| !s.is_empty()) {
        let key_req = NSString::from_str("permission_request_id");
        let val_req = NSString::from_str(req_id);
        let req_any: Retained<AnyObject> = Retained::into_super(Retained::into_super(val_req));
        NSDictionary::from_retained_objects(
            &[&*key_route, &*key_kind, &*key_req],
            &[route_any, kind_any, req_any],
        )
    } else {
        NSDictionary::from_retained_objects(&[&*key_route, &*key_kind], &[route_any, kind_any])
    };
    unsafe {
        notif.setUserInfo(Some(&dict));
    }
    NSUserNotificationCenter::defaultUserNotificationCenter().deliverNotification(&notif);
}
