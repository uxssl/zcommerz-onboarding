/**
 * Host side of the Easy Wallet SDK: loads easy-wallet-sdk.html into an <iframe> and talks to it.
 * Used by the Payments page (after a wallet is linked or opened) and the Easy Wallet menu page.
 *
 *   EasyWalletHost.load(iframe, { state, pay, mobile, onSetup, onEvent })
 *     state    starting wallet state (active after a link, in_review after a new wallet, …)
 *     mobile   the wallet number, already masked (017••••0000), so the wallet matches the host
 *     pay      prototype payment result: success | pending | failed
 *     onSetup  the SDK asks the host to show wallet setup (link or open a wallet)
 *     onEvent  wallet events: money_added, payment_success, wallet_locked, …
 *
 * Merchant details go to the SDK by postMessage after it says 'ready', never in the iframe URL.
 * Same origin in this prototype; in production, compare against the SDK's exact origin.
 */
(function () {
    const SDK_URL = 'easy-wallet-sdk.html';
    // Opened from disk (file://) the origin is opaque, so only the sender window can be checked.
    const LOCAL_FILE = location.protocol === 'file:';
    const SDK_ORIGIN = LOCAL_FILE ? '*' : location.origin;
    const frames = new Map();   // iframe → options

    function sendInit(frame, opts) {
        const st = (window.Dash && Dash.state()) || {};
        const store = (window.Dash && Dash.details().storeName) || '';
        frame.contentWindow.postMessage({
            type: 'easywallet:init',
            merchant: { owner: (st.user && st.user.name) || '', store, mobile: opts.mobile || '' }
        }, SDK_ORIGIN);
    }

    window.addEventListener('message', e => {
        frames.forEach((opts, frame) => {
            if (e.source !== frame.contentWindow) return;
            if (!LOCAL_FILE && e.origin !== SDK_ORIGIN) return;
            const msg = e.data || {};
            if (msg.source !== 'easy-wallet-sdk') return;
            if (msg.type === 'ready') sendInit(frame, opts);
            if (msg.type === 'request' && msg.name === 'setup_wallet' && opts.onSetup) opts.onSetup();
            if (msg.type === 'event' && opts.onEvent) opts.onEvent(msg.name);
        });
    });

    window.EasyWalletHost = {
        load(frame, opts = {}) {
            frames.set(frame, opts);
            const q = new URLSearchParams();
            if (opts.state) q.set('state', opts.state);
            if (opts.pay) q.set('pay', opts.pay);
            frame.src = SDK_URL + (q.toString() ? '?' + q : '');
        }
    };
})();
