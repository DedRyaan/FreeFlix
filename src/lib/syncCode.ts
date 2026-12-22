const WORD_LIST = [
  "amber", "apple", "atlas", "badge", "beach", "berry", "blaze", "bloom",
  "breeze", "brook", "cabin", "candy", "canyon", "cedar", "cloud", "clover",
  "cobalt", "comet", "coral", "crisp", "crown", "daisy", "delta", "dream",
  "eagle", "ember", "fable", "falcon", "field", "flame", "flora", "forest",
  "frost", "garden", "glacier", "glide", "golden", "grain", "grove", "harbor",
  "haven", "hazel", "honey", "island", "ivory", "jasper", "jungle", "lagoon",
  "lantern", "laurel", "lemon", "lilac", "lotus", "lunar", "mango", "maple",
  "meadow", "melon", "mint", "misty", "mosaic", "nectar", "nebula", "noble",
  "north", "ocean", "olive", "opal", "orbit", "orchid", "otter", "pearl",
  "pebble", "pepper", "petal", "pilot", "pine", "planet", "plume", "polar",
  "prism", "quartz", "quiet", "raven", "reef", "ridge", "ripple", "river",
  "robin", "rose", "ruby", "sage", "satin", "scout", "shadow", "shell",
  "sierra", "silver", "sky", "slate", "snow", "solar", "spark", "spice",
  "spruce", "star", "stone", "storm", "stream", "sugar", "summer", "summit",
  "sunset", "swift", "terra", "thistle", "tiger", "timber", "topaz", "trail",
  "tulip", "valley", "velvet", "violet", "voyage", "wave", "willow", "winter",
];

function randomUint32(): number {
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return arr[0];
  }
  return Math.floor(Math.random() * 0xffffffff);
}

/** Generates an easy-to-type 3-word + 3-digit sync code (always >= 16 chars). */
export function generateMemorableSyncCode(): string {
  const w1 = WORD_LIST[randomUint32() % WORD_LIST.length];
  const w2 = WORD_LIST[randomUint32() % WORD_LIST.length];
  const w3 = WORD_LIST[randomUint32() % WORD_LIST.length];
  const num = 100 + (randomUint32() % 900);
  return `${w1}-${w2}-${w3}-${num}`;
}

/** Accepts either a plain sync code or a `freeflix://sync?code=...` deep link. */
export function extractSyncCode(raw: string): string {
  const trimmed = raw.trim().replace(/^["']|["']$/g, "");
  if (!trimmed) return "";
  if (/^freeflix:\/\//i.test(trimmed) || trimmed.includes("code=")) {
    try {
      const normalized = trimmed.startsWith("freeflix://")
        ? trimmed
        : `freeflix://sync?${trimmed.replace(/^\?/, "")}`;
      const u = new URL(normalized);
      const param = u.searchParams.get("code");
      if (param) return param.trim();
    } catch {
      const match = trimmed.match(/[?&]code=([^&#]+)/i);
      if (match) {
        try {
          return decodeURIComponent(match[1]).trim();
        } catch {
          return match[1].trim();
        }
      }
    }
  }
  return trimmed;
}

export function buildSyncDeepLink(code: string): string {
  return `freeflix://sync?code=${encodeURIComponent(code.trim())}`;
}

export function formatRelativeSyncTime(unixSecs: number): string {
  if (!unixSecs || !Number.isFinite(unixSecs) || unixSecs <= 0) {
    return "Not synced yet";
  }
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSecs);
  if (diff < 15) return "Just now";
  if (diff < 60) return `${diff}s ago`;
  const mins = Math.floor(diff / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return new Date(unixSecs * 1000).toLocaleDateString();
}
