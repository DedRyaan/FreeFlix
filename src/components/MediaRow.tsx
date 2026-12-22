import { ChevronLeft, ChevronRight } from "lucide-react";
import { useRef } from "react";
import type { MediaItem } from "../types/media";
import { MediaCard } from "./MediaCard";

interface MediaRowProps {
  title: string;
  items: MediaItem[];
}

export function MediaRow({ title, items }: MediaRowProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);

  if (items.length === 0) return null;

  const scroll = (dir: "left" | "right") => {
    const el = scrollerRef.current;
    if (!el) return;
    const offset = Math.round(el.clientWidth * 0.78) * (dir === "left" ? -1 : 1);
    el.scrollBy({ left: offset, behavior: "smooth" });
  };

  return (
    <section className="relative group/row space-y-3">
      <div className="max-w-[1680px] mx-auto px-4 md:px-10 flex items-center justify-between">
        <h2 className="text-[15px] sm:text-base md:text-lg font-semibold tracking-[-0.015em] text-[#FFFFFF]">
          {title}
        </h2>
      </div>

      <div className="relative">
        <button
          onClick={() => scroll("left")}
          aria-label={`Scroll ${title} left`}
          className="hidden md:flex items-center justify-center absolute left-2 top-[38%] -translate-y-1/2 z-30 w-9 h-16 rounded-lg bg-[#0B0B0B]/85 hover:bg-[#1F1F1F] backdrop-blur-md border border-[var(--ff-border-strong)] text-[#FFFFFF] opacity-0 group-hover/row:opacity-100 transition-opacity duration-200 cursor-pointer"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        <div
          ref={scrollerRef}
          className="flex gap-3 sm:gap-4 overflow-x-auto scroll-smooth px-4 md:px-10 py-1 no-scrollbar"
          style={{ scrollbarWidth: "none" }}
        >
          {items.map((item) => (
            <MediaCard key={`${item.mediaType}-${item.id}`} item={item} />
          ))}
        </div>

        <button
          onClick={() => scroll("right")}
          aria-label={`Scroll ${title} right`}
          className="hidden md:flex items-center justify-center absolute right-2 top-[38%] -translate-y-1/2 z-30 w-9 h-16 rounded-lg bg-[#0B0B0B]/85 hover:bg-[#1F1F1F] backdrop-blur-md border border-[var(--ff-border-strong)] text-[#FFFFFF] opacity-0 group-hover/row:opacity-100 transition-opacity duration-200 cursor-pointer"
        >
          <ChevronRight className="w-5 h-5" />
        </button>
      </div>
    </section>
  );
}
