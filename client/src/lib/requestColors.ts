/**
 * Batch 63 (owner request 7 Dec 2026): every kind of request has its own colour, the same on every screen —
 * overtime green, sick yellow, resignation red, and so on. The colour is always next to the written name.
 */
export const REQUEST_TYPE_COLORS: Record<string, { chip: string; bar: string; hex: string }> = {
  overtime:        { chip: "bg-emerald-100 text-emerald-900 border-emerald-300", bar: "border-l-emerald-500", hex: "#10b981" },
  sick_note:       { chip: "bg-yellow-100 text-yellow-900 border-yellow-300",    bar: "border-l-yellow-400",  hex: "#eab308" },
  resignation:     { chip: "bg-red-100 text-red-900 border-red-300",             bar: "border-l-red-500",     hex: "#ef4444" },
  leave:           { chip: "bg-blue-100 text-blue-900 border-blue-300",          bar: "border-l-blue-500",    hex: "#3b82f6" },
  paid_leave:      { chip: "bg-sky-100 text-sky-900 border-sky-300",             bar: "border-l-sky-500",     hex: "#0ea5e9" },
  day_off:         { chip: "bg-orange-100 text-orange-900 border-orange-300",    bar: "border-l-orange-500",  hex: "#f97316" },
  schedule:        { chip: "bg-purple-100 text-purple-900 border-purple-300",    bar: "border-l-purple-500",  hex: "#a855f7" },
  late_arrival:    { chip: "bg-cyan-100 text-cyan-900 border-cyan-300",          bar: "border-l-cyan-500",    hex: "#06b6d4" },
  early_departure: { chip: "bg-lime-100 text-lime-900 border-lime-300",          bar: "border-l-lime-500",    hex: "#84cc16" },
  salary:          { chip: "bg-teal-100 text-teal-900 border-teal-300",          bar: "border-l-teal-500",    hex: "#14b8a6" },
  hr_letter:       { chip: "bg-indigo-100 text-indigo-900 border-indigo-300",    bar: "border-l-indigo-500",  hex: "#6366f1" },
  complaint:       { chip: "bg-pink-100 text-pink-900 border-pink-300",          bar: "border-l-pink-500",    hex: "#ec4899" },
  other:           { chip: "bg-slate-100 text-slate-800 border-slate-300",       bar: "border-l-slate-400",   hex: "#94a3b8" },
};
export const requestColor = (type: string) => REQUEST_TYPE_COLORS[type] ?? REQUEST_TYPE_COLORS.other!;
