"use client";

/*
 * Accordion from 21st.dev (https://21st.dev/@wensity/components/accordion),
 * built on Base UI like the app's shadcn "base-nova" components. Changes: the
 * icon comes from lucide-react, `cn` from lib/utils, and only the variants
 * this site uses are kept.
 */
import * as React from "react";
import { Accordion as BaseAccordion } from "@base-ui/react/accordion";
import { ChevronDown } from "lucide-react";

import { cn } from "@/lib/utils";

export interface AccordionProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "defaultValue" | "onChange"> {
  multiple?: boolean;
  defaultValue?: string[];
  children: React.ReactNode;
}

export function Accordion({
  multiple = true,
  defaultValue,
  className,
  children,
  ...props
}: AccordionProps) {
  return (
    <BaseAccordion.Root
      multiple={multiple}
      defaultValue={defaultValue}
      data-slot="accordion"
      className={cn("flex flex-col", className)}
      {...props}
    >
      {children}
    </BaseAccordion.Root>
  );
}

export function AccordionItem({
  value,
  className,
  children,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, "value"> & { value: string }) {
  return (
    <BaseAccordion.Item
      value={value}
      data-slot="accordion-item"
      className={cn("border-b border-border last:border-b-0", className)}
      {...props}
    >
      {children}
    </BaseAccordion.Item>
  );
}

export function AccordionTrigger({
  className,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <BaseAccordion.Header className="flex">
      <BaseAccordion.Trigger
        data-slot="accordion-trigger"
        className={cn(
          "group/accordion-trigger flex w-full flex-1 items-center justify-between gap-3 rounded-md px-1 py-5 text-left text-base font-medium text-foreground outline-none",
          "transition-colors hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50",
          className,
        )}
        {...props}
      >
        <span className="flex-1">{children}</span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[panel-open]/accordion-trigger:rotate-180 motion-reduce:transition-none"
        />
      </BaseAccordion.Trigger>
    </BaseAccordion.Header>
  );
}

export function AccordionContent({
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <BaseAccordion.Panel
      data-slot="accordion-content"
      className={cn(
        "h-[var(--accordion-panel-height)] overflow-hidden transition-[height,opacity] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)]",
        "data-[starting-style]:h-0 data-[starting-style]:opacity-0 data-[ending-style]:h-0 data-[ending-style]:opacity-0",
        "motion-reduce:transition-none",
        className,
      )}
      {...props}
    >
      <div className="px-1 pb-6 text-[15px] leading-7 text-muted-foreground">{children}</div>
    </BaseAccordion.Panel>
  );
}
