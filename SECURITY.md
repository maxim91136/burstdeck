# Security

Burstdeck starts servers in people's own AWS accounts, so reports about security are very welcome.

**Report:** kontakt@burstdeck.dev, in English or German. Please do not open a public issue for a vulnerability, and leave out real account numbers, tokens and addresses.

**Helpful:** what someone could do with it, how to reproduce it, and the commit you looked at.

**Supported version:** the current state of `main`. Every panel is its owner's own copy; to get a fix, sync your copy with this repository.

## What is protected, and how

| What | How | Where to look |
|---|---|---|
| Your AWS account | No stored access keys. The panel signs a token valid for 5 minutes; AWS grants rights for at most 15 | `src/worker/oidc.js`, `infra/template.mjs` |
| Starting a server | Only the run you approved: type, region and run id are part of the token, AWS checks them | `infra/template.mjs`, `tests/policies.test.mjs` |
| Your bill | Maximum price before the start, a hard time limit set as the first line on the server, a watchdog, a budget with an emergency stop | `server/boot.sh`, `src/worker/deck.js` |
| Your panel | Cloudflare Access in front, checked again by the panel, closed when not configured | `src/worker/access.js` |
| Your job | Runs without admin rights and cannot reach the server's AWS credentials | `server/boot.sh` |
| Private code | The GitHub token stays in the browser tab, is used once and is never stored | `src/worker/github.js` |

## Known limits

- The install command of a job runs with admin rights on its server. Use only code you trust: it can use your computing time and the data of that run.
- A budget stop comes with a delay, because AWS updates cost data only a few times a day. The limit for a single run is its maximum price.
- If you let the panel manage the budget (*PanelManagesBudget* = Yes), a misused panel could also undo the emergency stop. The default is No.
