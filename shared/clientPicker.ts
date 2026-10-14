/**
 * Batch 9 — one "Client / Campaign" picker for every place an agent is placed (Add Agent, Edit Agent,
 * Training → Transfer to Operations).
 *
 * The owner's model: a CLIENT is the top level (Apello, Quantum, Canada Appointment Setting…).
 *   - Campaign-based clients (Apello) have campaigns underneath.
 *   - Position-based clients (Quantum, Canada…) have positions underneath.
 * Under the hood an agent still points at ONE campaign (workforce_agents.campaignId). A client that has
 * no campaign yet (a client added a minute ago) is offered as "client:<id>"; when the form is saved the
 * server creates its default campaign (clients.ensureCampaign) and the agent is placed on it.
 */
export type PickerClient = { id: number; name: string; isActive?: boolean | null; positionBased?: boolean | null };
export type PickerCampaign = { id: number; name: string; clientId?: number | null };
export type PickerOption = {
  value: string;               // campaign id as a string, or "client:<id>" for a client with no campaign yet
  label: string;
  clientId: number | null;
  positionBased: boolean;
};
export type PickerGroup = { label: string; options: PickerOption[] };

const CLIENT_PREFIX = "client:";

export function isNewClientValue(value: string | null | undefined): boolean {
  return !!value && value.startsWith(CLIENT_PREFIX);
}
export function clientIdFromValue(value: string): number | null {
  if (!isNewClientValue(value)) return null;
  const n = Number(value.slice(CLIENT_PREFIX.length));
  return Number.isInteger(n) && n > 0 ? n : null;
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/**
 * Build the option list. Clients come first and are always named first ("Apello · Solar"), so a client
 * shows up even before it has a campaign. Inactive clients are hidden unless the current value uses them.
 */
export function buildClientCampaignOptions(
  clients: PickerClient[],
  campaigns: PickerCampaign[],
  currentValue?: string | null,
): PickerGroup[] {
  const current = currentValue ?? "";
  const currentCampaign = campaigns.find(c => String(c.id) === current);
  const groups: PickerGroup[] = [];
  const clientOptions: PickerOption[] = [];

  for (const cl of [...clients].sort(byName)) {
    const own = campaigns.filter(c => c.clientId === cl.id).sort((a, b) => a.id - b.id);
    const inUse = currentCampaign?.clientId === cl.id || current === `${CLIENT_PREFIX}${cl.id}`;
    if (cl.isActive === false && !inUse) continue;
    const positionBased = !!cl.positionBased;
    if (own.length === 0) {
      clientOptions.push({ value: `${CLIENT_PREFIX}${cl.id}`, label: cl.name, clientId: cl.id, positionBased });
      continue;
    }
    // Position-based client: the campaign is plumbing — show the client once (positions are picked next).
    // Extra campaigns are only listed if one of them is the current value, so an edit keeps its value.
    const shown = positionBased ? own.filter((c, i) => i === 0 || String(c.id) === current) : own;
    for (const c of shown) {
      const sameName = c.name.trim().toLowerCase() === cl.name.trim().toLowerCase();
      const label = (positionBased && shown.length === 1) || (own.length === 1 && sameName) ? cl.name : `${cl.name} · ${c.name}`;
      clientOptions.push({ value: String(c.id), label, clientId: cl.id, positionBased });
    }
  }
  if (clientOptions.length) groups.push({ label: "Clients", options: clientOptions });

  const clientIds = new Set(clients.map(c => c.id));
  const loose = campaigns.filter(c => c.clientId == null || !clientIds.has(c.clientId)).sort(byName);
  if (loose.length) {
    groups.push({
      label: "Campaigns without a client",
      options: loose.map(c => ({ value: String(c.id), label: c.name, clientId: null, positionBased: false })),
    });
  }
  return groups;
}

/** The client behind a picker value (a campaign id or "client:<id>"), or null. */
export function clientForPickerValue<T extends PickerClient>(
  value: string | null | undefined, clients: T[], campaigns: PickerCampaign[],
): T | null {
  if (!value) return null;
  const direct = clientIdFromValue(value);
  if (direct != null) return clients.find(c => c.id === direct) ?? null;
  const camp = campaigns.find(c => String(c.id) === value);
  return camp?.clientId != null ? clients.find(c => c.id === camp.clientId) ?? null : null;
}
