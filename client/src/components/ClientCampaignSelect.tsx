import { useCallback, useMemo } from "react";
import { trpc } from "@/lib/trpc";
import {
  buildClientCampaignOptions, clientIdFromValue, isNewClientValue,
  type PickerCampaign, type PickerClient,
} from "@shared/clientPicker";

/**
 * Batch 9: Client / Campaign picker. Lists CLIENTS first (Apello · campaign, Quantum, Canada…), including a
 * client that has no campaign yet. The value is a campaign id, or "client:<id>" for a new client — call
 * `resolve(value)` on save to turn it into a campaign id.
 */
export function ClientCampaignSelect(props: {
  value: string;
  onChange: (value: string) => void;
  clients: PickerClient[];
  campaigns: PickerCampaign[];
  placeholder?: string;
  className?: string;
  id?: string;
}) {
  const groups = useMemo(
    () => buildClientCampaignOptions(props.clients, props.campaigns, props.value),
    [props.clients, props.campaigns, props.value],
  );
  return (
    <select
      id={props.id}
      className={props.className ?? "w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm"}
      value={props.value}
      onChange={e => props.onChange(e.target.value)}
    >
      <option value="">{props.placeholder ?? "Select client..."}</option>
      {groups.map(g => (
        <optgroup key={g.label} label={g.label}>
          {g.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

/** Turns a picker value into a campaign id (creating the client's first campaign if needed). */
export function useResolveCampaignId() {
  const utils = trpc.useUtils();
  const ensure = trpc.clients.ensureCampaign.useMutation();
  return useCallback(async (value: string): Promise<number | undefined> => {
    if (!value) return undefined;
    if (!isNewClientValue(value)) return Number(value);
    const clientId = clientIdFromValue(value);
    if (clientId == null) return undefined;
    const r = await ensure.mutateAsync({ clientId });
    await utils.campaigns.list.invalidate();
    return r.campaignId;
  }, [ensure, utils]);
}
