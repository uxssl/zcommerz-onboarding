/**
 * ZCommerz SaaS Core Logic
 * Simulates a backend + state management for the frontend prototype.
 */

const ZCommerzApp = {
    // Default Initial State
    defaults: {
        user: {
            name: 'Sarah Islam',
            email: 'sarah@example.com',
            avatar: 'assets/images/user-avatar.png'
        },
        store: {
            name: 'Urban Trends',
            domain: 'urbantrends.zcommerz.com',
            currency: '৳',
            theme: 'fashion', // fashion, tech, grocery
            delivery: {
                insideDhaka: 60,
                outsideDhaka: 120
            }
        },
        subscription: {
            plan: 'growth', // start, growth, pro
            status: 'trial', // trial, active, expired
            trialEnds: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString() // 3 days from now
        },
        checklist: {
            storeCreated: true,
            productAdded: false,
            deliverySetup: false,
            domainConnected: false,
            policiesAdded: false
        },
        products: [
            // Example initial product? Or empty? Let's keep it empty to force user to add one.
        ],
        orders: [
            { id: '#1001', customer: 'Rahim Ahmed', date: '2023-10-25', total: 1250, status: 'delivered', payment: 'paid' },
            { id: '#1002', customer: 'Nusrat Jahan', date: '2023-10-26', total: 3500, status: 'processing', payment: 'cod' },
            { id: '#1003', customer: 'Karim Ullah', date: '2023-10-27', total: 850, status: 'pending', payment: 'unpaid' }
        ],
        notifications: [
            { id: 1, text: 'Welcome to ZCommerz! Your trial started.', time: '2 hours ago', read: false },
            { id: 2, text: 'Please complete your store setup.', time: '1 day ago', read: false }
        ]
    },

    // Current State
    state: {},

    // Initialize the App
    init: function () {
        const stored = localStorage.getItem('zcommerz_state');
        if (stored) {
            this.state = JSON.parse(stored);
        } else {
            this.state = JSON.parse(JSON.stringify(this.defaults));
            this.save();
        }

        // Expose to window for easy debugging
        window.ZCommerz = this;
        console.log('ZCommerz App Initialized', this.state);
    },

    // Persistence
    save: function () {
        localStorage.setItem('zcommerz_state', JSON.stringify(this.state));
    },

    // --- Actions ---

    // Product Management
    addProduct: function (product) {
        // Enforce ID
        product.id = Date.now();
        product.createdAt = new Date().toISOString();

        this.state.products.push(product);
        this.state.checklist.productAdded = true;
        this.save();
        return product;
    },

    getProducts: function () {
        return this.state.products;
    },

    // Order Management
    getRecentOrders: function () {
        return this.state.orders.slice(0, 5); // Return last 5
    },

    getMetrics: function () {
        const totalSales = this.state.orders.reduce((sum, order) => sum + order.total, 0);
        const totalOrders = this.state.orders.length;
        const pendingOrders = this.state.orders.filter(o => o.status === 'pending').length;
        const deliveredOrders = this.state.orders.filter(o => o.status === 'delivered').length;

        return {
            totalSales,
            totalOrders,
            pendingOrders,
            deliveredOrders
        };
    },

    // Settings & Setup
    updateDeliverySettings: function (inside, outside) {
        this.state.store.delivery = { insideDhaka: inside, outsideDhaka: outside };
        this.state.checklist.deliverySetup = true;
        this.save();
    },

    updateSubscription: function (plan) {
        this.state.subscription.plan = plan;
        this.state.subscription.status = 'active';
        this.save();
    },

    updateTheme: function (themeName) {
        this.state.store.theme = themeName;
        this.save();
    },

    // --- UI Helpers ---

    // Renders the User Profile in top right
    renderHeaderProfile: function () {
        const profileContainer = document.querySelector('.user-profile');
        if (profileContainer) {
            profileContainer.innerHTML = `
                <div style="text-align: right; cursor: pointer; display: flex; align-items: center; gap: 0.75rem;">
                    <div>
                        <div style="font-weight: 600; font-size: 0.9rem; color: #0f172a;">${this.state.user.name}</div>
                        <div style="font-size: 0.8rem; color: #64748b;">${this.state.store.name}</div>
                    </div>
                     <div style="width: 36px; height: 36px; background: #e2e8f0; border-radius: 50%; display: flex; align-items: center; justify-content: center; overflow: hidden;">
                        <img src="https://ui-avatars.com/api/?name=${this.state.user.name}&background=0f766e&color=fff" style="width: 100%; height: 100%;">
                    </div>
                </div>
            `;
        }
    },

    // Updates Dashboard Metrics on load
    renderDashboardMetrics: function () {
        const metrics = this.getMetrics();

        const salesEl = document.querySelector('.metric-value.highlight');
        if (salesEl) salesEl.innerText = this.state.store.currency + metrics.totalSales.toLocaleString();

        // We need identifiers for other cards. Ideally we'd add IDs to the HTML.
        // For now, let's find by text content relative? Or just update assuming the order.
        // Let's add IDs to dashboard.html in the next step to make this robust.
    }
};

// Auto-init
ZCommerzApp.init();
