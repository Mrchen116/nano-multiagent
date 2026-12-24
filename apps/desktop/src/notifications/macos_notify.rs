#![allow(deprecated)]
use crate::host_server::{handle_deep_link_url, HostSharedState};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{define_class, msg_send, sel, ClassType};
use objc2_app_kit::{NSApplicationDidFinishLaunchingNotification, NSApplicationLaunchUserNotificationKey};
use objc2_foundation::{
    NSBundle, NSDictionary, NSNotification, NSNotificationCenter, NSObject, NSObjectProtocol, NSString, NSUserNotification,
    NSUserNotificationCenter, NSUserNotificationCenterDelegate,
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

fn notification_link(notification: &NSUserNotification) -> Option<String> {
    let value = notification.userInfo()?.objectForKey(&NSString::from_str("notification_link"))?;
    Some(value.downcast_ref::<NSString>()?.to_string())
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

pub fn install_click_handler(host: Weak<HostSharedState>) {
    // Never swizzle NSBundle: only post native Notification Center banners when running inside
    // a real `.app` bundle (where CFBundleIdentifier is `work.crewden.desktop`).
    let main_bundle = NSBundle::mainBundle();
    if main_bundle.bundleIdentifier().is_none() {
        return;
    }
    *HOST.get_or_init(RwLock::default).write().unwrap() = host;
    MAC_DELEGATE_INIT.get_or_init(|| {
        let delegate = CrewdenNotificationDelegate::new();
        unsafe {
            NSNotificationCenter::defaultCenter().addObserver_selector_name_object(
                &delegate, sel!(applicationLaunched:), Some(NSApplicationDidFinishLaunchingNotification), None,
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

pub fn send_native_notification(title: &str, body: &str, link: &str) {
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return;
    }
    let notif = NSUserNotification::new();
    let ns_title = NSString::from_str(title);
    let ns_body = NSString::from_str(body);
    let key_route = NSString::from_str("notification_link");
    let val_route = NSString::from_str(link);
    notif.setTitle(Some(&ns_title));
    notif.setInformativeText(Some(&ns_body));
    let val_any: Retained<AnyObject> = Retained::into_super(Retained::into_super(val_route));
    let dict = NSDictionary::from_retained_objects(&[&*key_route], &[val_any]);
    unsafe {
        notif.setUserInfo(Some(&dict));
    }
    NSUserNotificationCenter::defaultUserNotificationCenter().deliverNotification(&notif);
}
