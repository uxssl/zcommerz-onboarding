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
 *   Getting a wallet happens on the Payments page (easy-wallet.js): "link my wallet" or "open a
 *   new wallet". The wallet flow picks up from that result:
 *     linked  → wallet active
 *     opened  → in review → approved → set 5-digit PIN → wallet active
 *   Add money:   amount + source → confirm → SSLCOMMERZ → money added
 *   Pay a bill:  summary + method → wallet PIN → processing → success / pending / failed
 *   Edge cases:  low balance, wrong PIN (3 tries), wallet locked → reset PIN, service paused
 *
 * Prototype only. Nothing is saved; the PIN is never kept, logged or sent anywhere.
 * Prototype stand-ins (to replace with the real Easy Wallet API):
 *   - ?state=none|in_review|pin_pending|active|low_balance|paused|locked picks the starting wallet state
 *     (the Payments page sends active after a link, in_review after a new wallet)
 *   - "Check status" on a wallet in review always comes back approved
 *   - ?pay=success|pending|failed picks the payment result
 *   - a PIN ending in 0 counts as a wrong PIN, so the wrong-PIN and lock screens can be demoed
 *   - PIN reset and SSLCOMMERZ are shown as hand-off screens that return after a short delay
 * Merchant details come from the host by postMessage ('easywallet:init'), never from the URL.
 */
(function () {
    const params = new URLSearchParams(location.search);
    const DEMO_STATE = params.get('state') || 'none';
    const PAY_RESULT = params.get('pay') || 'success';
    const MAX_PIN_TRIES = 3;
    // Easy Wallet per-transaction limits for adding money (assumption until CashBaba confirms)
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
        city: { name: 'City Bank', sub: 'Urban Trends · A/C ••••4521' }
    };
    const BANK_LIST = ['BRAC Bank', 'City Bank', 'Dutch-Bangla Bank', 'Eastern Bank', 'Islami Bank Bangladesh',
        'Mutual Trust Bank', 'Prime Bank', 'Sonali Bank'];
    const TRANSFER_MIN = 100;

    // ---------- demo start state ----------
    (function seed() {
        const added = (amt, days, src) => ({ dir: 'in', kind: 'add', title: 'Money added', meta: SOURCES[src].label + ' · ' + dateStr(-days), amount: amt });
        const map = {
            none: () => {},
            in_review: () => { S.wallet = 'in_review'; },
            pin_pending: () => { S.wallet = 'pin_pending'; },
            active: () => { S.wallet = 'active'; S.balance = 25200; S.txns = [added(20000, 3, 'card'), added(5200, 17, 'mfs')]; },
            low_balance: () => { S.wallet = 'active'; S.balance = 1200; S.txns = [added(1200, 6, 'mfs')]; },
            paused: () => { S.wallet = 'paused'; S.balance = 25200; S.txns = [added(25200, 3, 'card')]; },
            locked: () => { S.wallet = 'locked'; S.balance = 25200; S.txns = [added(25200, 3, 'card')]; }
        };
        (map[DEMO_STATE] || map.none)();
    })();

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
    const IC = {
        wallet: svgIcon(WALLET_BODY),
        addMoney: svgIcon(WALLET_BODY + '<path d="M20.5 1.5v4.5M18.25 3.75h4.5"/>'),
        payBill: svgIcon(`<path d="${BILL_PATH}" ${TINT}/><path d="${BILL_PATH}"/>${TAKA(12, 14.4, 10.5)}`),
        phone: svgIcon(`<rect x="6" y="2.5" width="12" height="19" rx="2.6" ${TINT}/><rect x="6" y="2.5" width="12" height="19" rx="2.6"/>
            <path d="M10.5 18.2h3"/>`),
        card: svgIcon(`<rect x="2.5" y="5" width="19" height="14" rx="2.6" ${TINT}/><rect x="2.5" y="5" width="19" height="14" rx="2.6"/>
            <path d="M2.5 9.8h19"/><path d="M6.5 15h3.5"/>`),
        bank: svgIcon(`<path d="M3 9 12 3.8 21 9Z" ${TINT}/><path d="M3 9 12 3.8 21 9"/><path d="M3 9h18"/>
            <path d="M5.5 9v8.5M10 9v8.5M14 9v8.5M18.5 9v8.5"/><path d="M3 20.5h18"/>`),
        history: svgIcon(`<circle cx="12" cy="12" r="9" ${TINT}/><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
            <path d="M3 3v5h5"/><path d="M12 7.5V12l3.5 2"/>`)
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

    // ---------- views: each returns { title, back, body, foot, center } ----------
    const VIEWS = {};

    VIEWS.home = () => ({
        title: 'Your wallet', home: true,
        body: `<div class="stack">
            ${S.toast ? `<div class="toast">${icon('circle-check')}<span>${esc(S.toast)}</span></div>` : ''}
            ${walletCard()}
            ${billCard()}
            <div class="card">${activity(3)}</div>
        </div>`
    });

    function walletCard() {
        const brand = `<span class="wallet-brand"><span class="logo">${logo}</span>Easy Wallet</span>`;
        const top = right => `<div class="wallet-top">${brand}${right || `<span class="wallet-num">${esc(S.merchant.mobile)}</span>`}</div>`;
        const cta = (ic, tone, title, text) => `<div class="wallet-cta"><span class="ic-badge ${tone}">${ic}</span>
            <div><h3>${title}</h3><p>${text}</p></div></div>`;

        switch (S.wallet) {
            case 'active': {
                const amount = S.hideBalance
                    ? '<span class="cur">৳</span><span class="dots" aria-label="Hidden">••••••</span>'
                    : `<span class="cur">৳</span>${tk(S.balance).slice(1)}`;
                const initials = S.merchant.store.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
                const act = (name, ic, label) => `<button type="button" class="wa" data-act="${name}"><span class="ic">${ic}</span>${label}</button>`;
                return `<div class="wallet">
                    <div class="wallet-top">
                        <span class="store-chip"><span class="mono">${esc(initials)}</span>
                            <span><b>${esc(S.merchant.store)}</b><small>${esc(S.merchant.mobile)}</small></span></span>
                        <span class="powered">Powered by ${logo}<b>Easy Wallet</b></span>
                    </div>
                    <div class="wallet-label">Available balance</div>
                    <div class="wallet-balance"><span class="amt">${amount}</span>
                        <button type="button" class="reveal" data-act="toggle-balance" aria-pressed="${!S.hideBalance}"
                            aria-label="${S.hideBalance ? 'Show balance' : 'Hide balance'}">${icon(S.hideBalance ? 'eye' : 'eye-off')}</button>
                    </div>
                    <div class="wallet-actions">
                        ${act('add', IC.addMoney, 'Add money')}
                        ${act('pay', IC.payBill, 'Pay bill')}
                        ${act('transfer', IC.bank, 'Bank transfer')}
                        ${act('history', IC.history, 'History')}
                    </div></div>`;
            }
            case 'in_review':
                return `<div class="wallet muted">${top('<span class="pill warn"><span class="dot"></span>In review</span>')}
                    ${cta(icon('clock'), 'amber', 'Your wallet is being reviewed',
                        'Easy Wallet is checking your NID and details. We\'ll let you know once it\'s approved.')}
                    <button type="button" class="btn btn-outline block" data-act="check-status">${icon('rotate-ccw')}Check status</button></div>`;
            case 'pin_pending':
                return `<div class="wallet">${top('<span class="pill onbrand"><span class="dot"></span>PIN not set</span>')}
                    ${cta(icon('key-round'), 'frost', 'Your wallet is approved', 'Set a 5-digit PIN to start using it.')}
                    <button type="button" class="btn btn-white block" data-act="set-pin">${icon('lock')}Set PIN</button></div>`;
            case 'paused':
                return `<div class="wallet muted">${top('<span class="pill warn"><span class="dot"></span>Paused</span>')}
                    ${cta(icon('circle-pause'), 'amber', 'Wallet service is paused for now',
                        'Your balance is safe. You can still pay with card or mobile banking.')}</div>`;
            case 'locked':
                return `<div class="wallet muted">${top('<span class="pill danger"><span class="dot"></span>Locked</span>')}
                    ${cta(icon('lock'), 'red', 'Wallet locked',
                        'A wrong PIN was entered 3 times. Reset your PIN to unlock the wallet.')}
                    <button type="button" class="btn btn-primary block" data-act="reset-pin">${icon('key-round')}Reset PIN</button></div>`;
            default:
                return `<div class="wallet muted">${top('<span class="pill muted"><span class="dot"></span>Not set up</span>')}
                    ${cta(IC.wallet, 'indigo', 'Set up Easy Wallet',
                        'Link your Easy Wallet or open a new one in Payments. Then pay your ZCOMMERZ bills with just your PIN.')}
                    <button type="button" class="btn btn-primary block" data-act="setup">${icon('arrow-up-right')}Set up in Payments</button></div>`;
        }
    }

    function billCard() {
        if (S.due.paid) {
            return `<div class="card bill"><span class="ic-badge sm green">${icon('check')}</span>
                <div class="bill-text"><b>No bills due</b><span>Your next bill will show up here.</span></div></div>`;
        }
        const days = Math.ceil((S.due.date - Date.now()) / 864e5);
        const due = days < 0 ? '<span class="due-tag danger">Overdue</span>'
            : `<span class="due-tag">${days === 0 ? 'Due today' : `Due in ${days} day${days === 1 ? '' : 's'}`}</span>`;
        return `<div class="card bill">
            <span class="ic-badge sm green">${IC.payBill}</span>
            <div class="bill-text"><b>${esc(S.due.title)}</b><span>${due} · ${esc(S.due.date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }))}</span></div>
            <div class="bill-right"><span class="bill-amt">${tk(S.due.amount)}</span>
                <button type="button" class="btn btn-primary btn-xs" data-act="pay">Pay now</button></div>
        </div>`;
    }

    // Same colour and icon for the same kind of money movement everywhere
    const KIND = {
        add: { ic: IC.addMoney, tone: 'indigo' },
        bill: { ic: IC.payBill, tone: 'green' },
        transfer: { ic: IC.bank, tone: 'sky' }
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
                <div><span class="pin-label" id="pin1Label">Enter PIN</span>${pinBoxes('pin1', 'pin1Label')}${errorLine('pin1Msg')}</div>
                <div><span class="pin-label" id="pin2Label">Confirm PIN</span>${pinBoxes('pin2', 'pin2Label')}${errorLine('pin2Msg')}</div>
                <div class="note-box">${icon('shield-check')}
                    <div><b>Avoid easy PINs</b><ul><li>Digits in order, like 12345 or 54321</li>
                        <li>The same digit, like 11111</li><li>Part of your birth date or mobile number</li></ul></div></div>
            </div>`,
            foot: `<button type="button" class="btn btn-primary block" id="setPinBtn" data-act="set-pin-submit" disabled>Set PIN</button>`
        };
    };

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

    // --- Bank transfer: wallet balance → the merchant's bank account ---
    VIEWS.transfer = () => ({
        title: 'Bank transfer', back: true,
        // In the header, where "Secured" usually is
        headRight: `<button type="button" class="hd-action" data-act="add-beneficiary">${icon('user-plus')}Add beneficiary</button>`,
        body: `<div class="stack">
            <div class="card amount-box">
                <label for="amount">How much do you want to send?</label>
                <div><span class="amount-field"><span>৳</span>
                    <input id="amount" inputmode="numeric" autocomplete="off" placeholder="0" value="${esc(S.transfer.amount)}"></span></div>
                <div class="chips">${[1000, 5000, 10000].map(v =>
                    `<button type="button" class="chip${String(v) === S.transfer.amount ? ' on' : ''}" data-act="chip" data-v="${v}">${tk0(v)}</button>`).join('')}
                    <button type="button" class="chip${String(S.balance) === S.transfer.amount ? ' on' : ''}" data-act="chip" data-v="${S.balance}">All</button></div>
                ${errorLine('amountMsg', true)}
                <div class="limit-note">Balance <b>${tk(S.balance)}</b> · Free · arrives within 1 working day</div>
            </div>
            <div>
                <h2 class="section-title" id="acctLabel">Send to</h2>
                ${S.benNote ? `<div class="toast" style="margin-bottom:8px">${icon('circle-check')}<span>${esc(S.benNote)}</span></div>` : ''}
                <div class="choices" role="radiogroup" aria-labelledby="acctLabel">
                    ${Object.entries(BANKS).map(([k, b]) => choice('acct', k, b.name, b.sub, IC.bank, S.transfer.account === k)).join('')}
                </div>
                ${errorLine('acctMsg')}
            </div>
        </div>`,
        foot: `<button type="button" class="btn btn-primary block" data-act="transfer-continue">Continue</button>`
    });

    VIEWS.beneficiary = () => {
        const f = S.benForm;
        return {
            title: 'Add beneficiary', back: true,
            body: `<div class="stack">
                <div class="step-head"><h2>Add a bank account</h2>
                    <p>Use an account in your or your business's name. You'll confirm it with your wallet PIN.</p></div>
                <div class="field"><label for="benBank">Bank</label>
                    <select id="benBank" class="input" data-field="bank">
                        <option value="" disabled${f.bank ? '' : ' selected'}>Choose a bank</option>
                        ${BANK_LIST.map(b => `<option${f.bank === b ? ' selected' : ''}>${esc(b)}</option>`).join('')}
                    </select>${errorLine('benBankMsg')}</div>
                <div class="field"><label for="benName">Account name</label>
                    <input id="benName" class="input" data-field="name" autocomplete="off" placeholder="As written on the account"
                        value="${esc(f.name)}">${errorLine('benNameMsg')}</div>
                <div class="field"><label for="benAcct">Account number</label>
                    <input id="benAcct" class="input" data-field="acct" inputmode="numeric" autocomplete="off" placeholder="10 to 17 digits"
                        value="${esc(f.acct)}">${errorLine('benAcctMsg')}</div>
            </div>`,
            foot: `<button type="button" class="btn btn-primary block" data-act="beneficiary-save">${icon('lock')}Save with PIN</button>`
        };
    };

    VIEWS['transfer-success'] = () => {
        const t = S.lastTransfer;
        return {
            title: 'Bank transfer',
            body: `<div class="stack">
                <div class="status" style="padding-top:12px">
                    <div class="status-ic">${icon('check')}</div>
                    <h2>Money is on its way</h2>
                    <div class="big">${tk(t.amount)}</div>
                    <p>To ${esc(t.bank)} · usually within 1 working day</p>
                </div>
                <div class="rows">
                    ${copyRow('Transaction ID', t.id)}
                    <div class="row"><span class="k">To</span><span class="v">${esc(t.bank)} · ${esc(t.acct)}</span></div>
                    <div class="row"><span class="k">Fee</span><span class="v">${tk(0)}</span></div>
                    <div class="row"><span class="k">Time</span><span class="v">${esc(t.when)}</span></div>
                    <div class="row"><span class="k">Balance left</span><span class="v">${tk(S.balance)}</span></div>
                </div>
            </div>`,
            foot: `<button type="button" class="btn btn-primary block" data-act="home-transfer">Done</button>`
        };
    };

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
                const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 5).split('');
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

    function weakPin(p) {
        if (/^(\d)\1{4}$/.test(p)) return true;
        return '0123456789012345'.includes(p) || '9876543210987654'.includes(p);
    }

    // ---------- bottom sheets (inside the frame) ----------
    let sheetEl = null;
    function openSheet(html, { dismissible = true, onMount } = {}) {
        closeSheet();
        sheetEl = document.createElement('div');
        sheetEl.className = 'sheet-backdrop';
        sheetEl.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="sheet-grab"></div>${html}</div>`;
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
                <button type="button" class="btn btn-primary block" id="payPinBtn" data-act="pin-approve" disabled>${{ transfer: 'Approve transfer', beneficiary: 'Save beneficiary' }[ctx.kind] || 'Approve payment'}</button>
                <div style="text-align:center;margin-top:-8px"><button type="button" class="btn-text" data-act="reset-pin">Forgot PIN?</button></div>
                <div class="secure">${icon('lock')}ZCOMMERZ never sees your PIN</div>
            </div>`, {
            onMount: d => {
                const pin = wirePin(d.querySelector('#payPin'), v => {
                    d.querySelector('#payPinBtn').disabled = v.length < 5;
                    d.querySelector('#payPin').classList.remove('error');
                    if (v.length === 5) checkPayPin(pin);   // submits on the 5th digit
                });
                S._payPin = pin;
                pin.focus();
            }
        });
    }

    function checkPayPin(pin) {
        if (pin.value().length < 5) return;
        // Prototype rule: a PIN ending in 0 is wrong. The real check happens on Easy Wallet's side.
        if (pin.value().endsWith('0')) {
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

    function transferConfirmSheet() {
        const amt = Number(S.transfer.amount), bank = BANKS[S.transfer.account];
        openSheet(`${sheetHead('<h3>Confirm transfer</h3>')}
            <div class="stack">
                <div class="rows">
                    <div class="row"><span class="k">Amount</span><span class="v">${tk(amt)}</span></div>
                    <div class="row"><span class="k">To</span><span class="v">${esc(bank.name)} · ${esc(bank.sub.split('· ').pop())}</span></div>
                    <div class="row"><span class="k">Fee</span><span class="v">${tk(0)}</span></div>
                    <div class="row"><span class="k">Arrives</span><span class="v">Within 1 working day</span></div>
                    <div class="row"><span class="k">Balance after</span><span class="v">${tk(S.balance - amt)}</span></div>
                </div>
                <button type="button" class="btn btn-primary block" data-act="transfer-pin">${icon('lock')}Confirm with PIN</button>
            </div>`);
    }

    function startTransfer() {
        const amt = Number(S.transfer.amount), bank = BANKS[S.transfer.account];
        S.proc = { bar: 'Bank transfer', title: 'Sending money', amount: amt, sub: 'To ' + bank.name };
        go('processing', { replace: true });
        after(1800, () => {
            if (view() !== 'processing') return;
            S.balance -= amt;
            S.lastTransfer = { id: txnId(), amount: amt, bank: bank.name, acct: bank.sub.split('· ').pop(), when: dateStr(0, true) };
            S.txns.unshift({ dir: 'out', kind: 'transfer', title: 'Bank transfer', meta: bank.name + ' · ' + dateStr(), amount: amt });
            emit('transfer_sent');
            go('transfer-success', { replace: true });
        });
    }

    // ---------- actions ----------
    const ACTIONS = {
        back,
        home: () => home(),
        noop: () => {},
        'close-sheet': closeSheet,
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
            const p1 = S._pin1.value(), p2 = S._pin2.value();
            ['pin1', 'pin2'].forEach(id => { $(id).classList.remove('error'); setMsg(id + 'Msg', ''); });
            if (weakPin(p1)) {
                $('pin1').classList.add('error');
                setMsg('pin1Msg', 'This PIN is too easy to guess. Try another one.');
                S._pin2.clear(); S._pin1.clear();
                return;
            }
            if (p1 !== p2) {
                $('pin2').classList.add('error');
                setMsg('pin2Msg', "The PINs don't match. Enter it again.");
                S._pin2.clear();
                return;
            }
            S._pin1 = S._pin2 = null;            // drop the PIN; nothing keeps it
            S.wallet = 'active';
            S.pinTries = 0;
            emit(S.pinMode === 'reset' ? 'pin_reset' : 'wallet_active');
            S.stack = ['home'];
            render();
            walletActiveSheet();
        },
        add: () => { closeSheet(); S.add = { amount: '', source: '' }; go('add'); },
        chip: el => { amtModel().amount = el.dataset.v; $('amount').value = el.dataset.v; syncChips(); setMsg('amountMsg', ''); },
        'add-continue': () => {
            const amt = Number(S.add.amount);
            let ok = true;
            if (!amt) { setMsg('amountMsg', 'Enter an amount.'); ok = false; }
            else if (amt < ADD_MIN || amt > ADD_MAX) { setMsg('amountMsg', `Enter ${tk0(ADD_MIN)} to ${tk0(ADD_MAX)}.`); ok = false; }
            if (!S.add.source) { setMsg('srcMsg', 'Choose where the money comes from.'); ok = false; }
            if (ok) addConfirmSheet();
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
            if (!S.payMethod) { setMsg('pmMsg', 'Choose how you want to pay.'); return; }
            if (S.payMethod === 'wallet') {
                pinSheet({ amount: S.due.amount, to: 'ZCOMMERZ', kind: 'pay', onApproved: () => startPayment('wallet') });
            } else startPayment('gateway');
        },
        'pin-approve': () => S._payPin && checkPayPin(S._payPin),
        'pay-by-gateway': () => { closeSheet(); S.payMethod = 'gateway'; if (view() !== 'pay') go('pay'); else render(); },
        recheck: () => { settlePayment(); emit('payment_success'); go('pay-success', { replace: true }); },
        retry: () => { S.payMethod = ''; go('pay', { replace: true }); },
        'home-paid': () => home(S.lastPay.method === 'wallet'
            ? `${tk(S.lastPay.amount)} paid · balance left ${tk(S.balance)}` : `${tk(S.lastPay.amount)} paid via SSLCOMMERZ`),
        transfer: () => { closeSheet(); S.transfer = { amount: '', account: '' }; S.benNote = ''; go('transfer'); },
        'transfer-continue': () => {
            const amt = Number(S.transfer.amount);
            let ok = true;
            if (!amt) { setMsg('amountMsg', 'Enter an amount.'); ok = false; }
            else if (amt < TRANSFER_MIN) { setMsg('amountMsg', `The smallest transfer is ${tk0(TRANSFER_MIN)}.`); ok = false; }
            else if (amt > S.balance) { setMsg('amountMsg', `You have ${tk(S.balance)} in your wallet.`); ok = false; }
            if (!S.transfer.account) { setMsg('acctMsg', 'Choose the bank account to send to.'); ok = false; }
            if (ok) transferConfirmSheet();
        },
        'add-beneficiary': () => { S.benForm = { bank: '', name: '', acct: '' }; S.benNote = ''; go('beneficiary'); },
        'beneficiary-save': () => {
            const f = S.benForm;
            const checks = [
                ['benBankMsg', !f.bank, 'Choose a bank.'],
                ['benNameMsg', f.name.trim().length < 3, 'Enter the name on the account.'],
                ['benAcctMsg', !/^\d{10,17}$/.test(f.acct), 'Enter a 10 to 17 digit account number.']
            ];
            checks.forEach(([id, bad, msg]) => setMsg(id, bad ? msg : ''));
            const firstBad = checks.find(c => c[1]);
            if (firstBad) { $(firstBad[0].replace('Msg', '')).focus(); return; }
            const last4 = f.acct.slice(-4);
            pinSheet({ kind: 'beneficiary', to: f.bank, text: `Save ${f.bank} · A/C ••••${last4} as a beneficiary`, onApproved: () => {
                const key = 'b' + Date.now();
                BANKS[key] = { name: f.bank, sub: `${f.name.trim()} · A/C ••••${last4}` };
                S.benForm = null;                 // drop the full account number
                S.transfer.account = key;
                S.benNote = 'Beneficiary added. It\'s selected for this transfer.';
                emit('beneficiary_added');
                back();
            } });
        },
        'transfer-pin': () => {
            const amt = Number(S.transfer.amount), bank = BANKS[S.transfer.account];
            pinSheet({ amount: amt, to: bank.name, kind: 'transfer', onApproved: startTransfer });
        },
        'home-transfer': () => home(`${tk(S.lastTransfer.amount)} sent to ${S.lastTransfer.bank} · balance left ${tk(S.balance)}`),
        history: () => go('history'),
        receipt: el => { el.innerHTML = icon('check') + 'Saved'; icons(); },
        copy: el => {
            if (navigator.clipboard) navigator.clipboard.writeText(el.dataset.v).catch(() => {});
            el.innerHTML = icon('check'); icons();
        }
    };

    const amtModel = () => view() === 'transfer' ? S.transfer : S.add;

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
        if (t.name === 'src') { S.add.source = t.value; markChoice(t); setMsg('srcMsg', ''); }
        if (t.name === 'acct') { S.transfer.account = t.value; markChoice(t); setMsg('acctMsg', ''); }
        if (t.name === 'pm') { S.payMethod = t.value; markChoice(t); setMsg('pmMsg', ''); }
    });
    // Beneficiary form: keep what's typed across re-renders; numbers stay digits only
    function benField(t) {
        if (!t.dataset.field || !S.benForm) return;
        if (t.dataset.field === 'acct') t.value = t.value.replace(/\D/g, '').slice(0, 17);
        S.benForm[t.dataset.field] = t.value;
        const msg = t.parentElement.querySelector('.field-error');
        if (msg) setMsg(msg.id, '');
    }
    document.addEventListener('input', e => benField(e.target));
    document.addEventListener('change', e => benField(e.target));

    document.addEventListener('input', e => {
        if (e.target.id !== 'amount') return;
        e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
        amtModel().amount = e.target.value;
        syncChips();
        setMsg('amountMsg', '');
    });

    // ---------- render ----------
    function icons() { if (window.lucide) lucide.createIcons({ attrs: { 'stroke-width': 1.75 } }); }

    function render() {
        const v = (VIEWS[view()] || VIEWS.home)();
        if (view() !== 'home') S.toast = '';
        const left = v.back
            ? `<button type="button" class="hd-back" data-act="back" aria-label="Back">${icon('arrow-left')}</button>`
            : `<span class="hd-logo">${logo}</span>`;
        app.innerHTML = `<div class="frame">
            <header class="hd"><div class="inner">${left}<h1>${esc(v.title)}</h1>
                ${v.headRight || `<span class="hd-secure">${icon('shield-check')}Secured</span>`}</div></header>
            <div class="bd${v.center ? ' center' : ''}"><div class="inner">${v.body}</div></div>
            ${v.foot ? `<footer class="ft"><div class="inner">${v.foot}</div></footer>` : ''}
        </div>`;
        if (sheetEl) app.querySelector('.frame').appendChild(sheetEl);   // keep an open sheet on re-render
        if (view() === 'pin-setup') {
            const btn = $('setPinBtn');
            const check = () => { btn.disabled = !(S._pin1.value().length === 5 && S._pin2.value().length === 5); };
            S._pin1 = wirePin($('pin1'), val => { if (val.length === 5) S._pin2.focus(); check(); });
            S._pin2 = wirePin($('pin2'), check);
            S._pin1.focus();
        }
        icons();
        post('view', { view: view(), wallet: S.wallet });
    }

    render();
    post('ready', {});
})();
