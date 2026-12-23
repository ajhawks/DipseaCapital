# Deploying to Oracle Cloud Always Free (S4.7)

This guide puts the Voice Order Entry Assistant on one free Oracle Cloud
virtual machine (VM) at **https://orders.dipseacapital.com**. It is written for
someone who has not run a server before: follow the steps in order and copy the
commands exactly. Plan for about two hours the first time, most of it waiting.

Render (`docs/deploy-render.md`) is kept as a paid fallback. This guide replaces it.

## What runs where

Everything runs on **one VM that the firm controls**. It runs five pieces in
Docker:

| Piece | What it does | Reachable from the internet? |
|---|---|---|
| **caddy** | The front door. Gets the HTTPS certificate on its own and passes requests to the app | Yes, ports 80 and 443 only |
| **app** | The Voice Order Entry Assistant (web page and API) | No, only through caddy |
| **db** | PostgreSQL: drafts, the audit log, users, sessions | No |
| **whisper** | Turns speech into text (whisper.cpp, `base.en` model) | No |
| **ollama** | The local language model (`llama3.1:8b`) for orders the built-in rules can't read | No |

What this setup promises:

- **Nothing connects to Silexx.** `SILEXX_MODE=off`. The app refuses to start
  if any Silexx setting is present. It only drafts orders and never submits them.
- **Voice stays on the firm's machine.** The trader's browser sends the audio
  over HTTPS to this VM. The `whisper` service turns it into text in memory, and
  the audio is then discarded. Audio is never written to disk or kept anywhere
  (INV-11). No audio goes to Google, OpenAI or any other company.
- **The language model also stays on the firm's machine** (owner decision
  D12, ADR 001 amendment 2026-12-22). It runs inside the VM with no internet
  access. Order text is never sent to a hosted AI service.
- **Secrets stay on the VM** in `/opt/voe/.env`, which only the `ubuntu` user can
  read. They are never in git.

What you need before you start:

- A computer with a terminal. On a Mac this is the **Terminal** app.
- A credit or debit card for Oracle's identity check. Always Free resources are
  never charged.
- Access to the **IONOS** account that manages `dipseacapital.com`. The domain's
  DNS is hosted at IONOS: its name servers are `ns10xx.ui-dns.*`.
- Admin access to the Google Cloud project that has the sign-in client (the
  same one used for local development).

---

## 1. Create the Oracle Cloud account

1. Go to <https://www.oracle.com/cloud/free/> and click **Start for free**.
2. Fill in the form. **Home region matters, and you can't change it later.**
   Always Free VMs can only be created in the home region, and some regions
   often run out of free Arm capacity. Pick one near the firm, for example
   **US East (Ashburn)**.
3. Verify the card. Oracle may place a small temporary hold.
4. Sign in to the console at <https://cloud.oracle.com>.

### 1.1 Upgrade to Pay-As-You-Go and add a $1 budget alert (decided: D14)

On a free-tier-only account, Oracle may **reclaim Always Free VMs it considers
idle** (low CPU use for a week). Our VM is idle most of the day, so upgrade.
Always Free resources stay free on Pay-As-You-Go. The budget alert emails you
if anything ever starts costing money.

1. Console menu (☰) → **Billing & Cost Management → Upgrade and Manage
   Payment** → **Upgrade to Pay As You Go**. Confirm.
2. ☰ → **Billing & Cost Management → Budgets** → **Create Budget**:
   - Name: `alert-1-dollar`
   - Target: your root compartment, **Monthly**, amount **1** (USD)
   - Alert rule: **Actual spend**, threshold **100 %** of the budget, with your
     email address.
3. When you create things below, stick to resources labelled **Always Free
   Eligible**.

## 2. Create the network and the VM

### 2.1 Network (VCN)

1. ☰ → **Networking → Virtual cloud networks** → **Start VCN Wizard** →
   **Create VCN with Internet Connectivity**.
2. Name it `voe-vcn` and leave the other defaults. Click **Next**, then **Create**.

### 2.2 The VM

1. ☰ → **Compute → Instances** → **Create instance**.
2. Name: `voe`.
3. **Image and shape** → **Edit**:
   - Image: **Change image** → **Ubuntu** → **Canonical Ubuntu 24.04**. Pick
     the plain one, not "Minimal". For an Arm shape it lists an aarch64 build.
   - Shape: **Change shape** → **Ampere** → **VM.Standard.A1.Flex**. Set
     **2 OCPUs and 12 GB memory**, or the most the console shows as Always Free
     if it allows more. The stack is sized for 2 OCPU / 12 GB.
4. **Networking**: pick `voe-vcn` and its **public subnet**. Keep **Assign a
   public IPv4 address** turned on for now.
5. **Add SSH keys**: choose **Generate a key pair for me** and click **Save
   private key** (and the public key). Keep the private key file safe: it is
   the only way to log in. Or paste your own public key if you already have one.
6. **Boot volume**: the default (about 47 GB) is fine. Always Free includes up
   to 200 GB in total.
7. Click **Create**. After a minute or two it shows **Running**.

**If it says "Out of capacity"** (common for free Arm VMs): Oracle has no free
Arm machines in that availability domain at the moment. Try another
**availability domain** in the same screen, if your region has more than one.
Or try 1 OCPU / 6 GB now and resize later (**Edit → Shape**). Or simply try
again later; early morning US time often works. Pay-As-You-Go accounts usually
get capacity more easily. Your home region can't be changed.

### 2.3 Reserve the public IP address (so it never changes)

1. Open the instance → **Attached VNICs** → the VNIC → **IPv4 Addresses**.
2. On the primary private IP, click **⋯ → Edit**. Choose **No public IP** and
   click **Update**. Then click **Edit** again, choose **Reserved public IP →
   Create a new reserved IP**, name it `voe-ip`, and click **Update**.
   (Oracle only lets you swap an ephemeral IP for a reserved one this way.)
3. Write down the IP address, for example `129.213.x.y`. This guide calls it
   `<VM-IP>`.

### 2.4 Open ports 80 and 443 in the cloud firewall

1. ☰ → **Networking → Virtual cloud networks → voe-vcn → Security** (or
   **Security Lists**) → **Default Security List for voe-vcn**.
2. **Add Ingress Rules**:
   - Source CIDR `0.0.0.0/0`, IP protocol TCP, destination port **80**
   - Source CIDR `0.0.0.0/0`, IP protocol TCP, destination port **443**
   - (optional, for HTTP/3) Source `0.0.0.0/0`, protocol UDP, destination port 443
3. Find the existing rule for port **22** (SSH), source `0.0.0.0/0`, and edit
   it so only you can log in. Set the source to **your own IP address
   followed by `/32`**. To find your IP, search "what is my IP" in a browser.
   If your IP changes (home internet, travel), update this rule before you log in.

The VM also has its own firewall inside it. `bootstrap.sh` opens it in step 4.

## 3. Point orders.dipseacapital.com at the VM (decided: D13)

The domain's DNS is at **IONOS**. You add one record and don't change anything
else. **Don't touch the existing MX or TXT records**: they make the firm's
Google Workspace email work.

1. Sign in at <https://my.ionos.com>.
2. Go to **Domains & SSL**, click **dipseacapital.com**, and open the **DNS** tab.
3. Click **Add record** and choose type **A**:
   - **Host name:** `orders`
   - **Points to:** `<VM-IP>`
   - **TTL:** 1 hour (the default is fine)
4. Save. If IONOS offers to "adjust" other records or create a matching
   `AAAA` (IPv6) record, decline. The VM has no IPv6 address.

Check it from your Mac's Terminal. It can take from a few minutes up to an hour:

```sh
dig +short orders.dipseacapital.com      # must print <VM-IP>
```

Caddy can only get the HTTPS certificate once this record points at the VM.

## 4. Log in and run bootstrap.sh

From your Mac's Terminal. Replace the key path with wherever you saved the
private key:

```sh
chmod 600 ~/Downloads/ssh-key-*.key
ssh -i ~/Downloads/ssh-key-*.key ubuntu@<VM-IP>
```

Answer `yes` to the fingerprint question the first time. You are now on the VM;
the prompt shows `ubuntu@voe`. Run:

```sh
curl -fsSL https://raw.githubusercontent.com/ajhawks/DipseaCapital/main/deploy/oracle/bootstrap.sh -o bootstrap.sh
bash bootstrap.sh
```

It takes 5–10 minutes. It:

- installs updates and turns on automatic security updates
- opens ports 80/443 in the VM's own firewall. Oracle's Ubuntu images block
  them even when the cloud security list allows them.
- turns off SSH password login and root login (keys only)
- adds a 4 GB swap file
- installs Docker from Docker's official repository
- creates `/opt/voe` and downloads the code into `/opt/voe/app`
- installs the nightly backup timer
- adds a `voe` shortcut for Docker commands

You can run it again at any time; it only does what is still missing.

The repository is public, so no GitHub login is needed. **If it ever becomes
private**, the script stops and prints how to add a read-only **deploy key**:
make a key on the VM, add it in GitHub → repository → Settings → Deploy keys,
then rerun with `REPO_URL=git@github.com:ajhawks/DipseaCapital.git bash bootstrap.sh`.

Then **log out and back in**, so your user can run Docker:

```sh
exit
ssh -i ~/Downloads/ssh-key-*.key ubuntu@<VM-IP>
```

## 5. Fill in the settings

First generate a database password and copy it:

```sh
openssl rand -hex 32
```

Then open the settings file:

```sh
nano /opt/voe/.env
```

Fill in:

| Setting | Value |
|---|---|
| `PUBLIC_HOSTNAME` | `orders.dipseacapital.com` (already filled in) |
| `ACME_EMAIL` | your email address. Let's Encrypt writes to it only if a certificate is about to expire |
| `POSTGRES_PASSWORD` | the output of `openssl rand -hex 32` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | from Google Cloud → Google Auth Platform → Clients → your Web client |

Leave the rest as it is. Save with **Ctrl+O**, **Enter**, then exit with **Ctrl+X**.
The file is readable only by you (`chmod 600`), and the scripts refuse to run
if it isn't.

If you don't have the Google client yet, leave those two empty. The app still
starts, and the sign-in page says Google sign-in isn't set up. Add them later
and run `deploy.sh` again.

## 6. Download the models and deploy

```sh
/opt/voe/app/deploy/oracle/fetch-model.sh
```

This downloads:

- the speech model `ggml-base.en.bin` (about 142 MB) from the official
  whisper.cpp model page on Hugging Face. The script checks its SHA-256
  checksum and refuses a file that doesn't match.
- the language model `llama3.1:8b` (about 4.9 GB) into the `ollama` service.
  This takes several minutes.

Then deploy:

```sh
/opt/voe/app/deploy/oracle/deploy.sh
```

The first run builds the images on the VM and takes 10–20 minutes on 2 Arm
cores; later deploys are faster. It waits until every service reports healthy,
loads the language model into memory, prints the status, and records which
version is running.

Open **https://orders.dipseacapital.com** in a browser. The sign-in page
should load with a valid padlock. If the page doesn't load yet, wait a minute:
Caddy may still be getting the certificate. See §10.

### 6.1 Add the Google redirect URI

In Google Cloud → Google Auth Platform → Clients → your Web client →
**Authorized redirect URIs**, add exactly:

```
https://orders.dipseacapital.com/api/auth/google/callback
```

Use exactly this address, with no trailing slash. Keep the localhost one for development.

### 6.2 Add the first admin

```sh
voe exec app npm run user --workspace=server -- add you@dipseacapital.com --admin
```

(`voe` is the shortcut bootstrap added. Without it, the long form is
`docker compose -p voe --env-file /opt/voe/.env -f /opt/voe/app/deploy/oracle/docker-compose.yml exec app …`.)

Open the site, click **Sign in with Google**, and scan the QR code with an
authenticator app. Save the backup codes; they are shown only once. After
that, add people on the **Admin** page. The other admin commands are listed in
`docs/deploy-render.md` §1.4; on this VM, start each one with `voe exec app`.

## 7. Check the language model's speed

On a Mac the model takes 2–4 s per order. This VM has only 2 Arm cores, so the
model is much slower; our rough estimate is 15–40 s per order. The built-in
rules don't use the model and still answer in under a millisecond, and they
handle typical orders ("Buy 100 shares of Apple at 195.50"). Only unusual
wording waits for the model.

Measure it after the first deploy:

```sh
/opt/voe/app/deploy/oracle/llm-latency.sh
```

It prints the time for one rule-path order and three model-path phrasings.
Nothing is drafted or stored. If the model-path times come close to
`LLM_TIMEOUT_MS` (60000 = 60 s by default), the trader sees "parsing service
unavailable" for those phrasings. You can then raise `LLM_TIMEOUT_MS` in
`/opt/voe/.env` (for example to `90000`) and run `deploy.sh`. Or accept it:
typing a clearer order works. Please send the numbers back so we can record
them in the plan.

## 8. Everyday operation

| Task | Command (on the VM) |
|---|---|
| Is everything up? | `voe ps` (every line should say `healthy`) |
| App logs | `voe logs --tail=100 app` (add `-f` to follow) |
| All logs | `voe logs --tail=50` |
| Health from outside | `curl https://orders.dipseacapital.com/api/health` → `{"status":"ok",…}` |
| Memory use | `docker stats --no-stream` and `free -h` |
| Disk space | `df -h /` |
| Restart one service | `voe restart app` |
| Update to the latest `main` | `/opt/voe/app/deploy/oracle/deploy.sh` |
| Deploy a specific version | `/opt/voe/app/deploy/oracle/deploy.sh <tag or commit>` |
| Go back to the previous version | `/opt/voe/app/deploy/oracle/rollback.sh` |
| Deploy history | `cat /opt/voe/state/history.log` |

The logs are one JSON object per line. They never contain cookies, tokens,
secrets, audio or transcripts. Caddy's access log leaves out query strings,
cookies and auth headers. Logs rotate automatically (5 × 10 MB per service).

Everything restarts by itself after a crash or a VM reboot
(`restart: unless-stopped`). Ubuntu installs security updates every night. To
apply kernel updates, reboot once in a while outside trading hours:
`sudo reboot`. After a reboot, run `deploy.sh` so the language model is loaded
into memory again before the first order. The first order would otherwise wait
for it to load.

**Rollback** changes only the code, never the data. Migrations so far only add
tables, so an older version runs fine on a newer database. Running
`rollback.sh` twice takes you back to where you started. Only versions that
contain `deploy/oracle/` (S4.7 or later) can be deployed.

**Restarts during a handoff:** at startup, the app marks any draft left
mid-handoff as `uncertain` and never sends it again. With Silexx off, no draft
is ever in that state.

## 9. Backups and restore

**Automatic:** every night at 07:30 UTC (02:30 New York in winter, 03:30 in
summer), `backup.sh` saves a database dump to `/opt/voe/backups/`. It checks
that the dump can be read and keeps the last 14 days. Check with:

```sh
systemctl list-timers voe-backup.timer      # when it last ran / runs next
ls -lh /opt/voe/backups/
journalctl -u voe-backup.service --since yesterday
```

Run one by hand at any time: `/opt/voe/app/deploy/oracle/backup.sh`.

The VM's disk is encrypted at rest by Oracle. But a backup that lives only on
the VM is lost if the VM is lost. Two ways to keep a copy elsewhere:

- **Copy to your Mac now and then:**
  `scp -i ~/Downloads/ssh-key-*.key 'ubuntu@<VM-IP>:/opt/voe/backups/voe-*.dump.gz' ~/voe-backups/`
- **Optional: OCI Object Storage.** Always Free includes 20 GB, encrypted at rest.
  1. Console → ☰ → **Storage → Buckets** → **Create Bucket**, named
     `voe-backups`, Standard tier. Leave it **private**.
  2. On the VM, install the OCI CLI and set it up:
     `bash -c "$(curl -L https://raw.githubusercontent.com/oracle/oci-cli/master/scripts/install/install.sh)"`,
     then `oci setup config`. That asks for your user and tenancy OCIDs
     (Console → profile menu) and creates an API key, which you upload under
     **profile → API keys**.
  3. Set `OCI_BACKUP_BUCKET=voe-backups` in `/opt/voe/.env`. From then on, each
     nightly backup is uploaded there too. Optionally add a lifecycle rule on
     the bucket that deletes objects after 30 days.

**Restore** (replaces the live database with a backup):

```sh
/opt/voe/app/deploy/oracle/restore.sh /opt/voe/backups/voe-YYYYMMDDTHHMMSSZ.dump.gz
```

Type `restore` to confirm. The script:

1. stops the app
2. recreates the database and loads the dump
3. starts the app again. Migrations run, and the startup sweep marks any
   draft that was mid-handoff as `uncertain`, so nothing is ever sent again.
   The log line is `handoff_sweep`.
4. runs `audit:verify` to check the audit log's hash chain

It stops with an error if the chain is broken. In the local drill it took
about 7 seconds for a small database.

## 10. When something goes wrong

- **The site doesn't load / certificate error right after the first deploy.**
  Run `voe logs caddy | tail -50`. Caddy needs three things: (1)
  `dig +short orders.dipseacapital.com` prints `<VM-IP>`; (2) ports 80 and 443
  are open in the security list (§2.4); (3) the VM's own firewall allows them.
  Check (3) with `sudo iptables -L INPUT -n --line-numbers`: the ACCEPT lines
  for ports 80/443 must come before the REJECT line. If they don't, run
  `bash bootstrap.sh` again. To test from your Mac:
  `curl -v http://orders.dipseacapital.com` should get a redirect to https.
  Let's Encrypt limits repeated failures, so fix the cause before retrying
  many times. Caddy retries by itself.
- **A service isn't healthy.** Run `voe ps`, then `voe logs --tail=100 <service>`.
  If the app's log has a line with `"event":"config_refused"`, it lists which
  setting is wrong (names only, never values). The app refuses to start when
  any of these is true:
  - `DATABASE_URL` or `PUBLIC_URL` is missing, or `PUBLIC_URL` isn't https
  - `COOKIE_SECURE=false`
  - any Silexx setting is present, or `SILEXX_MODE` isn't `off`
  - `LLM_BASE_URL` points anywhere other than the internal `ollama` service
- **"Voice transcription is unavailable".** Run `voe logs whisper`. Usually the
  model file is missing; run `fetch-model.sh --whisper`, then `deploy.sh`.
- **"Parsing service unavailable" for unusual wording.** Either the model isn't
  downloaded (`fetch-model.sh --llm`) or it's too slow for `LLM_TIMEOUT_MS`
  (§7). Typical orders don't use the model.
- **Out of memory.** `docker stats --no-stream` shows each service against its
  limit: ollama 7 GB, whisper 1 GB, db 1 GB, app 768 MB, caddy 256 MB. That's
  about 10 GB of the 12 GB, with 4 GB of swap as a cushion.
- **Locked out of SSH.** Your IP has probably changed: update the port 22 rule
  (§2.4). Oracle's console also has a browser-based **Cloud Shell** /
  **Console connection** on the instance page as a last resort.

## 11. Security notes

- Only Caddy is reachable from the internet. The database, whisper and ollama
  are on an internal Docker network with no route out, and they publish no ports.
- HTTPS everywhere with HSTS. Session cookies are `Secure`, and the app trusts
  exactly one proxy hop (Caddy) for client IPs in rate limits and the audit log.
- Containers run with no extra Linux capabilities and can't gain new
  privileges. The app and whisper have read-only file systems; whisper runs as
  a non-root user. The ollama container runs as root inside the container
  (its official image expects that) but has no capabilities and no internet access.
- `/opt/voe/.env` is `chmod 600`. Don't paste its contents into chats or tickets.

## 12. Testing the stack locally (developers)

The same compose file runs on a Mac (arm64, like the VM). The local test uses
Caddy's own certificate authority instead of Let's Encrypt and listens on
`127.0.0.1:18443`:

```sh
mkdir -p /tmp/voe-root && cp deploy/oracle/local-test/test.env /tmp/voe-root/.env && chmod 600 /tmp/voe-root/.env
export VOE_ROOT=/tmp/voe-root VOE_APP_DIR=$PWD VOE_PROJECT=voe-localtest VOE_SKIP_GIT=1 \
  VOE_COMPOSE_EXTRA=$PWD/deploy/oracle/local-test/compose.local-test.yml \
  WHISPER_MODEL_FILE=$HOME/whisper-models/ggml-base.en.bin
deploy/oracle/deploy.sh
curl -k --resolve voe.localhost:18443:127.0.0.1 https://voe.localhost:18443/api/health
deploy/oracle/backup.sh && deploy/oracle/restore.sh /tmp/voe-root/backups/voe-*.dump.gz --yes
docker compose -p voe-localtest --env-file /tmp/voe-root/.env -f deploy/oracle/docker-compose.yml down -v   # clean up
```

The language model isn't downloaded in the local test, so model-path phrasings
answer "parsing service unavailable"; the rule path and voice work.
