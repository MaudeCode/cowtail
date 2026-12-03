import { sentenceCase } from "../../lib/format";

const severityStyles: Record<string, string> = {
  critical: "text-accent font-semibold",
  warning: "text-warn",
  info: "text-gray-600",
};

interface SeverityLabelProps {
  // Alertmanager's severity label; any other value shows muted.
  severity: string;
  className?: string;
}

export default function SeverityLabel({ severity, className = "" }: SeverityLabelProps) {
  return (
    <span className={`text-[0.75rem] ${severityStyles[severity] ?? "text-gray-600"} ${className}`}>
      {sentenceCase(severity)}
    </span>
  );
}
