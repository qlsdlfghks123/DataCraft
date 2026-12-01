import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/*
 * Mockup frame from the 21st.dev "Hero with Mockup" block
 * (https://21st.dev/@serafimcloud/components/hero-with-mockup), kept as a
 * shadcn-style ui component.
 */
const mockupVariants = cva(
  "relative z-10 flex overflow-hidden border border-border shadow-2xl shadow-foreground/10",
  {
    variants: {
      type: {
        mobile: "max-w-[350px] rounded-[48px]",
        responsive: "rounded-xl",
      },
    },
    defaultVariants: { type: "responsive" },
  },
);

export interface MockupProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof mockupVariants> {}

export function Mockup({ className, type, ...props }: MockupProps) {
  return <div className={cn(mockupVariants({ type, className }))} {...props} />;
}

const frameVariants = cva("relative z-10 flex overflow-hidden rounded-2xl bg-accent/60", {
  variants: {
    size: { small: "p-2", large: "p-4" },
  },
  defaultVariants: { size: "small" },
});

export interface MockupFrameProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof frameVariants> {}

export function MockupFrame({ className, size, ...props }: MockupFrameProps) {
  return <div className={cn(frameVariants({ size, className }))} {...props} />;
}
