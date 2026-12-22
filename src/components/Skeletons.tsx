export function HeroSkeleton() {
  return (
    <div className="relative w-full min-h-[460px] h-[64vh] sm:h-[76vh] sm:min-h-[540px] max-h-[820px] bg-[#141414] animate-pulse overflow-hidden">
      <div className="absolute inset-0 bg-gradient-to-t from-[#0B0B0B] via-transparent to-transparent" />
      <div className="relative z-10 h-full max-w-[1680px] mx-auto px-4 md:px-10 flex flex-col justify-end pb-10 sm:pb-14 space-y-4">
        <div className="w-40 h-4 rounded bg-[#FFFFFF]/[0.08]" />
        <div className="w-80 max-w-full h-11 rounded bg-[#FFFFFF]/[0.10]" />
        <div className="w-[460px] max-w-full h-12 rounded bg-[#FFFFFF]/[0.06]" />
        <div className="flex gap-3 pt-2">
          <div className="w-24 h-10 rounded-lg bg-[#FFFFFF]/[0.14]" />
          <div className="w-24 h-10 rounded-lg bg-[#FFFFFF]/[0.08]" />
        </div>
      </div>
    </div>
  );
}

export function RowSkeleton() {
  return (
    <div className="space-y-3 px-4 md:px-10 max-w-[1680px] mx-auto">
      <div className="w-40 h-5 rounded bg-[#FFFFFF]/[0.08] animate-pulse" />
      <div className="flex gap-3 sm:gap-4 overflow-hidden py-1">
        {Array.from({ length: 8 }).map((_, idx) => (
          <div
            key={idx}
            className="flex-shrink-0 w-[132px] sm:w-[168px] md:w-[186px] space-y-2 animate-pulse"
          >
            <div className="aspect-[2/3] rounded-lg bg-[#141414] border border-[var(--ff-border)]" />
            <div className="h-3.5 w-3/4 rounded bg-[#FFFFFF]/[0.06]" />
          </div>
        ))}
      </div>
    </div>
  );
}
