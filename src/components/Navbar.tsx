import { Bookmark, Database, Film, Home, Search, Settings, Tv } from "lucide-react";
import { useEffect, useState } from "react";
import { useAppStore, type ActiveTab } from "../store/useAppStore";

const NAV_ITEMS: { id: ActiveTab; label: string; icon: typeof Home }[] = [
  { id: "home", label: "Home", icon: Home },
  { id: "movies", label: "Movies", icon: Film },
  { id: "tv", label: "TV Shows", icon: Tv },
  { id: "mylist", label: "My List", icon: Bookmark },
  { id: "primewire", label: "PrimeWire DB", icon: Database },
];

export function Navbar() {
  const { activeTab, setActiveTab, setSearchOpen, setSettingsOpen, settings } =
    useAppStore();
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const missingApiKey =
    !settings?.tmdb_api_key?.trim() && settings?.has_builtin_tmdb_key !== "true";

  return (
    <header
      className={`fixed top-0 inset-x-0 z-40 transition-all duration-300 ${
        scrolled
          ? "bg-[#0B0B0F]/92 backdrop-blur-xl border-b border-white/8 shadow-2xl"
          : "bg-gradient-to-b from-[#0B0B0F]/90 via-[#0B0B0F]/50 to-transparent"
      }`}
    >
      <div className="max-w-[1680px] mx-auto px-6 md:px-10 h-16 flex items-center justify-between gap-6">
        <div className="flex items-center gap-8">
          <button
            onClick={() => setActiveTab("home")}
            className="flex items-center gap-2.5 group focus:outline-none"
          >
            <div className="w-8 h-8 rounded-lg bg-red-600 flex items-center justify-center shadow-lg shadow-red-600/30 group-hover:scale-105 transition-transform">
              <span className="text-white font-black text-lg leading-none tracking-tighter">
                F
              </span>
            </div>
            <span className="text-xl font-extrabold tracking-tight text-white">
              FREE<span className="text-red-500">FLIX</span>
            </span>
          </button>

          <nav className="hidden md:flex items-center gap-1">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  onClick={() => setActiveTab(id)}
                  className={`flex items-center gap-2 px-3.5 py-1.5 rounded-full text-sm font-medium transition-all duration-200 ${
                    active
                      ? "bg-white/12 text-white shadow-inner"
                      : "text-zinc-400 hover:text-white hover:bg-white/6"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => setSearchOpen(true)}
            className="flex items-center gap-2.5 px-3.5 py-1.5 rounded-full bg-white/8 hover:bg-white/14 border border-white/10 text-sm text-zinc-300 hover:text-white transition-all duration-200"
            title="Search (Ctrl+K or /)"
          >
            <Search className="w-4 h-4 text-zinc-400" />
            <span className="hidden sm:inline text-zinc-400">Search titles...</span>
            <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 text-[10px] font-mono bg-white/10 text-zinc-300 rounded">
              Ctrl K
            </kbd>
          </button>

          <button
            onClick={() => setSettingsOpen(true)}
            className="relative p-2 rounded-full bg-white/8 hover:bg-white/14 border border-white/10 text-zinc-300 hover:text-white transition-all duration-200"
            title="Settings"
          >
            <Settings className="w-4 h-4" />
            {missingApiKey && (
              <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-red-500 ring-2 ring-[#0B0B0F]" />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
