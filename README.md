# Burstdeck

Burst compute from your phone: start a job on your own AWS account with one tap, see the maximum price before it starts, approve it, and let the server delete itself when it is done. No stored AWS access keys.

**Who it is for:** tinkerers, researchers and small teams who have their own scripts but no DevOps help, and want a hard cost cap.

**Status:** 1.0, tested end to end on real AWS (stack update, setup check, runs with input files). Try the live demo with sample prices at [burstdeck.dev](https://burstdeck.dev).

**Install your own:** [INSTALL.md](INSTALL.md) · [Anleitung auf Deutsch](INSTALL.de.md). You run your own copy on your own Cloudflare and AWS accounts; nobody else can see it or use it. Cloudflare asks for a payment method when you first open Zero Trust, even for the free plan; nothing is charged.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/maxim91136/burstdeck)

## Before you start

Burstdeck is not a service you sign up for; you run your own copy, so you need three accounts. Plan for it honestly:

- **GitHub** is free.
- **Cloudflare** is free, but asks for a payment method when you first open Zero Trust. Nothing is charged on the free plan.
- **AWS** bills you directly. Choose the Paid plan: the Free plan blocks Spot and the identity provider Burstdeck uses. New customers get credits, and they stay after upgrading. New accounts start with small vCPU quotas, and AWS sometimes takes a few hours to activate a new account.
- The one-time setup is estimated at 1 to 1½ hours if you have nothing yet (an estimate, not a measurement). After that, every run takes a few taps. A live demo with sample prices, in which your browser does the computing, walks through it at [burstdeck.dev](https://burstdeck.dev), and example jobs are at [burstdeck.dev/recipes](https://burstdeck.dev/recipes/).

## How it works

1. **A job** names your code at an exact commit (a public Git repository, or a private one on GitHub), a server size and a time limit.
2. **Get the price.** The panel reads current AWS prices in your allowed regions and shows the most the run can cost, Spot and normal side by side.
3. **Approve.** Lift the cover, hold the red button. Only then does a server start, in your own AWS account.
4. **It runs and cleans up.** The panel shows the last lines your job prints, updated every 10 seconds, so you see what it is doing, not only that the server is up. The server saves results to your bucket every few minutes and deletes itself when the job ends or the time limit is reached. A hard limit on the server itself ends it even if the panel is offline.
5. **Download the results** from the panel. They stay in your bucket for 30 days, or as many as you set in the stack; then AWS deletes them.

Up to 192 cores and 768 GB of RAM per run, up to 72 hours. Spot is the default because it is usually much cheaper; AWS can reclaim a Spot server with two minutes' notice, and Burstdeck then saves the results right away.

## Safety

- **No stored AWS keys.** The panel is its own OpenID Connect issuer; AWS trusts it through a short-lived token it signs itself.
- **Narrow roles.** The start role can only start catalog server types with official Ubuntu behind a closed firewall, in the regions you allowed, and only after your approval. The servers can only store results in your bucket and read code and input files whose exact name they know; your script itself gets no AWS rights at all.
- **Monthly budget with an emergency stop.** At 100 %, AWS itself blocks new starts.
- **Your panel is yours.** It sits behind Cloudflare Access; only your login gets in.

## Pass a job on

A job fits into a link. Whoever opens it gets the form in their own panel filled in: code, command, install step, size, time limit. The link starts nothing; checking, price and approval stay with them. The job stays marked as coming from a link, and its ticket shows the full command next to the maximum price. In your panel: **Edit → Pass this job on**, then copy the link or this button for a README:

[![Run with Burstdeck](web/badge.svg)](https://burstdeck.dev/recipes/pi/)

By hand it looks like this: `https://burstdeck.dev/#job?repo=https://github.com/you/your-project&run=python3+main.py&cores=8&hours=1`. Possible parts: `repo`, `name`, `run`, `setup`, `dir`, `progress`, `cores`, `type`, `hours`.

## Private code

Tick *Private repository on GitHub* and paste a fine-grained token with read access to that one repository. The token stays only in the memory of your browser tab and is never stored. When you approve, the panel uses it once to fetch exactly the approved commit and puts the archive into your results bucket under a name nobody can guess; the server checks its checksum and never sees a token. Archives are deleted after one day. Details and limits: [INSTALL.md → Private code](INSTALL.md#private-code).

Set up before this feature? Update your stack in CloudFormation with the current template; the setup check tells you under *Private code*.

## Input files

Data your script needs but that does not belong in Git: upload it in the ticket before you approve. On the server it is in `inputs/`, read-only, checked file by file against the checksums you approved. At most 100 MB per file, 20 files, 1 GB per run; deleted from your bucket after 3 days. Details: [INSTALL.md → Input files](INSTALL.md#input-files).

## Limits

- AWS only, no GPUs, no servers that run all the time.
- Your AWS account needs the Paid plan: the Free plan blocks Spot and the identity provider Burstdeck uses. Credits for new customers stay after upgrading.
- New AWS accounts start with small vCPU quotas; the panel tells you before a start and links where to ask for more.
- Results are deleted after 30 days unless you set another number in the stack (*Delete results after this many days*, up to 3650).
- Input files up to 100 MB each; larger data is downloaded by your script. No secrets for your scripts yet.

A project by Dreier Labs. Contact: kontakt@burstdeck.dev · Security: [SECURITY.md](SECURITY.md) · Changes: [CHANGELOG.md](CHANGELOG.md)

## Funding

On 2026-12-09 Burstdeck and Beweislage together applied to the AWS Open Source Credits program for 10,000 USD in AWS credits for 12 months. AWS confirmed receipt. On 2026-12-21 AWS rejected the application and gave no reason. Compute runs for Beweislage are on hold for now; Burstdeck itself is not affected.

## License

MIT, see [LICENSE](LICENSE). The Anybody typeface in `web/fonts/` is under the SIL Open Font License ([OFL-Anybody.txt](web/fonts/OFL-Anybody.txt)). The names Burstdeck and Dreier Labs and their logos are not covered by the MIT license.
