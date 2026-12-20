import { Slider as SliderPrimitive } from "@base-ui/react/slider";

import { cn } from "~/lib/utils";

export interface SliderProps extends SliderPrimitive.Root.Props {
  readonly trackClassName?: string;
  readonly indicatorClassName?: string;
  readonly thumbClassName?: string;
  readonly thumbLabel?: string;
}

/**
 * Tactile Base UI slider wrapper styled with Eclipse UI recessed track depth
 * and semantic T3 theme tokens for dark and light modes.
 */
export function Slider({
  className,
  trackClassName,
  indicatorClassName,
  thumbClassName,
  thumbLabel,
  ...props
}: SliderProps) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn("relative flex w-full touch-none select-none items-center", className)}
      {...props}
    >
      <SliderPrimitive.Control className="flex w-full cursor-pointer items-center px-1.5 py-1.5 data-disabled:cursor-not-allowed data-disabled:opacity-50">
        <SliderPrimitive.Track
          data-slot="slider-track"
          className={cn(
            "relative h-1 w-full rounded-full bg-muted-foreground/25 shadow-[inset_0_1px_1px_rgb(0_0_0/28%)] dark:bg-white/14",
            trackClassName,
          )}
        >
          <SliderPrimitive.Indicator
            data-slot="slider-indicator"
            className={cn("h-full rounded-full bg-warning", indicatorClassName)}
          />
          <SliderPrimitive.Thumb
            data-slot="slider-thumb"
            aria-label={thumbLabel}
            className={cn(
              "z-10 size-3 rounded-full border border-warning/80 bg-background shadow-[0_1px_3px_rgb(0_0_0/40%),inset_0_1px_0_rgb(255_255_255/30%)] outline-none transition-transform duration-100 hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset motion-reduce:transition-none",
              thumbClassName,
            )}
          />
        </SliderPrimitive.Track>
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  );
}
