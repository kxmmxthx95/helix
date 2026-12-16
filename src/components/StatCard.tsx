export function StatCard({
  tone,
  icon,
  label,
  value,
  unit,
}: {
  tone: "accent" | "success" | "warning" | "muted";
  icon: React.ReactNode;
  label: string;
  value: number;
  unit: string;
}) {
  const toneClass = {
    accent: "bg-accent/10 text-accent",
    success: "bg-success/10 text-success",
    warning: "bg-warning/10 text-warning",
    muted: "bg-muted text-muted-foreground",
  }[tone];
  return (
    <div className={`flex items-center gap-3 rounded-2xl p-3 ${toneClass}`}>
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-background/70">{icon}</span>
      <div className="min-w-0">
        <p className="truncate text-xs text-muted-foreground">{label}</p>
        <p className="text-foreground">
          <span className="font-heading text-xl font-semibold">{value.toLocaleString("th-TH")}</span>{" "}
          <span className="text-xs text-muted-foreground">{unit}</span>
        </p>
      </div>
    </div>
  );
}
