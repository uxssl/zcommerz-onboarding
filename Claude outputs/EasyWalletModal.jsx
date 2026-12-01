// Easy Wallet modal — options stacked vertically (niche niche)
// Tailwind CSS. Replace the logo <img> src with your real asset.

const options = [
  {
    key: "link",
    title: "Yes, link my wallet",
    meta: "About a minute",
    metaIcon: "clock",
    iconBg: "bg-indigo-50",
    iconColor: "text-indigo-600",
    icon: "link",
  },
  {
    key: "new",
    title: "No, open a new wallet",
    meta: "NID and a selfie",
    metaIcon: "id",
    iconBg: "bg-emerald-50",
    iconColor: "text-emerald-700",
    icon: "wallet",
  },
];

const Icon = ({ name, className = "" }) => {
  const p = {
    link: <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>,
    wallet: <><rect x="3" y="6" width="18" height="14" rx="2" /><path d="M3 10h18M16 14h2" /><path d="M5 6l11-3v3" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    id: <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="11" r="2" /><path d="M6 16c.5-1.5 1.7-2 3-2s2.5.5 3 2M14 10h4M14 13h3" /></>,
    arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
    close: <path d="M6 6l12 12M18 6L6 18" />,
  };
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" className={className}>
      {p[name]}
    </svg>
  );
};

export default function EasyWalletModal({ onClose, onSelect, logoSrc }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-lg overflow-hidden rounded-3xl bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-center gap-4 border-b border-slate-100 px-6 py-5">
          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-slate-200">
            <img src={logoSrc} alt="" className="h-8 w-8" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold text-slate-900">Easy Wallet</h2>
            <p className="text-sm text-slate-500">A digital wallet for merchants without a trade license</p>
          </div>
          <button onClick={onClose} aria-label="Close"
            className="rounded-full p-2 text-slate-500 hover:bg-slate-100">
            <Icon name="close" className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-6">
          <h3 className="mb-4 text-base font-semibold text-slate-900">
            Do you already have an Easy Wallet?
          </h3>

          {/* Stacked options */}
          <div className="flex flex-col gap-3">
            {options.map((o) => (
              <button key={o.key} onClick={() => onSelect?.(o.key)}
                className="group flex w-full items-center gap-4 rounded-2xl border border-slate-200 p-4 text-left transition hover:border-slate-300 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
                <div className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${o.iconBg} ${o.iconColor}`}>
                  <Icon name={o.icon} className="h-6 w-6" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-slate-900">{o.title}</div>
                  <div className="mt-1 inline-flex items-center gap-1.5 text-sm text-slate-500">
                    <Icon name={o.metaIcon} className="h-4 w-4" />
                    {o.meta}
                  </div>
                </div>
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-100 text-slate-500 transition group-hover:bg-slate-200 group-hover:text-slate-700">
                  <Icon name="arrow" className="h-4 w-4" />
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
