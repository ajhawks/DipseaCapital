# Google Compute Engine setup checklist (owner)

Used while Oracle's free servers are out of capacity (decision D15). It's the
same app, scripts and settings as Oracle: only Part 1 is different. Never
paste keys or passwords into chat.

**Cost:** a new Google Cloud account gets **$300 of free credit for 90 days**.
This server (`e2-standard-4`, 4 cores, 16 GB) uses about $100 a month, so the
credit covers the trial. **The free trial doesn't charge your card**: when the
credit or the 90 days run out, the server stops unless you choose to upgrade.
Before then we either move to Oracle (if a free slot opened) or decide to keep
paying (~$65–100/month).

---

## Part 1: account and server (about 20–30 minutes)

### 1. Turn on the free trial
1. Go to **console.cloud.google.com**, signed in as amogh@dipseacapital.com.
2. Pick the **Voice Order Entry** project (the one with your sign-in keys) in
   the project menu at the top.
3. Click the **Start free** / **Activate** banner (or ☰ → **Billing**) and set up
   the free trial: card for identity check, **$300 credit, 90 days**.
4. Make sure the project uses that billing account: ☰ → **Billing** →
   **Link a billing account** if it asks.
5. ☰ → **Compute Engine**. Click **Enable** if it asks (takes a minute).

### 2. Budget alert (so you see the credit being used)
☰ → **Billing** → **Budgets & alerts** → **Create budget**: amount **$100**,
alerts at **50%, 90%, 100%** to your email.

### 3. SSH key
You already made one for Oracle. Print it on your Mac:
```
cat ~/.ssh/oracle_voe.pub
```
It ends with `voe-oracle`. When you paste it in step 4, **change that last word
to `ubuntu`** (Google uses the last word as the login name):
```
ssh-ed25519 AAAA...(long text)... ubuntu
```

### 4. Create the server
☰ → **Compute Engine** → **VM instances** → **Create instance**:

| Setting | Value |
|---|---|
| Name | `voe` |
| Region / Zone | **us-east4 (Northern Virginia)**, any zone (or the US region nearest the office) |
| Machine | **General purpose → E2 → `e2-standard-4`** (4 vCPU, 16 GB) |
| Boot disk → Change | **Ubuntu**, **Ubuntu 24.04 LTS** (x86/64, *not* Arm), **Balanced persistent disk**, **50 GB** |
| Firewall | tick **Allow HTTP traffic** and **Allow HTTPS traffic** |
| Networking → the network interface → External IPv4 address | **Reserve static external IP address**, name `voe-ip` |
| Security → Manage access → **Add manually generated SSH keys** | paste the line from step 3 (ending in `ubuntu`) |

Click **Create**. When it's running, copy the **External IP**.

(Screens move around between versions; if a setting isn't where this says,
tell me what you see.)

### 5. Only you can log in
☰ → **VPC network** → **Firewall** → rule **default-allow-ssh** → **Edit** →
**Source IPv4 ranges**: replace `0.0.0.0/0` with **your IP + `/32`** (search
"what is my ip") → **Save**.

### 6. Point orders.dipseacapital.com at the server
At **IONOS** (whoever has the login): **Domains & SSL** → **dipseacapital.com** →
**DNS** → **Add record** → **A**, host **`orders`**, points to **the External
IP**, TTL 1 hour. Don't touch other records.

### 7. Test the login
```
ssh -i ~/.ssh/oracle_voe ubuntu@<External IP>
```
**"Permission denied (publickey)"?** Your Google Workspace may force "OS Login",
which ignores pasted keys. Instead, click the **SSH** button next to the VM in
the console (a browser terminal opens), then in Part 2 run the setup script as
`DEPLOY_USER=$(whoami) bash bootstrap.sh`. Also tell me, and I'll adjust.

---

## Part 2: on the server

Exactly **Part 2 of [oracle-setup-checklist.md](oracle-setup-checklist.md)**,
with one addition: in step 2, when editing `/opt/voe/.env`, also set

```
DEPLOY_TARGET=gce
```

In short:
1. `bash bootstrap.sh` (after downloading it), log out and back in.
2. `openssl rand -hex 32`, then `nano /opt/voe/.env`: `ACME_EMAIL`,
   `POSTGRES_PASSWORD`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `DEPLOY_TARGET=gce`.
3. `fetch-model.sh`, then `deploy.sh` (first build ~10–15 min on 4 cores).
4. Google redirect URI `https://orders.dipseacapital.com/api/auth/google/callback`
   (already added if you followed the earlier sign-in steps).
5. `voe exec app npm run user --workspace=server -- add amogh@dipseacapital.com --admin`
6. `llm-latency.sh` and send me the numbers.

---

## Later: moving to Oracle for free
When an Oracle A1 slot opens, follow the Oracle checklist on the new server,
copy the newest backup across (guide §9 explains restore), point the IONOS
record at the Oracle IP, then delete the GCE VM and its static IP so nothing
keeps using credit.
