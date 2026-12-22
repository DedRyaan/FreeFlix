import {
  Check,
  Cloud,
  Download,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Play,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  SlidersHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { isAndroidPlatform } from "../lib/androidBridge";
import { formatRelativeSyncTime } from "../lib/syncCode";
import { api, type ProxyStats } from "../lib/tauri";
import { useAppStore } from "../store/useAppStore";

type SettingsSection = "general" | "playback" | "servers" | "network" | "updates";

const DEFAULT_DOMAINS = {
  primewire_domain: "https://primewire.mov",
  vidfast_domain: "https://vidfast.pro",
  vidlink_domain: "https://vidlink.pro",
  vidsrc_domain: "https://vidsrc.sh",
  vidcore_domain: "https://vidcore.org",
};

const SECTIONS: { id: SettingsSection; label: string; icon: typeof SlidersHorizontal }[] = [
  { id: "general", label: "General", icon: SlidersHorizontal },
  { id: "playback", label: "Playback", icon: Play },
  { id: "servers", label: "Servers", icon: Server },
  { id: "network", label: "Network", icon: Globe },
  { id: "updates", label: "Updates", icon: Download },
];

function normalizeUrl(raw: string, allowEmpty = true): { value: string; error?: string } {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) {
    return allowEmpty
      ? { value: "" }
      : { value: "", error: "Domain cannot be empty" };
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (!parsed.hostname || !parsed.hostname.includes(".")) {
      return { value: trimmed, error: "Enter a valid domain (e.g. https://example.com)" };
    }
    return { value: withScheme };
  } catch {
    return { value: trimmed, error: "Enter a valid URL (e.g. https://example.com)" };
  }
}

function ToggleRow({
  title,
  description,
  checked,
  onChange,
  badge,
}: {
  title: string;
  description: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  badge?: string;
}) {
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onChange(!checked)}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          onChange(!checked);
        }
      }}
      className="flex items-center justify-between gap-4 p-3.5 rounded-lg bg-[#0B0B0B] hover:bg-[#191919] border border-white/10 transition-colors cursor-pointer select-none"
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-sm font-medium text-white">{title}</p>
          {badge && (
            <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-medium text-[#A3A3A3]">
              {badge}
            </span>
          )}
        </div>
        <p className="text-xs text-[#737373] leading-relaxed">{description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        onClick={(e) => {
          e.stopPropagation();
          onChange(!checked);
        }}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#E50914]/50 ${
          checked ? "bg-[#E50914]" : "bg-[#333333]"
        }`}
      >
        <span
          className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow transition-transform ${
            checked ? "translate-x-[22px]" : "translate-x-[3px]"
          }`}
        />
      </button>
    </div>
  );
}

interface FormState {
  tmdb_api_key: string;
  primewire_domain: string;
  vidfast_domain: string;
  vidlink_domain: string;
  vidsrc_domain: string;
  vidcore_domain: string;
  stream_addon_url: string;
  default_subtitle_lang: string;
  preferred_quality: string;
  autoplay_next_episode: boolean;
  auto_skip_intro: boolean;
  auto_skip_credits: boolean;
  doh_enabled: boolean;
  isp_tunnel_always: boolean;
  proxy_buffer_size_mb: number;
  update_manifest_url: string;
}

function fromSettings(s: ReturnType<typeof useAppStore.getState>["settings"]): FormState {
  const parsedBuf = Number(s?.proxy_buffer_size_mb || 64);
  const clampedBuf = Number.isFinite(parsedBuf)
    ? Math.max(16, Math.min(128, Math.round(parsedBuf / 16) * 16))
    : 64;
  return {
    tmdb_api_key: s?.tmdb_api_key || "",
    primewire_domain: s?.primewire_domain || DEFAULT_DOMAINS.primewire_domain,
    vidfast_domain: s?.vidfast_domain || DEFAULT_DOMAINS.vidfast_domain,
    vidlink_domain: s?.vidlink_domain || DEFAULT_DOMAINS.vidlink_domain,
    vidsrc_domain: s?.vidsrc_domain || DEFAULT_DOMAINS.vidsrc_domain,
    vidcore_domain: s?.vidcore_domain || DEFAULT_DOMAINS.vidcore_domain,
    stream_addon_url: s?.stream_addon_url || "",
    default_subtitle_lang: s?.default_subtitle_lang || "en",
    preferred_quality: s?.preferred_quality || "1080p",
    autoplay_next_episode: s?.autoplay_next_episode !== "false",
    auto_skip_intro: s?.auto_skip_intro !== "false",
    auto_skip_credits: s?.auto_skip_credits !== "false",
    doh_enabled: s?.doh_enabled !== "false",
    isp_tunnel_always: s?.isp_tunnel_mode === "always",
    proxy_buffer_size_mb: clampedBuf,
    update_manifest_url: s?.update_manifest_url || "",
  };
}

export function SettingsModal() {
  const {
    settings,
    settingsOpen,
    setSettingsOpen,
    setSyncOpen,
    saveSettings,
    syncing,
    lastSyncError,
    updateInfo,
    updateChecking,
    updateInstalling,
    updateProgress,
    updateStatusMessage,
    checkUpdates,
    installAvailableUpdate,
  } = useAppStore();

  const [section, setSection] = useState<SettingsSection>("general");
  const [form, setForm] = useState<FormState>(() => fromSettings(settings));
  const [baseline, setBaseline] = useState<FormState>(() => fromSettings(settings));
  const [showTmdbKey, setShowTmdbKey] = useState(false);
  const [appVersion, setAppVersion] = useState("0.7.0");
  const [proxyStats, setProxyStats] = useState<ProxyStats | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [cacheState, setCacheState] = useState<"idle" | "clearing" | "cleared" | "error">("idle");
  const [updateCheckError, setUpdateCheckError] = useState<string | null>(null);
  const wasOpenRef = useRef(false);

  // Hydrate ONLY when the modal transitions closed -> open so background cloud sync
  // updates never clobber in-progress edits.
  useEffect(() => {
    if (settingsOpen && !wasOpenRef.current) {
      const initial = fromSettings(settings);
      setForm(initial);
      setBaseline(initial);
      setShowTmdbKey(false);
      setSavedToast(false);
      setSaveError(null);
      setFieldErrors({});
      setCacheState("idle");
      setUpdateCheckError(null);
      api.getAppVersion().then(setAppVersion).catch(() => {});
      api.getProxyStats().then(setProxyStats).catch(() => {});
    }
    wasOpenRef.current = settingsOpen;
  }, [settingsOpen, settings]);

  // Escape key closes modal
  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSettingsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settingsOpen, setSettingsOpen]);

  // Compute exact diff against baseline so we ONLY persist and invalidate caches
  // for keys that actually changed.
  const dirtyKeys = useMemo(() => {
    const keys: (keyof FormState)[] = [];
    (Object.keys(form) as (keyof FormState)[]).forEach((k) => {
      if (form[k] !== baseline[k]) keys.push(k);
    });
    return keys;
  }, [form, baseline]);

  const isDirty = dirtyKeys.length > 0;

  if (!settingsOpen) return null;

  const updateField = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setSavedToast(false);
    setSaveError(null);
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleToggleTunnel = (next: boolean) => {
    setForm((prev) => ({
      ...prev,
      isp_tunnel_always: next,
      doh_enabled: next ? true : prev.doh_enabled,
    }));
    setSavedToast(false);
  };

  const handleToggleDoh = (next: boolean) => {
    setForm((prev) => ({
      ...prev,
      doh_enabled: next,
      isp_tunnel_always: next ? prev.isp_tunnel_always : false,
    }));
    setSavedToast(false);
  };

  const handleDiscard = () => {
    setForm(baseline);
    setFieldErrors({});
    setSaveError(null);
    setSavedToast(false);
  };

  const handleResetDomains = () => {
    setForm((prev) => ({
      ...prev,
      ...DEFAULT_DOMAINS,
    }));
    setFieldErrors((prev) => {
      const next = { ...prev };
      Object.keys(DEFAULT_DOMAINS).forEach((k) => delete next[k]);
      return next;
    });
    setSavedToast(false);
  };

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isDirty) return;

    const errors: Record<string, string> = {};
    const normalizedForm: FormState = {
      ...form,
      tmdb_api_key: form.tmdb_api_key.trim(),
    };

    const domainKeys: (keyof typeof DEFAULT_DOMAINS)[] = [
      "primewire_domain",
      "vidfast_domain",
      "vidlink_domain",
      "vidsrc_domain",
      "vidcore_domain",
    ];

    for (const dk of domainKeys) {
      const res = normalizeUrl(form[dk], false);
      if (res.error) errors[dk] = res.error;
      else normalizedForm[dk] = res.value;
    }

    const addonRes = normalizeUrl(form.stream_addon_url, true);
    if (addonRes.error) errors.stream_addon_url = addonRes.error;
    else normalizedForm.stream_addon_url = addonRes.value;

    const manifestRes = normalizeUrl(form.update_manifest_url, true);
    if (manifestRes.error) errors.update_manifest_url = manifestRes.error;
    else normalizedForm.update_manifest_url = manifestRes.value;

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      if (errors.update_manifest_url && !domainKeys.some((k) => errors[k]) && !errors.stream_addon_url) {
        setSection("updates");
      } else {
        setSection("servers");
      }
      setSaveError("Fix highlighted fields before saving.");
      return;
    }

    const patch: Record<string, string> = {};
    const addIfChanged = (dbKey: string, val: string, baseVal: string) => {
      if (val !== baseVal) patch[dbKey] = val;
    };

    addIfChanged("tmdb_api_key", normalizedForm.tmdb_api_key, baseline.tmdb_api_key);
    addIfChanged("primewire_domain", normalizedForm.primewire_domain, baseline.primewire_domain);
    addIfChanged("vidfast_domain", normalizedForm.vidfast_domain, baseline.vidfast_domain);
    addIfChanged("vidlink_domain", normalizedForm.vidlink_domain, baseline.vidlink_domain);
    addIfChanged("vidsrc_domain", normalizedForm.vidsrc_domain, baseline.vidsrc_domain);
    addIfChanged("vidcore_domain", normalizedForm.vidcore_domain, baseline.vidcore_domain);
    addIfChanged("stream_addon_url", normalizedForm.stream_addon_url, baseline.stream_addon_url);
    addIfChanged("default_subtitle_lang", normalizedForm.default_subtitle_lang, baseline.default_subtitle_lang);
    addIfChanged("preferred_quality", normalizedForm.preferred_quality, baseline.preferred_quality);
    addIfChanged(
      "autoplay_next_episode",
      normalizedForm.autoplay_next_episode ? "true" : "false",
      baseline.autoplay_next_episode ? "true" : "false"
    );
    addIfChanged(
      "auto_skip_intro",
      normalizedForm.auto_skip_intro ? "true" : "false",
      baseline.auto_skip_intro ? "true" : "false"
    );
    addIfChanged(
      "auto_skip_credits",
      normalizedForm.auto_skip_credits ? "true" : "false",
      baseline.auto_skip_credits ? "true" : "false"
    );
    addIfChanged(
      "doh_enabled",
      normalizedForm.doh_enabled ? "true" : "false",
      baseline.doh_enabled ? "true" : "false"
    );
    addIfChanged(
      "isp_tunnel_mode",
      normalizedForm.isp_tunnel_always ? "always" : "off",
      baseline.isp_tunnel_always ? "always" : "off"
    );
    addIfChanged(
      "proxy_buffer_size_mb",
      String(normalizedForm.proxy_buffer_size_mb),
      String(baseline.proxy_buffer_size_mb)
    );
    addIfChanged(
      "update_manifest_url",
      normalizedForm.update_manifest_url,
      baseline.update_manifest_url
    );

    if (Object.keys(patch).length === 0) {
      setForm(normalizedForm);
      setBaseline(normalizedForm);
      return;
    }

    setSaving(true);
    setSaveError(null);
    try {
      await saveSettings(patch);
      setForm(normalizedForm);
      setBaseline(normalizedForm);
      setSavedToast(true);
      if ("proxy_buffer_size_mb" in patch) {
        api.getProxyStats().then(setProxyStats).catch(() => {});
      }
      window.setTimeout(() => setSavedToast(false), 2600);
    } catch (err: unknown) {
      setSaveError(
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err)
      );
    } finally {
      setSaving(false);
    }
  };

  const handleClearCache = async () => {
    setCacheState("clearing");
    try {
      await api.clearCaches();
      setCacheState("cleared");
      api.getProxyStats().then(setProxyStats).catch(() => {});
      window.setTimeout(() => setCacheState("idle"), 2500);
    } catch {
      setCacheState("error");
      window.setTimeout(() => setCacheState("idle"), 3000);
    }
  };

  const handleCheckUpdates = async () => {
    setUpdateCheckError(null);
    const res = normalizeUrl(form.update_manifest_url, true);
    if (res.error) {
      setFieldErrors((prev) => ({ ...prev, update_manifest_url: res.error! }));
      return;
    }
    try {
      if (res.value !== baseline.update_manifest_url) {
        await saveSettings({ update_manifest_url: res.value });
        setForm((prev) => ({ ...prev, update_manifest_url: res.value }));
        setBaseline((prev) => ({ ...prev, update_manifest_url: res.value }));
      }
      await checkUpdates(false);
    } catch (err: unknown) {
      setUpdateCheckError(
        typeof err === "object" && err !== null && "message" in err
          ? String((err as { message: unknown }).message)
          : String(err)
      );
    }
  };

  const isSyncLinked = (settings?.sync_code || "").trim().length >= 12;
  const lastSyncedTs = Number(settings?.sync_last_at || 0);
  const bufferPct = ((form.proxy_buffer_size_mb - 16) / (128 - 16)) * 100;
  const serversHaveCustomErrors = Boolean(
    fieldErrors.primewire_domain ||
      fieldErrors.vidfast_domain ||
      fieldErrors.vidlink_domain ||
      fieldErrors.vidsrc_domain ||
      fieldErrors.vidcore_domain ||
      fieldErrors.stream_addon_url
  );
  const defaultDomainsMatch = (
    Object.keys(DEFAULT_DOMAINS) as (keyof typeof DEFAULT_DOMAINS)[]
  ).every((k) => form[k].trim().replace(/\/+$/, "") === DEFAULT_DOMAINS[k]);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/82 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4"
      onClick={() => setSettingsOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        className="w-full max-w-3xl h-[90vh] sm:h-[685px] max-h-[92vh] flex flex-col bg-[#141414] border border-white/12 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-6 h-14 sm:h-15 border-b border-white/10 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <h2 className="text-base sm:text-lg font-bold tracking-tight text-white">
              Settings
            </h2>
            {isDirty && (
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[#E50914]/15 border border-[#E50914]/35 text-[10px] font-semibold text-[#FCA5A5]">
                <span className="w-1.5 h-1.5 rounded-full bg-[#E50914]" />
                Unsaved
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            aria-label="Close settings"
            className="p-1.5 rounded-lg text-[#A3A3A3] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mobile horizontal underline section tabs */}
        <div
          className="md:hidden flex items-center gap-5 px-4 border-b border-white/10 overflow-x-auto no-scrollbar shrink-0 bg-[#111111]"
          style={{ scrollbarWidth: "none" }}
        >
          {SECTIONS.map(({ id, label }) => {
            const active = section === id;
            const hasErr =
              (id === "servers" && serversHaveCustomErrors) ||
              (id === "updates" && Boolean(fieldErrors.update_manifest_url));
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSection(id)}
                className={`relative py-3 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer flex items-center gap-1.5 ${
                  active ? "text-white" : "text-[#A3A3A3]"
                }`}
              >
                <span>{label}</span>
                {hasErr && <span className="w-1.5 h-1.5 rounded-full bg-[#E50914]" />}
                {active && (
                  <span className="absolute inset-x-0 bottom-0 h-[2px] bg-[#E50914]" />
                )}
              </button>
            );
          })}
        </div>

        {/* Main 2-pane body */}
        <form onSubmit={handleSave} className="flex-1 flex min-h-0 overflow-hidden">
          {/* Desktop left navigation rail */}
          <aside className="hidden md:flex flex-col w-48 shrink-0 border-r border-white/10 bg-[#101010] p-3 gap-1">
            {SECTIONS.map(({ id, label, icon: Icon }) => {
              const active = section === id;
              const hasErr =
                (id === "servers" && serversHaveCustomErrors) ||
                (id === "updates" && Boolean(fieldErrors.update_manifest_url));
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSection(id)}
                  className={`relative flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium text-left transition-colors cursor-pointer ${
                    active
                      ? "bg-white/10 text-white"
                      : "text-[#A3A3A3] hover:text-white hover:bg-white/[0.05]"
                  }`}
                >
                  {active && (
                    <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r bg-[#E50914]" />
                  )}
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      active ? "text-[#E50914]" : "text-[#737373]"
                    }`}
                  />
                  <span className="flex-1">{label}</span>
                  {hasErr && <span className="w-1.5 h-1.5 rounded-full bg-[#E50914]" />}
                </button>
              );
            })}

            <div className="mt-auto pt-3 px-3 border-t border-white/8 text-[11px] text-[#737373] space-y-0.5">
              <p className="font-semibold text-[#A3A3A3]">
                FREE<span className="text-[#E50914]">FLIX</span>
              </p>
              <p className="font-mono">v{appVersion}</p>
            </div>
          </aside>

          {/* Active section content */}
          <div className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-5 space-y-4">
            {section === "general" && (
              <>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-white">General</h3>
                  <p className="text-xs text-[#737373]">
                    Catalog metadata, default language preferences, and cross-device sync.
                  </p>
                </div>

                {/* TMDB API Key */}
                <div className="p-4 rounded-lg bg-[#0B0B0B] border border-white/10 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <label
                      htmlFor="ff-tmdb-key"
                      className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]"
                    >
                      <KeyRound className="w-3.5 h-3.5 text-[#E50914]" />
                      TMDB API Key / Token
                    </label>
                    {form.tmdb_api_key.trim().length > 0 ? (
                      <span className="px-2 py-0.5 rounded-full bg-[#46D369]/12 border border-[#46D369]/30 text-[#86EFAC] text-[10px] font-semibold">
                        Custom Key Active
                      </span>
                    ) : settings?.has_builtin_tmdb_key === "true" ? (
                      <span className="px-2 py-0.5 rounded-full bg-[#46D369]/12 border border-[#46D369]/30 text-[#86EFAC] text-[10px] font-semibold">
                        Built-in Key Active
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-full bg-[#1F1F1F] border border-white/12 text-[#D4D4D4] text-[10px] font-semibold">
                        Keyless Fallback
                      </span>
                    )}
                  </div>

                  <div className="relative flex items-center">
                    <input
                      id="ff-tmdb-key"
                      type={showTmdbKey ? "text" : "password"}
                      value={form.tmdb_api_key}
                      onChange={(e) => updateField("tmdb_api_key", e.target.value)}
                      placeholder={
                        settings?.has_builtin_tmdb_key === "true"
                          ? "Using built-in key (optional override)..."
                          : "Paste TMDB v3 API key or v4 Bearer token..."
                      }
                      className="w-full pl-3.5 pr-10 py-2.5 rounded-lg bg-[#141414] border border-white/15 text-sm text-white placeholder-[#595959] focus:outline-none focus:border-[#E50914]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowTmdbKey((v) => !v)}
                      aria-label={showTmdbKey ? "Hide API key" : "Show API key"}
                      className="absolute right-2.5 p-1 text-[#737373] hover:text-white cursor-pointer"
                    >
                      {showTmdbKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[#737373]">
                    <span>Stored locally in SQLite. Works out-of-the-box without a custom key.</span>
                    {form.tmdb_api_key.trim().length > 0 && (
                      <button
                        type="button"
                        onClick={() => updateField("tmdb_api_key", "")}
                        className="text-[#A3A3A3] hover:text-white underline underline-offset-2 shrink-0 cursor-pointer"
                      >
                        Use built-in
                      </button>
                    )}
                  </div>
                </div>

                {/* Quality & Language */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="ff-quality"
                      className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]"
                    >
                      Preferred Quality
                    </label>
                    <select
                      id="ff-quality"
                      value={form.preferred_quality}
                      onChange={(e) => updateField("preferred_quality", e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg bg-[#0B0B0B] border border-white/15 text-sm text-white focus:outline-none focus:border-[#E50914] cursor-pointer"
                    >
                      <option value="2160p" className="bg-[#141414]">4K (2160p)</option>
                      <option value="1080p" className="bg-[#141414]">Full HD (1080p)</option>
                      <option value="720p" className="bg-[#141414]">HD (720p)</option>
                      <option value="auto" className="bg-[#141414]">Auto</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="ff-lang"
                      className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]"
                    >
                      Default Language
                    </label>
                    <select
                      id="ff-lang"
                      value={form.default_subtitle_lang}
                      onChange={(e) => updateField("default_subtitle_lang", e.target.value)}
                      className="w-full px-3.5 py-2.5 rounded-lg bg-[#0B0B0B] border border-white/15 text-sm text-white focus:outline-none focus:border-[#E50914] cursor-pointer"
                    >
                      <option value="en" className="bg-[#141414]">English (en)</option>
                      <option value="es" className="bg-[#141414]">Spanish (es)</option>
                      <option value="fr" className="bg-[#141414]">French (fr)</option>
                      <option value="de" className="bg-[#141414]">German (de)</option>
                      <option value="it" className="bg-[#141414]">Italian (it)</option>
                      <option value="pt" className="bg-[#141414]">Portuguese (pt)</option>
                      <option value="ja" className="bg-[#141414]">Japanese (ja)</option>
                      <option value="ko" className="bg-[#141414]">Korean (ko)</option>
                      <option value="hi" className="bg-[#141414]">Hindi (hi)</option>
                      <option value="ar" className="bg-[#141414]">Arabic (ar)</option>
                      <option value="off" className="bg-[#141414]">Subtitles Off</option>
                    </select>
                  </div>
                </div>

                {/* Cross-device sync card */}
                <div className="p-4 rounded-lg bg-[#0B0B0B] border border-white/10 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-semibold text-white flex items-center gap-2">
                      <Cloud className="w-4 h-4 text-[#E50914] shrink-0" />
                      <span>Cloud Sync</span>
                      {isSyncLinked && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            lastSyncError
                              ? "bg-red-500/15 text-red-300 border border-red-500/30"
                              : "bg-[#46D369]/12 text-[#86EFAC] border border-[#46D369]/30"
                          }`}
                        >
                          {syncing ? "Syncing..." : lastSyncError ? "Issue" : "Linked"}
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-[#737373]">
                      {isSyncLinked
                        ? `Last synced ${formatRelativeSyncTime(lastSyncedTs)} • Continue Watching, My List & History`
                        : "Pair PC & Android instantly with a QR code or word code."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsOpen(false);
                      setSyncOpen(true);
                    }}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white hover:bg-[#E5E5E5] text-[#0B0B0B] text-xs font-bold cursor-pointer shrink-0 transition-colors"
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span>{isSyncLinked ? "Manage & QR" : "Set Up Sync"}</span>
                  </button>
                </div>
              </>
            )}

            {section === "playback" && (
              <>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-white">Playback</h3>
                  <p className="text-xs text-[#737373]">
                    Automate intro skipping, credit skipping, and episode transitions.
                  </p>
                </div>

                <div className="space-y-2.5">
                  <ToggleRow
                    title="Auto Skip TV Intros"
                    description="Jump past opening credits automatically using exact episode timestamps, with an Undo toast."
                    checked={form.auto_skip_intro}
                    onChange={(v) => updateField("auto_skip_intro", v)}
                  />
                  <ToggleRow
                    title="Auto Skip Credits"
                    description="Start the next-episode countdown automatically as soon as end credits begin."
                    checked={form.auto_skip_credits}
                    onChange={(v) => updateField("auto_skip_credits", v)}
                  />
                  <ToggleRow
                    title="Autoplay Next Episode"
                    description="Show a 10-second Next Episode overlay when playback reaches the end."
                    checked={form.autoplay_next_episode}
                    onChange={(v) => updateField("autoplay_next_episode", v)}
                  />
                </div>

                <div className="p-3.5 rounded-lg bg-[#0B0B0B] border border-white/10 text-xs text-[#737373] leading-relaxed">
                  Intro and credit windows are fetched per episode from{" "}
                  <span className="text-[#D4D4D4] font-medium">TheIntroDB</span>. Episodes without
                  verified intro markers won&rsquo;t trigger premature skips.
                </div>
              </>
            )}

            {section === "servers" && (
              <>
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h3 className="text-base font-semibold text-white">Video Servers</h3>
                    <p className="text-xs text-[#737373]">
                      Swap mirror domains if your ISP blocks a provider. Scheme defaults to{" "}
                      <span className="font-mono text-[#A3A3A3]">https://</span>.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetDomains}
                    disabled={defaultDomainsMatch}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/6 hover:bg-white/12 border border-white/10 text-xs font-medium text-[#D4D4D4] cursor-pointer disabled:opacity-40 disabled:cursor-default shrink-0"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </button>
                </div>

                <div className="space-y-3.5">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="ff-primewire-domain"
                      className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]"
                    >
                      Primary PrimeWire Domain
                    </label>
                    <input
                      id="ff-primewire-domain"
                      type="text"
                      inputMode="url"
                      value={form.primewire_domain}
                      onChange={(e) => updateField("primewire_domain", e.target.value)}
                      placeholder="https://primewire.mov"
                      className={`w-full px-3.5 py-2.5 rounded-lg bg-[#0B0B0B] border text-sm text-white placeholder-[#595959] focus:outline-none ${
                        fieldErrors.primewire_domain
                          ? "border-[#E50914]"
                          : "border-white/15 focus:border-[#E50914]"
                      }`}
                    />
                    {fieldErrors.primewire_domain && (
                      <p className="text-[11px] text-[#FCA5A5]">{fieldErrors.primewire_domain}</p>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    {(
                      [
                        ["vidfast_domain", "VidFast Domain", DEFAULT_DOMAINS.vidfast_domain],
                        ["vidlink_domain", "VidLink Domain", DEFAULT_DOMAINS.vidlink_domain],
                        ["vidsrc_domain", "VidSrc Domain", DEFAULT_DOMAINS.vidsrc_domain],
                        ["vidcore_domain", "VidCore Domain", DEFAULT_DOMAINS.vidcore_domain],
                      ] as const
                    ).map(([key, label, ph]) => (
                      <div key={key} className="space-y-1.5">
                        <label
                          htmlFor={`ff-${key}`}
                          className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]"
                        >
                          {label}
                        </label>
                        <input
                          id={`ff-${key}`}
                          type="text"
                          inputMode="url"
                          value={form[key]}
                          onChange={(e) => updateField(key, e.target.value)}
                          placeholder={ph}
                          className={`w-full px-3.5 py-2.5 rounded-lg bg-[#0B0B0B] border text-sm text-white placeholder-[#595959] focus:outline-none ${
                            fieldErrors[key]
                              ? "border-[#E50914]"
                              : "border-white/15 focus:border-[#E50914]"
                          }`}
                        />
                        {fieldErrors[key] && (
                          <p className="text-[11px] text-[#FCA5A5]">{fieldErrors[key]}</p>
                        )}
                      </div>
                    ))}
                  </div>

                  <div className="pt-2 border-t border-white/8 space-y-1.5">
                    <label
                      htmlFor="ff-addon-url"
                      className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]"
                    >
                      Stream Addon Endpoint <span className="font-normal text-[#737373] normal-case">(optional)</span>
                    </label>
                    <input
                      id="ff-addon-url"
                      type="text"
                      inputMode="url"
                      value={form.stream_addon_url}
                      onChange={(e) => updateField("stream_addon_url", e.target.value)}
                      placeholder="https://your-addon.example.com"
                      className={`w-full px-3.5 py-2.5 rounded-lg bg-[#0B0B0B] border text-sm text-white placeholder-[#595959] focus:outline-none ${
                        fieldErrors.stream_addon_url
                          ? "border-[#E50914]"
                          : "border-white/15 focus:border-[#E50914]"
                      }`}
                    />
                    {fieldErrors.stream_addon_url ? (
                      <p className="text-[11px] text-[#FCA5A5]">{fieldErrors.stream_addon_url}</p>
                    ) : (
                      <p className="text-[11px] text-[#737373]">
                        Stremio-compatible HTTP JSON addon routed directly through the local Rust HLS proxy.
                      </p>
                    )}
                  </div>
                </div>
              </>
            )}

            {section === "network" && (
              <>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-white">Network &amp; Proxy</h3>
                  <p className="text-xs text-[#737373]">
                    ISP DNS bypass, local Rust HLS segment ring buffer, and cache management.
                  </p>
                </div>

                <div className="space-y-2.5">
                  <ToggleRow
                    title="Built-in DNS-over-HTTPS"
                    description="Resolve via 1.1.1.1 / 8.8.8.8 in Rust to bypass ISP DNS blocking and auto-rotate mirrors."
                    checked={form.doh_enabled}
                    onChange={handleToggleDoh}
                  />
                  <ToggleRow
                    title="Always Tunnel Embed Players"
                    description="Route embed players through the DoH proxy by default. Turning this on automatically enables DoH."
                    checked={form.isp_tunnel_always}
                    onChange={handleToggleTunnel}
                  />
                </div>

                {/* Proxy Ring Buffer */}
                <div className="p-4 rounded-lg bg-[#0B0B0B] border border-white/10 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]">
                      Local Proxy Ring Buffer
                    </span>
                    <span className="px-2 py-0.5 rounded bg-[#1F1F1F] border border-white/10 font-mono text-xs font-semibold text-white tabular-nums">
                      {form.proxy_buffer_size_mb} MB
                    </span>
                  </div>
                  <input
                    type="range"
                    min={16}
                    max={128}
                    step={16}
                    value={form.proxy_buffer_size_mb}
                    onChange={(e) => updateField("proxy_buffer_size_mb", Number(e.target.value))}
                    className="w-full ff-slider"
                    style={{
                      background: `linear-gradient(to right, #E50914 0%, #E50914 ${bufferPct}%, rgba(255,255,255,0.14) ${bufferPct}%, rgba(255,255,255,0.14) 100%)`,
                    }}
                  />
                  <div className="relative h-3.5 text-[10px] font-mono text-[#737373] tabular-nums">
                    <span className="absolute left-0">16 MB</span>
                    <span className="absolute -translate-x-1/2" style={{ left: "42.86%" }}>
                      64 MB
                    </span>
                    <span className="absolute right-0">128 MB</span>
                  </div>

                  {proxyStats && (
                    <div className="flex items-center justify-between pt-2.5 border-t border-white/8 text-[11px] text-[#A3A3A3]">
                      <span className="flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#46D369]" />
                        127.0.0.1:{proxyStats.port}
                      </span>
                      <span className="font-mono text-[#D4D4D4] tabular-nums">
                        {proxyStats.cachedSegments} segs •{" "}
                        {(proxyStats.cachedBytes / (1024 * 1024)).toFixed(1)} /{" "}
                        {(proxyStats.maxBytes / (1024 * 1024)).toFixed(0)} MB
                      </span>
                    </div>
                  )}
                </div>

                {/* Cache reset */}
                <div className="p-4 rounded-lg bg-[#0B0B0B] border border-white/10 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-white">Memory &amp; Stream Cache</p>
                    <p className="text-xs text-[#737373]">
                      Flush cached TMDB responses, resolved stream URLs, and buffered video segments.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleClearCache}
                    disabled={cacheState === "clearing"}
                    className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-white/8 hover:bg-white/14 border border-white/10 text-xs font-semibold text-white cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    {cacheState === "cleared" ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-[#46D369]" />
                        <span>Cache Cleared</span>
                      </>
                    ) : cacheState === "error" ? (
                      <span>Clear Failed</span>
                    ) : (
                      <>
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>{cacheState === "clearing" ? "Clearing..." : "Clear Cache"}</span>
                      </>
                    )}
                  </button>
                </div>
              </>
            )}

            {section === "updates" && (
              <>
                <div className="space-y-1">
                  <h3 className="text-base font-semibold text-white">App Updates</h3>
                  <p className="text-xs text-[#737373]">
                    {isAndroidPlatform()
                      ? "Dedicated Android Mobile build — installs signed APK updates in one tap."
                      : "Signed in-app updates via Tauri Updater from GitHub Releases or a custom manifest."}
                  </p>
                </div>

                <div className="p-4 rounded-lg bg-[#0B0B0B] border border-white/10 space-y-4">
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <div>
                      <p className="text-xs uppercase tracking-wider font-semibold text-[#737373]">
                        Installed Version
                      </p>
                      <p className="text-xl font-bold font-mono text-white">v{appVersion}</p>
                    </div>
                    <button
                      type="button"
                      onClick={handleCheckUpdates}
                      disabled={updateChecking || updateInstalling}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white/10 hover:bg-white/18 border border-white/12 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${updateChecking ? "animate-spin" : ""}`} />
                      <span>{updateChecking ? "Checking..." : "Check for Updates"}</span>
                    </button>
                  </div>

                  {updateInfo?.available && (
                    <div className="flex items-center justify-between gap-3 p-3.5 rounded-lg bg-[#46D369]/12 border border-[#46D369]/30">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-[#86EFAC]">
                          Update Available: v{updateInfo.version}
                        </p>
                        {updateInfo.body && (
                          <p className="text-[11px] text-[#D4D4D4] truncate">{updateInfo.body}</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => installAvailableUpdate()}
                        disabled={updateInstalling}
                        className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#E50914] hover:bg-[#F40612] text-white text-xs font-bold cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>
                          {updateInstalling
                            ? updateProgress !== null
                              ? `${Math.round(updateProgress)}%`
                              : "Updating..."
                            : "Update Now"}
                        </span>
                      </button>
                    </div>
                  )}

                  {updateProgress !== null && updateInstalling && (
                    <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full bg-[#46D369] transition-all duration-150"
                        style={{ width: `${Math.max(0, Math.min(100, Math.round(updateProgress)))}%` }}
                      />
                    </div>
                  )}

                  {(updateStatusMessage || updateCheckError) && (
                    <p
                      className={`text-xs break-words ${
                        updateCheckError ? "text-[#FCA5A5]" : "text-[#A3A3A3]"
                      }`}
                    >
                      {updateCheckError || updateStatusMessage}
                    </p>
                  )}

                  <div className="pt-3 border-t border-white/8 space-y-1.5">
                    <label
                      htmlFor="ff-manifest-url"
                      className="block text-xs font-semibold uppercase tracking-wider text-[#A3A3A3]"
                    >
                      Custom Manifest URL <span className="font-normal text-[#737373] normal-case">(optional)</span>
                    </label>
                    <input
                      id="ff-manifest-url"
                      type="text"
                      inputMode="url"
                      value={form.update_manifest_url}
                      onChange={(e) => updateField("update_manifest_url", e.target.value)}
                      placeholder="https://example.com/latest.json"
                      className={`w-full px-3.5 py-2.5 rounded-lg bg-[#141414] border text-xs text-white placeholder-[#595959] focus:outline-none ${
                        fieldErrors.update_manifest_url
                          ? "border-[#E50914]"
                          : "border-white/15 focus:border-[#E50914]"
                      }`}
                    />
                    {fieldErrors.update_manifest_url && (
                      <p className="text-[11px] text-[#FCA5A5]">{fieldErrors.update_manifest_url}</p>
                    )}
                  </div>
                </div>
              </>
            )}

            {saveError && (
              <p className="text-xs text-red-300 bg-red-500/12 border border-red-500/30 rounded-lg px-3.5 py-2.5">
                {saveError}
              </p>
            )}
          </div>
        </form>

        {/* Sticky footer */}
        <div className="px-4 sm:px-6 py-3 border-t border-white/10 bg-[#101010] flex items-center justify-between gap-3 shrink-0">
          <p className="text-xs text-[#737373] truncate">
            {savedToast ? (
              <span className="inline-flex items-center gap-1.5 text-[#86EFAC] font-medium">
                <Check className="w-3.5 h-3.5" />
                Settings saved
              </span>
            ) : isDirty ? (
              <span className="text-[#D4D4D4]">
                <span className="sm:hidden">{dirtyKeys.length} unsaved</span>
                <span className="hidden sm:inline">
                  {dirtyKeys.length} unsaved {dirtyKeys.length === 1 ? "change" : "changes"}
                </span>
              </span>
            ) : (
              "All changes saved"
            )}
          </p>

          <div className="flex items-center gap-2 shrink-0">
            {isDirty && (
              <button
                type="button"
                onClick={handleDiscard}
                disabled={saving}
                className="px-3.5 py-2 rounded-lg bg-white/6 hover:bg-white/12 text-xs font-medium text-[#D4D4D4] cursor-pointer disabled:opacity-50"
              >
                Discard
              </button>
            )}
            <button
              type="button"
              onClick={() => handleSave()}
              disabled={saving || !isDirty}
              className={`flex items-center gap-2 px-4 sm:px-5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-colors cursor-pointer disabled:cursor-default ${
                savedToast
                  ? "bg-[#46D369] text-[#0B0B0B]"
                  : isDirty
                  ? "bg-[#E50914] hover:bg-[#F40612] text-white"
                  : "bg-white/10 text-[#737373]"
              }`}
            >
              {savedToast ? (
                <>
                  <Check className="w-4 h-4" />
                  <span>Saved</span>
                </>
              ) : (
                <>
                  <Save className="w-4 h-4" />
                  <span>{saving ? "Saving..." : "Save Changes"}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
