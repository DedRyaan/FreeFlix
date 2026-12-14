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
        <h2 className="text-base sm:text-lg md:text-xl font-bold tracking-tight text-white">
          {title}
        </h2>
      </div>

      <div className="relative">
        <button
          onClick={() => scroll("left")}
          aria-label={`Scroll ${title} left`}
          className="hidden md:flex items-center justify-center absolute left-2 top-1/2 -translate-y-1/2 z-30 w-10 h-20 rounded-xl bg-black/65 hover:bg-black/85 backdrop-blur-md border border-white/10 text-white opacity-0 group-hover/row:opacity-100 transition-opacity duration-200 cursor-pointer"
        >
          <ChevronLeft className="w-6 h-6" />
        </button>

        <div
          ref={scrollerRef}
          className="flex gap-3 sm:gap-3.5 overflow-x-auto scroll-smooth px-4 md:px-10 py-2.5 sm:py-3 no-scrollbar"
          style={{ scrollbarWidth: "none" }}
        >
          {items.map((item) => (
            <MediaCard key={`${item.mediaType}-${item.id}`} item={item} />
          ))}
        </div>

        <button
          onClick={() => scroll("right")}
          aria-label={`Scroll ${title} right`}
          className="hidden md:flex items-center justify-center absolute right-2 top-1/2 -translate-y-1/2 z-30 w-10 h-20 rounded-xl bg-black/65 hover:bg-black/85 backdrop-blur-md border border-white/10 text-white opacity-0 group-hover/row:opacity-100 transition-opacity duration-200 cursor-pointer"
        >
          <ChevronRight className="w-6 h-6" />
        </button>
      </div>
    </section>
  );
}
