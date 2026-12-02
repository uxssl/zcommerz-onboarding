/**
 * Easy Wallet SDK — the wallet journey a host page loads in an <iframe>.
 * Modelled on the CashBaba wallet journey in the "Education Payment Collection" Figma (Noorani),
 * reworded for a ZCOMMERZ merchant.
 *
 * The iframe's viewport is the whole widget: a fixed header, a scrolling body, a sticky footer
 * for the main action, and bottom sheets that open inside the frame (an iframe can't draw over
 * its host). The host only sets the iframe's width and height.
 *
 *   Home (wallet card by state + due bill + recent activity)
 *   Getting a wallet starts on the Payments page (easy-wallet.js): "link my wallet" stays there;
 *   "open a new wallet" loads this SDK with ?start=open for Easy Wallet's own sign-up, one clean
 *   journey like the IDCOL × CashBaba Figma:
 *     terms → wallet number (ZCOMMERZ number, can be changed with a code) → NID front + back
 *     (one screen) → check NID details → selfie → set 5-digit PIN → "You're all set!" → wallet live
 *   The NID photos, selfie and PIN stay in this frame; the host only hears 'wallet_opened' with
 *   the masked number. Linked → wallet active. Opened → wallet active with a ৳0 balance.
 *   Add money:   amount + source → confirm → SSLCOMMERZ → money added
 *   Pay a bill:  summary + method → wallet PIN → processing → success / pending / failed
 *   Edge cases:  low balance, wrong PIN (3 tries), wallet locked → reset PIN, service paused
 *
 * Prototype only. Nothing is saved; the PIN is never kept, logged or sent anywhere.
 * Prototype stand-ins (to replace with the real Easy Wallet API):
 *   - ?state=none|new|active picks the starting wallet (Payments sends active after a link,
 *     new after a new wallet). Edge states for testing only: in_review, pin_pending, low_balance,
 *     paused, locked — no demo controls show them in the journey.
 *   - ?start=open starts on the sign-up; NID reading and the selfie match are simulated
 *   - Demo has no input validation: every button works, empty fields fall back to sample values
 *   - "Check status" on a wallet in review always comes back approved
 *   - ?pay=success|pending|failed picks the payment result
 *   - any code on the "Verify your phone" screen (before the first PIN) is accepted
 *   - any PIN is accepted; with ?edge=1 a PIN ending in 0 counts as wrong (wrong-PIN and lock screens)
 *   - PIN reset and SSLCOMMERZ are shown as hand-off screens that return after a short delay
 * Merchant details come from the host by postMessage ('easywallet:init'), never from the URL.
 */
(function () {
    const params = new URLSearchParams(location.search);
    const DEMO_STATE = params.get('state') || 'none';
    const PAY_RESULT = params.get('pay') || 'success';
    const EDGE = params.has('edge');      // testing only: wrong-PIN rule
    const MAX_PIN_TRIES = 3;
    // Easy Wallet per-transaction limits for adding money (assumption until Easy Wallet confirms)
    const ADD_MIN = 50;
    const ADD_MAX = 25000;

    const S = {
        wallet: 'none',                 // none | in_review | pin_pending | active | paused | locked
        balance: 0,
        hideBalance: true,
        merchant: { owner: 'Sarah Islam', store: 'Urban Trends', mobile: '017••••0000' },
        due: { title: 'Pro plan renewal', sub: 'Yearly plan · 15 Dec 2026', amount: 23500, paid: false,
            date: new Date('2026-12-15T23:59:59'),
            items: [['Pro plan · 1 year', 23500], ['Service charge', 0]] },
        txns: [],
        toast: '',
        add: { amount: '', source: '' },
        transfer: { amount: '', account: '' },
        payMethod: '',
        pinTries: 0,
        lastPay: null,
        lastAdd: null,
        pinMode: 'new',                 // new | reset
        gatewayFor: 'add',
        stack: ['home']
    };

    const SOURCES = {
        mfs: { label: 'Mobile banking', sub: 'bKash, Nagad, Rocket · via SSLCOMMERZ', icon: 'phone' },
        card: { label: 'Card', sub: 'Visa, Mastercard, Amex · via SSLCOMMERZ', icon: 'card' }
    };

    // Bank transfer beneficiaries (saved bank accounts). Prototype: one saved account; new ones are
    // added with the wallet PIN. Only the last 4 digits are kept, so a full account number never
    // stays in memory or shows on screen after it's saved.
    // Assumption: Easy Wallet allows transfers only to accounts in the merchant's or business's name.
    const BANKS = {
        city: { type: 'bank', bank: 'City Bank', name: 'My City Bank', acct: '0161xxxxx xxxx80' }
    };
    const BANK_LIST = ['BRAC Bank', 'City Bank', 'Dutch-Bangla Bank', 'Eastern Bank', 'Islami Bank Bangladesh',
        'Mutual Trust Bank', 'Prime Bank', 'Sonali Bank'];
    const TRANSFER_MIN = 100;

    // ---------- notifications (newest first) ----------
    S.notes = [];
    function note(ic, tone, title, text, when, unread = true) { return { ic, tone, title, text, when, unread }; }
    function welcomeNote() { return note('party-popper', 'indigo', 'Welcome to Easy Wallet', 'Your wallet is live. Send money to any bank with NPSB Transfer.', dateStr(), true); }
    function notify(ic, tone, title, text) { S.notes.unshift(note(ic, tone, title, text, dateStr(0, true))); }
    const unreadCount = () => S.notes.filter(n => n.unread).length;

    // ---------- demo start state ----------
    (function seed() {
        // Add Money is Coming soon, so no state starts with "Money added" in Recent activity
        const map = {
            none: () => {},
            new: () => { S.wallet = 'active'; S.balance = 0; S.notes = [welcomeNote()]; },
            in_review: () => { S.wallet = 'in_review'; },
            pin_pending: () => { S.wallet = 'pin_pending'; },
            active: () => {
                S.wallet = 'active'; S.balance = 25200;
                S.notes = [
                    note('wallet', 'green', 'Money added', '৳20,000.00 added from your card.', dateStr(-3), true),
                    note('shield-check', 'indigo', 'Keep your PIN safe', 'Easy Wallet will never call or text you for your PIN.', dateStr(-10), true),
                    note('wallet', 'green', 'Money added', '৳5,200.00 added from mobile banking.', dateStr(-17), false)
                ];
            },
            low_balance: () => { S.wallet = 'active'; S.balance = 1200; },
            paused: () => { S.wallet = 'paused'; S.balance = 25200; },
            locked: () => { S.wallet = 'locked'; S.balance = 25200; }
        };
        (map[DEMO_STATE] || map.none)();
    })();

    // Open a new wallet (?start=open). Nothing here is saved or sent to the host except the outcome.
    S.open = {
        terms: false,
        number: S.merchant.mobile,       // masked; the ZCOMMERZ number unless changed here
        numberNote: 'zcommerz',          // zcommerz | verified_now (checked on the link screen just before)
        changed: false, editing: false, pending: '', otpSent: false, resendAt: 0,
        confirm: false,                  // code sent to the ZCOMMERZ number after "Use this number"
        front: null, back: null,         // { url } object URLs, dropped on submit
        ocr: 'idle',                     // idle | reading | done
        face: 'idle'                     // idle | checking | done
    };
    // The wallet menu (prototype): Set PIN card → code (OTP) → Set PIN → Log in → wallet. Profile › Log out → Log in.
    // Nothing about the PIN is stored, so every load starts at the Set PIN card.
    try { localStorage.removeItem('easywallet.pinSet'); } catch (e) { /* an older demo kept a flag here; drop it */ }

    if (params.get('start') === 'open') S.stack = ['open-terms'];
    else if (S.wallet === 'active') S.stack = ['landing'];
    S.npsb = {};
    S.ben = {};

    // ---------- helpers ----------
    const app = document.getElementById('app');
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const tk = n => '৳' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const tk0 = n => '৳' + Number(n).toLocaleString('en-IN');
    function dateStr(offsetDays = 0, withTime = false) {
        const d = new Date(Date.now() + offsetDays * 864e5);
        const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
        return withTime ? date + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : date;
    }
    const txnId = () => 'EW' + new Date().toISOString().slice(2, 10).replace(/-/g, '') + String(Math.floor(1000 + Math.random() * 9000));
    const logo = '<img src="assets/images/cashbaba-icon.svg" alt="">';
    const icon = (name, cls = '') => `<i data-lucide="${name}"${cls ? ` class="${cls}"` : ''}></i>`;
    // Wallet icons: duotone (soft tint fill + 1.8 stroke) on a 24 grid, drawn here because lucide
    // has no taka sign (its receipt shows $). The ৳ uses Noto Sans Bengali, loaded for that one glyph.
    const TINT = 'fill="currentColor" fill-opacity=".16" stroke="none"';
    const TAKA = (x, y, size) => `<text x="${x}" y="${y}" text-anchor="middle" font-size="${size}" font-weight="700"
        fill="currentColor" stroke="none" font-family="'Noto Sans Bengali', sans-serif">৳</text>`;
    const svgIcon = body => `<svg class="ew-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
    const WALLET_BODY = `<rect x="2.5" y="6.5" width="17" height="13.5" rx="3" ${TINT}/>
        <rect x="2.5" y="6.5" width="17" height="13.5" rx="3"/>
        <path d="M5.5 6.5 14 3.6a1.6 1.6 0 0 1 2.1 1.5v1.4"/><path d="M19.5 11h-3.2a2.2 2.2 0 0 0 0 4.4h3.2"/>`;
    const BILL_PATH = 'M5 3.5A1.5 1.5 0 0 1 6.5 2h11A1.5 1.5 0 0 1 19 3.5V21l-2.33-1.5L14.33 21 12 19.5 9.67 21l-2.34-1.5L5 21Z';
    const SEND_PATH = 'M14.54 21.69a.5.5 0 0 0 .94-.03l6.5-19a.5.5 0 0 0-.64-.63l-19 6.5a.5.5 0 0 0-.02.93l7.93 3.18a2 2 0 0 1 1.11 1.11Z';
    const IC = {
        wallet: svgIcon(WALLET_BODY),
        addMoney: svgIcon(WALLET_BODY + '<path d="M20.5 1.5v4.5M18.25 3.75h4.5"/>'),
        payBill: svgIcon(`<path d="${BILL_PATH}" ${TINT}/><path d="${BILL_PATH}"/>${TAKA(12, 14.4, 10.5)}`),
        phone: svgIcon(`<rect x="6" y="2.5" width="12" height="19" rx="2.6" ${TINT}/><rect x="6" y="2.5" width="12" height="19" rx="2.6"/>
            <path d="M10.5 18.2h3"/>`),
        // Mobile money: a phone with ৳ on the screen
        mfs: svgIcon(`<rect x="6" y="2.5" width="12" height="19" rx="2.6" ${TINT}/><rect x="6" y="2.5" width="12" height="19" rx="2.6"/>
            ${TAKA(12, 14.2, 9)}<path d="M10.5 18.6h3"/>`),
        card: svgIcon(`<rect x="2.5" y="5" width="19" height="14" rx="2.6" ${TINT}/><rect x="2.5" y="5" width="19" height="14" rx="2.6"/>
            <path d="M2.5 9.8h19"/><path d="M6.5 15h3.5"/>`),
        bank: svgIcon(`<path d="M3 9 12 3.8 21 9Z" ${TINT}/><path d="M3 9 12 3.8 21 9"/><path d="M3 9h18"/>
            <path d="M5.5 9v8.5M10 9v8.5M14 9v8.5M18.5 9v8.5"/><path d="M3 20.5h18"/>`),
        history: svgIcon(`<circle cx="12" cy="12" r="9" ${TINT}/><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
            <path d="M3 3v5h5"/><path d="M12 7.5V12l3.5 2"/>`),
        // Send money: a paper plane, tinted body + outline like the other icons
        transfer: svgIcon(`<path d="${SEND_PATH}" ${TINT}/><path d="${SEND_PATH}"/><path d="m21.85 2.15-10.94 10.94"/>`),
        // Plain line icons for the white circles on the wallet card
        cardTransfer: svgIcon('<path d="M5 8.5h14M15.5 5 19 8.5 15.5 12"/><path d="M19 15.5H5M8.5 12 5 15.5 8.5 19"/>'),
        cardHistory: svgIcon('<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6L3.5 8.5"/><path d="M3.5 4v4.5H8"/><path d="M12 8v4l3 2"/>')
    };
    const canPayWithWallet = () => S.wallet === 'active' && S.balance >= S.due.amount;
    const $ = id => document.getElementById(id);

    // ---------- host messaging ----------
    // Same-origin in this prototype; the real SDK must allow-list the merchant's exact origin.
    // Opened from disk (file://) the origin is opaque, so the prototype only checks the sender window.
    const LOCAL_FILE = location.protocol === 'file:';
    const HOST_ORIGIN = LOCAL_FILE ? '*' : location.origin;
    const embedded = window.parent !== window;
    function post(type, data) {
        if (embedded) window.parent.postMessage({ source: 'easy-wallet-sdk', type, ...data }, HOST_ORIGIN);
    }
    const emit = name => post('event', { name });

    window.addEventListener('message', e => {
        if (e.source !== window.parent || (!LOCAL_FILE && e.origin !== HOST_ORIGIN)) return;
        if (!e.data || e.data.type !== 'easywallet:init') return;
        const m = e.data.merchant || {};
        if (m.owner) S.merchant.owner = String(m.owner);
        if (m.store) S.merchant.store = String(m.store);
        if (m.mobile) S.merchant.mobile = String(m.mobile);
        if (m.mobile && !S.open.changed) S.open.number = String(m.mobile);
        if (e.data.numberNote) S.open.numberNote = String(e.data.numberNote);
        // In a host's dialog (Dashboard setup), the close button lives in this header
        S.closable = !!e.data.closable;
        render();
    });

    // ---------- navigation ----------
    const view = () => S.stack[S.stack.length - 1];
    function go(name, { replace = false } = {}) {
        if (replace) S.stack[S.stack.length - 1] = name; else S.stack.push(name);
        render();
    }
    function home(toast = '') { closeSheet(); S.stack = ['home']; S.toast = toast; render(); }
    function back() { if (S.stack.length > 1) S.stack.pop(); render(); }

    // ---------- shared pieces ----------
    const errorLine = (id, center = false) => `<p class="field-error${center ? ' center' : ''}" id="${id}" hidden></p>`;

    function choice(name, value, title, sub, ic, on, disabled = false) {
        return `<label class="choice${on ? ' on' : ''}${disabled ? ' disabled' : ''}">
            <input type="radio" name="${name}" value="${value}"${on ? ' checked' : ''}${disabled ? ' disabled' : ''}>
            <span class="c-ic">${ic}</span>
            <span class="c-text"><b>${esc(title)}</b><span>${esc(sub)}</span></span>
            <span class="radio" aria-hidden="true"></span>
        </label>`;
    }

    function copyRow(k, v) {
        return `<div class="row"><span class="k">${k}</span><span class="v copy">${esc(v)}
            <button type="button" data-act="copy" data-v="${esc(v)}" aria-label="Copy ${k}">${icon('copy')}</button></span></div>`;
    }

    function pinBoxes(id, labelId, center = false) {
        return `<div class="pin${center ? ' center' : ''}" id="${id}" role="group" aria-labelledby="${labelId}">
            ${[1, 2, 3, 4, 5].map(i => `<input type="password" inputmode="numeric" maxlength="1" autocomplete="off"
                aria-label="PIN digit ${i}">`).join('')}</div>`;
    }

    // 4-digit code: the same card, label row and full-width boxes as the PIN fields
    function codeField(id, num, { editAct = '', resendAct, showTo = true }) {
        return `<div class="card pin-card"><div class="pin-field">
            <div class="pin-label-row"><span class="pin-label" id="${id}Label">Verification code</span><span class="pin-hint">4 digits</span></div>
            <div class="pin otp" id="${id}" role="group" aria-labelledby="${id}Label">
                ${[1, 2, 3, 4].map(i => `<input type="text" inputmode="numeric" maxlength="1"
                    ${i === 1 ? 'autocomplete="one-time-code"' : 'autocomplete="off"'} aria-label="Code digit ${i}">`).join('')}</div>
            ${errorLine(id + 'Msg')}
            ${showTo ? `<p class="otp-to">Sent to <b>+88 ${esc(num)}</b>${editAct ? `<button type="button" class="link" data-act="${editAct}">Edit</button>` : ''}</p>` : ''}
            <div class="resend"><span>Didn't get it?</span><button type="button" id="resendBtn" data-act="${resendAct}" disabled>Resend code</button>
                <span id="resendT"></span></div>
        </div></div>`;
    }

    // New PIN + confirm (sign-up and PIN reset): one card, boxes across the full width
    function newPinFields(change = false) {
        const field = (id, label) => `<div class="pin-field">
            <div class="pin-label-row"><span class="pin-label" id="${id}Label">${label}</span><span class="pin-hint">5 digits</span></div>
            ${pinBoxes(id, id + 'Label')}${errorLine(id + 'Msg')}</div>`;
        return `<div class="card pin-card">${field('pin1', change ? 'New PIN' : 'Enter PIN')}${field('pin2', change ? 'Confirm new PIN' : 'Confirm PIN')}</div>`;
    }

    // ---------- views: each returns { title, back, body, foot, center } ----------
    const VIEWS = {};

    // ---------- Home: the CashBaba wallet screen ("Current sdk" in the IDCOL Figma) ----------
    // Header (back · Powered by Easy Wallet · avatar), balance card with three actions, four services,
    // a promo carousel, and a bottom bar (Home · QR Payment · History).
    const initials = name => String(name).split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
    const cbWord = `<span class="cb-word">${logo}<b>Easy Wallet</b></span>`;
    // Whole taka without decimals (৳ 60,000), paisa only when there are any
    const tkHome = n => '৳ ' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });

    // Not in this release: they stay on the home for the design and open "Coming soon".
    // (Transactions live in the History tab; Change PIN and Reset PIN in Profile.)
    const SERVICES = [
        { act: 'soon', name: 'Top Up', sub: 'Mobile recharge', ic: 'smartphone', tone: 'purple' },
        { act: 'soon', name: 'Pay Bill', sub: 'Utility bills', ic: 'receipt-text', tone: 'blue' },
        { act: 'soon', name: 'Card', sub: 'Manage cards', ic: 'credit-card', tone: 'teal' },
        { act: 'soon', name: 'Link Bank', sub: 'Link a bank', ic: 'landmark', tone: 'pink' }
    ];
    const PROMOS = [
        ['One wallet. for all payment.', 'Bills, top-ups, cards & more — bill payments in one secure place.'],
        ['Pay ZCOMMERZ with your PIN', 'Renew your plan and pay other bills in a few taps.'],
        ['Add money in seconds', 'Top up from bKash, Nagad, Rocket or any card.']
    ];
    const PROMO_ART = `<svg viewBox="0 0 64 64" aria-hidden="true">
        <rect x="12" y="9" width="34" height="44" rx="4" fill="#fff" stroke="#c9d8f6"/>
        <rect x="12" y="9" width="34" height="8" rx="4" fill="#2f6fe8"/>
        <rect x="17" y="23" width="20" height="3" rx="1.5" fill="#9db8f0"/><rect x="17" y="30" width="24" height="3" rx="1.5" fill="#c9d8f6"/>
        <rect x="17" y="37" width="16" height="3" rx="1.5" fill="#c9d8f6"/>
        <circle cx="46" cy="44" r="10" fill="#2f6fe8" stroke="#fff" stroke-width="2.5"/>
        ${TAKA(46, 48.6, 12).replace('fill="currentColor"', 'fill="#fff"')}
        <circle cx="56" cy="18" r="1.6" fill="#9db8f0"/><circle cx="8" cy="40" r="1.6" fill="#9db8f0"/></svg>`;

    // Not in this release: tapping opens "Coming soon"
    const FEATURES = [
        { name: 'Add Money', ic: IC.addMoney, tone: 'indigo' },
        { name: 'Top Up', ic: IC.phone, tone: 'sky' },
        { name: 'Pay Bill', ic: IC.payBill, tone: 'green' }
    ];

    VIEWS.home = () => ({
        title: 'Your wallet', homeHead: true,
        body: `<div class="stack">
            ${S.toast ? `<div class="toast">${icon('circle-check')}<span>${esc(S.toast)}</span></div>` : ''}
            ${balanceCard()}
            <div>
                <h2 class="section-title">Features</h2>
                <div class="feat-grid">${FEATURES.map(f => `
                    <button type="button" class="feat ${f.tone}" data-act="soon" data-name="${f.name}">
                        <span class="feat-ic ${f.tone}">${f.ic}</span><b>${f.name}</b></button>`).join('')}</div>
            </div>
            <div class="card">${activity(3)}</div>
        </div>`
    });

    // The blue balance card. Before the wallet is active it carries what to do next instead.
    function balanceCard() {
        const mark = `<img class="bal-mark" src="assets/images/cashbaba-icon.svg" alt="">`;
        if (S.wallet === 'active') {
            // The wallet card: balance, then Transfer + History
            const amount = S.hideBalance
                ? '<span class="cur">৳</span><span class="bal-dots" aria-label="Hidden">' + '<i></i>'.repeat(6) + '</span>'
                : `<span class="cur">৳</span>${tk(S.balance).slice(1)}`;
            const act = (name, ic, label) => `<button type="button" class="wa" data-act="${name}"><span class="ic">${ic}</span>${label}</button>`;
            return `<div class="wallet"><img class="wallet-mark" src="assets/images/cashbaba-icon.svg" alt="">
                <div class="wallet-label first">Available balance</div>
                <div class="wallet-balance"><span class="amt">${amount}</span>
                    <button type="button" class="reveal" data-act="toggle-balance" aria-pressed="${!S.hideBalance}"
                        aria-label="${S.hideBalance ? 'Show balance' : 'Hide balance'}">${icon(S.hideBalance ? 'eye' : 'eye-off')}</button></div>
                <div class="wallet-actions two">
                    ${act('npsb-types', IC.cardTransfer, 'Transfer')}
                    ${act('history', IC.cardHistory, 'History')}
                </div></div>`;
        }
        const cta = (pill, title, text, btn) => `<div class="bal-card cta">${mark}
            <span class="bal-pill"><span class="dot"></span>${pill}</span>
            <h3>${title}</h3><p>${text}</p>${btn || ''}</div>`;
        const btn = (act, ic, label) => `<button type="button" class="btn btn-white block" data-act="${act}">${icon(ic)}${label}</button>`;
        switch (S.wallet) {
            case 'in_review': return cta('In review', 'Your wallet is being reviewed',
                'Easy Wallet is checking your NID and details. We\'ll let you know once it\'s approved.', btn('check-status', 'rotate-ccw', 'Check status'));
            case 'pin_pending': return cta('PIN not set', 'Your wallet is approved', 'Set a 5-digit PIN to start using it.', btn('set-pin', 'lock', 'Set PIN'));
            case 'paused': return cta('Paused', 'Wallet service is paused for now', 'Your balance is safe. You can still pay with card or mobile banking.');
            case 'locked': return cta('Locked', 'Wallet locked', 'A wrong PIN was entered 3 times. Reset your PIN to unlock the wallet.', btn('reset-pin', 'key-round', 'Reset PIN'));
            default: return cta('Not set up', 'Set up Easy Wallet',
                'Link your Easy Wallet or open a new one in Payments. Then pay your ZCOMMERZ bills with just your PIN.', btn('setup', 'arrow-up-right', 'Set up in Payments'));
        }
    }

    // A service that isn't in this prototype yet
    function soonSheet(name) {
        openSheet(`${sheetHead(`<h3>${esc(name)}</h3>`)}
            <div class="status" style="padding:4px 0 6px"><div class="status-ic soon">${icon('sparkles')}</div>
                <h2>Coming soon</h2><p>${esc(name)} is on its way to Easy Wallet. You'll see it here once it's ready.</p></div>
            <button type="button" class="btn btn-primary block" style="margin-top:16px" data-act="close-sheet">OK</button>`);
    }

    // Same colour and icon for the same kind of money movement everywhere
    const KIND = {
        add: { ic: IC.addMoney, tone: 'green' },      // money in
        bill: { ic: IC.payBill, tone: 'indigo' },
        transfer: { ic: IC.transfer, tone: 'sky' }    // money out
    };

    function activity(limit) {
        const list = limit ? S.txns.slice(0, limit) : S.txns;
        const head = `<div class="list-head"><h2>${limit ? 'Recent activity' : 'All transactions'}</h2>
            ${limit && S.txns.length > limit ? '<button type="button" class="btn-text btn-sm" data-act="history">See all</button>' : ''}</div>`;
        if (!list.length) {
            const msg = ['none', 'in_review', 'pin_pending'].includes(S.wallet)
                ? 'Activity shows up here once your wallet is ready.' : 'No transactions yet.';
            return head + `<div class="empty"><span class="ic-badge slate">${IC.history}</span>${msg}</div>`;
        }
        return head + list.map(t => `
            <div class="txn"><span class="ic-badge sm ${KIND[t.kind].tone}">${KIND[t.kind].ic}</span>
                <div class="txn-text"><b>${esc(t.title)}</b><span>${esc(t.meta)}</span></div>
                <span class="txn-amt ${t.dir}">${t.dir === 'in' ? '+' : '−'}${tk(t.amount)}</span></div>`).join('');
    }

    VIEWS.history = () => ({ title: 'History', back: true, body: `<div class="card">${activity(0)}</div>` });

    // --- Reset PIN: Easy Wallet confirms it's the owner (hand-off), then back here to set a new PIN ---
    VIEWS.ekyc = () => ({
        title: 'Reset PIN', center: true,
        body: `<div class="stack">
            <div class="status">
                <div class="spinner" role="status" aria-label="Loading"></div>
                <span class="brand-line">${logo}Easy Wallet</span>
                <h2>Taking you to Easy Wallet</h2>
                <p>Confirm it's you, then set a new PIN. You'll come back here on your own.</p>
            </div>
            <ol class="steps">${['Take a selfie to confirm it\'s you', 'Come back and set a new PIN']
                .map((t, i) => `<li><span class="n">${i + 1}</span>${t}</li>`).join('')}</ol>
        </div>`,
        foot: `<button type="button" class="btn btn-outline block" data-act="cancel-ekyc">Cancel</button>`
    });

    // --- Set PIN (wallet approved, or PIN reset) ---
    VIEWS['pin-setup'] = () => {
        const reset = S.pinMode === 'reset';
        return {
            title: reset ? 'Reset PIN' : 'Set wallet PIN', back: true,
            body: `<div class="stack">
                <div class="step-head">${reset ? '' : `<span class="brand-line">${logo}Wallet approved</span>`}
                    <h2>${reset ? 'Set a new 5-digit PIN' : 'Set a 5-digit PIN'}</h2>
                    <p>You'll use this PIN to approve every payment. Never share it with anyone.</p></div>
                ${newPinFields()}
                <div class="note-box">${icon('shield-check')}
                    <div><b>Avoid easy PINs</b><ul><li>Digits in order, like 12345 or 54321</li>
                        <li>The same digit, like 11111</li><li>Part of your birth date or mobile number</li></ul></div></div>
            </div>`,
            foot: `<button type="button" class="btn btn-primary block" id="setPinBtn" data-act="set-pin-submit">Set PIN</button>`
        };
    };

    // ---------- Open a new wallet: terms → number → NID → details → selfie ----------
    const OPEN_TITLE = 'Open Easy Wallet';
    const OPEN_STEPS = 5;                 // terms · number · NID · selfie · PIN
    const maskNum = n => n.length === 11 ? n.slice(0, 3) + '••••' + n.slice(-4) : n;
    const TERMS = [
        ['1. About this service', 'Easy Wallet is a merchant wallet offered with ZCOMMERZ. It lets you take online payments in your store without a trade license.'],
        ['2. Sharing your information', 'You allow ZCOMMERZ to share your name, mobile number and store details with Easy Wallet. Your NID photos and selfie go only to Easy Wallet for e-KYC, as Bangladesh Bank requires.'],
        ['3. NID and face verification', 'You\'ll upload both sides of your NID and take a selfie, which is matched with your NID photo. Photos are encrypted and never shown to your customers.'],
        ['4. Review and approval', 'Easy Wallet reviews every application. Your store can take wallet payments only after approval.'],
        ['5. Your wallet PIN', 'Once approved, you\'ll set a 5-digit PIN. Never share it with anyone, including ZCOMMERZ or Easy Wallet staff.']
    ];
    // NID illustrations: a tilted card on a soft shadow, with a few sparkles around it.
    // Front has the photo; back has a chip, text and a signature. No barcode.
    const nidArt = (tilt, inner) => `<svg class="nid-art" viewBox="0 0 120 84" aria-hidden="true">
        <ellipse cx="60" cy="77" rx="38" ry="4" fill="#dfe6f7"/>
        <circle cx="16" cy="22" r="3" fill="#c7d6fb"/><circle cx="106" cy="16" r="2.2" fill="#f6c86b"/>
        <circle cx="12" cy="56" r="1.8" fill="#f6c86b"/>
        <path d="M104 52l1.4 3.2 3.2 1.4-3.2 1.4-1.4 3.2-1.4-3.2-3.2-1.4 3.2-1.4z" fill="#9db8f0"/>
        <path d="M22 6l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z" fill="#9db8f0"/>
        <g transform="rotate(${tilt} 60 42)">
            <rect x="19" y="15" width="82" height="54" rx="8" fill="#fff" stroke="#cdd7f2" stroke-width="1.4"/>
            <path d="M19 23a8 8 0 0 1 8-8h66a8 8 0 0 1 8 8v3H19z" fill="#2f6fe8"/>
            <rect x="27" y="18.5" width="24" height="3" rx="1.5" fill="#fff" fill-opacity=".85"/>
            <circle cx="93" cy="20" r="2.2" fill="#fff" fill-opacity=".85"/>
            ${inner}
        </g></svg>`;
    const NID_ART = {
        front: nidArt(-6, `<rect x="27" y="32" width="22" height="28" rx="4" fill="#e8f0fd"/>
            <circle cx="38" cy="41.5" r="5" fill="#9db8f0"/><path d="M30 58.5c1.4-5 4.5-7.2 8-7.2s6.6 2.2 8 7.2z" fill="#9db8f0"/>
            <rect x="55" y="34" width="37" height="4" rx="2" fill="#cfd8f0"/><rect x="55" y="43" width="28" height="4" rx="2" fill="#cfd8f0"/>
            <rect x="55" y="52" width="33" height="4" rx="2" fill="#e3e9f8"/>`),
        back: nidArt(6, `<rect x="27" y="32" width="17" height="13" rx="3" fill="#f6c86b"/>
            <path d="M27 38.5h17M35.5 32v13" stroke="#e0a93a" stroke-width="1"/>
            <rect x="50" y="33" width="42" height="4" rx="2" fill="#cfd8f0"/><rect x="50" y="42" width="32" height="4" rx="2" fill="#cfd8f0"/>
            <rect x="27" y="51" width="38" height="4" rx="2" fill="#e3e9f8"/>
            <path d="M70 60c3-4.5 5.5 2.5 8.5-.8s4.5-3.6 7 0 4 1.6 6.5-1" fill="none" stroke="#7f98d6" stroke-width="1.6" stroke-linecap="round"/>`)
    };
    const tips = list => `<div class="tips">${list.map(([ic, t]) =>
        `<div class="tip"><span class="t-ic">${icon(ic)}</span>${t}</div>`).join('')}</div>`;

    VIEWS['open-terms'] = () => ({
        title: OPEN_TITLE, back: true, backAct: 'open-cancel', progress: 1,
        body: `<div class="stack">
            <div class="step-head"><span class="brand-line">${logo}Easy Wallet</span>
                <h2>Terms &amp; Conditions</h2>
                <p>Please read before you continue. This is what you agree to when you open the wallet.</p></div>
            <div class="card terms"><small>Last updated: 1 December 2026</small>
                ${TERMS.map(([h, p]) => `<h3>${h}</h3><p>${esc(p)}</p>`).join('')}</div>
        </div>`,
        foot: `<label class="check"><input type="checkbox" id="openAgree"${S.open.terms ? ' checked' : ''}>
                <span class="box">${icon('check')}</span>
                <span>I have read and agree to the <a href="#">Terms &amp; Conditions</a> and <a href="#">Privacy Policy</a>.</span></label>
            <button type="button" class="btn btn-primary block" id="openAgreeBtn" data-act="open-agree">Agree &amp; continue</button>`
    });

    VIEWS['open-number'] = () => {
        const o = S.open;
        let body, foot;
        const codeCard = (num, act) => codeField('otp', num, { editAct: act, resendAct: 'open-resend' });
        if (o.confirm) {
            // The ZCOMMERZ number: a code first, then on to the NID (any code passes in the demo)
            body = codeCard(o.number, 'open-change');
            foot = `<button type="button" class="btn btn-primary block" id="verifyBtn" data-act="open-verify">Verify</button>`;
        } else if (!o.editing) {
            const source = o.changed || o.numberNote === 'verified_now' ? 'Verified just now' : 'Your ZCOMMERZ number';
            body = `<div class="card num-card">
                    <span class="ic-badge sm">${IC.phone}</span>
                    <div class="num-text"><b>+88 ${esc(o.number)}</b><span class="num-ok">${icon('badge-check')}${source}</span></div>
                    <button type="button" class="btn-text btn-sm" data-act="open-change">Change</button>
                </div>
                <div class="note-box">${icon('info')}<div>Payments from your store go to the wallet on this number, and its code confirms wallet changes.</div></div>`;
            foot = `<button type="button" class="btn btn-primary block" data-act="open-use-number">Use this number</button>`;
        } else if (!o.otpSent) {
            body = `<div class="card"><div class="field"><label for="openMobile">New wallet number</label>
                    <div class="phone"><span>+88</span><input id="openMobile" class="input" type="tel" inputmode="numeric"
                        maxlength="11" placeholder="01XXXXXXXXX" autocomplete="tel-national" value="${esc(o.pending)}"></div>
                    ${errorLine('openMobileMsg')}
                    <p class="field-hint">We'll send a 4-digit code to confirm it's yours.</p></div></div>`;
            foot = `<button type="button" class="btn btn-primary block" data-act="open-send">Send code</button>
                <button type="button" class="btn-text muted" data-act="open-keep">Keep my ZCOMMERZ number</button>`;
        } else {
            body = codeCard(o.pending, 'open-edit-number');
            foot = `<button type="button" class="btn btn-primary block" id="verifyBtn" data-act="open-verify">Verify</button>
                <button type="button" class="btn-text muted" data-act="open-keep">Keep my ZCOMMERZ number</button>`;
        }
        return {
            title: OPEN_TITLE, back: true, progress: 2,
            body: `<div class="stack"><div class="step-head"><h2>Your wallet number</h2>
                <p>Your Easy Wallet will use your ZCOMMERZ number. You can choose another one.</p></div>${body}</div>`,
            foot
        };
    };

    // Front and back on one screen, side by side
    function nidTile(side) {
        const f = S.open[side];
        const name = side === 'front' ? 'Front side' : 'Back side';
        return `<label class="nid-tile${f ? ' has' : ''}">
            <input type="file" accept="image/*" capture="environment" data-nid="${side}"
                aria-label="${f ? 'Retake' : 'Upload'} the ${side} of your NID">
            ${f ? `<img class="nid-photo" src="${esc(f.url)}" alt="">
                <span class="nid-ok">${icon('check')}</span>
                <span class="nid-bar"><b>${name}</b><span class="nid-btn light">${icon('rotate-ccw')}Retake</span></span>`
                : `${NID_ART[side]}<b class="nid-name">${name}</b><span class="nid-btn">${icon('camera')}Upload</span>`}
        </label>`;
    }

    VIEWS['open-nid'] = () => ({
        title: OPEN_TITLE, back: true, progress: 3,
        body: `<div class="stack">
            <div class="step-head"><h2>Upload your NID</h2><p>Clear photos of both sides of your National ID card.</p></div>
            <div class="nid-grid">${nidTile('front')}${nidTile('back')}</div>
            <p class="secure">${icon('lock')}Your NID goes only to Easy Wallet for verification.</p>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" data-act="open-nid-next">Continue</button>`
    });

    VIEWS['open-nid-review'] = () => {
        const o = S.open;
        const done = o.ocr === 'done';
        // Prototype: placeholders stand in for what Easy Wallet reads from the NID
        const rows = [['Full name', S.merchant.owner || '[FULL_NAME]'], ['NID number', '[NID_NUMBER]'],
            ['Date of birth', '[DATE_OF_BIRTH]'], ['Gender', '[GENDER]'], ["Father's name", "[FATHER'S_NAME]"],
            ["Mother's name", "[MOTHER'S_NAME]"], ['Permanent address', '[PERMANENT_ADDRESS]']];
        return {
            title: OPEN_TITLE, back: true, progress: 3,
            body: `<div class="stack">
                <div class="step-head"><h2>Check your NID details</h2><p>We read these from your NID. If anything is wrong, retake the photos.</p></div>
                <div class="card">
                    <div class="nid-thumbs">
                        ${o.front ? `<img src="${esc(o.front.url)}" alt="NID front">` : ''}${o.back ? `<img src="${esc(o.back.url)}" alt="NID back">` : ''}
                        ${done ? '<span class="pill success"><span class="dot"></span>Read from NID</span>'
                            : '<span class="pill muted"><span class="dot"></span>Reading NID…</span>'}</div>
                    <div class="rows" aria-busy="${!done}">${rows.map(([k, v]) => `<div class="row"><span class="k">${k}</span>
                        <span class="v">${done ? esc(v) : '<span class="sk"></span>'}</span></div>`).join('')}</div>
                </div>
            </div>`,
            foot: `<button type="button" class="btn btn-primary block" data-act="open-details-ok">Details are correct</button>
                <button type="button" class="btn-text muted" data-act="back">Retake photos</button>`
        };
    };

    VIEWS['open-face'] = () => {
        const st = S.open.face;
        const [tone, msg] = { idle: ['info', 'Keep your face inside the circle'], checking: ['info', 'Matching with your NID photo…'],
            done: ['ok', 'Face matched with your NID'] }[st];
        const foot = st === 'done'
            ? `<button type="button" class="btn btn-primary block" data-act="open-to-pin">Continue</button>
               <button type="button" class="btn-text muted" data-act="open-face-retake">Retake selfie</button>`
            : `<button type="button" class="btn btn-primary block" data-act="open-face-start"${st === 'checking' ? ' disabled' : ''}>
                ${icon(st === 'checking' ? 'loader-circle' : 'camera')}${st === 'checking' ? 'Verifying…' : 'Start face verification'}</button>`;
        return {
            title: OPEN_TITLE, back: true, progress: 4,
            body: `<div class="stack">
                <div class="step-head center"><h2>Verify it's you</h2><p>Take a quick selfie so we can match your face with your NID photo.</p></div>
                <div class="face"><div class="face-ring" data-state="${st}">${icon(st === 'done' ? 'check' : 'scan-face')}</div></div>
                <span class="face-msg ${tone}" role="status"><span class="dot"></span>${msg}</span>
                ${tips([['sun', 'Good lighting'], ['glasses', 'No glasses, mask or cap'], ['smartphone', 'Phone at eye level']])}
            </div>`,
            foot: foot + `<p class="secure">${icon('lock')}Your selfie is encrypted and used only to verify your identity.</p>`
        };
    };

    // Last step: the wallet PIN, set here so the wallet is ready the moment sign-up ends
    VIEWS['open-pin'] = () => ({
        title: OPEN_TITLE, back: true, progress: 5,
        body: `<div class="stack">
            <div class="step-head"><span class="brand-line">${logo}Easy Wallet</span>
                <h2>Set your wallet PIN</h2>
                <p>You'll use this 5-digit PIN to approve every payment. Never share it with anyone.</p></div>
            ${newPinFields()}
            <div class="note-box">${icon('shield-check')}
                <div><b>Avoid easy PINs</b><ul><li>Digits in order, like 12345 or 54321</li>
                    <li>The same digit, like 11111</li><li>Part of your birth date or mobile number</li></ul></div></div>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" id="setPinBtn" data-act="open-pin-submit">Open my wallet</button>`
    });

    // Sign-up done: the wallet is live straight away (like the IDCOL journey), with a ৳0 balance.
    // "You're all set!" opens over the PIN screen, as in the Figma; the wallet shows only after Done.
    function finishOpen() {
        ['front', 'back'].forEach(k => { if (S.open[k]) URL.revokeObjectURL(S.open[k].url); S.open[k] = null; });   // photos are handed over, not kept
        S.wallet = 'active';
        S.balance = 0;
        S.txns = [];
        S.hideBalance = true;
        S.pinTries = 0;
        S.merchant.mobile = S.open.number;
        S.notes = [welcomeNote()];
        openSheet(`
            <div class="status" style="padding:14px 0 4px">
                <div class="status-ic">${icon('check')}</div>
                <h2>You're all set!</h2>
                <p>Your Easy Wallet is live. Add money and pay your ZCOMMERZ bills in just a few taps.</p>
            </div>
            <button type="button" class="btn btn-primary block" style="margin-top:20px" data-act="all-set-done">Done</button>`,
            { dismissible: false });
    }

    // Prototype NID reading: a short wait, then the details show
    function readNid() {
        S.open.ocr = 'reading';
        setTimeout(() => {
            if (S.open.ocr !== 'reading') return;
            S.open.ocr = 'done';
            if (view() === 'open-nid-review') render();
        }, 1200);
    }

    // Resend countdown for the number code
    function tickResend(src = S.open) {
        clearInterval(S._resendIv);
        const upd = () => {
            const btn = $('resendBtn'), label = $('resendT');
            if (!btn) { clearInterval(S._resendIv); return; }
            const left = Math.ceil((src.resendAt - Date.now()) / 1000);
            btn.disabled = left > 0;
            label.textContent = left > 0 ? 'in 00:' + String(left).padStart(2, '0') : '';
            if (left <= 0) clearInterval(S._resendIv);
        };
        upd();
        S._resendIv = setInterval(upd, 1000);
    }

    // --- Add money ---
    VIEWS.add = () => ({
        title: 'Add money', back: true,
        body: `<div class="stack">
            <div class="balance-strip"><span>${IC.wallet}Current balance</span><b>${tk(S.balance)}</b></div>
            <div class="card amount-box">
                <label for="amount">How much do you want to add?</label>
                <div><span class="amount-field"><span>৳</span>
                    <input id="amount" inputmode="numeric" autocomplete="off" placeholder="0" value="${esc(S.add.amount)}"></span></div>
                <div class="chips">${[500, 1000, 2000, 5000].map(v =>
                    `<button type="button" class="chip${String(v) === S.add.amount ? ' on' : ''}" data-act="chip" data-v="${v}">${tk0(v)}</button>`).join('')}</div>
                ${errorLine('amountMsg', true)}
                <div class="limit-note">Limit ${tk0(ADD_MIN)} to ${tk0(ADD_MAX)} per transaction</div>
            </div>
            <div>
                <h2 class="section-title" id="srcLabel">Add from</h2>
                <div class="choices" role="radiogroup" aria-labelledby="srcLabel">
                    ${Object.entries(SOURCES).map(([k, s]) => choice('src', k, s.label, s.sub, IC[s.icon], S.add.source === k)).join('')}
                </div>
                ${errorLine('srcMsg')}
            </div>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" data-act="add-continue">Continue</button>`
    });

    // --- NPSB Transfer, as in the CASHBABA Figma "Transfer Money - BANK" (section 56024:5306, types screen 56486:1727):
    // Transfer → NPSB Transfer (Bank · MFS · Card · PSP, + Manage Beneficiary) → account number (+ beneficiaries)
    // → Select <provider> → amount (save as beneficiary) → confirm with note + PIN → success popup.
    // Add Beneficiary: account number → Select <provider> → name + PIN → "Beneficiary added" popup.
    // The Figma draws the Bank path (its later screens are titled "MFS Transfer-NPSB"), so MFS, Card and PSP
    // reuse the same screens. Assumption: their field labels and provider lists until Easy Wallet confirms them.
    const NPSB_TYPES = {
        bank: { name: 'Bank', ic: IC.bank, field: 'Bank Account Number', hint: 'Enter 8-18 digits numeric Bank Account Number',
            pick: 'Select Bank', list: BANK_LIST, sample: '0356788080804' },
        mfs: { name: 'MFS', ic: IC.mfs, field: 'MFS Account Number', hint: 'Enter 11 digits MFS account number',
            pick: 'Select MFS', list: ['bKash', 'Nagad', 'Rocket', 'Upay'], sample: '01700000000' },
        card: { name: 'Card', ic: IC.card, field: 'Card Number', hint: 'Enter 16 digits card number',
            pick: 'Select Card Issuer', list: BANK_LIST, sample: '123456XXXXXX7890' },
        psp: { name: 'PSP', ic: IC.wallet, field: 'PSP Account Number', hint: 'Enter PSP account number',
            pick: 'Select PSP', list: ['iPay', 'Pathao Pay'], sample: '01700000000' }
    };
    const npsbType = k => NPSB_TYPES[k] || NPSB_TYPES.bank;
    const NPSB_CHARGE = 10;               // assumption until Easy Wallet confirms the NPSB charge
    const npsbFresh = (type = 'bank') => ({ type, acct: '', bank: '', name: '', amount: '', save: false, note: '', fromBen: false });
    const benFresh = (type = 'bank') => ({ type, acct: '', bank: '', name: '' });
    // 0161234567890 → 0161xxxxx xxxx90, the way the Figma shows a saved account
    const maskAcct = a => { a = String(a).replace(/\s/g, ''); return a.length > 6 ? a.slice(0, 4) + 'xxxxx xxxx' + a.slice(-2) : a; };
    const bankLogo = (type = 'bank') => `<span class="bank-logo">${npsbType(type).ic}</span>`;

    // Floating-label field ("Bank Account Number", "Beneficiary Name") with an optional go button
    const ffield = (id, label, value, { numeric = false, go = '' } = {}) => `<div class="ff${go && value ? ' has' : ''}">
        <label for="${id}">${label}</label>
        <input id="${id}" ${numeric ? 'inputmode="numeric" maxlength="18"' : ''} autocomplete="off" value="${esc(value)}">
        ${go ? `<button type="button" class="ff-go" data-act="${go}" aria-label="Continue">${icon('arrow-right')}</button>` : ''}</div>`;
    // The PIN line: lock, masked PIN, show/hide
    const pinLine = id => `<div class="pin-line"><span class="pl-lock">${icon('lock')}</span>
        <input id="${id}" type="password" inputmode="numeric" maxlength="5" autocomplete="off" placeholder="Enter PIN" aria-label="Wallet PIN">
        <button type="button" class="pl-eye" data-act="pin-eye" data-for="${id}" aria-label="Show PIN">${icon('eye-off')}</button></div>`;
    // Receiver: the saved name (if any) on top, then the real bank and the account, so the sender can check the bank
    const last2 = a => String(a).replace(/\D/g, '').slice(-2);
    const receiverFor = n => receiverBox(n.name || n.bank,
        (n.name ? n.bank + ' · ' : '') + (n.fromBen ? '••••' + last2(n.acct) : n.acct), n.type);
    const fmtAmt = v => v ? Number(v).toLocaleString('en-IN') : '';
    const amtWidth = shown => (Math.max(1, shown.length) + 0.3) + 'ch';   // room for the digits (or the "0" placeholder)
    const receiverBox = (title, sub, type) => `<div class="rcv">${bankLogo(type)}<div class="rcv-text">${title ? `<b>${esc(title)}</b>` : ''}
        <span class="${title ? '' : 'strong'}">${esc(sub)}</span></div></div>`;

    // NPSB Transfer: a page (as in the Figma) to pick what the money goes to. Back always goes one step back.
    VIEWS['npsb-types'] = () => ({
        title: 'NPSB Transfer', back: true,
        body: `<div class="stack">
            <div class="type-list">${Object.entries(NPSB_TYPES).map(([k, t]) => `
                <button type="button" class="type-row" data-act="npsb-type" data-type="${k}">
                    <span class="type-ic">${t.ic}</span><b>${t.name}</b>${icon('chevron-right')}</button>`).join('')}</div>
            <div>
                <h2 class="section-title">Manage Accounts</h2>
                <p class="section-sub">Manage your saved accounts for quick access.</p>
                <button type="button" class="manage-row" data-act="manage-beneficiary">
                    <span class="manage-ic">${icon('users')}</span>
                    <span class="c-text"><b>Manage Beneficiary</b><span>Add or remove contacts for quick transfers</span></span>
                    ${icon('chevron-right')}</button>
            </div>
        </div>`
    });

    VIEWS.npsb = () => {
        const typing = !!S.npsb.acct, T = npsbType(S.npsb.type);
        const bens = Object.entries(BANKS).filter(([, b]) => (b.type || 'bank') === S.npsb.type);
        return {
            title: `${T.name} Transfer-NPSB`, back: true,
            body: `<div class="stack">
                <div>${ffield('npsbAcct', T.field, S.npsb.acct, { numeric: S.npsb.type !== 'card', go: 'npsb-account' })}
                    <p class="field-hint">${T.hint}</p></div>
                <div id="npsbBens"${typing ? ' hidden' : ''}>
                    ${bens.length ? `<h2 class="section-title muted">Beneficiary ${T.name}</h2>
                    <div class="ben-list">${bens.map(([k, b]) => `
                        <button type="button" class="ben-row" data-act="npsb-ben" data-k="${k}">
                            ${bankLogo(b.type)}<span class="c-text"><b>${esc(b.name)}</b><span>${esc(b.acct)}</span></span>
                            ${icon('chevron-right')}</button>`).join('')}</div>` : ''}
                    <button type="button" class="btn btn-soft block" data-act="add-beneficiary">${icon('users')}Add Beneficiary</button>
                </div>
            </div>`
        };
    };

    // Select Bank: for a transfer, or for a new beneficiary
    function bankSheet(forWhat) {
        const type = forWhat === 'ben' ? S.ben.type : S.npsb.type, T = npsbType(type);
        const noun = T.pick.replace(/^Select /, '');
        openSheet(`${sheetHead(`<h3>${T.pick}</h3>`)}
            <div class="search-box">${icon('search')}<input id="bankSearch" class="input" placeholder="Search ${noun.toLowerCase()}" autocomplete="off"></div>
            <p class="sheet-sub">${T.pick} to add for transfer</p>
            <div class="bank-list" id="bankList">${T.list.map(b => `
                <button type="button" class="bank-row" data-act="pick-bank" data-for="${forWhat}" data-bank="${esc(b)}">
                    ${bankLogo(type)}<b>${esc(b)}</b>${icon('chevron-right')}</button>`).join('')}</div>`, {
            onMount: d => {
                const box = d.querySelector('#bankSearch');
                box.addEventListener('input', () => {
                    const q = box.value.trim().toLowerCase();
                    d.querySelectorAll('.bank-row').forEach(r => { r.hidden = q && !r.dataset.bank.toLowerCase().includes(q); });
                });
            }
        });
    }

    VIEWS['npsb-amount'] = () => {
        const n = S.npsb, T = npsbType(n.type);
        return {
            title: `${T.name} Transfer-NPSB`, back: true,
            body: `<div class="stack">
                <div><span class="mini-label">Receiver</span>${receiverFor(n)}</div>
                <div class="card amt-card">
                    <div class="amt-pick">
                        <label class="amt-label" for="amount">Enter amount</label>
                        <div class="amt-big${n.amount ? '' : ' is-empty'}"><span>৳</span><input id="amount" inputmode="numeric" autocomplete="off" placeholder="0"
                            style="width:${amtWidth(fmtAmt(n.amount))}" value="${esc(fmtAmt(n.amount))}"></div>
                        <div class="achips">${[1000, 2000, 5000, 10000].map(v =>
                            `<button type="button" class="chip${String(v) === n.amount ? ' on' : ''}" data-act="chip" data-v="${v}">৳${Number(v).toLocaleString('en-IN')}</button>`).join('')}</div>
                    </div>
                    <div class="amt-meta">
                        <div><span>NPSB charge</span><b>${tk(NPSB_CHARGE)}</b></div>
                        <div class="total"><span>Total</span><b id="npsbTotal">${tk((Number(n.amount) || 0) + NPSB_CHARGE)}</b></div>
                        <div><span>Available balance</span><b>${tk(S.balance)}</b></div>
                    </div>
                </div>
                ${n.fromBen ? '' : `<div class="card save-card"><label class="check"><input type="checkbox" id="npsbSave"${n.save ? ' checked' : ''}><span class="box">${icon('check')}</span>
                    <span>Save ${T.name} as beneficiary</span></label>
                    ${n.save ? ffield('npsbName', 'Beneficiary Name', n.name) : ''}</div>`}
            </div>`,
            foot: `<button type="button" class="btn btn-primary block" data-act="npsb-proceed">Proceed</button>`
        };
    };

    VIEWS['npsb-confirm'] = () => {
        const n = S.npsb, amt = Number(n.amount) || 0, T = npsbType(n.type);
        return {
            title: `${T.name} Transfer-NPSB`, back: true,
            body: `<div class="stack">
                <div><span class="mini-label">Receiver</span>${receiverFor(n)}</div>
                <div class="card amt-sum"><span class="mini-label">Amount</span>
                    <div class="amt-line"><b>${tk(amt)}</b><span>৳${amt.toLocaleString('en-IN')}</span><span>+৳${NPSB_CHARGE}(Charge)</span></div></div>
                <div class="card form-card">
                    <input id="npsbNote" class="line-input" placeholder="Note (optional)" autocomplete="off" value="${esc(n.note)}" aria-label="Note">
                    ${pinLine('npsbPin')}
                </div>
            </div>`,
            foot: `<button type="button" class="btn btn-primary block" data-act="npsb-submit">Submit</button>`
        };
    };

    // Add Beneficiary: the account number first, then the bank, then the name and PIN
    VIEWS['ben-add'] = () => ({
        title: 'Add Beneficiary', back: true,
        body: `<div>${ffield('benAcct', npsbType(S.ben.type).field, S.ben.acct, { numeric: S.ben.type !== 'card', go: 'ben-account' })}
            <p class="field-hint">${npsbType(S.ben.type).hint}</p></div>`
    });
    VIEWS['ben-name'] = () => ({
        title: 'Add Beneficiary', back: true,
        body: `<div class="stack">
            ${receiverBox(S.ben.bank, maskAcct(S.ben.acct), S.ben.type)}
            <div class="card form-card">${ffield('benName', 'Beneficiary Name', S.ben.name)}${pinLine('benPin')}</div>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" data-act="ben-submit">Submit</button>`
    });

    // Success popups (a card in the middle, over the screen), as in the Figma
    const BURST = `<svg class="burst" viewBox="0 0 88 88" aria-hidden="true">
        <g stroke="#bbf7d0" stroke-width="3" stroke-linecap="round">
            <path d="M44 4v8M44 76v8M4 44h8M76 44h8M15.7 15.7l5.7 5.7M66.6 66.6l5.7 5.7M15.7 72.3l5.7-5.7M66.6 21.4l5.7-5.7"/></g>
        <circle cx="44" cy="44" r="27" fill="#dcfce7"/><circle cx="44" cy="44" r="19" fill="#22a35a"/>
        <path d="M35.5 44.5l6 6 11-12" fill="none" stroke="#fff" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

    function npsbDonePopup(t) {
        openSheet(`${BURST}<h2 class="ok-title">${npsbType(t.type).name} Transfer-NPSB<br>Successful</h2>
            ${receiverBox(t.to, t.acct, t.type)}
            <div class="res-amt"><span class="mini-label">Amount</span>
                <div class="amt-line"><b>${tk(t.amount)}</b><span>৳${t.amount.toLocaleString('en-IN')}</span><span>+৳${t.charge}(Charge)</span></div></div>
            <div class="res-grid">
                <div><span class="mini-label">Time</span><b>${esc(t.when)}</b></div>
                <div><span class="mini-label">Transaction ID</span><b class="copy-v">${esc(t.id)}
                    <button type="button" data-act="copy" data-v="${esc(t.id)}" aria-label="Copy transaction ID">${icon('copy')}</button></b></div>
                <div><span class="mini-label">New Balance</span><b class="copy-v"><span id="newBal" data-v="${esc(tk(S.balance))}">৳*******</span>
                    <button type="button" data-act="nb-eye" aria-label="Show new balance">${icon('eye-off')}</button></b></div>
                <div><span class="mini-label">Receipt</span><button type="button" class="link-btn" data-act="share-receipt">${icon('share')}Share</button></div>
            </div>
            <button type="button" class="btn btn-soft block" data-act="npsb-ok">Okay</button>`, { dismissible: false, modal: true });
    }

    function benDonePopup(b) {
        openSheet(`${BURST}<h2 class="ok-title">Beneficiary added<br>Successfully</h2>
            ${receiverBox(b.name, b.acct, b.type)}
            <button type="button" class="btn btn-soft block" data-act="ben-ok">Okay</button>`, { dismissible: false, modal: true });
    }

    // --- Notifications (bell on the home) ---
    VIEWS.notes = () => ({
        title: 'Notifications', back: true,
        headRight: unreadCount() ? `<button type="button" class="hd-action" data-act="notes-read">${icon('check-check')}Mark all read</button>` : '',
        body: S.notes.length ? `<div class="note-list">${S.notes.map((n, i) => `
            <button type="button" class="note-row${n.unread ? ' unread' : ''}" data-act="note-open" data-i="${i}">
                <span class="ic-badge sm ${n.tone}">${icon(n.ic)}</span>
                <span class="note-text"><b>${esc(n.title)}</b><span>${esc(n.text)}</span><small>${esc(n.when)}</small></span>
                ${n.unread ? '<span class="note-dot" aria-label="Unread"></span>' : ''}
            </button>`).join('')}</div>`
            : `<div class="card"><div class="empty"><span class="ic-badge slate">${icon('bell')}</span>No notifications yet.</div></div>`
    });

    // --- Profile (tap the avatar): who the wallet belongs to, and changing the PIN ---
    VIEWS.profile = () => ({
        title: 'Profile', back: true,
        body: `<div class="stack">
            <div class="card profile-card">
                <span class="profile-avatar">${esc(initials(S.merchant.store))}</span>
                <b>${esc(S.merchant.store)}</b>
                <span>${esc(S.merchant.owner)}</span>
            </div>
            <div class="rows">
                <div class="row"><span class="k">Wallet number</span><span class="v">+88 ${esc(S.merchant.mobile)}</span></div>
                <div class="row"><span class="k">Status</span><span class="v"><span class="pill success"><span class="dot"></span>Active</span></span></div>
            </div>
            <div>
                <h2 class="section-title">Security</h2>
                <div class="ben-list">
                <button type="button" class="ben-row" data-act="change-pin">
                    <span class="c-ic">${icon('lock-keyhole')}</span>
                    <span class="c-text"><b>Change PIN</b><span>Choose a new PIN</span></span>
                    ${icon('chevron-right')}</button>
                </div>
            </div>
            <button type="button" class="logout-row" data-act="logout">${icon('log-out')}Log out</button>
        </div>`
    });

    // --- Set PIN landing (only while no PIN is set): "Your wallet is ready" → Set Your PIN → code → PIN screen ---
    VIEWS.landing = () => ({
        title: 'Easy Wallet',
        body: `<div class="stack">
            <div class="wallet ready-card"><img class="wallet-mark" src="assets/images/cashbaba-icon.svg" alt="">
                <div class="ready-row"><span class="ready-ic">${IC.wallet}</span>
                    <div><h2>Your wallet is ready</h2><p>We'll send a code to <b>+88 ${esc(S.merchant.mobile)}</b>, then you set your PIN.</p></div></div>
                <button type="button" class="ready-btn" data-act="landing-set-pin">${icon('lock')}Set your PIN</button>
            </div>
        </div>`
    });

    // --- First time in the wallet: a code to the wallet number first, then the PIN (web SDK: OTP before PIN) ---
    VIEWS['first-otp'] = () => ({
        title: 'Set wallet PIN', back: true, progress: 1, steps: 2,
        body: `<div class="stack">
            <div class="step-head"><span class="ic-badge head-ic">${IC.phone}</span><h2>Verify your phone</h2>
                <p>Enter the code we sent to <b>+88 ${esc(S.merchant.mobile)}</b></p></div>
            ${codeField('firstOtp', S.merchant.mobile, { resendAct: 'first-otp-resend', showTo: false })}
            <p class="secure">${icon('shield-check')}We check it's you before you set a PIN.</p>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" data-act="first-otp-verify">Verify</button>`
    });

    // --- First time in the wallet: set the PIN (after the code is verified) ---
    VIEWS['first-pin'] = () => ({
        title: 'Set wallet PIN', back: true, progress: 2, steps: 2,
        body: `<div class="stack">
            <div class="step-head"><span class="ic-badge head-ic">${icon('lock-keyhole')}</span><h2>Set your wallet PIN</h2>
                <p>You'll use it to log in and approve every payment.</p></div>
            ${newPinFields()}
            <div class="note-box">${icon('info')}
                <div><b>Avoid easy PINs</b><ul><li>Digits in order, like 12345 or 54321</li>
                    <li>The same digit, like 11111</li><li>Part of your birth date or mobile number</li></ul></div></div>
            <p class="secure">${icon('shield-check')}Never share your PIN, not even with Easy Wallet staff.</p>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" id="setPinBtn" data-act="first-pin-submit">Set PIN</button>`
    });

    // --- Log in with the wallet PIN (a wallet that already has one) ---
    VIEWS.login = () => ({
        title: 'Easy Wallet',
        body: `<div class="stack">
            ${S.loginNote ? `<div class="toast">${icon('circle-check')}<span>${esc(S.loginNote)}</span></div>` : ''}
            <div class="step-head center"><span class="login-logo">${logo}</span><h2>${S.loginNote ? 'Log in to your wallet' : 'Welcome back'}</h2>
                <p>Log in to your Easy Wallet with your PIN.</p></div>
            <div class="card pin-card">
                <div class="field"><label>Wallet number</label><div class="input ro">+88 ${esc(S.merchant.mobile)}</div></div>
                <div class="pin-field">
                    <div class="pin-label-row"><span class="pin-label" id="loginPinLabel">Wallet PIN</span><span class="pin-hint">5 digits</span></div>
                    ${pinBoxes('loginPin', 'loginPinLabel')}</div>
            </div>
            <div class="center-link"><button type="button" class="btn-text" data-act="reset-pin">Forgot PIN?</button></div>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" data-act="login">Log in</button>`
    });

    // --- Change PIN: current PIN, then the new one twice ---
    VIEWS['change-pin'] = () => ({
        title: 'Change PIN', back: true,
        body: `<div class="stack">
            <div class="step-head"><h2>Change your PIN</h2><p>Enter your current PIN, then choose a new 5-digit PIN.</p></div>
            <div class="card pin-card"><div class="pin-field">
                <div class="pin-label-row"><span class="pin-label" id="curPinLabel">Current PIN</span><span class="pin-hint">5 digits</span></div>
                ${pinBoxes('curPin', 'curPinLabel')}</div></div>
            ${newPinFields(true)}
            <div class="note-box">${icon('shield-check')}
                <div><b>Avoid easy PINs</b><ul><li>Digits in order, like 12345 or 54321</li>
                    <li>The same digit, like 11111</li><li>Part of your birth date or mobile number</li></ul></div></div>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" data-act="change-pin-submit">Change PIN</button>`
    });

    VIEWS.gateway = () => {
        const paying = S.gatewayFor === 'pay';
        return {
            title: 'SSLCOMMERZ', center: true,
            body: `<div class="status">
                <div class="spinner" role="status" aria-label="Loading"></div>
                <h2>Opening SSLCOMMERZ</h2>
                <div class="big">${tk(paying ? S.due.amount : Number(S.add.amount))}</div>
                <p>Finish paying on the secure SSLCOMMERZ page. Please don't close this window.</p>
            </div>`,
            foot: `<button type="button" class="btn btn-outline block" data-act="cancel-gateway">Cancel</button>
                <div class="secure">${icon('shield-check')}Secure payment · PCI-DSS certified gateway</div>`
        };
    };

    VIEWS['add-success'] = () => {
        const a = S.lastAdd;
        return {
            title: 'Add money',
            body: `<div class="stack">
                <div class="status" style="padding-top:12px">
                    <div class="status-ic">${icon('check')}</div>
                    <h2>Money added</h2>
                    <div class="big">${tk(a.amount)}</div>
                    <p>From ${esc(SOURCES[a.source].label.toLowerCase())}</p>
                </div>
                <div class="rows">
                    ${copyRow('Transaction ID', a.id)}
                    <div class="row"><span class="k">Added from</span><span class="v">${esc(SOURCES[a.source].label)} · SSLCOMMERZ</span></div>
                    <div class="row"><span class="k">Time</span><span class="v">${esc(a.when)}</span></div>
                    <div class="row"><span class="k">New balance</span><span class="v">${tk(S.balance)}</span></div>
                </div>
            </div>`,
            foot: `<div class="btn-row">
                <button type="button" class="btn btn-outline" data-act="home">Back to wallet</button>
                ${S.due.paid ? '' : '<button type="button" class="btn btn-primary" data-act="pay">Pay bill</button>'}</div>`
        };
    };

    // --- Pay a bill ---
    VIEWS.pay = () => ({
        title: 'Payment summary', back: true,
        body: `<div class="stack">
            <div class="card">
                <div class="bill-top" style="margin-bottom:14px"><span class="ic-badge sm green">${IC.payBill}</span>
                    <div class="bill-text"><b>${esc(S.due.title)}</b><span>${esc(S.due.sub)}</span></div>
                    <span class="pill warn"><span class="dot"></span>Due</span></div>
                <div class="rows">
                    ${S.due.items.map(([k, v]) => `<div class="row"><span class="k">${esc(k)}</span><span class="v">${tk(v)}</span></div>`).join('')}
                    <div class="row total"><span class="k">Total</span><span class="v">${tk(S.due.amount)}</span></div>
                </div>
            </div>
            <div>
                <h2 class="section-title" id="payLabel">Pay with</h2>
                <div class="choices" role="radiogroup" aria-labelledby="payLabel">
                    ${walletChoice()}
                    ${choice('pm', 'gateway', 'Card or mobile banking', 'bKash, Nagad, Rocket, cards · via SSLCOMMERZ', IC.card, S.payMethod === 'gateway')}
                </div>
                ${errorLine('pmMsg')}
            </div>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" data-act="pay-submit">Pay ${tk(S.due.amount)}</button>
            <div class="secure">${icon('shield-check')}Secure payment · PCI-DSS certified gateway</div>`
    });

    function walletChoice() {
        const short = S.due.amount - S.balance;
        const extra = (tone, text, btn) => `<div class="choice-extra ${tone}"><span>${text}</span>${btn || ''}</div>`;
        const smallBtn = (act, label) => `<button type="button" class="btn btn-outline btn-sm" data-act="${act}">${label}</button>`;
        let sub, ex = '', disabled = true;
        if (S.wallet === 'active' && short <= 0) {
            sub = `Balance ${tk(S.balance)} · ${tk(-short)} left after`; disabled = false;
        } else if (S.wallet === 'active') {
            sub = `Balance ${tk(S.balance)}`;
            ex = extra('warn', `You need ${tk(short)} more.`, smallBtn('add', icon('plus') + 'Add money'));
        } else if (S.wallet === 'in_review') {
            sub = 'In review';
            ex = extra('info', 'You can pay with the wallet once it\'s approved.');
        } else if (S.wallet === 'pin_pending') {
            sub = 'PIN not set yet';
            ex = extra('info', 'Set your PIN to pay with the wallet.', smallBtn('set-pin', 'Set PIN'));
        } else if (S.wallet === 'paused') {
            sub = 'Paused for now';
            ex = extra('info', 'Please pay with card or mobile banking.');
        } else if (S.wallet === 'locked') {
            sub = 'Wallet locked';
            ex = extra('info', 'Reset your PIN to unlock the wallet.', smallBtn('reset-pin', 'Reset PIN'));
        } else {
            sub = 'Not set up';
            ex = extra('info', 'Set up Easy Wallet in Payments to pay with your PIN.', smallBtn('setup', 'Set up'));
        }
        return `<div class="choice-wrap${ex ? ' has-extra' : ''}">
            ${choice('pm', 'wallet', 'Easy Wallet', sub, logo, S.payMethod === 'wallet', disabled)}${ex}</div>`;
    }

    VIEWS.processing = () => ({
        title: S.proc.bar, center: true,
        body: `<div class="stack"><div class="status">
                <div class="spinner" role="status" aria-label="Processing"></div>
                <h2>${esc(S.proc.title)}</h2>
                <div class="big">${tk(S.proc.amount)}</div>
                <p>${esc(S.proc.sub)}</p></div>
            <div class="note-box">${icon('info')}<span>Please don't close or refresh this window.</span></div></div>`
    });

    function payRows(p, status) {
        return `<div class="rows">
            ${copyRow('Transaction ID', p.id)}
            <div class="row"><span class="k">Paid to</span><span class="v">ZCOMMERZ</span></div>
            <div class="row"><span class="k">For</span><span class="v">${esc(S.due.items[0][0])}</span></div>
            <div class="row"><span class="k">Paid with</span><span class="v">${p.method === 'wallet' ? 'Easy Wallet' : 'Card or mobile banking'}</span></div>
            <div class="row"><span class="k">Time</span><span class="v">${esc(p.when)}</span></div>
            ${status ? `<div class="row"><span class="k">Status</span><span class="v">${status}</span></div>` : ''}
            ${p.method === 'wallet' && !status ? `<div class="row"><span class="k">Balance left</span><span class="v">${tk(S.balance)}</span></div>` : ''}
        </div>`;
    }

    const result = (ic, tone, title, text, status, foot) => () => ({
        title: 'Payment',
        body: `<div class="stack">
            <div class="status" style="padding-top:12px">
                <div class="status-ic ${tone}">${icon(ic)}</div>
                <h2>${title}</h2><div class="big">${tk(S.lastPay.amount)}</div><p>${text()}</p>
            </div>${payRows(S.lastPay, status)}</div>`,
        foot: `<div class="btn-row">${foot}</div>`
    });

    VIEWS['pay-success'] = result('check', '', 'Payment successful',
        () => S.lastPay.method === 'wallet' ? 'Paid from Easy Wallet' : 'Paid via SSLCOMMERZ', '',
        `<button type="button" class="btn btn-outline" data-act="receipt">${icon('download')}Receipt</button>
         <button type="button" class="btn btn-primary" data-act="home-paid">Done</button>`);

    VIEWS['pay-pending'] = result('clock', 'warn', 'Checking your payment',
        () => 'The gateway hasn\'t confirmed it yet. We\'ll let you know. Please don\'t pay again.',
        '<span class="pill warn"><span class="dot"></span>Checking</span>',
        `<button type="button" class="btn btn-outline" data-act="home">Back to wallet</button>
         <button type="button" class="btn btn-primary" data-act="recheck">Check again</button>`);

    VIEWS['pay-failed'] = result('x', 'danger', 'Payment failed',
        () => 'No money was taken. If any amount was cut, it will be returned on its own.',
        '<span class="pill danger"><span class="dot"></span>Failed</span>',
        `<button type="button" class="btn btn-outline" data-act="home">Back to wallet</button>
         <button type="button" class="btn btn-primary" data-act="retry">Try again</button>`);

    // ---------- PIN input ----------
    // Five boxes: digits only, auto-advance, backspace goes back, paste fills.
    function wirePin(box, onChange) {
        const inputs = [...box.querySelectorAll('input')];
        const value = () => inputs.map(i => i.value).join('');
        const sync = () => { inputs.forEach(i => i.classList.toggle('filled', !!i.value)); onChange(value()); };
        inputs.forEach((inp, idx) => {
            inp.addEventListener('input', () => {
                inp.value = inp.value.replace(/\D/g, '').slice(-1);
                if (inp.value && idx < inputs.length - 1) inputs[idx + 1].focus();
                sync();
            });
            inp.addEventListener('keydown', e => {
                if (e.key === 'Backspace' && !inp.value && idx > 0) { inputs[idx - 1].value = ''; inputs[idx - 1].focus(); sync(); }
                if (e.key === 'ArrowLeft' && idx > 0) inputs[idx - 1].focus();
                if (e.key === 'ArrowRight' && idx < inputs.length - 1) inputs[idx + 1].focus();
            });
            inp.addEventListener('paste', e => {
                const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, inputs.length).split('');
                if (!digits.length) return;
                e.preventDefault();
                inputs.forEach((i, n) => { i.value = digits[n] || ''; });
                inputs[Math.min(digits.length, inputs.length - 1)].focus();
                sync();
            });
        });
        return {
            value,
            clear() { inputs.forEach(i => { i.value = ''; i.classList.remove('filled'); }); inputs[0].focus(); },
            focus() { inputs[0].focus(); }
        };
    }

    function setMsg(id, text) {
        const el = $(id);
        if (!el) return;
        el.hidden = !text;
        el.innerHTML = text ? icon('circle-alert') + '<span>' + esc(text) + '</span>' : '';
        icons();
    }

    // ---------- bottom sheets (inside the frame) ----------
    let sheetEl = null;
    function openSheet(html, { dismissible = true, onMount, modal = false } = {}) {
        closeSheet();
        sheetEl = document.createElement('div');
        sheetEl.className = 'sheet-backdrop' + (modal ? ' is-modal' : '');
        sheetEl.innerHTML = modal
            ? `<div class="sheet modal-card" role="dialog" aria-modal="true">${html}</div>`
            : `<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-grab"></div>${html}</div>`;
        if (dismissible) sheetEl.addEventListener('click', e => { if (e.target === sheetEl) closeSheet(); });
        sheetEl.dataset.dismissible = dismissible ? '1' : '';
        document.querySelector('.frame').appendChild(sheetEl);
        icons();
        if (onMount) onMount(sheetEl);
    }
    function closeSheet() { if (sheetEl) { sheetEl.remove(); sheetEl = null; } S._payPin = null; }
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheetEl && sheetEl.dataset.dismissible) closeSheet(); });

    const sheetHead = title => `<div class="sheet-head">${title}
        <button type="button" class="sheet-close" data-act="close-sheet" aria-label="Close">${icon('x')}</button></div>`;

    function walletActiveSheet() {
        const reset = S.pinMode === 'reset';
        openSheet(`
            <div class="status" style="padding:10px 0 4px">
                <div class="status-ic">${icon('check')}</div>
                <h2>${reset ? 'New PIN is set' : 'Your wallet is active'}</h2>
                <p>${reset ? 'Your wallet is unlocked. Use the new PIN for your next payment.'
                    : 'Add money, then pay your ZCOMMERZ bills with just your PIN.'}</p>
            </div>
            <div class="stack" style="margin-top:18px;gap:4px">
                <button type="button" class="btn btn-primary block" data-act="${reset ? 'home' : 'add'}">${reset ? 'Go to wallet' : 'Add money'}</button>
                ${reset ? '' : '<button type="button" class="btn-text" data-act="home">Go to wallet</button>'}
            </div>`, { dismissible: false });
    }

    function addConfirmSheet() {
        const amt = Number(S.add.amount);
        openSheet(`${sheetHead('<h3>Confirm</h3>')}
            <div class="stack">
                <div class="rows">
                    <div class="row"><span class="k">Amount</span><span class="v">${tk(amt)}</span></div>
                    <div class="row"><span class="k">Add from</span><span class="v">${esc(SOURCES[S.add.source].label)} · SSLCOMMERZ</span></div>
                    <div class="row"><span class="k">Charge</span><span class="v">Shown on the gateway, if any</span></div>
                    <div class="row"><span class="k">Balance after</span><span class="v">${tk(S.balance + amt)}</span></div>
                </div>
                <div class="note-box">${icon('info')}<span>Next, the SSLCOMMERZ page opens to finish the payment.</span></div>
                <button type="button" class="btn btn-primary block" data-act="add-confirm">Add ${tk(amt)}</button>
            </div>`);
    }

    // ctx: { amount, to, kind: 'pay' | 'transfer', onApproved }
    function pinSheet(ctx) {
        S.pinTries = 0;
        S._pinCtx = ctx;
        openSheet(`${sheetHead(`<span class="brand-line">${logo}Easy Wallet</span>`)}
            <div class="stack">
                <div class="step-head center"><h2 id="payPinLabel">Enter your wallet PIN</h2>
                    <p>${ctx.kind === 'beneficiary' ? esc(ctx.text) : `Approve ${tk(ctx.amount)} to ${esc(ctx.to)}`}</p></div>
                <div>${pinBoxes('payPin', 'payPinLabel', true)}${errorLine('payPinMsg', true)}</div>
                <button type="button" class="btn btn-primary block" id="payPinBtn" data-act="pin-approve">${{ transfer: 'Approve transfer', beneficiary: 'Save beneficiary' }[ctx.kind] || 'Approve payment'}</button>
                <div style="text-align:center;margin-top:-8px"><button type="button" class="btn-text" data-act="reset-pin">Forgot PIN?</button></div>
                <div class="secure">${icon('lock')}ZCOMMERZ never sees your PIN</div>
            </div>`, {
            onMount: d => {
                const pin = wirePin(d.querySelector('#payPin'), v => {
                    d.querySelector('#payPin').classList.remove('error');
                    if (v.length === 5) checkPayPin(pin);   // submits on the 5th digit
                });
                S._payPin = pin;
                pin.focus();
            }
        });
    }

    function checkPayPin(pin) {
        // Prototype rule: a PIN ending in 0 is wrong. The real check happens on Easy Wallet's side.
        if (EDGE && pin.value().endsWith('0')) {
            S.pinTries += 1;
            const left = MAX_PIN_TRIES - S.pinTries;
            if (left <= 0) return lockedSheet();
            $('payPin').classList.add('error');
            setMsg('payPinMsg', `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.`);
            setTimeout(() => pin.clear(), 350);
            return;
        }
        const ctx = S._pinCtx;
        closeSheet();
        ctx.onApproved();
    }

    function lockedSheet() {
        S.wallet = 'locked';
        S.payMethod = '';
        emit('wallet_locked');
        render();
        openSheet(`
            <div class="status" style="padding:10px 0 4px">
                <div class="status-ic danger">${icon('lock')}</div>
                <h2>Wallet locked for now</h2>
                <p>A wrong PIN was entered ${MAX_PIN_TRIES} times, so the wallet was locked to keep your money safe.</p>
            </div>
            <div class="stack" style="margin-top:18px;gap:4px">
                ${S._pinCtx && S._pinCtx.kind !== 'pay'
                    ? '<button type="button" class="btn btn-primary block" data-act="home">Back to wallet</button>'
                    : '<button type="button" class="btn btn-primary block" data-act="pay-by-gateway">Pay with card or mobile banking</button>'}
                <button type="button" class="btn-text" data-act="reset-pin">Reset PIN</button>
            </div>`, { dismissible: false });
    }

    // ---------- flows ----------
    let timer = null;
    const after = (ms, fn) => { clearTimeout(timer); timer = setTimeout(fn, ms); };

    function startPayment(method) {
        S.lastPay = { id: txnId(), amount: S.due.amount, method, when: dateStr(0, true) };
        S.proc = { bar: 'Payment', title: 'Processing payment', amount: S.due.amount, sub: 'From Easy Wallet' };
        if (method === 'gateway') { S.gatewayFor = 'pay'; go('gateway'); }   // Cancel comes back to the summary
        else go('processing', { replace: true });
        after(method === 'gateway' ? 2400 : 1800, finishPayment);
    }

    function finishPayment() {
        if (!['processing', 'gateway'].includes(view())) return;
        const res = PAY_RESULT === 'pending' || PAY_RESULT === 'failed' ? PAY_RESULT : 'success';
        if (res === 'success') settlePayment();
        emit('payment_' + res);
        go('pay-' + res, { replace: true });
    }

    function settlePayment() {
        const p = S.lastPay;
        if (p.method === 'wallet') {
            S.balance -= p.amount;
            S.txns.unshift({ dir: 'out', kind: 'bill', title: 'Paid ZCOMMERZ · ' + S.due.items[0][0], meta: 'Easy Wallet · ' + dateStr(), amount: p.amount });
        }
        S.due.paid = true;
    }

    function finishNpsb() {
        const n = S.npsb, amt = Number(n.amount) || 0;
        S.balance = Math.max(0, S.balance - amt - NPSB_CHARGE);
        if (n.save && !n.fromBen) BANKS['b' + Date.now()] = { type: n.type, bank: n.bank, name: (n.name || '').trim() || n.bank, acct: maskAcct(n.acct) };
        const t = { id: txnId(), type: n.type, amount: amt, charge: NPSB_CHARGE, to: n.name || n.bank, acct: n.fromBen ? n.acct : maskAcct(n.acct),
            bank: n.bank, when: dateStr(0, true) };
        S.txns.unshift({ dir: 'out', kind: 'transfer', title: 'NPSB transfer', meta: n.bank + ' · ' + dateStr(), amount: amt + NPSB_CHARGE });
        notify('arrow-left-right', 'sky', 'NPSB transfer sent', `${tk(amt)} sent to ${t.to} (${n.bank}).`);
        S.lastTransfer = t;
        S.npsb = npsbFresh(n.type);           // the full account number isn't kept
        emit('transfer_sent');
        npsbDonePopup(t);
    }

    // ---------- actions ----------
    const ACTIONS = {
        back,
        home: () => home(),
        noop: () => {},
        'close-sheet': closeSheet,
        // The host's dialog close, shown in this header when the host asks for it
        'host-close': () => post('request', { name: 'dismiss' }),
        // ---- Home ----
        soon: el => soonSheet(el.dataset.name),
        'setup-first': () => openSheet(`${sheetHead('<h3>Set up your wallet first</h3>')}
            <p class="sheet-text">Open or link your Easy Wallet to use this.</p>
            <button type="button" class="btn btn-primary block" data-act="setup">${icon('arrow-up-right')}Set up in Payments</button>`),
        qr: () => soonSheet('QR Payment'),
        'tab-home': () => home(),
        'landing-set-pin': () => { S.firstOtp = { resendAt: Date.now() + 30000 }; go('first-otp'); },
        'first-otp-resend': () => { S.firstOtp.resendAt = Date.now() + 30000; S._fotp.clear(); setMsg('firstOtpMsg', ''); tickResend(S.firstOtp); },
        // Demo: any code counts as valid. The PIN screen replaces this one, so Back from it returns to the wallet card
        'first-otp-verify': () => {
            clearInterval(S._resendIv);
            S._fotp = null;
            go('first-pin', { replace: true });
        },
        'tab-history': () => { closeSheet(); S.stack = ['history']; render(); },
        // Back on the wallet home leaves the wallet: the host decides where to (standalone: browser back)
        exit: () => { if (embedded) post('request', { name: 'close' }); else history.back(); },
        // ---- Open a new wallet ----
        'open-cancel': () => { if (embedded) post('request', { name: 'cancel_open' }); else home(); },
        'open-agree': () => go('open-number'),
        'open-change': () => { clearInterval(S._resendIv); Object.assign(S.open, { confirm: false, editing: true, otpSent: false, pending: '' }); render(); $('openMobile').focus(); },
        'open-keep': () => { clearInterval(S._resendIv); Object.assign(S.open, { editing: false, otpSent: false, pending: '' }); render(); },
        'open-send': () => {
            const v = ($('openMobile').value || '').trim() || '01800000000';   // demo: any number, sample if empty
            Object.assign(S.open, { pending: v, otpSent: true, resendAt: Date.now() + 30000 });
            render();
            S._otp.focus();
        },
        'open-edit-number': () => { clearInterval(S._resendIv); S.open.otpSent = false; render(); $('openMobile').focus(); },
        'open-resend': () => { S.open.resendAt = Date.now() + 30000; S._otp.clear(); tickResend(); },
        'open-verify': () => {
            clearInterval(S._resendIv);
            S._otp = null;
            if (S.open.confirm) { S.open.confirm = false; go('open-nid'); return; }
            Object.assign(S.open, { number: maskNum(S.open.pending), changed: true, editing: false, otpSent: false, pending: '' });
            S._otp = null;
            render();
        },
        'open-use-number': () => {
            if (S.open.editing) return;
            if (S.open.changed || S.open.numberNote === 'verified_now') { go('open-nid'); return; }   // already verified by code
            Object.assign(S.open, { confirm: true, resendAt: Date.now() + 30000 });
            render();
        },
        'open-nid-next': () => go('open-nid-review'),
        'open-details-ok': () => go('open-face'),
        'open-face-start': () => {
            S.open.face = 'checking';
            render();
            clearTimeout(S._faceT);
            S._faceT = setTimeout(() => { if (S.open.face !== 'checking') return; S.open.face = 'done'; if (view() === 'open-face') render(); }, 1800);
        },
        'open-face-retake': () => { S.open.face = 'idle'; render(); },
        'open-to-pin': () => go('open-pin'),
        'open-pin-submit': () => {
            S._pin1 = S._pin2 = null;            // drop the PIN; nothing keeps it
            finishOpen();
        },
        // Embedded, the host closes the sign-up (Dashboard: back to the balance card). Standalone: the wallet.
        'all-set-done': () => {
            post('event', { name: 'wallet_opened', mobile: S.open.number });
            if (embedded) return;
            closeSheet();
            S.stack = ['home'];
            render();
        },
        'toggle-balance': () => { S.hideBalance = !S.hideBalance; render(); },
        // Linking or opening a wallet lives on the host's Payments page; ask the host to go there
        setup: () => {
            closeSheet();
            if (embedded) post('request', { name: 'setup_wallet' }); else location.href = 'payments.html';
        },
        'check-status': el => {
            el.disabled = true;
            el.innerHTML = icon('loader-circle') + 'Checking…';
            icons();
            after(1200, () => { S.wallet = 'pin_pending'; emit('wallet_approved'); home('Your Easy Wallet is approved. Set a PIN to start.'); });
        },
        'cancel-ekyc': () => { clearTimeout(timer); home(); },
        'set-pin': () => { closeSheet(); S.pinMode = 'new'; go('pin-setup'); },
        'reset-pin': () => {
            closeSheet();
            S.pinMode = 'reset';
            go('ekyc');
            after(2200, () => { if (view() === 'ekyc') go('pin-setup', { replace: true }); });
        },
        'set-pin-submit': () => {
            S._pin1 = S._pin2 = null;            // drop the PIN; nothing keeps it
            S.wallet = 'active';
            S.pinTries = 0;
            emit(S.pinMode === 'reset' ? 'pin_reset' : 'wallet_active');
            if (S.pinMode === 'reset') notify('key-round', 'indigo', 'PIN reset', "You set a new wallet PIN. If this wasn't you, contact Easy Wallet.");
            S.stack = ['home'];
            render();
            walletActiveSheet();
        },
        add: () => { closeSheet(); S.add = { amount: '', source: '' }; go('add'); },
        chip: el => { amtModel().amount = el.dataset.v; showAmount($('amount')); syncChips(); setMsg('amountMsg', ''); },
        'add-continue': () => {
            // Demo: no checks. Empty amount → ৳25,000 (enough to pay the bill); no source picked → mobile banking
            if (!Number(S.add.amount)) S.add.amount = '25000';
            if (!S.add.source) S.add.source = 'mfs';
            addConfirmSheet();
        },
        'add-confirm': () => {
            closeSheet();
            S.gatewayFor = 'add';
            go('gateway');
            after(2400, () => {
                if (view() !== 'gateway') return;
                const amt = Number(S.add.amount);
                S.balance += amt;
                S.lastAdd = { id: txnId(), amount: amt, source: S.add.source, when: dateStr(0, true) };
                S.txns.unshift({ dir: 'in', kind: 'add', title: 'Money added', meta: SOURCES[S.add.source].label + ' · ' + dateStr(), amount: amt });
                emit('money_added');
                go('add-success', { replace: true });
            });
        },
        'cancel-gateway': () => { clearTimeout(timer); back(); },
        pay: () => {
            closeSheet();
            if (S.payMethod === 'wallet' && !canPayWithWallet()) S.payMethod = '';
            go('pay');
        },
        'pay-submit': () => {
            const method = S.payMethod || (canPayWithWallet() ? 'wallet' : 'gateway');   // demo: nothing picked still pays
            if (method === 'wallet') {
                pinSheet({ amount: S.due.amount, to: 'ZCOMMERZ', kind: 'pay', onApproved: () => startPayment('wallet') });
            } else startPayment('gateway');
        },
        'pin-approve': () => S._payPin && checkPayPin(S._payPin),
        'pay-by-gateway': () => { closeSheet(); S.payMethod = 'gateway'; if (view() !== 'pay') go('pay'); else render(); },
        recheck: () => { settlePayment(); emit('payment_success'); go('pay-success', { replace: true }); },
        retry: () => { S.payMethod = ''; go('pay', { replace: true }); },
        'home-paid': () => home(S.lastPay.method === 'wallet'
            ? `${tk(S.lastPay.amount)} paid · balance left ${tk(S.balance)}` : `${tk(S.lastPay.amount)} paid via SSLCOMMERZ`),
        'npsb-types': () => go('npsb-types'),
        'npsb-type': el => { S.npsb = npsbFresh(el.dataset.type); go('npsb'); },
        'manage-beneficiary': () => { S.ben = benFresh('bank'); S.benFrom = 'types'; go('ben-add'); },
        // Demo: no checks; an empty account number uses a sample one
        'npsb-account': () => { S.npsb.acct = ($('npsbAcct').value || '').trim() || npsbType(S.npsb.type).sample; S.npsb.fromBen = false; S.npsb.name = ''; S.npsb.save = false; bankSheet('npsb'); },
        'pick-bank': el => {
            closeSheet();
            if (el.dataset.for === 'ben') { S.ben.bank = el.dataset.bank; go('ben-name'); }
            else { S.npsb.bank = el.dataset.bank; go('npsb-amount'); }
        },
        'npsb-ben': el => {
            const b = BANKS[el.dataset.k];
            S.npsb = { ...npsbFresh(b.type || 'bank'), bank: b.bank, name: b.name, acct: b.acct, fromBen: true };
            go('npsb-amount');
        },
        'npsb-proceed': () => { if (!Number(S.npsb.amount)) S.npsb.amount = '5000'; go('npsb-confirm'); },
        'npsb-submit': () => { S.npsb.note = ($('npsbNote').value || ''); finishNpsb(); },   // the PIN isn't kept
        'npsb-ok': () => { closeSheet(); home(`${tk(S.lastTransfer.amount)} sent to ${S.lastTransfer.to}`); },
        'nb-eye': el => {
            const v = $('newBal'), shown = v.textContent !== '৳*******';
            v.textContent = shown ? '৳*******' : v.dataset.v;
            el.innerHTML = icon(shown ? 'eye-off' : 'eye'); icons();
        },
        'share-receipt': el => { el.innerHTML = icon('check') + 'Shared'; icons(); },
        'pin-eye': el => {
            const inp = $(el.dataset.for), show = inp.type === 'password';
            inp.type = show ? 'text' : 'password';
            el.innerHTML = icon(show ? 'eye' : 'eye-off'); el.setAttribute('aria-label', show ? 'Hide PIN' : 'Show PIN'); icons();
        },
        'add-beneficiary': () => { S.ben = benFresh(S.npsb.type); S.benFrom = 'npsb'; go('ben-add'); },
        'ben-account': () => { S.ben.acct = ($('benAcct').value || '').trim() || npsbType(S.ben.type).sample; bankSheet('ben'); },
        'ben-submit': () => {
            const b = { type: S.ben.type, bank: S.ben.bank, name: ($('benName').value || '').trim() || S.ben.bank, acct: maskAcct(S.ben.acct) };
            BANKS['b' + Date.now()] = b;
            S.ben = benFresh(S.ben.type);     // the full account number isn't kept
            emit('beneficiary_added');
            benDonePopup(b);
        },
        // Back where Add/Manage Beneficiary was opened: the account screen, or the NPSB Transfer page
        'ben-ok': () => { closeSheet(); S.stack = S.benFrom === 'npsb' ? ['home', 'npsb-types', 'npsb'] : ['home', 'npsb-types']; render(); },
        login: () => { S._login = null; S.loginNote = ''; home(); },
        'first-pin-submit': () => { S._pin1 = S._pin2 = null; S.loginNote = 'Your PIN is set. Log in with it.'; S.stack = ['login']; render(); },
        logout: () => { closeSheet(); S.loginNote = ''; S.stack = ['login']; render(); },
        profile: () => go('profile'),
        notes: () => go('notes'),
        'notes-read': () => { S.notes.forEach(n => { n.unread = false; }); render(); },
        'note-open': el => { S.notes[Number(el.dataset.i)].unread = false; render(); },
        'change-pin': () => go('change-pin'),
        'change-pin-submit': () => {
            S._cur = S._pin1 = S._pin2 = null;
            notify('key-round', 'indigo', 'PIN changed', "Your wallet PIN was changed. If this wasn't you, reset your PIN now.");
            home('Your wallet PIN is changed.');
        },
        history: () => go('history'),
        receipt: el => { el.innerHTML = icon('check') + 'Saved'; icons(); },
        copy: el => {
            if (navigator.clipboard) navigator.clipboard.writeText(el.dataset.v).catch(() => {});
            el.innerHTML = icon('check'); icons();
        }
    };

    const amtModel = () => view() === 'npsb-amount' ? S.npsb : S.add;

    // The amount field shows 5,000 while the model keeps 5000; on the NPSB screen the total follows it
    function showAmount(input) {
        const v = amtModel().amount;
        if (view() === 'npsb-amount') {
            input.value = fmtAmt(v);
            input.style.width = amtWidth(input.value);
            input.parentElement.classList.toggle('is-empty', !v);
            const t = $('npsbTotal'); if (t) t.textContent = tk((Number(v) || 0) + NPSB_CHARGE);
        } else input.value = v;
    }
    function syncChips() {
        document.querySelectorAll('.chip').forEach(c => c.classList.toggle('on', c.dataset.v === amtModel().amount));
    }
    function markChoice(input) {
        document.querySelectorAll(`input[name="${input.name}"]`).forEach(i => i.closest('.choice').classList.toggle('on', i.checked));
    }

    document.addEventListener('click', e => {
        const el = e.target.closest('[data-act]');
        if (!el) return;
        if (el.tagName === 'A') e.preventDefault();
        const fn = ACTIONS[el.dataset.act];
        if (fn) fn(el);
    });
    document.addEventListener('change', e => {
        const t = e.target;
        if (t.id === 'agree') $('agreeBtn').disabled = !t.checked;
        if (t.id === 'openAgree') S.open.terms = t.checked;
        if (t.id === 'npsbSave') { S.npsb.save = t.checked; render(); if (t.checked) $('npsbName').focus(); }
        if (t.id === 'benName') S.ben.name = t.value;
        if (t.dataset && t.dataset.nid) {
            const file = t.files && t.files[0];
            if (!file) return;
            const side = t.dataset.nid;
            if (S.open[side]) URL.revokeObjectURL(S.open[side].url);
            S.open[side] = { url: URL.createObjectURL(file) };
            S.open.ocr = 'idle';              // a new photo has to be read again
            S._refocus = `input[data-nid="${side}"]`;
            render();
        }
        if (t.name === 'src') { S.add.source = t.value; markChoice(t); setMsg('srcMsg', ''); }
        if (t.name === 'pm') { S.payMethod = t.value; markChoice(t); setMsg('pmMsg', ''); }
    });
    document.addEventListener('input', e => {
        if (e.target.id !== 'openMobile') return;
        e.target.value = e.target.value.replace(/\D/g, '').slice(0, 11);
        S.open.pending = e.target.value;
        setMsg('openMobileMsg', '');
    });
    document.addEventListener('input', e => {
        if (e.target.id === 'npsbAcct' || e.target.id === 'benAcct') {
            e.target.value = e.target.value.replace(/\D/g, '').slice(0, 18);
            if (e.target.id === 'npsbAcct') {
                S.npsb.acct = e.target.value;
                const bens = $('npsbBens'); if (bens) bens.hidden = !!e.target.value;   // as in the Figma: the list steps aside while typing
            } else S.ben.acct = e.target.value;
            e.target.closest('.ff').classList.toggle('has', !!e.target.value);
        }
        if (e.target.id === 'npsbName') S.npsb.name = e.target.value;
        if (e.target.id === 'benName') S.ben.name = e.target.value;
        if (e.target.id === 'npsbPin' || e.target.id === 'benPin') e.target.value = e.target.value.replace(/\D/g, '').slice(0, 5);
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.id === 'npsbAcct') ACTIONS['npsb-account']();
        if (e.key === 'Enter' && e.target.id === 'benAcct') ACTIONS['ben-account']();
        if (e.key === 'Enter' && e.target.id === 'openMobile') ACTIONS['open-send']();
        if (e.key === 'Enter' && e.target.closest && e.target.closest('#otp')) ACTIONS['open-verify']();
        if (e.key === 'Enter' && e.target.closest && e.target.closest('#firstOtp')) ACTIONS['first-otp-verify']();
    });

    document.addEventListener('input', e => {
        if (e.target.id !== 'amount') return;
        amtModel().amount = e.target.value.replace(/\D/g, '').slice(0, 6);
        showAmount(e.target);
        syncChips();
        setMsg('amountMsg', '');
    });

    // Home bar icon: a filled house, like the Figma
    const HOME_IC = `<svg class="ew-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3.5 10.4 12 3.6l8.5 6.8V19a2.2 2.2 0 0 1-2.2 2.2H5.7A2.2 2.2 0 0 1 3.5 19z" fill="currentColor"/>
        <path d="M9.4 16.6h5.2" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>`;

    // Promo carousel: swipe or scroll; the dots follow
    function wirePromo() {
        const track = $('promo');
        if (!track) return;
        const dots = [...document.querySelectorAll('.dots span')];
        track.addEventListener('scroll', () => {
            const i = Math.round(track.scrollLeft / track.clientWidth);
            dots.forEach((d, n) => d.classList.toggle('on', n === i));
        }, { passive: true });
    }

    // ---------- render ----------
    function icons() { if (window.lucide) lucide.createIcons({ attrs: { 'stroke-width': 1.75 } }); }

    function render() {
        const v = (VIEWS[view()] || VIEWS.home)();
        if (view() !== 'home') S.toast = '';
        // Re-rendering the same screen keeps its scroll position
        const oldBd = app.querySelector('.bd');
        const keepScroll = app.dataset.view === view() && oldBd ? oldBd.scrollTop : 0;
        const left = v.back
            ? `<button type="button" class="hd-back" data-act="${v.backAct || 'back'}" aria-label="Back">${icon('arrow-left')}</button>`
            : `<span class="hd-logo">${logo}</span>`;
        const close = S.closable ? `<button type="button" class="hd-close" data-act="host-close" aria-label="Close">${icon('x')}</button>` : '';
        const total = v.steps || OPEN_STEPS;
        const right = (v.progress ? `<span class="hd-step">Step ${v.progress} of ${total}</span>`
            : v.headRight || `<span class="hd-secure">${icon('shield-check')}Secured</span>`) + close;
        const steps = v.progress ? `<div class="hd-steps" role="progressbar" aria-label="${v.steps ? 'Progress' : 'Sign-up progress'}" aria-valuemin="1"
            aria-valuemax="${total}" aria-valuenow="${v.progress}">${Array.from({ length: total }, (_, i) =>
                `<span${i < v.progress ? ' class="on"' : ''}></span>`).join('')}</div>` : '';
        const header = v.homeHead
            ? `<header class="hd"><div class="inner">
                <span class="hd-logo">${logo}</span><h1>${esc(v.title)}</h1>
                <div class="home-right">
                    <button type="button" class="home-bell" data-act="notes" aria-label="Notifications${unreadCount() ? ', ' + unreadCount() + ' unread' : ''}">
                        ${icon('bell')}${unreadCount() ? `<span class="badge" aria-hidden="true">${unreadCount()}</span>` : ''}</button>
                    <button type="button" class="home-avatar" data-act="profile" aria-label="Profile, ${esc(S.merchant.store)}">${esc(initials(S.merchant.store))}</button>
                </div></div></header>`
            : `<header class="hd"><div class="inner">${left}<h1>${esc(v.title)}</h1>${right}</div>${steps}</header>`;
        const tab = (name, ic, label) => `<button type="button" class="bn-item${v.nav === name ? ' on' : ''}" data-act="tab-${name}"
            ${v.nav === name ? 'aria-current="page"' : ''}><span class="bn-ic">${ic}</span>${label}</button>`;
        const nav = v.nav ? `<nav class="bn" aria-label="Wallet"><div class="bn-inner">
                ${tab('home', HOME_IC, 'Home')}
                <button type="button" class="bn-qr" data-act="qr"><span class="qr-btn">${icon('qr-code')}</span>QR Payment</button>
                ${tab('history', icon('history'), 'History')}
            </div></nav>` : '';
        app.innerHTML = `<div class="frame${v.homeHead ? ' is-home' : ''}">
            ${header}
            <div class="bd${v.center ? ' center' : ''}"><div class="inner">${v.body}</div></div>
            ${v.foot ? `<footer class="ft"><div class="inner">${v.foot}</div></footer>` : ''}
            ${nav}
        </div>`;
        if (sheetEl) app.querySelector('.frame').appendChild(sheetEl);   // keep an open sheet on re-render
        app.dataset.view = view();
        if (keepScroll) app.querySelector('.bd').scrollTop = keepScroll;
        if (view() === 'open-number' && (S.open.otpSent || S.open.confirm)) {
            S._otp = wirePin($('otp'), () => {});
            tickResend();
        }
        if (view() === 'first-otp') {
            S._fotp = wirePin($('firstOtp'), () => setMsg('firstOtpMsg', ''));
            S._fotp.focus();
            tickResend(S.firstOtp);
        }
        if (view() === 'open-nid-review' && S.open.ocr === 'idle') readNid();
        if (view() === 'home') wirePromo();
        if (['pin-setup', 'open-pin', 'change-pin', 'first-pin'].includes(view())) {
            S._pin1 = wirePin($('pin1'), val => { if (val.length === 5) S._pin2.focus(); });
            S._pin2 = wirePin($('pin2'), () => {});
            if (view() === 'change-pin') {
                S._cur = wirePin($('curPin'), val => { if (val.length === 5) S._pin1.focus(); });
                S._cur.focus();
            } else S._pin1.focus();
        }
        if (view() === 'login') { S._login = wirePin($('loginPin'), () => {}); S._login.focus(); }
        icons();
        if (S._refocus) { const el = app.querySelector(S._refocus); if (el) el.focus({ preventScroll: true }); S._refocus = null; }
        post('view', { view: view(), wallet: S.wallet });
    }

    render();
    post('ready', {});
})();
