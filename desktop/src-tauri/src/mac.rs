//! Two things the Mac's web view and power management do not do by default.
use block2::DynBlock;
use objc2::{
    class, ffi, msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, Bool, Imp, Sel},
    sel,
};
use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
use tauri::WebviewWindow;

/// Keep App Nap from slowing a hidden Tallyx: reminders and AI programs need it to answer.
/// The Mac may still sleep when idle.
pub fn stay_awake() {
    let activity = NSProcessInfo::processInfo().beginActivityWithOptions_reason(
        NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
        &NSString::from_str("Reminders and AI requests while the window is closed"),
    );
    // for as long as the app runs
    std::mem::forget(activity);
}

/// Put up a system alert. True when the first button was chosen.
fn alert(message: &NSString, can_cancel: bool) -> bool {
    const FIRST_BUTTON: isize = 1000;
    // SAFETY: on the main thread (a web view delegate call); the selectors are NSAlert's.
    unsafe {
        let alert: Retained<AnyObject> = msg_send![class!(NSAlert), new];
        let () = msg_send![&*alert, setMessageText: message];
        let _: *mut AnyObject = msg_send![&*alert, addButtonWithTitle: &*NSString::from_str("OK")];
        if can_cancel {
            let _: *mut AnyObject =
                msg_send![&*alert, addButtonWithTitle: &*NSString::from_str("Cancel")];
        }
        let answer: isize = msg_send![&*alert, runModal];
        answer == FIRST_BUTTON
    }
}

extern "C" fn confirm_panel(
    _this: *mut AnyObject,
    _cmd: Sel,
    _view: *mut AnyObject,
    message: *const NSString,
    _frame: *mut AnyObject,
    done: *const DynBlock<dyn Fn(Bool)>,
) {
    // SAFETY: WebKit passes a string and a block that are valid for this call.
    unsafe { (*done).call((Bool::new(alert(&*message, true)),)) }
}

extern "C" fn alert_panel(
    _this: *mut AnyObject,
    _cmd: Sel,
    _view: *mut AnyObject,
    message: *const NSString,
    _frame: *mut AnyObject,
    done: *const DynBlock<dyn Fn()>,
) {
    // SAFETY: as above.
    unsafe {
        alert(&*message, false);
        (*done).call(())
    }
}

/// The window library shows no `confirm()` or `alert()`: the web view answers "no" at once, so
/// every "Delete this task?" would silently do nothing. Teach its delegate both.
pub fn page_dialogs(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        // SAFETY: on the main thread; `inner` is the WKWebView, and each method's signature
        // matches its type string (self, _cmd, web view, string, frame info, block).
        unsafe {
            let view = webview.inner() as *mut AnyObject;
            let delegate: *mut AnyObject = msg_send![view, UIDelegate];
            if delegate.is_null() {
                eprintln!("tallyx: the web view has no UI delegate; confirm() will answer no");
                return;
            }
            let class = (&*delegate).class() as *const AnyClass as *mut AnyClass;
            type Panel<B> = extern "C" fn(*mut AnyObject, Sel, *mut AnyObject, *const NSString, *mut AnyObject, B);
            ffi::class_addMethod(
                class,
                sel!(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:),
                std::mem::transmute::<Panel<*const DynBlock<dyn Fn(Bool)>>, Imp>(confirm_panel),
                c"v@:@@@@?".as_ptr(),
            );
            ffi::class_addMethod(
                class,
                sel!(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:),
                std::mem::transmute::<Panel<*const DynBlock<dyn Fn()>>, Imp>(alert_panel),
                c"v@:@@@@?".as_ptr(),
            );
            // WebKit notes which methods a delegate has when it is set.
            let () = msg_send![view, setUIDelegate: std::ptr::null_mut::<AnyObject>()];
            let () = msg_send![view, setUIDelegate: delegate];
        }
    })
}
