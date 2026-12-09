/** Where the tickets come from when not the code host: Jira, or Azure Boards (Azure DevOps work items on GitHub / GitLab). */
type TicketKind = 'jira' | 'azure';

/**
 * What goes before a ticket id in labels and commit messages: "AB#12" (Azure DevOps, and Azure Boards
 * work items on any host), "#12" (GitHub, GitLab issues), "DATA-12" (Jira).
 */
export function ticketPrefix(provider: { kind: string; ticketKind?: TicketKind } | undefined): string {
  if (provider?.ticketKind === 'jira') {
    return '';
  }
  if (provider?.ticketKind === 'azure') {
    return 'AB#';
  }
  return provider?.kind === 'github' || provider?.kind === 'gitlab' ? '#' : 'AB#';
}

/** A ticket in titles and messages: "#12" for numbered tickets, a Jira key as it is ("DATA-12"). */
export function ticketLabel(id: string): string {
  return /^\d+$/.test(id) ? `#${id}` : id;
}

/**
 * `git log -E --grep` pattern for commits that mention the ticket: "AB#12" / "#12", a Jira key as a whole
 * word, or only "AB#12" for Azure Boards on GitHub / GitLab (where "#12" is the host's issue or PR).
 */
export function mentionGrep(id: string, provider: { kind: string; ticketKind?: TicketKind } | undefined): string {
  if (provider?.ticketKind === 'jira') {
    return `(^|[^A-Za-z0-9_/-])${id}([^0-9]|$)`;
  }
  return provider?.ticketKind === 'azure' ? `AB#${id}([^0-9]|$)` : `(AB)?#${id}([^0-9]|$)`;
}

/** Completing a PR can close its linked work items: Azure DevOps, and only when they are its own (not Jira issues). */
export function closesHostWorkItems(provider: { kind: string; ticketKind?: TicketKind }): boolean {
  return provider.kind === 'azure' && !provider.ticketKind;
}
