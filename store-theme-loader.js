const themes = {
    fashion: {
        primary: '#1c1917',
        bg: '#fafaf9',
        card: '#ffffff',
        text: '#292524',
        textMuted: '#78716c',
        fontHeading: "'Playfair Display', serif",
        fontBody: "'Inter', sans-serif",
        radius: '0px',
        fonts: ['https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600&family=Playfair+Display:ital,wght@0,400;0,700;1,400&display=swap']
    },
    tech: {
        primary: '#00f2fe',
        bg: '#0f172a',
        card: '#1e293b',
        text: '#f8fafc',
        textMuted: '#94a3b8',
        fontHeading: "'Orbitron', sans-serif",
        fontBody: "'Rajdhani', sans-serif",
        radius: '4px',
        fonts: ['https://fonts.googleapis.com/css2?family=Orbitron:wght@500;700&family=Rajdhani:wght@500;600;700&display=swap']
    },
    grocery: {
        primary: '#16a34a',
        bg: '#ffffff',
        card: '#ffffff',
        text: '#14532d',
        textMuted: '#64748b',
        fontHeading: "'Quicksand', sans-serif",
        fontBody: "'Quicksand', sans-serif",
        radius: '16px',
        fonts: ['https://fonts.googleapis.com/css2?family=Quicksand:wght@500;600;700&display=swap']
    }
};

function loadTheme() {
    const params = new URLSearchParams(window.location.search);
    const themeName = params.get('theme') || 'fashion'; // Default to fashion
    const config = themes[themeName];

    if (!config) return;

    // Load Fonts
    config.fonts.forEach(url => {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = url;
        document.head.appendChild(link);
    });

    // Set CSS Variables
    const root = document.documentElement;
    root.style.setProperty('--theme-primary', config.primary);
    root.style.setProperty('--theme-bg', config.bg);
    root.style.setProperty('--theme-card', config.card);
    root.style.setProperty('--theme-text', config.text);
    root.style.setProperty('--theme-text-muted', config.textMuted);
    root.style.setProperty('--theme-font-heading', config.fontHeading);
    root.style.setProperty('--theme-font-body', config.fontBody);
    root.style.setProperty('--theme-radius', config.radius);

    // Update Logo Text (Simulated)
    const brandEl = document.querySelector('.brand');
    if (brandEl) {
        if (themeName === 'fashion') brandEl.textContent = 'Aura.';
        if (themeName === 'tech') brandEl.textContent = 'CYBERSTORE';
        if (themeName === 'grocery') brandEl.textContent = 'FreshMart';
    }

    // Persist for links
    document.querySelectorAll('a').forEach(link => {
        if (!link.href.includes('theme=')) {
            const separator = link.href.includes('?') ? '&' : '?';
            // Only append to relative links or same domain
            if(link.getAttribute('href') && !link.getAttribute('href').startsWith('http') && !link.getAttribute('href').startsWith('#')) {
                 link.href = link.href + separator + 'theme=' + themeName;
            }
        }
    });
}

document.addEventListener('DOMContentLoaded', loadTheme);
