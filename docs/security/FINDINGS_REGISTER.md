# Security Findings Register — Public View

**Status:** Sanitized public index  
**Assessment baseline:** Nexterm `v1.2.3-BETA`, commit `d6061ab7b782cc1b435fab254241072ace7b8ba0`  
**Last updated:** 2026-12-23

This file defines how security findings will be tracked in this public fork. It deliberately does not publish finding IDs, affected code locations, detailed severity ratings, exploit preconditions, proof-of-concept material, or remediation specifics while responsible disclosure and validation are pending.

The complete technical assessment is maintained separately from this public repository. Do not add the original detailed audit, exploit steps, secrets, customer information, or internal infrastructure details here.

## Public tracking rules

After the affected upstream maintainers have been notified and disclosure timing has been agreed, a finding may be represented here using a sanitized description that is safe to publish. A public entry should include only information that is necessary to understand the remediation status and does not materially increase exploitation risk.

Each public entry, when appropriate, should include:

| Field | Description |
|---|---|
| Reference | Public tracking identifier, assigned only when safe to disclose |
| Area | Broad component or security domain |
| Status | Current remediation state |
| Fix reference | Link to a public commit or pull request, once available |
| Verification | High-level description of regression verification |
| Upstream status | Notified, submitted, accepted, declined, or not applicable |

## Private working-record template

Use this template in the non-public working record until publication is approved:

```text
Internal ID:
Title:
Affected baseline / commit:
Affected component and code location:
Observation type: confirmed / suspected / recommendation
Severity and rationale:
Confidence:
Preconditions and threat model:
Impact:
Reproduction evidence (private):
Recommended root-cause fix:
Regression tests:
Upstream disclosure status:
Implementation branch / commit / PR:
Verification result:
Residual risk:
Disclosure decision and date:
```

## Status definitions

- **Under validation:** source-review observation is being checked against the exact baseline.
- **Privately reported:** affected maintainers have received the technical details through a private channel.
- **Fix in progress:** a remediation is being implemented.
- **Awaiting upstream:** a proposed change has been submitted to the original project.
- **Resolved:** the fix and verification evidence are complete.
- **Mitigated:** a documented workaround reduces risk, but the root cause remains.
- **Deferred / accepted:** the decision and residual risk are documented by the responsible maintainer.

## Important distinction

A source-code observation is not automatically a confirmed, exploitable vulnerability. Public status must distinguish confirmed issues from hypotheses and hardening recommendations. Severity labels should be published only after validation and a documented rationale.
