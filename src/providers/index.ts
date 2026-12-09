import * as vscode from 'vscode';
import { Repo } from '../git/repo';
import { AzureDevOpsProvider } from './azureDevOps';
import { GitHubProvider } from './github';
import { GitLabProvider } from './gitlab';
import { JiraTickets, jiraSources } from './jira';
import { resolveRemoteUrl } from './remote';
import { isJiraSource } from './jiraMap.pure';
import { TicketOverlay } from './ticketOverlay';
import { AzureTicketSource, Provider, TicketSource } from './types';

/**
 * Azure DevOps work items for a GitHub / GitLab repository: the tickets of the Azure DevOps projects in
 * gitland.tickets.sources (Azure Boards). Pull requests and pipelines stay on the code host.
 */
export class AzureBoardsTickets extends AzureDevOpsProvider {
  readonly ticketKind = 'azure' as const;
}

/** The Azure DevOps projects of gitland.tickets.sources (Jira sources left out). */
function azureSources(scope: vscode.Uri): AzureTicketSource[] {
  return vscode.workspace
    .getConfiguration('gitland', scope)
    .get<TicketSource[]>('tickets.sources', [])
    .filter((s): s is AzureTicketSource => !!s && !isJiraSource(s) && !!s.organization && !!s.project);
}

/**
 * Command that signs in to the provider's host, and the host's name for "Sign in to …".
 * `part: 'tickets'` is the ticket tracker's sign-in (Jira when the tickets come from Jira).
 */
export function signIn(provider: Provider | Provider['kind'], part: 'host' | 'tickets' = 'host'): { command: string; host: string } {
  if (part === 'tickets' && typeof provider === 'object' && provider.ticketKind === 'jira') {
    return { command: 'gitland.setJiraToken', host: 'Jira' };
  }
  if (part === 'tickets' && typeof provider === 'object' && provider.ticketKind === 'azure') {
    return { command: 'gitland.switchAzureAccount', host: 'Azure DevOps' };
  }
  const kind = typeof provider === 'object' ? provider.kind : provider;
  return kind === 'azure' ? { command: 'gitland.switchAzureAccount', host: 'Azure DevOps' }
    : kind === 'gitlab' ? { command: 'gitland.setGitLabToken', host: 'GitLab' }
    : { command: 'gitland.switchGitHubAccount', host: 'GitHub' };
}

const cache = new Map<string, { key: string; provider: Provider }>();

/** Returns the hosting provider for the repo's default remote (origin first). */
export async function getProvider(repo: Repo, secrets: vscode.SecretStorage): Promise<Provider | undefined> {
  let remotes: { name: string; url: string }[];
  try {
    remotes = await repo.remotes();
  } catch {
    return undefined;
  }
  remotes.sort((a, b) => (a.name === 'origin' ? -1 : b.name === 'origin' ? 1 : 0));
  const gitlabHosts = vscode.workspace.getConfiguration('gitland').get<string[]>('gitlab.hosts', []);
  const jira = jiraSources(vscode.Uri.file(repo.root));
  const boards = azureSources(vscode.Uri.file(repo.root));
  for (const remote of remotes) {
    // The GitLab hosts and ticket sources are part of the key, so editing them takes effect without a reload.
    const key = `${remote.url}|${gitlabHosts.join(',')}|${JSON.stringify(jira)}|${JSON.stringify(boards)}`;
    const cached = cache.get(repo.root);
    if (cached && cached.key === key) {
      return cached.provider;
    }
    const info = await resolveRemoteUrl(remote.url, undefined, gitlabHosts);
    if (!info) {
      continue;
    }
    const host =
      info.kind === 'azure' ? new AzureDevOpsProvider(info.org, info.project, info.repo, secrets)
      : info.kind === 'gitlab' ? new GitLabProvider(info.host, info.path, secrets)
      : new GitHubProvider(info.owner, info.repo);
    // Jira (any host) or Azure Boards (GitHub / GitLab) only for tickets: pull requests and pipelines stay on
    // the code host. An Azure DevOps repository reads its ticket sources itself.
    const provider =
      jira.length ? new TicketOverlay(host, new JiraTickets(jira, secrets))
      : boards.length && info.kind !== 'azure' ? new TicketOverlay(host, new AzureBoardsTickets(boards[0].organization, boards[0].project, '', secrets))
      : host;
    cache.set(repo.root, { key, provider });
    return provider;
  }
  return undefined;
}
