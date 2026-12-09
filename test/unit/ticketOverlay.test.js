// Jira tickets over a code host (src/providers/ticketOverlay.ts).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Module = require('module');
const esbuild = require('esbuild');

const entry = path.join(__dirname, '../../src/providers/ticketOverlay.ts');
const { outputFiles } = esbuild.buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'cjs', write: false });
const mod = new Module(entry);
mod._compile(outputFiles[0].text, entry);
const { TicketOverlay, withKey } = mod.exports;

const fakes = () => {
  const host = {
    kind: 'github',
    displayName: 'GitHub · o/r',
    ticketNoun: 'issue',
    isSignedIn: async () => true,
    listMyTickets: async () => [{ id: '1' }],
    pullRequestUrl: (id) => `https://github.com/o/r/pull/${id}`,
    ticketUrl: (id) => `https://github.com/o/r/issues/${id}`,
    listPullRequests: async () => [{ id: '3' }],
    createPullRequest: async (o) => ((host.created = o), { id: '9' }),
  };
  const tickets = {
    ticketKind: 'jira',
    ticketNoun: 'issue',
    ticketSourceLabel: 'Jira · DATA',
    ticketKeys: { DATA: 'https://acme.atlassian.net' },
    isSignedIn: async () => false,
    listMyTickets: async () => [{ id: 'DATA-1' }],
    ticketUrl: (id) => `https://acme.atlassian.net/browse/${id}`,
  };
  return { host, tickets };
};

test('ticket members go to Jira, the rest to the host', async () => {
  const { host, tickets } = fakes();
  const o = new TicketOverlay(host, tickets);
  assert.strictEqual(o.kind, 'github');
  assert.strictEqual(o.displayName, 'GitHub · o/r');
  assert.strictEqual(o.ticketNoun, 'issue');
  assert.strictEqual(o.ticketKind, 'jira');
  assert.strictEqual(o.ticketSourceLabel, 'Jira · DATA');
  assert.deepStrictEqual(o.ticketKeys, { DATA: 'https://acme.atlassian.net' });
  assert.deepStrictEqual(await o.listMyTickets(), [{ id: 'DATA-1' }]);
  assert.strictEqual(o.ticketUrl('DATA-1'), 'https://acme.atlassian.net/browse/DATA-1');
  assert.strictEqual(o.pullRequestUrl('3'), 'https://github.com/o/r/pull/3');
  assert.deepStrictEqual(await o.listPullRequests(), [{ id: '3' }]);
  assert.strictEqual(await o.isSignedIn(), true);
  assert.strictEqual(await o.ticketsSignedIn(), false);
  // Members Jira does not have stay undefined rather than falling back to the host's tickets.
  assert.strictEqual(o.getTicketDetails, undefined);
});

test('createPullRequest puts the key in the title and sends no ticket ids', async () => {
  const { host, tickets } = fakes();
  await new TicketOverlay(host, tickets).createPullRequest({ source: 'b', target: 'main', title: 'Fix login', description: '', draft: true, ticketIds: ['DATA-1'] });
  assert.deepStrictEqual([host.created.title, host.created.ticketIds], ['DATA-1: Fix login', []]);
});

test('withKey', () => {
  assert.strictEqual(withKey('DATA-1 fix', 'DATA-1'), 'DATA-1 fix');
  assert.strictEqual(withKey('fix data-1', 'DATA-1'), 'fix data-1');
  assert.strictEqual(withKey('fix', undefined), 'fix');
});

test('hostOf unwraps the overlay', () => {
  const { host, tickets } = fakes();
  assert.strictEqual(mod.exports.hostOf(new TicketOverlay(host, tickets)), host);
  assert.strictEqual(mod.exports.hostOf(host), host);
  assert.strictEqual(mod.exports.hostOf(undefined), undefined);
});

test('pull request work items are the Jira keys of its title and description', async () => {
  const { host, tickets } = fakes();
  host.getPullRequestDetails = async () => ({ pr: { title: 'DATA-1: login' }, description: 'also OPS-2, #4', workItems: [{ id: '4', url: 'x' }] });
  const d = await new TicketOverlay(host, { ...tickets, ticketKeys: { DATA: 'https://a', OPS: 'https://b' } }).getPullRequestDetails('9');
  assert.deepStrictEqual(d.workItems, [{ id: 'DATA-1', url: 'https://a/browse/DATA-1' }, { id: 'OPS-2', url: 'https://b/browse/OPS-2' }]);
});

test('ticketsSignedIn: the tracker for an overlay, the host otherwise', async () => {
  const { host, tickets } = fakes();
  assert.strictEqual(await mod.exports.ticketsSignedIn(new TicketOverlay(host, tickets)), false);
  assert.strictEqual(await mod.exports.ticketsSignedIn(host), true);
  assert.strictEqual(await mod.exports.ticketsSignedIn(undefined), false);
  assert.strictEqual(await mod.exports.ticketsSignedIn({ isSignedIn: () => Promise.reject(new Error('x')) }), false);
});

// Azure Boards work items over a GitHub / GitLab host (tickets.sources with an Azure DevOps project).
const boards = () => {
  const { host } = fakes();
  const tickets = {
    ticketKind: 'azure',
    ticketNoun: 'work item',
    ticketSourceLabel: 'DataDemocratization/Data Team Backlog',
    isSignedIn: async () => true,
    listMyTickets: async () => [{ id: '1234' }],
    ticketUrl: (id) => `https://dev.azure.com/org/Backlog/_workitems/edit/${id}`,
  };
  return { host, tickets };
};

test('Azure Boards: tickets come from Azure DevOps, no Jira keys', async () => {
  const { host, tickets } = boards();
  const o = new TicketOverlay(host, tickets);
  assert.strictEqual(o.kind, 'github');
  assert.strictEqual(o.ticketKind, 'azure');
  assert.strictEqual(o.ticketKeys, undefined);
  assert.strictEqual(o.ticketNoun, 'work item');
  assert.deepStrictEqual(await o.listMyTickets(), [{ id: '1234' }]);
  assert.strictEqual(o.ticketUrl('1234'), 'https://dev.azure.com/org/Backlog/_workitems/edit/1234');
});

test('Azure Boards: createPullRequest links the work items with AB# in the description, title untouched', async () => {
  const { host, tickets } = boards();
  await new TicketOverlay(host, tickets).createPullRequest({ source: 'b', target: 'main', title: 'Fix login', description: 'Body', draft: false, ticketIds: ['1234', '56'] });
  assert.deepStrictEqual([host.created.title, host.created.ticketIds, host.created.description], ['Fix login', [], 'Body\n\nAB#1234\nAB#56']);
});

test('Azure Boards: createPullRequest does not repeat an AB# already in the description', async () => {
  const { host, tickets } = boards();
  await new TicketOverlay(host, tickets).createPullRequest({ source: 'b', target: 'main', title: 'x', description: 'Fixes AB#1234', draft: false, ticketIds: ['1234'] });
  assert.strictEqual(host.created.description, 'Fixes AB#1234');
  await new TicketOverlay(host, tickets).createPullRequest({ source: 'b', target: 'main', title: 'x', description: '', draft: false, ticketIds: ['7'] });
  assert.strictEqual(host.created.description, 'AB#7');
});

test('Azure Boards: pull request work items are the AB# of its title and description, not #n', async () => {
  const { host, tickets } = boards();
  host.getPullRequestDetails = async () => ({ pr: { title: 'AB#1234 login' }, description: 'also AB#56, closes #4, AB#1234', workItems: [{ id: '4', url: 'x' }] });
  const d = await new TicketOverlay(host, tickets).getPullRequestDetails('9');
  assert.deepStrictEqual(d.workItems, [
    { id: '1234', url: 'https://dev.azure.com/org/Backlog/_workitems/edit/1234' },
    { id: '56', url: 'https://dev.azure.com/org/Backlog/_workitems/edit/56' },
  ]);
});

test('createRelease is forwarded to the host (GitHub releases with Azure Boards / Jira tickets)', async () => {
  const { host, tickets } = fakes();
  host.createRelease = async (o) => ((host.released = o), 'https://github.com/o/r/releases/tag/1.0.0');
  const o = new TicketOverlay(host, tickets);
  assert.strictEqual(typeof o.createRelease, 'function');
  assert.strictEqual(await o.createRelease({ tag: '1.0.0', name: '1.0.0', notes: 'n' }), 'https://github.com/o/r/releases/tag/1.0.0');
  assert.strictEqual(host.released.tag, '1.0.0');
  // A host without releases keeps it undefined, so the "Create release" toggle stays hidden.
  assert.strictEqual(new TicketOverlay(fakes().host, tickets).createRelease, undefined);
});
