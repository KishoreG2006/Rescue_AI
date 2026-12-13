import { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className="inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
      >
        <Download className="h-3.5 w-3.5 text-slate-700" />
        <span>{isIOS ? 'Install on iOS' : 'Install Mobile App'}</span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Smartphone className="h-4 w-4 text-slate-700" />
                Install RescueNet AI on Mobile
              </h3>
              <button type="button" onClick={() => setShowGuide(false)} aria-label="Close install guide">
                <X className="h-4 w-4 text-slate-500" />
              </button>
            </div>

            {isIOS ? (
              <div className="mt-4 space-y-2 text-xs text-slate-700">
                <p>1. Open this app directly in Safari on your iPhone or iPad (outside embedded preview).</p>
                <p>
                  2. Tap the <strong>Share</strong> icon in Safari&apos;s toolbar.
                </p>
                <p>
                  3. Scroll down and tap <strong>Add to Home Screen</strong>.
                </p>
              </div>
            ) : (
              <div className="mt-4 space-y-2 text-xs text-slate-700">
                <p>
                  1. Open this app URL directly in <strong>Chrome</strong> or <strong>Edge</strong> on your Android
                  device (browser install prompts are disabled inside embedded iframes).
                </p>
                <p>
                  2. Tap the browser menu (<strong>⋮</strong>) and select <strong>Install app</strong> or{' '}
                  <strong>Add to Home screen</strong>.
                </p>
                <p className="text-[11px] text-slate-500">
                  Once installed, RescueNet AI launches full-screen like a native app and caches core screens for
                  intermittent connectivity.
                </p>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}
