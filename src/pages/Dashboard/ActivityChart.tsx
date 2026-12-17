import { Bar, BarChart, ResponsiveContainer, Tooltip as ChartTooltip, XAxis } from "recharts";
import { formatDuration } from "@/utils";
import { useReducedMotion } from "@/hooks/useReducedMotion";

export default function ActivityChart({ days }: { days: { date: string; seconds: number }[] }) {
  const reducedMotion = useReducedMotion();
  return (
    <ResponsiveContainer dir="ltr" width="100%" height="100%">
      <BarChart
        data={days.map((d) => ({
          ...d,
          label: new Date(d.date + "T00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" }),
        }))}
      >
        <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--fg-subtle)" }} axisLine={false} tickLine={false} interval={1} />
        <ChartTooltip
          cursor={{ fill: "var(--bg-subtle)" }}
          contentStyle={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12 }}
          formatter={(v) => [formatDuration(Number(v)), "Reading"]}
        />
        <Bar
          dataKey="seconds"
          minPointSize={(v) => ((v ?? 0) > 0 ? 3 : 0)}
          fill="var(--accent)"
          radius={[4, 4, 0, 0]}
          maxBarSize={28}
          isAnimationActive={!reducedMotion}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}
