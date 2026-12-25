//! Reminders as Mac notifications. The page keeps the timers (src/lib/reminders); this shows them.
//! Clicking one brings the window forward.
#[cfg(target_os = "macos")]
mod mac {
    use block2::{DynBlock, RcBlock};
    use objc2::{
        define_class, msg_send,
        rc::Retained,
        runtime::{Bool, ProtocolObject},
        AllocAnyThread,
    };
    use objc2_foundation::{NSError, NSObject, NSObjectProtocol, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
        UNAuthorizationStatus, UNNotificationPresentationOptions, UNNotificationRequest,
        UNNotificationResponse, UNNotificationSettings, UNNotificationSound,
        UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::{ptr::NonNull, sync::mpsc, sync::OnceLock, time::Duration};
    use tauri::AppHandle;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    define_class!(
        // SAFETY: NSObject has no subclassing requirements and the class has no instance data.
        #[unsafe(super(NSObject))]
        #[name = "TallyxNotificationDelegate"]
        struct Delegate;

        unsafe impl NSObjectProtocol for Delegate {}

        unsafe impl UNUserNotificationCenterDelegate for Delegate {
            // Without this a notification is silent while Tallyx is the front app.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(
                &self,
                _center: &UNUserNotificationCenter,
                _notification: &UNNotification,
                done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
            ) {
                done.call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List
                    | UNNotificationPresentationOptions::Sound,));
            }

            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(
                &self,
                _center: &UNUserNotificationCenter,
                _response: &UNNotificationResponse,
                done: &DynBlock<dyn Fn()>,
            ) {
                if let Some(app) = APP.get() {
                    crate::front(app);
                }
                done.call(());
            }
        }
    );

    /// Once, at startup.
    pub fn watch(app: &AppHandle) {
        let _ = APP.set(app.clone());
        // SAFETY: NSObject's init.
        let delegate: Retained<Delegate> = unsafe { msg_send![Delegate::alloc(), init] };
        UNUserNotificationCenter::currentNotificationCenter()
            .setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        // the center holds its delegate weakly
        std::mem::forget(delegate);
    }

    /// Whether macOS lets Tallyx show notifications; asks the user the first time. Blocks until
    /// answered, so never call it on the main thread.
    pub fn allowed() -> bool {
        let (tx, rx) = mpsc::channel();
        let done = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
            let _ = tx.send(granted.as_bool());
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .requestAuthorizationWithOptions_completionHandler(
                UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
                &done,
            );
        rx.recv_timeout(Duration::from_secs(120)).unwrap_or(false)
    }

    /// What macOS says about Tallyx's notifications, without asking the user. The page's words for
    /// it are the browser's: "granted", "denied", or "default" (not answered yet).
    pub fn status() -> &'static str {
        let (tx, rx) = mpsc::channel();
        let done = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
            // SAFETY: macOS passes a valid settings object.
            let status = unsafe { settings.as_ref() }.authorizationStatus();
            let _ = tx.send(if status == UNAuthorizationStatus::NotDetermined {
                "default"
            } else if status == UNAuthorizationStatus::Denied {
                "denied"
            } else {
                "granted"
            });
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .getNotificationSettingsWithCompletionHandler(&done);
        rx.recv_timeout(Duration::from_secs(10))
            .unwrap_or("default")
    }

    pub fn show(id: &str, title: &str, body: &str) -> Result<(), String> {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(title));
        content.setBody(&NSString::from_str(body));
        content.setSound(Some(&UNNotificationSound::defaultSound()));
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(id),
            &content,
            None,
        );
        let (tx, rx) = mpsc::channel();
        let done = RcBlock::new(move |error: *mut NSError| {
            // SAFETY: macOS passes null or a valid error.
            let _ =
                tx.send(unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string()));
        });
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, Some(&done));
        match rx.recv_timeout(Duration::from_secs(10)) {
            Ok(None) => Ok(()),
            Ok(Some(e)) => Err(e),
            Err(_) => Err("macOS did not answer".into()),
        }
    }
}

#[cfg(target_os = "macos")]
pub use mac::watch;

#[tauri::command]
pub async fn notify_permission() -> bool {
    #[cfg(target_os = "macos")]
    return mac::allowed();
    #[cfg(not(target_os = "macos"))]
    false
}

#[tauri::command]
pub async fn notify_status() -> &'static str {
    #[cfg(target_os = "macos")]
    return mac::status();
    #[cfg(not(target_os = "macos"))]
    "denied"
}

/// True when the notification was handed to the system.
#[tauri::command]
pub async fn notify(id: String, title: String, body: String) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        if !mac::allowed() {
            return Ok(false);
        }
        mac::show(&id, &title, &body)?;
        Ok(true)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (id, title, body);
        Ok(false)
    }
}
