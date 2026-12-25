#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `tallyx mcp` is how an AI program starts Tallyx: it talks on stdin/stdout and opens no window.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        std::process::exit(tallyx_lib::mcp::run_stdio());
    }
    tallyx_lib::run()
}
