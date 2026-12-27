import type { ButtonHTMLAttributes } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "./ui";

const buttonStyles = cva("button", {
  variants: {
    intent: {
      primary: "button-primary",
      secondary: "button-secondary",
      quiet: "button-quiet",
      nav: "button-nav",
    },
    size: {
      sm: "button-sm",
      md: "button-md",
      icon: "button-icon",
    },
  },
  defaultVariants: { intent: "secondary", size: "md" },
});

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonStyles> {}

export function Button({
  className,
  intent,
  size,
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      className={cn(buttonStyles({ intent, size }), className)}
      type={type}
      {...props}
    />
  );
}
