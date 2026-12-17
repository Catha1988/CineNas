import { useState } from 'react';
import { Download, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export function PWAInstallButton() {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        title="Instalează CineNAS pe ecranul principal"
        className="inline-flex h-11 sm:h-9 items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap"
      >
        <Download className="h-4 w-4 text-red-400" />
        <span className="hidden sm:inline">Instalează</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          title="Adaugă CineNAS pe ecranul principal"
          className="inline-flex h-11 sm:h-9 items-center justify-center gap-1.5 rounded-xl sm:rounded-lg border border-white/10 bg-[#131722] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10 hover:text-white whitespace-nowrap"
        >
          <Download className="h-4 w-4 text-red-400" />
          <span className="hidden sm:inline">Instalează</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
            <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#131722] p-5 text-slate-100 shadow-2xl">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display text-base font-semibold text-white">
                  Instalează CineNAS pe iPhone / iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-slate-300">
                1. Apasă butonul <strong className="text-white">Share</strong> din bara de jos Safari.
                <br />
                2. Derulează și alege <strong className="text-white">Add to Home Screen</strong> (Adaugă pe ecranul principal).
              </p>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-4 w-full rounded-xl bg-red-600 py-2.5 text-xs font-semibold text-white hover:bg-red-500"
              >
                Am înțeles
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
