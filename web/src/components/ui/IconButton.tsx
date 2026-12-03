import type { ButtonHTMLAttributes } from "react";

import Icon, { type IconName } from "./Icon";

// A control is ink on a neutral fill, or solid ink while it is on. Green and red only mark an
// action that handles or refuses something.
export const buttonTone = {
  plain: "bg-fill text-txt hover:bg-surface-2",
  on: "bg-txt text-bg",
  yes: "bg-ok/15 text-ok",
  no: "bg-accent/15 text-accent",
  // No fill: a question mark beside a name, or a status row's action.
  bare: "text-gray-600 hover:bg-fill",
} as const;

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  icon: IconName;
  // The accessible name and the tooltip.
  label: string;
  tone?: keyof typeof buttonTone;
  small?: boolean;
}

// Every action is an icon with a tooltip and an accessible name.
export default function IconButton({
  icon,
  label,
  tone = "plain",
  small = false,
  className = "",
  type = "button",
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      title={label}
      aria-label={label}
      className={`grid shrink-0 cursor-pointer place-items-center rounded-[7px] disabled:cursor-default disabled:opacity-50 ${small ? "size-5" : "size-[26px]"} ${buttonTone[tone]} ${className}`}
      {...props}
    >
      <Icon name={icon} className={small ? "size-3" : "size-3.5"} />
    </button>
  );
}
