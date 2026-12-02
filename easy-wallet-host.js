/**
 * Host side of the Easy Wallet SDK: loads easy-wallet-sdk.html into an <iframe> and talks to it.
 * Used by the Payments page (after a wallet is linked or opened) and the Easy Wallet menu page.
 *
 *   EasyWalletHost.load(iframe, { state, start, pay, mobile, numberNote, onSetup, onRequest, onEvent })
 *     state      starting wallet state (active after a link, in_review after a new wallet, …)
 *     start      'open' starts on Easy Wallet's sign-up (terms → number → NID → selfie)
 *     mobile     the wallet number, already masked (017••••0000), so the wallet matches the host
 *     numberNote where that number comes from: 'zcommerz' (signup number) or 'verified_now'
 *     closable   the frame sits in the host's dialog: show a close button in the SDK header
 *     pay        prototype payment result: success | pending | failed
 *     onSetup    the SDK asks the host to show wallet setup (link or open a wallet)
 *     onRequest  (name, msg) other asks: 'cancel_open' (left the sign-up from its first step),
 *                'dismiss' (close button in the SDK header), 'close' (back arrow on the wallet home)
 *     onEvent    (name, msg) wallet events: application_submitted, money_added, payment_success, …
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
            merchant: { owner: (st.user && st.user.name) || '', store, mobile: opts.mobile || '' },
            numberNote: opts.numberNote || '',
            closable: !!opts.closable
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
            if (msg.type === 'request' && opts.onRequest) opts.onRequest(msg.name, msg);
            if (msg.type === 'event' && opts.onEvent) opts.onEvent(msg.name, msg);
        });
    });

    window.EasyWalletHost = {
        load(frame, opts = {}) {
            frames.set(frame, opts);
            const q = new URLSearchParams();
            if (opts.state) q.set('state', opts.state);
            if (opts.start) q.set('start', opts.start);
            if (opts.pay) q.set('pay', opts.pay);
            frame.src = SDK_URL + (q.toString() ? '?' + q : '');
        }
    };
})();
