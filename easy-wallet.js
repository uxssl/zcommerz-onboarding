/**
 * Easy Wallet set-up, for merchants without a trade license.
 * EasyWallet.mount(container, { variant: 'modal' | 'inline', onDone, onWallet }) renders the flow into `container`.
 * After a link or a new wallet, "Go to wallet" calls onWallet if given, otherwise opens wallet.html.
 *
 * The flow opens on a choice:
 *  - "Yes, link my wallet": verify the wallet number with a code, then the wallet's status decides
 *    the result (active → link it, KYC pending → finish KYC first, not found → open a new wallet).
 *  - "No, open a new wallet": the sign-up form. The wallet number defaults to the merchant's
 *    ZCOMMERZ number (already verified at signup); a changed number is verified with a code.
 *
 * Nothing is saved: the outcome ('connected' or 'in_review') is kept only while the page is open,
 * and NID details, documents and the wallet number never leave the page.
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

    const UPLOAD_HINT = 'JPG or PNG';
    const upload = (label, icon, accept, extra = '', row = false) => `
        <label class="ew-upload${row ? ' row' : ''}">
            <input type="file" accept="${accept}" ${extra}>
            <span class="ew-upload-icon"><i data-lucide="${icon}"></i></span>
            <img class="ew-upload-preview" alt="" hidden>
            <span class="ew-upload-text">${label}</span>
            ${row ? '' : `<span class="ew-upload-hint">${UPLOAD_HINT}</span>`}
        </label>`;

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

    const field = (label, attrs) => `<div><label class="ew-label">${label}</label><input class="ew-input" ${attrs}></div>`;
    const ocr = (label, id) => field(label, `id="${id}" class="ew-input ocr" readonly placeholder="Waiting for NID"`);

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
                            <span class="ew-choice-meta"><i data-lucide="id-card"></i>NID and a selfie</span>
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

            <section class="ew-step" id="ew-step-form" hidden>
                <div class="ew-step-head">
                    <button type="button" class="ew-back inline" onclick="EasyWallet.backToChoice()"><i data-lucide="arrow-left"></i>Back</button>
                    <div class="ew-intro left">
                        <h4>Open a new Easy Wallet</h4>
                        <p>Verify your number and upload your NID. We'll review it before it goes live.</p>
                    </div>
                </div>

                <!-- Wallet number: ZCOMMERZ number by default, can be changed and re-verified -->
                <div class="ew-section">
                    <div class="ew-section-title"><i data-lucide="smartphone"></i>Easy Wallet number</div>

                    <div id="ewNumberView">
                        <div class="ew-verified">
                            <span id="ewFormMobile"></span>
                            <span class="ew-verified-right">
                                <span class="ew-verified-tag"><i data-lucide="badge-check"></i><span class="ew-verified-word">Verified</span></span>
                                <span class="ew-verified-sep" aria-hidden="true"></span>
                                <button type="button" class="ew-link" onclick="EasyWallet.editNumber()">Change</button>
                            </span>
                        </div>
                        <p class="ew-hint" id="ewNumberHint">Your ZCOMMERZ account number. Change it if you want a different wallet number.</p>
                    </div>

                    <div id="ewNumberEdit" class="ew-number-edit" hidden>
                        <div class="ew-field-row">
                            <div class="ew-phone">
                                <span>+88</span>
                                <input type="tel" id="ewMobile" aria-label="Easy Wallet number" inputmode="numeric" maxlength="11" placeholder="01XXXXXXXXX" autocomplete="tel-national">
                            </div>
                            <button type="button" class="ew-btn-primary" id="ewSendBtn" onclick="EasyWallet.sendOtp()">Send code</button>
                        </div>
                        <p class="ew-error" id="ewMobileError" hidden>Enter a valid 11-digit number starting with 01.</p>

                        <div id="ewOtpBlock" class="ew-otp-block" hidden>
                            <p class="ew-hint">Enter the 4-digit code sent to <b id="ewMobileDisplay"></b></p>
                            <div class="ew-field-row">
                                ${otpBoxes('ewOtp')}
                                <button type="button" class="ew-btn-primary" onclick="EasyWallet.verifyOtp()">Verify</button>
                            </div>
                            <p class="ew-error" id="ewOtpError" hidden>Enter the 4-digit code.</p>
                            <div class="ew-resend">
                                <button type="button" id="ewResend" onclick="EasyWallet.resendOtp()" disabled><i data-lucide="rotate-ccw"></i>Resend code</button>
                                <span id="ewTimer">in 00:30</span>
                            </div>
                        </div>

                        <button type="button" class="ew-link ew-cancel" onclick="EasyWallet.cancelEdit()">Keep current number</button>
                    </div>
                </div>

                <div class="ew-section">
                    <div class="ew-section-title"><i data-lucide="id-card"></i>NID &amp; verification</div>
                    <div class="ew-grid-3" id="ewNidUploads">
                        ${upload('NID front', 'id-card', 'image/*', 'data-nid')}
                        ${upload('NID back', 'id-card', 'image/*', 'data-nid')}
                        ${upload('Liveness photo', 'camera', 'image/*', 'capture="user"')}
                    </div>
                </div>

                <!-- HIDDEN FOR NOW: NID details, additional info, business details and nominee.
                     To bring them back, delete this comment line and the closing marker below.
                <div class="ew-section">
                    <div class="ew-section-title"><i data-lucide="sparkles"></i>Auto-filled from NID
                        <span class="ew-chip" id="ewOcrState">Upload NID to fill</span></div>
                    <div class="ew-grid-2">
                        ${ocr('Full name', 'ocrName')}
                        ${ocr('NID number', 'ocrNid')}
                        ${ocr("Father's name", 'ocrFather')}
                        ${ocr("Mother's name", 'ocrMother')}
                        ${ocr('Date of birth', 'ocrDob')}
                        ${ocr('Gender', 'ocrGender')}
                        ${ocr('Permanent address', 'ocrAddress')}
                        ${field('Present address', 'placeholder="Enter present address"')}
                    </div>
                </div>

                <div class="ew-section">
                    <div class="ew-section-title"><i data-lucide="pencil"></i>Additional info</div>
                    <div class="ew-grid-2">
                        ${field('Occupation', 'value="Business" readonly')}
                        ${field('Income source', 'placeholder="e.g. Online sales"')}
                        ${field('Monthly income (৳)', 'type="number" min="0" placeholder="e.g. 50000"')}
                    </div>
                    <div class="ew-grid-2 mt">
                        <div>
                            <label class="ew-label">Proof of occupation
                                <span class="ew-help" title="Upload a photo of your social media page to show your occupation"><i data-lucide="circle-help"></i></span></label>
                            ${upload('Click to upload', 'cloud-upload', 'image/*,.pdf', '', true)}
                        </div>
                        <div>
                            <label class="ew-label">Picture of workplace
                                <span class="ew-help" title="Upload a photo of your workplace (shop, factory, or product room)"><i data-lucide="circle-help"></i></span></label>
                            ${upload('Click to upload', 'cloud-upload', 'image/*', '', true)}
                        </div>
                    </div>
                </div>

                <div class="ew-section">
                    <div class="ew-section-title"><i data-lucide="map-pin"></i>Business details</div>
                    <div class="ew-grid-2">
                        ${field('Business or shop name', 'id="ewShopName" placeholder="Enter business or shop name"')}
                        ${field('Business address', 'placeholder="Enter business address"')}
                    </div>
                </div>

                <div class="ew-section">
                    <div class="ew-section-title"><i data-lucide="user-round-check"></i>Nominee</div>
                    <div class="ew-grid-2">
                        ${field('Name of nominee', 'placeholder="Enter nominee name"')}
                        ${field('Relation', 'placeholder="e.g. Spouse"')}
                        <div><label class="ew-label">Nominee NID front</label>${upload('Click to upload', 'cloud-upload', 'image/*', '', true)}</div>
                        <div><label class="ew-label">Nominee NID back</label>${upload('Click to upload', 'cloud-upload', 'image/*', '', true)}</div>
                    </div>
                </div>
                END HIDDEN FOR NOW -->

                <!-- HIDDEN FOR NOW: card requirement. Delete these comment markers to bring it back.
                <div class="ew-section ew-inline">
                    <span class="ew-section-title flat"><i data-lucide="credit-card"></i>Do you need a card?</span>
                    <div class="ew-radios">
                        <label><input type="radio" name="ewCard" value="yes"> Yes</label>
                        <label><input type="radio" name="ewCard" value="no"> No</label>
                    </div>
                </div>
                -->

            </section>

            <section class="ew-step" id="ew-step-done" hidden>
                <div class="ew-intro">
                    <span class="ew-intro-icon big amber" id="ewDoneIcon"><i data-lucide="clock"></i></span>
                    <h4 id="ewDoneTitle">Application submitted</h4>
                    <p id="ewDoneText">We're reviewing your Easy Wallet application and will notify you once it's approved.</p>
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
        </div>

        <div class="ew-foot" id="ewFoot" hidden>
            <div class="ew-foot-left">
                <label class="ew-terms">
                    <input type="checkbox" id="ewTerms">
                    <span>I agree to the <a href="#">Terms &amp; Conditions</a>.</span>
                </label>
                <span class="ew-foot-note" id="ewFootNote"></span>
            </div>
            <button type="button" class="ew-btn-primary" id="ewSubmit" onclick="EasyWallet.submit()" disabled>
                <i data-lucide="check"></i>Submit application</button>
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
        $('ewFoot').hidden = step !== 'form';
        if (step === 'done' && ew.opts.focus !== false) $('ewWalletLink').focus();
    }

    // Final screen for the current status: linked wallet, or application in review.
    // With onWallet (Payments page) the wallet itself loads just below, so this screen shrinks to a
    // one-line summary of which wallet payments go to: no big success message, no "Go to wallet".
    function showSubmitted() {
        const linked = getStatus() === 'connected';
        const compact = !!ew.opts.onWallet;
        $('ew-step-done').classList.toggle('compact', compact);
        $('ewDonePill').className = 'status-pill ' + (linked ? 'success' : 'warn');
        $('ewDonePill').innerHTML = '<span class="dot"></span>' + (linked ? 'Linked' : 'In review');
        $('ewDoneIcon').className = 'ew-intro-icon big ' + (linked ? 'green' : 'amber');
        $('ewDoneIcon').innerHTML = `<i data-lucide="${linked ? 'circle-check' : 'clock'}"></i>`;
        $('ewDoneTitle').textContent = linked ? 'Easy Wallet linked' : 'Application submitted';
        $('ewDoneText').textContent = linked
            ? 'Customers can now pay online in your store.'
            : "We're reviewing your Easy Wallet application and will notify you once it's approved.";
        $('ewDoneSummary').hidden = !linked && !compact;
        $('ewDoneNumber').textContent = '+88 ' + formatNumber(ew.linkNumber || ew.mobile);
        $('ewDoneHint').textContent = linked
            ? 'Payments go to this wallet. Use the switch above to pause online payments at any time.'
            : compact ? "Easy Wallet is reviewing your application. We'll let you know once it's approved."
                : 'You can keep setting up your store while we review it.';
        $('ewDoneBtn').hidden = !ew.opts.onDone;
        // Linked wallet → the wallet is ready to use. New wallet → its status (in review, then set PIN).
        $('ewWalletLink').href = 'wallet.html?state=' + (linked ? 'active' : 'in_review');
        $('ewWalletLink').querySelector('span').textContent = linked ? 'Go to wallet' : 'See wallet status';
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

    // Submit needs the terms ticked and no unverified number change in progress
    function updateSubmit() {
        $('ewSubmit').disabled = !$('ewTerms').checked || ew.editing;
        $('ewFootNote').textContent = ew.editing ? 'Verify the new number, or keep the current one, to submit.' : '';
    }

    function renderNumber(hint) {
        $('ewFormMobile').textContent = '+88 ' + formatNumber(ew.mobile);
        $('ewNumberHint').textContent = hint ||
            'Your ZCOMMERZ account number. Change it if you want a different wallet number.';
        $('ewNumberView').hidden = ew.editing;
        $('ewNumberEdit').hidden = !ew.editing;
        updateSubmit();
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

    function onUpload(input) {
        const label = input.closest('.ew-upload');
        const text = label.querySelector('.ew-upload-text');
        const hint = label.querySelector('.ew-upload-hint');
        const icon = label.querySelector('.ew-upload-icon');
        const preview = label.querySelector('.ew-upload-preview');
        if (!label.dataset.label) label.dataset.label = text.textContent;
        const file = input.files && input.files[0];
        label.classList.toggle('has-file', !!file);
        text.textContent = file ? file.name : label.dataset.label;
        if (hint) hint.textContent = file ? 'Replace' : UPLOAD_HINT;

        // Show a thumbnail of the picked image; it stays in the browser only
        if (preview.src) URL.revokeObjectURL(preview.src);
        const isImage = file && file.type.startsWith('image/');
        if (isImage) preview.src = URL.createObjectURL(file);
        else preview.removeAttribute('src');
        preview.hidden = !isImage;
        icon.hidden = isImage;
        if (input.hasAttribute('data-nid')) maybeRunOcr();
    }

    // Prototype OCR: once both NID sides are uploaded, fill the read-only fields with placeholders
    function maybeRunOcr() {
        const nid = [...document.querySelectorAll('#ewNidUploads input[data-nid]')];
        if (!nid.every(i => i.files && i.files.length)) return;
        const chip = $('ewOcrState');
        if (!chip) return;   // auto-filled NID fields are hidden for now
        chip.textContent = 'Reading NID…';
        setTimeout(() => {
            const user = (window.ZCommerz && window.ZCommerz.state && window.ZCommerz.state.user) || {};
            const values = {
                ocrName: user.name || '[FULL_NAME]',
                ocrNid: '[NID_NUMBER]',
                ocrFather: "[FATHER'S_NAME]",
                ocrMother: "[MOTHER'S_NAME]",
                ocrDob: '[DATE_OF_BIRTH]',
                ocrGender: '[GENDER]',
                ocrAddress: '[PERMANENT_ADDRESS]'
            };
            Object.entries(values).forEach(([id, v]) => {
                $(id).value = v;
                $(id).classList.add('filled');
            });
            chip.textContent = 'Filled from NID';
            chip.classList.add('ok');
        }, 800);
    }

    function wireInputs(root) {
        root.querySelectorAll('.ew-upload input[type=file]').forEach(i => i.addEventListener('change', () => onUpload(i)));
        $('ewTerms').addEventListener('change', updateSubmit);
        $('ewMobile').addEventListener('keydown', e => { if (e.key === 'Enter') EasyWallet.sendOtp(); });
        $('ewLinkMobile').addEventListener('keydown', e => { if (e.key === 'Enter') EasyWallet.sendLinkOtp(); });
        // Editing the number after a code was sent starts over for that number
        $('ewLinkMobile').addEventListener('input', () => {
            if ($('ewLinkOtpBlock').hidden && $('ewLinkResult').hidden) return;
            clearInterval(ew.timer);
            $('ewLinkOtpBlock').hidden = true;
            $('ewLinkResult').hidden = true;
            setLinkStage(1);
        });
        wireOtp(root, '#ewOtp', () => EasyWallet.verifyOtp());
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
            show('form');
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
            const value = input.value.trim();
            const valid = /^01\d{9}$/.test(value);
            $('ewLinkMobileError').hidden = valid;
            if (!valid) { input.focus(); return; }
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
            const code = [...document.querySelectorAll('#ewLinkOtp input')].map(i => i.value).join('');
            const ok = /^\d{4}$/.test(code);   // prototype: any 4 digits pass
            $('ewLinkOtpError').hidden = ok;
            if (!ok) return;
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
            setStatus('connected');
            showSubmitted();
        },

        // No wallet on a verified number: open a new one with that number
        openNewWithNumber() {
            const number = ew.linkNumber;
            this.reset();
            ew.mobile = number;
            renderNumber('Verified just now. This will be your Easy Wallet number.');
            show('form');
        },

        reset() {
            clearInterval(ew.timer);
            ew.mobile = zcommerzNumber();
            ew.pending = '';
            ew.editing = false;
            document.querySelectorAll('#ew-step-form input').forEach(i => {
                if (i.type === 'file') { i.value = ''; onUpload(i); }
                else if (i.type === 'checkbox') i.checked = false;
                else if (i.type === 'radio') i.checked = false;   // no default answer
                else if (!i.readOnly || i.classList.contains('ocr')) i.value = '';
            });
            $('ewTerms').checked = false;
            document.querySelectorAll('#ew-step-form .ocr').forEach(i => i.classList.remove('filled'));
            // These fields are hidden for now, so only touch them if they're on the page
            if ($('ewOcrState')) {
                $('ewOcrState').textContent = 'Upload NID to fill';
                $('ewOcrState').classList.remove('ok');
            }
            const store = (window.ZCommerz && window.ZCommerz.state && window.ZCommerz.state.store) || {};
            if (store.name && $('ewShopName')) $('ewShopName').value = store.name;
            renderNumber();
        },

        stop() { clearInterval(ew.timer); },

        show,

        // ---- Change the wallet number ----
        editNumber() {
            ew.editing = true;
            $('ewMobile').value = '';
            $('ewMobileError').hidden = true;
            $('ewOtpBlock').hidden = true;
            renderNumber();
            $('ewMobile').focus();
        },

        cancelEdit() {
            clearInterval(ew.timer);
            ew.editing = false;
            renderNumber();
        },

        sendOtp() {
            const input = $('ewMobile');
            const value = input.value.trim();
            const valid = /^01\d{9}$/.test(value);
            $('ewMobileError').hidden = valid;
            if (!valid) { input.focus(); return; }
            ew.pending = value;
            $('ewMobileDisplay').textContent = '+88 ' + formatNumber(value);
            document.querySelectorAll('#ewOtp input').forEach(i => i.value = '');
            $('ewOtpError').hidden = true;
            $('ewOtpBlock').hidden = false;
            startTimer();
            document.querySelector('#ewOtp input').focus();
        },

        resendOtp() {
            document.querySelectorAll('#ewOtp input').forEach(i => i.value = '');
            startTimer();
        },

        verifyOtp() {
            const code = [...document.querySelectorAll('#ewOtp input')].map(i => i.value).join('');
            const ok = /^\d{4}$/.test(code);   // prototype: any 4 digits pass
            $('ewOtpError').hidden = ok;
            if (!ok) return;
            clearInterval(ew.timer);
            ew.mobile = ew.pending;
            ew.editing = false;
            renderNumber('New number verified. This will be your Easy Wallet number.');
        },

        submit() {
            if ($('ewSubmit').disabled) return;
            ew.linkNumber = '';   // the new wallet uses ew.mobile
            setStatus('in_review');
            showSubmitted();
        },

        // The wallet number in use: the linked one, or the number on the new wallet application
        number() { return ew.linkNumber || ew.mobile || ''; },

        // The wallet was approved (reported by the wallet itself): show it as linked
        approve() {
            if (getStatus() !== 'in_review') return;
            setStatus('connected');
            showSubmitted();
        },

        done() {
            if (ew.opts.onDone) ew.opts.onDone();
        }
    };
})();
