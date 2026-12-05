import type { HTMLAttributes } from "react";
import { AlertCircle, CheckCircle2, Info, TriangleAlert } from "lucide-react";

export type NoticeAlertTone = "primary" | "info" | "success" | "warning" | "destructive";

// Self-contained port of the shadcn NoticeAlert: plain Tailwind, no Alert/cva/cn.
// Spacing uses `!` because index.css has an unlayered `* { margin:0; padding:0 }` that beats Tailwind's layered utilities.
// "primary" uses Railyn's --primary green from index.css.
const tones: Record<NoticeAlertTone, string> = {
  primary: "border-(--primary)/25 bg-(--primary)/10 text-(--primary)",
  info: "border-blue-500/25 bg-blue-500/10 text-blue-950",
  success: "border-emerald-500/25 bg-emerald-500/10 text-emerald-950",
  warning: "border-amber-500/25 bg-amber-500/10 text-amber-950",
  destructive: "border-red-600/35 bg-red-600/10 text-red-700",
};

const icons = {
  primary: Info,
  info: Info,
  success: CheckCircle2,
  warning: TriangleAlert,
  destructive: AlertCircle,
};

type NoticeAlertProps = {
  title: string;
  description?: string;
  tone?: NoticeAlertTone;
  className?: string;
} & Omit<HTMLAttributes<HTMLDivElement>, "title">;

export function NoticeAlert({ title, description, tone = "info", className, ...rest }: NoticeAlertProps) {
  const Icon = icons[tone];

  return (
    <div
      role="alert"
      {...rest}
      className={["flex w-full items-start gap-3 rounded-md border px-4! pt-2.5! pb-2!", tones[tone], className]
        .filter(Boolean)
        .join(" ")}
    >
      <Icon className="mt-0.5! size-4 shrink-0" />
      <div className="min-w-0">
        <h5 className="mb-1! font-medium leading-none tracking-tight">{title}</h5>
        {description ? <div className="text-sm [&_p]:leading-relaxed">{description}</div> : null}
      </div>
    </div>
  );
}

export default NoticeAlert;
