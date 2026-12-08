import * as React from "react";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { cn } from "@/lib/cn";

export interface SwitchProps
  extends Omit<React.ComponentPropsWithoutRef<typeof BaseSwitch.Root>, "className"> {
  className?: string;
}

export const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  ({ className, ...props }, ref) => (
    <BaseSwitch.Root
      ref={ref}
      className={cn(
        "relative inline-flex h-[22px] w-[38px] shrink-0 cursor-pointer items-center rounded-full border border-control-line bg-subtle p-[2px] transition-colors duration-150",
        "data-[checked]:border-accent data-[checked]:bg-accent disabled:cursor-not-allowed disabled:opacity-48",
        className
      )}
      {...props}
    >
      <BaseSwitch.Thumb
        className={cn(
          "block h-4 w-4 rounded-full bg-elevated shadow-sm transition-transform duration-150",
          "translate-x-0 data-[checked]:translate-x-4"
        )}
      />
    </BaseSwitch.Root>
  )
);
Switch.displayName = "Switch";
