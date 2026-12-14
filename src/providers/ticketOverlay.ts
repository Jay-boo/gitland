import { jiraKeysIn } from './jiraMap.pure';
import type { CreatePullRequestOptions, PullRequest, PullRequestDetails, Provider } from './types';

/** What a ticket tracker that is not the code host (Jira, or Azure Boards on GitHub / GitLab) provides. */
export type TicketBackend = Pick<
  Provider,
  | 'ticketNoun' | 'ticketSourceLabel' | 'ticketKind' | 'ticketKeys' | 'isSignedIn' | 'listMyTickets' | 'searchTickets' | 'getTicket'
  | 'getTicketDetails' | 'activateTicket' | 'ticketStates' | 'setTicketState' | 'assignTicketToMe' | 'commentTicket' | 'ticketUrl'
>;

/** Host members that are forwarded as they are (optional ones stay undefined when the host has none). */
const HOST = [
  'listPullRequests', 'getPullRequestDetails', 'pipelineRuns', 'rerunPipeline', 'cancelPipeline', 'pipelineJobs', 'pipelineLog',
  'votePullRequest', 'requestMyReview', 'commentPullRequest', 'resolveThread', 'postReview', 'updatePullRequest', 'avatarFor',
  'commitUrl', 'branchUrl', 'pullRequestUrl', 'releaseUrl', 'createRelease',
] as const;

/** Ticket members taken from the tracker, never from the host (no mixing of the tracker's and the host's tickets). */
const TICKETS = [
  'listMyTickets', 'searchTickets', 'getTicket', 'getTicketDetails', 'activateTicket', 'ticketStates', 'setTicketState',
  'assignTicketToMe', 'commentTicket', 'ticketUrl',
] as const;

/** "DATA-12: Fix login": Jira's GitHub / GitLab / Azure DevOps integrations link a PR by the key in its title. */
export function withKey(title: string, key: string | undefined): string {
  return !key || title.toLowerCase().includes(key.toLowerCase()) ? title : `${key}: ${title}`;
}

/** "Body\n\nAB#12\nAB#34": the Azure Boards app links a GitHub PR to the work items mentioned as AB#n. */
export function withBoardsLinks(description: string, ids: string[]): string {
  const missing = ids.filter((id) => !new RegExp(`\\bAB#${id}\\b`).test(description));
  if (!missing.length) {
    return description;
  }
  const links = missing.map((id) => `AB#${id}`).join('\n');
  return description.trim() ? `${description.trimEnd()}\n\n${links}` : links;
}

/** Work item ids mentioned as AB#n, in order of first appearance. */
function boardsIdsIn(text: string): string[] {
  return [...new Set([...text.matchAll(/\bAB#(\d+)\b/g)].map((m) => m[1]))];
}

export interface TicketOverlay extends Provider {}

/**
 * A code host whose tickets come from another tracker (Jira, or Azure Boards for a GitHub / GitLab
 * repository): pull requests, pipelines and URLs are the host's, tickets are the tracker's.
 */
export class TicketOverlay {
  readonly kind: Provider['kind'];
  readonly displayName: string;
  readonly ticketNoun: string;
  readonly ticketSourceLabel?: string;
  readonly ticketKind?: 'jira' | 'azure';
  readonly ticketKeys?: Record<string, string>;

  constructor(readonly host: Provider, readonly tickets: TicketBackend) {
    this.kind = host.kind;
    this.displayName = host.displayName;
    this.ticketNoun = tickets.ticketNoun;
    this.ticketSourceLabel = tickets.ticketSourceLabel;
    this.ticketKind = tickets.ticketKind;
    this.ticketKeys = tickets.ticketKeys;
    const self = this as unknown as Record<string, unknown>;
    for (const [from, names] of [[host, HOST], [tickets, TICKETS]] as const) {
      for (const name of names) {
        const fn = (from as unknown as Record<string, unknown>)[name];
        self[name] = typeof fn === 'function' ? fn.bind(from) : undefined;
      }
    }
    const details = host.getPullRequestDetails?.bind(host);
    if (details) {
      self.getPullRequestDetails = async (id: string) => this.withTrackerWorkItems(await details(id));
    }
  }

  /**
   * A PR's tickets are the tracker's ids in its title and description: Jira keys, or AB#n for Azure Boards
   * (the host's own linked issues do not apply).
   */
  private withTrackerWorkItems(d: PullRequestDetails): PullRequestDetails {
    const text = `${d.pr.title}\n${d.description ?? ''}`;
    if (this.ticketKind === 'azure') {
      return { ...d, workItems: boardsIdsIn(text).map((id) => ({ id, url: this.tickets.ticketUrl(id) })) };
    }
    const keys = this.ticketKeys ?? {};
    const ids = jiraKeysIn(text, Object.keys(keys));
    return { ...d, workItems: ids.map((id) => ({ id, url: `${keys[id.replace(/-\d+$/, '')]}/browse/${id}` })) };
  }

  /** Signed in to the code host (pull requests, pipelines). */
  isSignedIn(): Promise<boolean> {
    return this.host.isSignedIn();
  }

  /** Signed in to the ticket tracker. */
  ticketsSignedIn(): Promise<boolean> {
    return this.tickets.isSignedIn();
  }

  /**
   * Ticket ids are not host work items: Jira's first key goes into the title, Azure Boards work items
   * into the description as AB#n.
   */
  createPullRequest(o: CreatePullRequestOptions): Promise<PullRequest> {
    if (this.ticketKind === 'azure') {
      return this.host.createPullRequest({ ...o, ticketIds: [], description: withBoardsLinks(o.description, o.ticketIds) });
    }
    return this.host.createPullRequest({ ...o, ticketIds: [], title: withKey(o.title, o.ticketIds[0]) });
  }
}

/** The code host behind a provider (for host-specific checks such as `instanceof AzureDevOpsProvider`). */
export function hostOf<P extends Provider | undefined>(provider: P): P | Provider {
  return provider instanceof TicketOverlay ? provider.host : provider;
}

/** Signed in to wherever the tickets come from (the tracker for an overlay), without prompting. */
export async function ticketsSignedIn(provider: Provider | undefined): Promise<boolean> {
  if (!provider) {
    return false;
  }
  return (provider instanceof TicketOverlay ? provider.ticketsSignedIn() : provider.isSignedIn()).catch(() => false);
}
