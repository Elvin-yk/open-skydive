# Reviewing contributions to Valen Skydive

Apply the [issue-first policy](CONTRIBUTING.md#issue-first) and its exceptions to new PRs. PRs already open when the policy takes effect follow the previous process. Direct security and privacy reports to the [private reporting channel](SECURITY.md).

## Triage an issue

1. Start reports and proposals at `needs triage`. If the evidence is incomplete, use `needs reproduction` and ask for a minimal example with fictional data. A written description of an accessibility barrier can be enough.
2. Mark verified bugs `bug` and `confirmed`. For proposals, agree on the use case, expected result and any permission or approval changes. Link the original issue for a `duplicate` or explain a `wontfix` decision.
3. Record the accepted scope before adding `ready for PR`. Remove outdated status labels as the issue progresses. Assign the work to the contributor who claims it. After two days without a PR or an update from the assignee, make it available again.

## Review a PR

- Check that the linked issue has `ready for PR`, the work is assigned to the author and the PR fits the agreed scope. A `confirmed` bug still needs agreement on the fix.
- If the author has two other PRs awaiting review, ask them to finish one first unless a maintainer agreed to more.
- Check the reproduction or use case, the author's verification of the entire change including generated code, and any untested platforms. Review changes to data access, storage, model requests and actions taken before user approval.

### Automatic closures

The workflow explains missing or ineligible issues before closing the PR. Check the proposed scope and the two-PR limit manually. For a typo, a broken link or internal maintainer housekeeping, add `issue-exempt` to the PR and reopen it. A claim in the PR description cannot grant an exemption.
