import DevsyncHost

/// What the Mac app's host will and will not do, apart from the signature every mailbox request needs.
/// `origins` are the web pages that may call it; any other page is refused.
public func lanHostConfig(origins: [String]) -> RelayConfig {
    var config = RelayConfig()
    config.registerLocalOnly = true   // nobody on the network can create a mailbox
    config.maxMailboxes = 1           // and nobody on this Mac can add a second one
    config.corsOrigins = origins
    // A proxy in front of this host (an https route) makes its callers look local, so creating a mailbox
    // over HTTP is shut altogether: the app registers the only one in process.
    config.rateCreatesPerHour = 0
    return config
}
