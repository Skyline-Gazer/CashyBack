import {Link2, Lock, Moon, Smartphone, Sun} from 'lucide-react';
import {useEffect, useState} from 'react';
import {AdminConsoleView} from './components/AdminConsoleView';
import {OfflineBanner} from './components/OfflineBanner';
import {PublicConverterView} from './components/PublicConverterView';
import {PWAInstallButton} from './components/PWAInstallButton';
import {ShortcutsGuideView} from './components/ShortcutsGuideView';
import {useTheme} from './hooks/useTheme';

type RoutePath = '/' | '/shortcuts' | '/admin';

function resolveRoute(pathname: string): RoutePath {
  if (pathname.startsWith('/admin')) return '/admin';
  if (pathname.startsWith('/shortcuts')) return '/shortcuts';
  return '/';
}

export default function App() {
  const [route, setRoute] = useState<RoutePath>(() =>
    typeof window !== 'undefined' ? resolveRoute(window.location.pathname) : '/'
  );
  // Admin Bearer token lives strictly in React state memory (never localStorage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const {theme, toggleTheme} = useTheme();

  useEffect(() => {
    const onPopState = () => {
      setRoute(resolveRoute(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigate = (next: RoutePath) => {
    if (next === route) return;
    window.history.pushState({}, '', next);
    setRoute(next);
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 pb-16 md:pb-0">
      {/* Strict 3-Zone Top Bar Contract (single-line, gap-8, no extra badges) */}
      <header className="sticky top-0 z-30 h-14 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-7xl mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => navigate('/')}
            className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            CashBack
          </button>

          {/* Zone 2: Clean single-line text navigation links */}
          <nav
            aria-label="主导航"
            className="hidden md:flex items-center gap-7 text-sm font-medium"
          >
            <button
              type="button"
              onClick={() => navigate('/')}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === '/'
                  ? 'text-teal-700 dark:text-teal-400 underline underline-offset-8 decoration-2'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              转链入口
            </button>
            <button
              type="button"
              onClick={() => navigate('/shortcuts')}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === '/shortcuts'
                  ? 'text-teal-700 dark:text-teal-400 underline underline-offset-8 decoration-2'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              快捷指令
            </button>
            <button
              type="button"
              onClick={() => navigate('/admin')}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                route === '/admin'
                  ? 'text-teal-700 dark:text-teal-400 underline underline-offset-8 decoration-2'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              私有后台
            </button>
          </nav>

          {/* Zone 3: Single primary contextual action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={toggleTheme}
              aria-label={theme === 'dark' ? '切换至浅色外观' : '切换至深色外观'}
              className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>浅色</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>深色</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      <OfflineBanner />

      <main className="flex-1">
        {route === '/' && (
          <PublicConverterView onNavigateShortcuts={() => navigate('/shortcuts')} />
        )}
        {route === '/shortcuts' && <ShortcutsGuideView />}
        {route === '/admin' && (
          <AdminConsoleView token={adminToken} onTokenChange={setAdminToken} />
        )}
      </main>

      {/* Quiet minimal footer */}
      <footer className="border-t border-slate-200/80 dark:border-slate-800/80 py-6 mt-auto">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-x-3 gap-y-1">
            <span>CashBack 个人 CPS 转链工具</span>
            <span aria-hidden="true">·</span>
            <a
              href="https://github.com/Skyline-Gazer/CashBack-Bot"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-slate-900 dark:hover:text-slate-100 underline-offset-4 hover:underline"
            >
              Skyline-Gazer/CashBack-Bot
            </a>
          </div>
          <div className="flex items-center gap-3">
            <PWAInstallButton variant="subtle" />
          </div>
        </div>
      </footer>

      {/* Mobile Bottom Tab Bar (compact 52px + safe area; total sticky height <15% viewport) */}
      <nav
        aria-label="移动端底部导航"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 pb-safe"
      >
        <div className="grid grid-cols-3 h-13">
          <button
            type="button"
            onClick={() => navigate('/')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              route === '/'
                ? 'text-teal-700 dark:text-teal-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Link2 className="w-5 h-5" aria-hidden="true" />
            <span>转链</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/shortcuts')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              route === '/shortcuts'
                ? 'text-teal-700 dark:text-teal-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Smartphone className="w-5 h-5" aria-hidden="true" />
            <span>快捷指令</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/admin')}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
              route === '/admin'
                ? 'text-teal-700 dark:text-teal-400'
                : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            <Lock className="w-5 h-5" aria-hidden="true" />
            <span>私有后台</span>
          </button>
        </div>
      </nav>
    </div>
  );
}
