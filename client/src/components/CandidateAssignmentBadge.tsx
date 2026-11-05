import React from "react";
import { Building2 } from "lucide-react";

export function CandidateAssignmentBadge({ candidate }: { candidate: {
  clientName?: string | null;
  clientShortCode?: string | null;
  clientColor?: string | null;
  targetCampaignName?: string | null;
  targetPositionName?: string | null;
} }) {
  const name = candidate.clientName || candidate.clientShortCode;
  if (!name) return null;
  const color = /^#[0-9a-f]{6}$/i.test(candidate.clientColor ?? "") ? candidate.clientColor! : "#6366f1";
  const subTarget = candidate.targetPositionName || candidate.targetCampaignName;
  return (
    <div className="flex items-center gap-1.5 flex-wrap mt-1.5" aria-label={`Target client: ${name}${subTarget ? `, ${subTarget}` : ""}`}>
      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border"
        style={{ backgroundColor: `${color}15`, color, borderColor: `${color}40` }}>
        <Building2 className="h-2.5 w-2.5" aria-hidden="true" />{name}
      </span>
      {subTarget && <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground" title={candidate.targetPositionName ? "Target role / position" : "Target campaign"}>{subTarget}</span>}
    </div>
  );
}
