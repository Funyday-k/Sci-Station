import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/cn";

export const buttonVariants = cva(
  "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-[6px] border text-[13px] font-medium transition-colors duration-150 cursor-pointer disabled:pointer-events-none disabled:opacity-48 active:translate-y-[0.5px]",
  {
    variants: {
      variant: {
        primary:
          "border-transparent bg-accent text-accent-ink shadow-sm hover:bg-accent-hover",
        secondary:
          "border-button-line bg-elevated text-ink-strong shadow-xs hover:bg-subtle",
        ghost:
          "border-transparent bg-transparent text-ink-muted hover:bg-hover hover:text-ink-strong",
        danger:
          "border-transparent bg-danger text-accent-ink shadow-xs hover:opacity-90",
      },
      size: {
        sm: "h-7 px-2.5 text-[12px]",
        md: "h-8 px-3",
        lg: "h-9 px-4 text-[14px]",
        icon: "h-8 w-8 p-0",
      },
    },
    defaultVariants: {
      variant: "secondary",
      size: "md",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = "button", ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
);
Button.displayName = "Button";
