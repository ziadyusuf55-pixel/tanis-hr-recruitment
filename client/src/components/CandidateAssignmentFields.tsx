import React, { useId } from "react";
import { trpc } from "@/lib/trpc";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type CandidateAssignmentValue = {
  targetClientId: string;
  targetCampaignId: string;
  targetPositionId: string;
};

export const EMPTY_CANDIDATE_ASSIGNMENT: CandidateAssignmentValue = {
  targetClientId: "", targetCampaignId: "", targetPositionId: "",
};

/** A recruitment target only: never creates or transfers a workforce assignment. */
export function CandidateAssignmentFields({ value, onChange, disabled = false }: {
  value: CandidateAssignmentValue;
  onChange: (value: CandidateAssignmentValue) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const options = trpc.candidates.assignmentOptions.useQuery();
  const clients = options.data?.clients ?? [];
  const client = clients.find(c => String(c.id) === value.targetClientId);
  const positionMode = !!client?.positionBased;
  const children = (positionMode ? options.data?.positions : options.data?.campaigns) ?? [];
  const choices = children.filter(c => String(c.clientId) === value.targetClientId);
  const childValue = positionMode ? value.targetPositionId : value.targetCampaignId;
  const childLabel = positionMode ? "Role / position" : "Campaign";

  return (
    <div className="space-y-3 col-span-2">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-client`}>Target Client <span className="text-muted-foreground text-xs">(optional)</span></Label>
        <Select value={value.targetClientId || "none"} disabled={disabled || options.isLoading || options.isError}
          onValueChange={v => onChange({ targetClientId: v === "none" ? "" : v, targetCampaignId: "", targetPositionId: "" })}>
          <SelectTrigger id={`${id}-client`}><SelectValue placeholder="Which client is this candidate for?" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">No client tag</SelectItem>
            {value.targetClientId && !client && <SelectItem value={value.targetClientId} disabled>Current client (unavailable)</SelectItem>}
            {clients.map(c => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {options.isLoading && <p className="text-xs text-muted-foreground" role="status">Loading clients and assignments…</p>}
      {options.isError && <div className="text-xs text-destructive" role="alert">Unable to load client choices. <Button type="button" variant="link" size="sm" onClick={() => options.refetch()}>Retry</Button></div>}
      {client && <div className="space-y-1.5">
        <Label htmlFor={`${id}-assignment`}>{childLabel} <span className="text-muted-foreground text-xs">(optional)</span></Label>
        <Select value={childValue || "none"} disabled={disabled}
          onValueChange={v => onChange({ ...value, targetCampaignId: positionMode ? "" : (v === "none" ? "" : v), targetPositionId: positionMode ? (v === "none" ? "" : v) : "" })}>
          <SelectTrigger id={`${id}-assignment`}><SelectValue placeholder={`Any ${childLabel.toLowerCase()}`} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Client only — not specified</SelectItem>
            {childValue && !choices.some(c => String(c.id) === childValue) && <SelectItem value={childValue} disabled>Current {childLabel.toLowerCase()} (unavailable)</SelectItem>}
            {choices.map(c => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{choices.length ? `Choose a ${childLabel.toLowerCase()} for ${client.name}, or leave this blank.` : `No ${positionMode ? "positions" : "campaigns"} configured for ${client.name}. Client-only tagging still works.`}</p>
      </div>}
    </div>
  );
}
