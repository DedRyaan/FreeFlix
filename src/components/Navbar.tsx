import {
  Bookmark,
  Cloud,
  Film,
  Home,
  RefreshCw,
  Search,
  Settings,
  Tv,
} from "lucide-react";
import { useEffect, useState } from "react";
import { isTouchPhoneViewport } from "../lib/androidBridge";
import { useAppStore, type ActiveTab } from "../store/useAppStore";

const NAV_ITEMS: { id: ActiveTab; label: string; icon: typeof Home }[] = [
  { id: "home", label: "Home", icon: Home },
  { id: "movies", label: "Movies", icon: Film },
  { id: "tv", label: "TV Shows", icon: Tv },
  { id: "mylist", label: "My List", icon: Bookmark },
];

export function Navbar() {
  const {
    activeTab,
    setActiveTab,
    setSearchOpen,
    setSettingsOpen,
    setSyncOpen,
    syncing,
    syncLive,
    lastSyncError,
    settings,
    playerSession,
    isPipMode,
    isMobileMiniPlayer,
  } = useAppStore();
  const [scrolled, setScrolled] = useState(false);
  const isTouchUi = isTouchPhoneViewport();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 20);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  if ((playerSession && !isMobileMiniPlayer) || isPipMode) {
    return null;
  }

  const missingApiKey =
    !settings?.tmdb_api_key?.trim() && settings?.has_builtin_tmdb_key !== "true";
  const isSynced = (settings?.sync_code || "").trim().length >= 12;

  return (
    <>
      <header
        className={`fixed top-0 inset-x-0 z-40 pt-safe transition-colors duration-300 ${
          scrolled
            ? "bg-[#0B0B0B]/92 backdrop-blur-xl border-b border-[var(--ff-border)]"
            : "bg-gradient-to-b from-[#0B0B0B]/88 via-[#0B0B0B]/40 to-transparent"
        }`}
      >
        <div className="max-w-[1680px] mx-auto px-4 md:px-10 h-14 md:h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-8 md:gap-10 min-w-0">
            <button
              onClick={() => setActiveTab("home")}
              className="flex items-center gap-2.5 group focus:outline-none cursor-pointer shrink-0"
            >
              <div className="w-7 h-7 md:w-8 md:h-8 rounded-md bg-[#E50914] flex items-center justify-center group-hover:bg-[#F40612] transition-colors">
                <span className="text-white font-black text-base md:text-lg leading-none tracking-tighter">
                  F
                </span>
              </div>
              <span className="text-[17px] md:text-[20px] font-black tracking-tight uppercase text-white">
                FREE<span className="text-[#E50914]">FLIX</span>
              </span>
            </button>

            <nav className="hidden md:flex items-center gap-6">
              {NAV_ITEMS.map(({ id, label }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    onClick={() => setActiveTab(id)}
                    className={`relative py-2 text-sm font-medium transition-colors cursor-pointer ${
                      active
                        ? "text-[#FFFFFF]"
                        : "text-[#A3A3A3] hover:text-[#FFFFFF]"
                    }`}
                  >
                    <span>{label}</span>
                    {active && (
                      <span className="absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-[var(--ff-accent)]" />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2 md:gap-2.5 shrink-0">
            <button
              onClick={() => setSearchOpen(true)}
              className="flex items-center gap-2 px-2.5 sm:px-3.5 py-1.5 rounded-lg bg-[#FFFFFF]/[0.06] hover:bg-[#FFFFFF]/[0.11] border border-[var(--ff-border)] text-sm text-[#A3A3A3] hover:text-[#FFFFFF] transition-colors cursor-pointer"
              title={isTouchUi ? "Search titles" : "Search (Ctrl+K or /)"}
            >
              <Search className="w-4 h-4 shrink-0" />
              <span className="hidden sm:inline text-xs font-medium">
                {isTouchUi ? "Search" : "Search"}
              </span>
              {!isTouchUi && (
                <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono bg-[#FFFFFF]/[0.07] text-[#A3A3A3] rounded">
                  /
                </kbd>
              )}
            </button>

            <button
              onClick={() => setSyncOpen(true)}
              className={`relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-sm transition-colors cursor-pointer ${
                isSynced
                  ? "bg-[#46D369]/[0.10] hover:bg-[#46D369]/[0.16] border-[#46D369]/30 text-[#DCFCE7]"
                  : "bg-[#FFFFFF]/[0.06] hover:bg-[#FFFFFF]/[0.11] border-[var(--ff-border)] text-[#A3A3A3] hover:text-[#FFFFFF]"
              }`}
              title={
                syncing
                  ? "Syncing..."
                  : isSynced
                  ? lastSyncError
                    ? "Sync issue — tap to review"
                    : syncLive
                    ? "Live instant sync active"
                    : "Cloud Sync connected"
                  : "Sync across devices"
              }
            >
              {syncing ? (
                <RefreshCw className="w-4 h-4 animate-spin text-[var(--ff-accent)]" />
              ) : (
                <Cloud className="w-4 h-4 shrink-0" />
              )}
              <span className="hidden lg:inline text-xs font-medium">
                {syncing ? "Syncing" : isSynced ? "Synced" : "Sync"}
              </span>
              {isSynced && !syncing && (
                <span
                  className={`absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full ring-2 ring-[#0B0B0B] ${
                    lastSyncError ? "bg-[#EF4444]" : "bg-[#46D369]"
                  }`}
                />
              )}
            </button>

            <button
              onClick={() => setSettingsOpen(true)}
              className="relative p-2 rounded-lg bg-[#FFFFFF]/[0.06] hover:bg-[#FFFFFF]/[0.11] border border-[var(--ff-border)] text-[#A3A3A3] hover:text-[#FFFFFF] transition-colors cursor-pointer"
              title="Settings"
            >
              <Settings className="w-4 h-4" />
              {missingApiKey && (
                <span className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-[var(--ff-accent)] ring-2 ring-[#0B0B0B]" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Phone Bottom Tab Bar (4 clean evenly-spaced tabs) */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#0B0B0B]/96 backdrop-blur-xl border-t border-[var(--ff-border)] pb-safe"
      >
        <div className="grid grid-cols-4 h-15 px-1">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            const shortLabel = id === "tv" ? "TV" : label;
            return (
              <button
                key={id}
                onClick={() => setActiveTab(id)}
                className={`relative flex flex-col items-center justify-center gap-1 py-1.5 text-[10px] font-medium transition-colors cursor-pointer ${
                  active ? "text-[#FFFFFF]" : "text-[#737373] hover:text-[#A3A3A3]"
                }`}
              >
                {active && (
                  <span className="absolute top-0 w-8 h-[2px] rounded-full bg-[var(--ff-accent)]" />
                )}
                <Icon
                  className={`w-4.5 h-4.5 ${
                    active ? "text-[var(--ff-accent)]" : "text-[#737373]"
                  }`}
                />
                <span className="truncate max-w-full px-1">{shortLabel}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </>
  );
}
