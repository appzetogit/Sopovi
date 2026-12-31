/**
 * Stop taking requests and exit, so PM2 starts a fresh process.
 *
 * `server.close()` alone waits for every open connection. A rider's or seller's
 * live socket can stay open for hours, and all that time the API refused new
 * requests (nginx answered 502) without ever restarting. So open requests get a
 * short time to finish, then the process exits whatever is still connected.
 */
export const exitAfterCrash = (server, { graceMs = 3000, exit = process.exit } = {}) => {
    let done = false;
    const finish = () => {
        if (done) return;
        done = true;
        exit(1);
    };
    if (!server) return finish();
    setTimeout(finish, graceMs);
    server.close(finish);
};
