/**
 * Shared merchant-panel shell: sidebar, header and store/plan details.
 * Pages provide <aside id="dashSidebar"> and <header id="dashHeader" data-variant="welcome|plan">,
 * and set <body data-page="dashboard|payments|...">.
 */
(function () {
    const PLAN_INFO = {
        start: { name: 'Start', yearly: '5,000' },
        growth: { name: 'Growth', yearly: '10,500' },
        pro: { name: 'Pro', yearly: '23,500' }
    };

    // Main menu: only built pages get a real link
    const MAIN_NAV = [
        { key: 'dashboard', label: 'Dashboard', icon: 'chart-no-axes-column', href: 'dashboard.html' },
        { key: 'facebook', label: 'Facebook', fb: true },
        { key: 'products', label: 'Products', icon: 'box', tint: 'ic-blue' },
        { key: 'theme', label: 'Theme', icon: 'palette', tint: 'ic-rose' },
        { key: 'payments', label: 'Payments', icon: 'credit-card', tint: 'ic-green', href: 'payments.html' },
        { key: 'wallet', label: 'Easy Wallet', icon: 'wallet', tint: 'ic-violet', href: 'wallet.html' }
    ];

    const MORE_NAV = [
        { items: [['Plans & Subscription', 'gem', 'ic-violet'], ['Live Chat', 'message-square', 'ic-blue']] },
        { title: 'Product Catalog', items: [['Manage Categories', 'layout-grid', 'ic-violet'], ['Product Specification', 'sliders-vertical', 'ic-amber'], ['Brands', 'tag', 'ic-rose']] },
        { title: 'Sales & Customers', items: [['Order Management', 'clipboard', 'ic-green'], ['Customer Management', 'users', 'ic-cyan']] },
        { title: 'Marketing & Growth', items: [['Campaigns', 'gift', 'ic-red'], ['Coupons', 'ticket', 'ic-orange']] },
        { title: 'Store Configuration', items: [['Store Settings', 'settings', 'ic-slate'], ['Media Gallery', 'image', 'ic-fuchsia']] },
        { title: 'Staff Management', items: [['Roles', 'briefcase', 'ic-blue'], ['Staff', 'user-check', 'ic-teal']] },
        { title: 'Reports & Analytics', items: [['Inventory Aging', 'package', 'ic-amber'], ['Abandoned Cart', 'shopping-cart', 'ic-red']] },
        { title: 'Billing & Plans', items: [['Payment History', 'receipt', 'ic-green']] }
    ];

    const FB_ICON = '<svg class="icon-fb" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#1877F2"/>' +
        '<path fill="#fff" d="M15.1 12.6l.4-2.7h-2.6V8.2c0-.7.4-1.5 1.5-1.5h1.2V4.4s-1.1-.2-2.1-.2c-2.2 0-3.6 1.3-3.6 3.7v2h-2.4v2.7h2.4V23h2.9v-10.4h2.3z"/></svg>';

    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

    function state() {
        return (window.ZCommerz && window.ZCommerz.state) || {};
    }

    function details() {
        const st = state();
        const plan = PLAN_INFO[(st.subscription || {}).plan] || PLAN_INFO.pro;
        const storeName = (st.store && st.store.name) || 'Urban Trends';
        return {
            firstName: ((st.user && st.user.name) || 'Sarah').split(' ')[0],
            storeName,
            initials: storeName.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(),
            planName: plan.name,
            planPrice: plan.yearly
        };
    }

    // ?license=no / ?license=yes overrides the saved answer, handy for demos
    function hasTradeLicense() {
        const param = new URLSearchParams(location.search).get('license');
        if (param === 'no') return false;
        if (param === 'yes') return true;
        return (state().store || {}).hasTradeLicense !== false;
    }

    function renderSidebar() {
        const aside = document.getElementById('dashSidebar');
        if (!aside) return;
        const page = document.body.dataset.page;
        const link = item => {
            const icon = item.fb ? FB_ICON : `<i data-lucide="${item.icon}"${item.tint ? ` class="${item.tint}"` : ''}></i>`;
            return `<a href="${item.href || '#'}" class="nav-item${item.key === page ? ' active' : ''}"` +
                `${item.key === page ? ' aria-current="page"' : ''}>${icon}<span>${esc(item.label)}</span></a>`;
        };
        const more = MORE_NAV.map(group =>
            (group.title ? `<div class="nav-section">${esc(group.title)}</div>` : '') +
            group.items.map(([label, icon, tint]) =>
                `<a href="#" class="nav-item sub"><i data-lucide="${icon}" class="${tint}"></i><span>${esc(label)}</span></a>`).join('')
        ).join('');

        aside.innerHTML = `
            <div class="sidebar-brand"><img src="assets/images/logo.svg" alt="ZCOMMERZ" class="brand-logo"></div>
            <button class="sidebar-collapse" type="button" onclick="toggleSidebar()" aria-label="Collapse sidebar">
                <i data-lucide="chevron-left"></i></button>
            <nav class="sidebar-nav">
                ${MAIN_NAV.map(link).join('')}
                <button type="button" class="nav-item nav-group-toggle" id="moreToggle" onclick="toggleMore()" aria-expanded="false">
                    <i data-lucide="layers"></i><span>More Features</span><i data-lucide="chevron-down" class="nav-chevron"></i>
                </button>
                <div class="nav-submenu" id="moreMenu" hidden>${more}</div>
            </nav>`;
    }

    function renderHeader() {
        const header = document.getElementById('dashHeader');
        if (!header) return;
        const d = details();
        const left = header.dataset.variant === 'plan'
            ? `<span class="header-plan"><span class="dot"></span><b>${esc(d.planName)}</b> · yearly billing · ৳${esc(d.planPrice)}
                   <span class="header-plan-tag">Current plan</span></span>`
            : `<div><h1 class="welcome">Welcome back, ${esc(d.firstName)} 👋</h1>
                   <div class="welcome-sub"><span class="plan-pill">${esc(d.planName)}</span>yearly billing · ৳${esc(d.planPrice)}</div></div>`;

        header.innerHTML = `
            <div class="header-left">
                <button class="icon-btn mobile-menu" type="button" onclick="toggleSidebar(true)" aria-label="Open menu">
                    <i data-lucide="menu"></i></button>
                ${left}
            </div>
            <div class="header-right">
                <span class="live-pill"><span class="dot"></span>Live</span>
                <a href="#" class="header-btn"><i data-lucide="external-link"></i><span>View store</span></a>
                <a href="#" class="header-btn"><i data-lucide="download"></i><span>User manual</span></a>
                <a href="#" class="header-btn"><span>Instant Checkout</span></a>
                <button class="icon-btn" type="button" aria-label="Help"><i data-lucide="circle-help"></i></button>
                <button class="icon-btn" type="button" aria-label="Notifications"><i data-lucide="bell"></i></button>
                <button class="profile-chip" type="button">
                    <span class="avatar">${esc(d.initials)}</span>
                    <span class="profile-text"><span class="profile-name">${esc(d.storeName)}</span>
                        <span class="profile-role">Owner</span></span>
                    <i data-lucide="chevron-down"></i>
                </button>
            </div>`;
    }

    // Fill any [data-bind] placeholders left in page markup
    function applyBindings() {
        const d = details();
        document.querySelectorAll('[data-bind]').forEach(el => {
            const v = d[el.dataset.bind];
            if (v) el.textContent = v;
        });
    }

    window.toggleMore = function () {
        const menu = document.getElementById('moreMenu');
        const btn = document.getElementById('moreToggle');
        menu.hidden = !menu.hidden;
        btn.setAttribute('aria-expanded', String(!menu.hidden));
        btn.classList.toggle('open', !menu.hidden);
    };

    window.toggleSidebar = function (force) {
        const layout = document.getElementById('dashLayout');
        if (window.matchMedia('(max-width: 991px)').matches) {
            layout.classList.toggle('sidebar-open', force);
        } else {
            layout.classList.toggle('sidebar-collapsed');
        }
    };

    window.Dash = { state, details, hasTradeLicense };

    renderSidebar();
    renderHeader();
    applyBindings();
})();
