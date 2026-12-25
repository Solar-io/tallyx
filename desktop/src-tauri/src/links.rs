//! Which addresses the app itself may show, and which belong to the browser or mail program.
use tauri::Url;

/// The app's own pages. A link in a task's notes must never replace the app with another page.
pub fn stays_in_app(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "about" | "blob" => true,
        // how Windows serves the app's own files
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    }
}

/// A web or mail link, and nothing else: no file paths, no other programs' schemes.
pub fn external(url: &str) -> Option<Url> {
    let url = Url::parse(url).ok()?;
    matches!(url.scheme(), "http" | "https" | "mailto").then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_apps_own_pages_stay() {
        let at = |s: &str| stays_in_app(&Url::parse(s).unwrap());
        assert!(at("tauri://localhost/settings/storage/"));
        assert!(at("about:blank"));
        assert!(!at("https://example.com/"));
        assert!(!at("file:///etc/passwd"));
    }

    #[test]
    fn only_web_and_mail_links_open_outside() {
        assert!(external("https://example.com/a").is_some());
        assert!(external("mailto:a@example.com").is_some());
        assert!(external("file:///etc/passwd").is_none());
        assert!(external("javascript:alert(1)").is_none());
        assert!(external("not a url").is_none());
    }
}
