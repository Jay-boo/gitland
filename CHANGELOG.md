# Changelog

## 1.1.0

- **Review before the pull request.** In the New pull request form, ✨ **Review** reads the branch like a reviewer: quick checks on every added line (debug output, focused tests, TODO, conflict markers, likely secrets), then the AI on the diff (bugs, risks, missing tests, each with its file and line) and the ticket's acceptance criteria (covered, missing or unclear). Lockfiles and generated files are left out, and the page says what the AI did not read.
- The same **Review** is on the page of an open pull request, so you can have your own pull requests reviewed (the host does not let you review them). It reads the pull request's branch as pushed, with its first linked ticket.
- **Post to PR** puts the review in the pull request's comments in one click: each finding on its line (GitHub, GitLab, Azure DevOps), and a summary with the rest and the ticket's criteria.
- `gitland.pr.reviewInstructions` adds your team's rules to the review.
- **Split into commits.** ✨ in the Changes view title bar: the AI groups your changes (hunk by hunk, new files included) into a few commits, in order, with their messages. Move changes between commits, reorder, edit the messages, then *Create N commits*. Your files are never written: what you leave out stays as changes.
- **Tidy up with AI** in the interactive rebase: the AI proposes fixups into the commits they fix and clearer messages, with a reason for each. Nothing runs until *Start rebase*; it never drops a commit.
- **Tour of a pull request.** *Tour* on the page of a pull request: the order to read its changes in, step by step, with what to check and the lines. *Next* / *Previous* open the diff at those lines; *Copy as markdown* to paste it in the description.

## 1.0.0

- **Folder tree in the Changes view.** Changed files are grouped under collapsible folders, like a file explorer; a folder holding only one folder shows as one row (`src/kerwin_direct`).
- Stage, unstage or discard a whole folder from its hover buttons; collapse or expand every folder from the group header.
- Each folder shows its lines added / removed and a small bar with its share of the group's changes. Indent guides, and file names in their status colour.
- Tree or flat list: `gitland.changes.viewMode` (`tree` by default), also switched by the button in the group header.

## 0.5.0

- **Azure Boards on GitHub and GitLab.** A repository hosted on GitHub or GitLab can take its tickets from an Azure DevOps project: ⚙ **Ticket Sources…** → **Add a ticket source…**. Its work items show in My Tickets, *Start work*, the ticket tab and search.
- Work items are referenced as `AB#1234`, like the Azure Boards app: only `AB#1234` links to a work item, `#12` stays the host's issue or pull request.
- Pull requests created from a ticket get `AB#1234` in their description, so the work item links to them.
- *Switch Azure DevOps Account* also works for these repositories.

## 0.4.1

- Fixes.

## 0.4.0

- **GitHub releases** from the *New release* panel.
- New README tour with GIFs, feature list and setup guide.

## 0.3.1

- **Jira** (Cloud and Server / Data Center) as the ticket source, on any code host.
- **GitLab** support: merge requests, issues and GitLab CI, on gitlab.com and self-hosted.
- New look, following your VS Code theme and font.
