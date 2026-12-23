# Install Burstdeck

[Deutsche Anleitung](INSTALL.de.md)

Burstdeck is not a hosted service. You run your own copy: the panel on your own Cloudflare account, the servers on your own AWS account. Nobody else can see your panel or use your AWS account, Dreier Labs included.

**Time, estimated:** about 1 to 1½ hours if you have no accounts yet. There may be waiting on top: AWS sometimes takes a few hours to activate a new account. With existing accounts it goes faster. You do this once: after that, every run takes a few taps. By hand, with roles, a budget and clean-up, even a single safe run takes much longer.

**Status: 1.0.** These steps are complete and tested on a real AWS account, but few people have gone through them yet. If something here does not match what you see, please report it: kontakt@burstdeck.dev or an issue on GitHub.

## What you need

- A **GitHub** account (free). Your own scripts live there.
- A **Cloudflare** account (the free plan is enough). Your panel runs there, behind a login only you can pass. When you first open Zero Trust (step 2), Cloudflare asks for a payment method even for the free plan; nothing is charged.
- An **AWS** account on the **Paid plan**, with a payment method. The servers run there and AWS bills you directly. New customers get [up to $200 in credits](https://aws.amazon.com/free/) ($100 at sign-up, up to $100 more for first steps, valid 12 months). Choose the Paid plan at sign-up, or upgrade before step 4: on the Free plan AWS blocks Spot and the OpenID Connect provider Burstdeck needs, so the stack would fail. The credits stay and are applied to your bill. Burstdeck never touches your money, and it stores no AWS access keys.

You need no command line. Everything below happens in the three websites.

## 1. Put the panel on Cloudflare

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/maxim91136/burstdeck)

The button copies Burstdeck into a repository on your GitHub account, and Cloudflare builds and deploys it from there. Keep the name `burstdeck`.

When it is done, open **Workers & Pages → burstdeck**. Your panel's address is shown there, something like `https://burstdeck.YOUR-NAME.workers.dev`. Write it down: it is your **panel address**. Opening it now shows "Panel is locked". That is correct: it stays locked until step 2.

## 2. Go to **Workers & Pages → burstdeck → Settings → Domains & Routes**. On the `workers.dev` line, choose **Enable Cloudflare Access**. The window shows two values you need in step 3: `POLICY_AUD` (the **AUD tag**) and `TEAM_DOMAIN`. Then choose **Manage Cloudflare Access** and make sure the policy **allows** only your own email address.
   - Not offered? Add it by hand: **Zero Trust → Access controls → Applications → Create new application → Self-hosted and private → Add public hostname**, with your panel address without `https://` and an **Allow** policy for your email. The **Application Audience (AUD) tag** is under **Additional settings** of the application.
3. Add a **second** self-hosted application by hand, as just described, for the same address but with the **path** `/.well-known/*`, and a policy with the action **Bypass** for **Everyone**. AWS reads your panel's public signing keys there, without logging in. Nothing else is public.

Cloudflare renames its menus now and then. What counts: one application for the whole address that lets only you in, and one for the path `/.well-known/*` that lets everyone in.

## 3. Tell the panel who it is

In **Workers & Pages → burstdeck → Settings → Variables and Secrets**, add three variables of type **Text**:

| Name | Value |
|---|---|
| `PANEL_URL` | your panel address, for example `https://burstdeck.YOUR-NAME.workers.dev`, no slash at the end |
| `ACCESS_TEAM` | your Zero Trust team name, or the whole `TEAM_DOMAIN` from step 2 |
| `ACCESS_AUD` | the AUD tag from step 2 |

Deploy. Then check: `https://burstdeck.YOUR-NAME.workers.dev/api/health` must show `"ok":true`. If not, it names the setting that is `missing` or `wrong` (filled in, but not in the right form). Open your panel address: Cloudflare asks you to log in, then the panel shows its setup screen.

Optional: if you want the panel on a domain of your own, add it to the worker and to the same Access application, and list it in a fourth variable, `PANEL_ORIGINS` (for example `https://panel.example.com`). `PANEL_URL` stays the `workers.dev` address: it is the name AWS trusts.

## 4. Connect your AWS account

The panel's setup screen walks you through this. In short:

1. **Create the Burstdeck stack.** Download the template from the setup screen, open CloudFormation in the AWS console, choose **Create stack** and upload it. Enter your panel address exactly as the setup screen shows it. Choose the regions where servers may run (the default is the 17 regions every AWS account has). Answer *Yes* to the Spot service role only if this account has never used Spot. Answer *Yes* to "Show the other servers of this account" if you want to see them in the panel, read only.
2. **Monthly budget with emergency stop.** In the same stack, under *Cost guard*, enter a monthly amount in US dollars and an email for alerts (50, 80, 100 %). The budget counts your whole AWS account. At 100 %, AWS blocks new Burstdeck starts. Running servers finish within their own time limit.
   - **Stockholm (eu-north-1) and Osaka (ap-northeast-3):** CloudFormation has no budgets there. The stack then leaves the budget out instead of failing. Create it with the small template `burstdeck-budget.json` (the setup screen links it) in **us-east-1 (N. Virginia)**: the budget covers the whole account, the region does not matter for it.
   - **Change the budget in the panel** (*PanelManagesBudget*): the default is *No*, and that is safest: only you can change the budget, in AWS. With *Yes* the panel creates the budget and you can change amount and email in the panel; a higher amount needs a long press there. But AWS has only one write right for budgets: a faulty or misused panel could then also undo the emergency stop. If you choose *Yes*, switch back to *No* afterwards.
3. **Paste the connection line.** When the stack is complete, copy **PanelConnection** from its **Outputs** tab and paste it into the setup screen.
4. **Run the setup check.** It tests everything a first start needs with a dry run that starts nothing.

You can read every line of what the templates create before you create it, and delete all of it with one click by deleting the stacks. What is created and why is explained in the panel under **How it works**.

**Month cost:** The number at the top of the panel (cost of the whole account this month, before credits) comes from the AWS cost service. Each request costs 1 cent there. The panel asks only when you tap, at most every 6 hours.

## 5. Your first job

Open **Your jobs → New job** and tap one of the ready-made examples under *To try it out* (for example *Estimate π*), then save. Get the price, look at the maximum, lift the cover, hold the red button. When the run is done, download its results. AWS deletes them from your bucket after 30 days, unless you set another number when creating the stack (*Delete results after this many days*).

For your own code, start from [burstdeck-examples](https://github.com/maxim91136/burstdeck-examples): **Use this template**, change `run.py`, and paste its link into **New job**. The repository can be public or private.

## Input files

If your script needs data that does not belong in Git, such as a series of measurements or a model, upload it in the ticket after getting the price: **Input files → Choose files**.

- On the server they are in the folder `inputs/` next to your code. The environment variable `BURSTDECK_INPUTS` points to it.
- **Limits:** at most 100 MB per file, 20 files, 1 GB together. File names only from letters without accents, digits, `.`, `_` and `-`.
- **Time:** approve the run within 24 hours of asking for the price, after that the request expires. After 3 days AWS deletes the files from your bucket.
- **Read-only:** your script can read the files but not change them. Copy one first to change it.
- **Larger?** Download the data in your script, for example from a download address.
- **Packed?** Leave disk space for unpacking.
- The approval covers exactly the files in the ticket: name, size and checksum. The server checks every file before your script starts.
- If your repository already has a folder `inputs/`, the run stops. Rename it.

If you set up Burstdeck before this feature, update the stack in CloudFormation with the current template. The setup check shows this under *Input files*.

## Private code

If your code is in a private repository on GitHub, tick *Private repository on GitHub* under **New job** and paste a token. To create it:

1. On GitHub: **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. **Expiration:** 1 day (or as short as suits you).
3. **Repository access:** *Only select repositories*, just the one repository.
4. **Permissions → Repository permissions → Contents:** *Read-only*. Nothing else.

What happens to the token: it stays only in the memory of this browser tab, not in browser storage, not in the panel, not in AWS. When you approve, the panel uses it once to fetch exactly the approved version as an archive from GitHub and puts it into your results bucket under a name nobody can guess. The server downloads only that archive, checks its checksum and unpacks it. It never sees a token. AWS deletes the archive after one day.

Limits: GitHub only, at most 100 MB, no submodules, no Git LFS, no `.git` folder on the server (the version is in `BURSTDECK_COMMIT`). If you set up Burstdeck before this feature, update the stack in CloudFormation with the current template; the setup check shows this under *Private code*.

## Pass a job on

Open a job with **Edit → Pass this job on** and copy the link, or the button for a README. Whoever opens it gets the form in their own panel filled in; nothing starts by itself. The link holds the address of the code, the command, the install step, the size and the time limit, so do not put passwords into a command. Jobs from private repositories cannot be passed on this way.

The other way round: read the command and the install step before you run a job from someone else's link. It would run on a server in your account.

## Good to know before you start

- **Code from Git, at a fixed version.** Public from any Git host, private from GitHub (see above). Input files up to 100 MB each (see above). No secrets for your scripts yet.
- **New AWS accounts have small quotas.** Often only a few cores at first. The panel tells you before a start and links the page where you ask AWS for more, which can take hours.
- **Spot can be taken back.** Spot servers use AWS's unused capacity and are often much cheaper for it, but AWS can reclaim them with two minutes' notice. Burstdeck then saves the results right away.
- **No GPUs, no servers that run all the time, AWS only.**
- **Cloudflare plan:** the panel is built for the free plan. If you are on Workers Paid, you can cap the CPU time per call in the worker's settings (2000 ms is plenty) as a guard against a runaway loop.
- **Updates:** Cloudflare rebuilds your panel whenever your copy on GitHub changes. To get a new Burstdeck version, sync your copy with this repository on GitHub. What changed is in [CHANGELOG.md](CHANGELOG.md).

## Remove Burstdeck

Delete both stacks in CloudFormation. The results bucket is kept on purpose, so no result is lost by accident (each file still goes after its 30 days or the number you set): empty and delete it in S3 yourself when you no longer need it. Then delete the worker and the two Access applications in Cloudflare, and your copy on GitHub.
