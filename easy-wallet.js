/**
 * Easy Wallet set-up, for merchants without a trade license.
 * EasyWallet.mount(container, { variant: 'modal' | 'inline', onDone, onWallet }) renders the flow into `container`.
 * After a link or a new wallet, "Go to wallet" calls onWallet if given, otherwise opens wallet.html.
 *
 * The flow opens on a choice:
 *  - "Yes, link my wallet": verify the wallet number with a code, then the wallet's status decides
 *    the result (active → link it, KYC pending → finish KYC first, not found → open a new wallet).
 *  - "No, open a new wallet": Easy Wallet's own sign-up, loaded from the SDK in an <iframe>
 *    (easy-wallet-sdk.html?start=open): terms → wallet number (the ZCOMMERZ number, can be
 *    changed) → NID front and back → check NID details → selfie → set PIN → "You're all set!".
 *    The wallet is live straight away, like the IDCOL journey; there's no review step.
 *    ZCOMMERZ doesn't hold the merchant's NID: the NID, selfie and PIN stay inside the Easy Wallet
 *    frame, which reports back only 'wallet_opened' with the masked number, or asks to go back.
 *
 * Nothing is saved: the outcome ('connected') is kept only while the page is open.
 */
(function () {
    const DEMO_NUMBER = '01700000000';   // used only when no ZCOMMERZ number is known (page opened directly)
    const ew = { mobile: '', pending: '', editing: false, timer: null, linkNumber: '', opts: {} };

    // Prototype stand-in for Easy Wallet's wallet lookup, until the real API is confirmed.
    // Last digit of the number picks the result so every case can be demoed:
    // ends in 8 → no wallet, ends in 9 → KYC not finished, anything else → active wallet.
    function lookupWallet(number) {
        if (number.endsWith('8')) return 'not_found';
        if (number.endsWith('9')) return 'kyc_pending';
        return 'active';
    }

    const $ = id => document.getElementById(id);

    // Show the plain 11-digit number, no separators: 01700000000
    const formatNumber = n => n;
    // 01700000000 → 017••••0000, for showing a wallet that isn't linked yet
    const maskNumber = n => n.length === 11 ? n.slice(0, 3) + '••••' + n.slice(-4) : n;

    const otpBoxes = id => `
        <div class="ew-otp" id="${id}">
            <input type="text" inputmode="numeric" maxlength="4" autocomplete="one-time-code" aria-label="Code digit 1">
            <input type="text" inputmode="numeric" maxlength="1" aria-label="Code digit 2">
            <input type="text" inputmode="numeric" maxlength="1" aria-label="Code digit 3">
            <input type="text" inputmode="numeric" maxlength="1" aria-label="Code digit 4">
        </div>`;

    const TEMPLATE = `
        <div class="ew-body">
            <section class="ew-step" id="ew-step-choose" hidden>
                <div class="ew-intro left">
                    <h4>Do you already have an Easy Wallet?</h4>
                </div>
                <div class="ew-choices">
                    <button type="button" class="ew-choice tone-link" id="ewChooseLink" onclick="EasyWallet.chooseLink()">
                        <span class="ew-choice-icon"><i data-lucide="link"></i></span>
                        <span class="ew-choice-text">
                            <b>Yes, link my wallet</b>
                            <span class="ew-choice-meta"><i data-lucide="clock"></i>About a minute</span>
                        </span>
                        <span class="ew-choice-go" aria-hidden="true"><i data-lucide="arrow-right"></i></span>
                    </button>
                    <button type="button" class="ew-choice tone-new" onclick="EasyWallet.chooseNew()">
                        <span class="ew-choice-icon"><i data-lucide="wallet"></i></span>
                        <span class="ew-choice-text">
                            <b>No, open a new wallet</b>
                            <span class="ew-choice-meta"><i data-lucide="id-card"></i>Terms, NID and a selfie</span>
                        </span>
                        <span class="ew-choice-go" aria-hidden="true"><i data-lucide="arrow-right"></i></span>
                    </button>
                </div>
            </section>

            <section class="ew-step" id="ew-step-link" hidden>
                <div class="ew-step-head">
                    <button type="button" class="ew-back inline" onclick="EasyWallet.backToChoice()"><i data-lucide="arrow-left"></i>Back</button>
                    <div class="ew-intro left">
                        <h4>Link your Easy Wallet</h4>
                        <p>We'll send a code to your wallet number to confirm it's yours.</p>
                    </div>
                    <ol class="ew-progress" id="ewLinkProgress" aria-label="Linking progress">
                        <li data-n="1"><span class="ew-progress-dot">1</span><span>Wallet number</span></li>
                        <li data-n="2"><span class="ew-progress-dot">2</span><span>Verify code</span></li>
                        <li data-n="3"><span class="ew-progress-dot">3</span><span>Link wallet</span></li>
                    </ol>
                </div>

                <div class="ew-section">
                    <div class="ew-section-title"><i data-lucide="smartphone"></i>Easy Wallet number</div>
                    <div id="ewLinkVerified" hidden>
                        <div class="ew-verified">
                            <span id="ewLinkVerifiedNumber"></span>
                            <span class="ew-verified-right">
                                <span class="ew-verified-tag"><i data-lucide="badge-check"></i><span class="ew-verified-word">Verified</span></span>
                                <span class="ew-verified-sep" aria-hidden="true"></span>
                                <button type="button" class="ew-link" onclick="EasyWallet.changeLinkNumber()">Change</button>
                            </span>
                        </div>
                    </div>
                    <div class="ew-number-edit" id="ewLinkNumberEdit">
                        <div class="ew-field-row">
                            <div class="ew-phone">
                                <span>+88</span>
                                <input type="tel" id="ewLinkMobile" aria-label="Easy Wallet number" inputmode="numeric" maxlength="11" placeholder="01XXXXXXXXX" autocomplete="tel-national">
                            </div>
                            <button type="button" class="ew-btn-primary" id="ewLinkSend" onclick="EasyWallet.sendLinkOtp()">Send code</button>
                        </div>
                        <p class="ew-hint" id="ewLinkHint">Your ZCOMMERZ number is filled in. Change it if your wallet uses another number.</p>
                        <p class="ew-error" id="ewLinkMobileError" hidden>Enter a valid 11-digit number starting with 01.</p>

                        <div id="ewLinkOtpBlock" class="ew-otp-block" hidden>
                            <p class="ew-hint">Enter the 4-digit code sent to <b id="ewLinkMobileDisplay"></b></p>
                            <div class="ew-field-row">
                                ${otpBoxes('ewLinkOtp')}
                                <button type="button" class="ew-btn-primary" onclick="EasyWallet.verifyLink()">Verify</button>
                            </div>
                            <p class="ew-error" id="ewLinkOtpError" hidden>Enter the 4-digit code.</p>
                            <div class="ew-resend">
                                <button type="button" id="ewLinkResend" onclick="EasyWallet.resendLinkOtp()" disabled><i data-lucide="rotate-ccw"></i>Resend code</button>
                                <span id="ewLinkTimer">in 00:30</span>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="ew-section" id="ewLinkResult" hidden aria-live="polite"></div>
            </section>

            <!-- Open a new wallet: Easy Wallet's sign-up runs in its own frame (the SDK), so the NID
                 and selfie go straight to Easy Wallet and never touch the ZCOMMERZ page -->
            <section class="ew-step" id="ew-step-open" hidden>
                <div class="ew-frame-box ew-open-box">
                    <iframe id="ewOpenFrame" class="ew-frame" title="Open a new Easy Wallet"
                        sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                        allow="camera" referrerpolicy="strict-origin-when-cross-origin"></iframe>
                </div>
            </section>

            <section class="ew-step" id="ew-step-done" hidden>
                <div class="ew-intro">
                    <span class="ew-intro-icon big green" id="ewDoneIcon"><i data-lucide="circle-check"></i></span>
                    <h4 id="ewDoneTitle">Easy Wallet linked</h4>
                    <p id="ewDoneText">Customers can now pay online in your store.</p>
                </div>
                <div class="ew-done-summary" id="ewDoneSummary" hidden>
                    <span class="ew-choice-icon"><i data-lucide="wallet"></i></span>
                    <span class="ew-found-text"><b>Easy Wallet</b><small id="ewDoneNumber"></small></span>
                    <span class="status-pill success" id="ewDonePill"><span class="dot"></span>Linked</span>
                </div>
                <p class="ew-done-hint" id="ewDoneHint"></p>
                <!-- Next: the wallet flow (Easy Wallet menu) picks up from this result -->
                <a class="ew-btn-primary" id="ewWalletLink" href="wallet.html"><i data-lucide="wallet"></i><span>Go to wallet</span></a>
                <button type="button" class="ew-link" id="ewDoneBtn" onclick="EasyWallet.done()">Back to dashboard</button>
            </section>
        </div>`;

    // Demo: the outcome lives only while the page is open, so every reload starts fresh.
    // Older versions saved it in localStorage; clear that so no browser stays stuck on a result.
    (function clearSavedStatus() {
        const app = window.ZCommerz;
        if (app && app.state && app.state.store && 'easyWallet' in app.state.store) {
            delete app.state.store.easyWallet;
            app.save();
        }
    })();

    function zcommerzNumber() {
        const user = (window.ZCommerz && window.ZCommerz.state && window.ZCommerz.state.user) || {};
        const digits = String(user.phone || '').replace(/\D/g, '').slice(-11);
        return /^01\d{9}$/.test(digits) ? digits : DEMO_NUMBER;
    }

    function getStatus() {
        return ew.status || null;
    }

    function setStatus(status) {
        ew.status = status;
        window.dispatchEvent(new CustomEvent('easywallet:status', { detail: status }));
    }

    const icons = () => window.lucide && lucide.createIcons({ attrs: { 'stroke-width': 1.75 } });

    function show(step) {
        clearInterval(ew.timer);
        document.querySelectorAll('.ew-step').forEach(s => s.hidden = s.id !== 'ew-step-' + step);
        if (step === 'done' && ew.opts.focus !== false) $('ewWalletLink').focus();
    }

    // Final screen: a linked wallet, or a new one that's live. Both are ready to take payments.
    // With onWallet (Payments page) the wallet itself loads just below, so this screen shrinks to a
    // one-line summary of which wallet payments go to: no big success message, no "Go to wallet".
    function showSubmitted() {
        const isNew = !!ew.isNew;
        const compact = !!ew.opts.onWallet;
        $('ew-step-done').classList.toggle('compact', compact);
        $('ewDonePill').className = 'status-pill success';
        $('ewDonePill').innerHTML = '<span class="dot"></span>' + (isNew ? 'Active' : 'Linked');
        $('ewDoneTitle').textContent = isNew ? 'Your Easy Wallet is ready' : 'Easy Wallet linked';
        $('ewDoneText').textContent = 'Customers can now pay online in your store.';
        $('ewDoneSummary').hidden = false;
        $('ewDoneNumber').textContent = '+88 ' + formatNumber(ew.linkNumber || ew.mobile);
        $('ewDoneHint').textContent = 'Payments go to this wallet. Use the switch above to pause online payments at any time.';
        $('ewDoneBtn').hidden = !ew.opts.onDone;
        // A new wallet opens with a ৳0 balance; a linked one with its own
        $('ewWalletLink').href = 'wallet.html?state=' + (isNew ? 'new' : 'active');
        // On the Payments page the wallet loads just below, so the button scrolls to it instead
        $('ewWalletLink').onclick = ew.opts.onWallet ? e => { e.preventDefault(); ew.opts.onWallet(); } : null;
        icons();
        show('done');
    }

    // ---- Link an existing wallet ----
    // 1 = entering the number, 2 = code sent, 3 = number verified (result showing)
    function setLinkStage(stage) {
        document.querySelectorAll('#ewLinkProgress li').forEach(li => {
            const n = Number(li.dataset.n);
            li.classList.toggle('is-done', n < stage);
            li.classList.toggle('is-current', n === stage);
            if (n === stage) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
        });
        const verified = stage === 3;
        $('ewLinkVerified').hidden = !verified;
        $('ewLinkNumberEdit').hidden = verified;
        if (verified) $('ewLinkVerifiedNumber').textContent = '+88 ' + formatNumber(ew.linkNumber);
    }

    // Result after the number is verified
    function renderLinkResult(state) {
        const box = $('ewLinkResult');
        const n = ew.linkNumber;
        const user = (window.ZCommerz && window.ZCommerz.state && window.ZCommerz.state.user) || {};
        const name = user.name || 'Wallet holder';
        const initials = name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
        const views = {
            checking: `<p class="ew-checking"><i data-lucide="loader-circle"></i>Looking up your wallet…</p>`,
            active: `
                <div class="ew-section-title"><i data-lucide="wallet"></i>Wallet found</div>
                <div class="ew-found">
                    <span class="ew-found-avatar" aria-hidden="true">${initials}</span>
                    <span class="ew-found-text"><b></b><small>Easy Wallet merchant</small><small class="ew-num">+88 ${maskNumber(n)}</small></span>
                    <span class="status-pill success"><span class="dot"></span>Active</span>
                </div>
                <p class="ew-hint">Online payments from your store will go to this wallet.</p>
                <div class="ew-result-actions">
                    <button type="button" class="ew-btn-primary" id="ewLinkConfirm" onclick="EasyWallet.confirmLink()"><i data-lucide="link"></i>Link wallet</button>
                </div>`,
            kyc_pending: `
                <div class="ew-result-msg warn">
                    <span class="ew-result-icon"><i data-lucide="clock"></i></span>
                    <div><b>Your wallet verification isn't finished</b>
                        <p>Complete KYC in the Easy Wallet app, then try again. You can't accept payments until it's done.</p></div>
                </div>
                <div class="ew-result-actions">
                    <button type="button" class="ew-btn-primary" onclick="EasyWallet.checkWallet()"><i data-lucide="rotate-ccw"></i>Try again</button>
                    <button type="button" class="ew-link" onclick="EasyWallet.changeLinkNumber()">Use another number</button>
                </div>`,
            not_found: `
                <div class="ew-result-msg">
                    <span class="ew-result-icon"><i data-lucide="search-x"></i></span>
                    <div><b>No Easy Wallet on +88 ${formatNumber(n)}</b>
                        <p>Check the number, or open a new wallet with it. The number is already verified.</p></div>
                </div>
                <div class="ew-result-actions">
                    <button type="button" class="ew-btn-primary" onclick="EasyWallet.openNewWithNumber()"><i data-lucide="wallet"></i>Open a new wallet</button>
                    <button type="button" class="ew-link" onclick="EasyWallet.changeLinkNumber()">Try another number</button>
                </div>`
        };
        box.innerHTML = views[state];
        const nameEl = box.querySelector('.ew-found-text b');
        if (nameEl) nameEl.textContent = name;
        box.hidden = false;
        icons();
    }

    function startTimer(resendId = 'ewResend', timerId = 'ewTimer') {
        let left = 30;
        const resend = $(resendId);
        const label = $(timerId);
        resend.disabled = true;
        label.hidden = false;
        label.textContent = 'in 00:30';
        clearInterval(ew.timer);
        ew.timer = setInterval(() => {
            left -= 1;
            label.textContent = 'in 00:' + String(left).padStart(2, '0');
            if (left <= 0) {
                clearInterval(ew.timer);
                resend.disabled = false;
                label.hidden = true;
            }
        }, 1000);
    }

    function wireInputs(root) {
        $('ewLinkMobile').addEventListener('keydown', e => { if (e.key === 'Enter') EasyWallet.sendLinkOtp(); });
        // Editing the number after a code was sent starts over for that number
        $('ewLinkMobile').addEventListener('input', () => {
            if ($('ewLinkOtpBlock').hidden && $('ewLinkResult').hidden) return;
            clearInterval(ew.timer);
            $('ewLinkOtpBlock').hidden = true;
            $('ewLinkResult').hidden = true;
            setLinkStage(1);
        });
        wireOtp(root, '#ewLinkOtp', () => EasyWallet.verifyLink());
    }

    // Code boxes: spread multi-digit input (SMS autofill, paste), Backspace goes back
    function wireOtp(root, selector, onEnter) {
        const boxes = [...root.querySelectorAll(selector + ' input')];
        boxes.forEach((box, i) => {
            box.addEventListener('input', () => {
                const digits = box.value.replace(/\D/g, '');
                box.value = digits.slice(0, 1);
                let next = i + 1;
                digits.slice(1).split('').forEach(d => { if (boxes[next]) boxes[next++].value = d; });
                if (digits) boxes[Math.min(next, boxes.length - 1)].focus();
            });
            box.addEventListener('keydown', e => {
                if (e.key === 'Backspace' && !box.value && boxes[i - 1]) boxes[i - 1].focus();
                if (e.key === 'Enter') onEnter();
            });
            box.addEventListener('paste', e => {
                const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, boxes.length);
                if (!digits) return;
                e.preventDefault();
                digits.split('').forEach((d, j) => { if (boxes[j]) boxes[j].value = d; });
                boxes[Math.min(digits.length, boxes.length) - 1].focus();
            });
        });
    }

    // Load Easy Wallet's sign-up in the frame. Only the masked number goes in; only the outcome comes back.
    function openNew(number, verifiedNow) {
        show('open');
        const frame = $('ewOpenFrame');
        if (!window.EasyWalletHost) return;   // easy-wallet-host.js isn't on this page
        EasyWalletHost.load(frame, {
            start: 'open',
            mobile: maskNumber(number),
            numberNote: verifiedNow ? 'verified_now' : 'zcommerz',
            // In a modal (Dashboard), the close button goes in the SDK's own header
            closable: !!ew.opts.onDone,
            onRequest: name => {
                if (name === 'cancel_open') EasyWallet.backToChoice();
                if (name === 'dismiss') EasyWallet.done();
            },
            onEvent: (name, msg) => { if (name === 'wallet_opened') EasyWallet.opened(msg.mobile); }
        });
        if (ew.opts.focus !== false) frame.focus();
    }

    window.EasyWallet = {
        mount(container, opts = {}) {
            ew.opts = opts;
            container.classList.add('ew-flow', opts.variant === 'inline' ? 'is-inline' : 'is-modal');
            container.innerHTML = TEMPLATE;
            wireInputs(container);
        },

        status: getStatus,

        clearStatus() { setStatus(null); },

        // The link-or-register choice, or the final screen if the merchant already finished on this page
        start({ forceNew = false, focus = true } = {}) {
            ew.opts.focus = focus;
            this.reset();
            if (getStatus() && !forceNew) showSubmitted();
            else show('choose');
            ew.opts.focus = true;
        },

        backToChoice() {
            show('choose');
            $('ewChooseLink').focus();
        },

        chooseNew() {
            this.reset();
            openNew(ew.mobile, false);
        },

        // ---- Link an existing wallet ----
        chooseLink() {
            $('ewLinkMobile').value = zcommerzNumber();
            $('ewLinkHint').textContent = 'Your ZCOMMERZ number is filled in. Change it if your wallet uses another number.';
            $('ewLinkMobileError').hidden = true;
            $('ewLinkOtpBlock').hidden = true;
            $('ewLinkResult').hidden = true;
            setLinkStage(1);
            show('link');
            $('ewLinkMobile').focus();
        },

        sendLinkOtp() {
            const input = $('ewLinkMobile');
            const value = input.value.trim() || zcommerzNumber();   // demo: no checks, any number goes
            $('ewLinkMobileError').hidden = true;
            ew.linkNumber = value;
            $('ewLinkMobileDisplay').textContent = '+88 ' + formatNumber(value);
            document.querySelectorAll('#ewLinkOtp input').forEach(i => i.value = '');
            $('ewLinkOtpError').hidden = true;
            $('ewLinkResult').hidden = true;
            $('ewLinkOtpBlock').hidden = false;
            setLinkStage(2);
            startTimer('ewLinkResend', 'ewLinkTimer');
            document.querySelector('#ewLinkOtp input').focus();
        },

        resendLinkOtp() {
            document.querySelectorAll('#ewLinkOtp input').forEach(i => i.value = '');
            startTimer('ewLinkResend', 'ewLinkTimer');
        },

        verifyLink() {
            $('ewLinkOtpError').hidden = true;   // demo: any code (or none) verifies
            clearInterval(ew.timer);
            $('ewLinkOtpBlock').hidden = true;
            setLinkStage(3);
            this.checkWallet();
        },

        checkWallet() {
            renderLinkResult('checking');
            setTimeout(() => {
                renderLinkResult(lookupWallet(ew.linkNumber));
                const first = $('ewLinkResult').querySelector('button');
                if (first) first.focus();
            }, 700);
        },

        changeLinkNumber() {
            $('ewLinkResult').hidden = true;
            $('ewLinkOtpBlock').hidden = true;
            setLinkStage(1);
            $('ewLinkHint').textContent = 'Enter the number your Easy Wallet uses.';
            const input = $('ewLinkMobile');
            input.select();
            input.focus();
        },

        confirmLink() {
            ew.isNew = false;
            setStatus('connected');
            showSubmitted();
        },

        // No wallet on a verified number: open a new one with that number
        openNewWithNumber() {
            const number = ew.linkNumber;
            this.reset();
            ew.mobile = number;
            openNew(number, true);
        },

        reset() {
            clearInterval(ew.timer);
            ew.mobile = zcommerzNumber();
            ew.pending = '';
            ew.editing = false;
        },

        stop() { clearInterval(ew.timer); },

        show,

        // The Easy Wallet frame finished its sign-up (PIN set, "Done" tapped): the new wallet is live
        opened(maskedNumber) {
            ew.linkNumber = '';   // the new wallet uses ew.mobile
            ew.isNew = true;
            if (maskedNumber) ew.mobile = maskedNumber;
            setStatus('connected');
            // The frame already said "You're all set!": close the setup (Dashboard shows the balance),
            // no second success screen. Without onDone, fall back to the summary screen.
            if (ew.opts.onDone) ew.opts.onDone(); else showSubmitted();
        },

        // A new wallet (৳0 balance) rather than a linked one
        isNew() { return !!ew.isNew; },

        // The wallet number in use: the linked one, or the new wallet's number
        number() { return ew.linkNumber || ew.mobile || ''; },

        done() {
            if (ew.opts.onDone) ew.opts.onDone();
        }
    };
})();
