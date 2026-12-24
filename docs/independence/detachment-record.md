# Fork detachment record

Goal: detach `Sonic-Web-Dev/evercline` (repo ID 1504726112) from the GitHub fork network of `cline/cline`, making it a standalone repository, **without losing issues, pull requests, labels, workflow history, or stars**.

## Status: blocked on GitHub Support (external dependency)

As of 2026-12-23 (live page re-checked on this date), GitHub provides no self-service path that detaches a fork while retaining repository metadata:

- **Settings → Danger Zone → "Leave fork network"** creates a new standalone repository. The live documentation warns verbatim: *"The new repository will not retain any of its issues, pull requests, wikis, stars, watchers, comments, child forks, or other metadata that may currently be associated with your current fork."* and *"Leaving the fork network is permanent and the new repository cannot be reconnected to the fork network."* Per the task's constraints this path must not be used, and the metadata-loss confirmation must never be clicked through.
- The documented metadata-preserving path is GitHub Support: the same page states *"Support-assisted detachment can retain issues and pull request history, unlike manual recreation, and leaves child forks in the original network."* Source: <https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/working-with-forks/detaching-a-fork>.

Opening the Support ticket is an account-owner action (requires the Sonic-Web-Dev org owner's authenticated session) and is intentionally **not** performed by automation.

## Prepared support request (copy/paste)

> **Subject:** Detach fork Sonic-Web-Dev/evercline from cline/cline
>
> Hello — please detach the repository `Sonic-Web-Dev/evercline` (repository ID 1504726112) from the fork network of `cline/cline`, keeping the repository in place with all of its issues, pull requests, labels, stars, and Actions history.
>
> Context: this repository is an independently maintained continuation of the Cline v3 harness under the Apache-2.0 license, with its own product identity (EverCline), its own default branch content, and no intention to send pull requests upstream. We want it to appear as a standalone repository rather than "forked from cline/cline", and we want fork-network restrictions (e.g., private forking rules, network-dependent settings) to no longer apply.
>
> We understand upstream commits shared with the network remain in history; we are not requesting any history rewrite. Please confirm the repository ID and all metadata are preserved by the detachment.
>
> Thank you!

## Interim mitigations already in place

While detached status is pending, independence does not depend on it:

- The default branch and all product identities are EverCline's own; nothing in the build, CI, or runtime references the fork relationship.
- Full offsite backups exist (mirror clone, verified bundle, LFS payload, paginated metadata export) dated 2026-12-23 under the maintainer's `backups/` directory, so the repository can be reconstituted as a standalone repo in a worst-case scenario — at the documented cost of losing issue/PR IDs, which is why that path is a last resort only.

## Completion criteria

- GitHub Support confirms detachment; the repo no longer shows "forked from cline/cline".
- Repository ID remains 1504726112; issues #1–#9 and PR #10 remain resolvable at their URLs.
- Update this record with the ticket number, dates, and confirmation.
