export function HeroSkeleton() {
  return (
    <div className="relative w-full h-[78vh] min-h-[540px] max-h-[820px] bg-[#14141A] animate-pulse overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-t from-[#0B0B0F] via-transparent to-transparent" />
      <div className="relative z-10 h-full max-w-[1680px] mx-auto px-6 md:px-10 flex flex-col justify-end pb-16 space-y-4">
        <div className="w-48 h-6 rounded bg-white/10" />
        <div className="w-96 max-w-full h-12 rounded-lg bg-white/10" />
        <div className="w-[520px] max-w-full h-16 rounded-lg bg-white/8" />
        <div className="flex gap-3 pt-2">
          <div className="w-28 h-11 rounded-lg bg-white/15" />
          <div className="w-28 h-11 rounded-lg bg-white/10" />
        </div>
      </div>
    </div>
  );
}

export function RowSkeleton() {
  return (
    <div className="space-y-3 px-6 md:px-10 max-w-[1680px] mx-auto">
      <div className="w-44 h-6 rounded bg-white/10 animate-pulse" />
      <div className="flex gap-3.5 overflow-hidden py-2">
        {Array.from({ length: 8 }).map((_, idx) => (
          <div
            key={idx}
            className="flex-shrink-0 w-[160px] sm:w-[185px] md:w-[200px] aspect-[2/3] rounded-xl bg-[#14141A] border border-white/5 animate-pulse"
          />
        ))}
      </div>
    </div>
  );
}
