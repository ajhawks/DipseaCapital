# Oracle setup checklist (owner)

> **2026-12-23:** Oracle's free servers were out of capacity, so for now the app
> goes on Google Compute Engine with the free-trial credit: see
> [gce-setup-checklist.md](gce-setup-checklist.md). Part 2 below is shared by both.

Short version of [deploy-oracle.md](deploy-oracle.md); use that guide for
troubleshooting. Never paste keys or passwords into chat: they go only into
`/opt/voe/.env` on the server.

Decisions behind this: Oracle Always Free hosting, local AI runs on the server
(D12), address `orders.dipseacapital.com` (D13), Pay As You Go with a $1 budget
alert (D14).

---

## Part 1: account and server (about 30–45 minutes)

You need a credit card (identity check; free resources aren't charged) and your phone.

### 1. Create the account
1. Go to **oracle.com/cloud/free** → **Start for free**.
2. Use your work email. Cloud account name, for example `dipseacapital`.
3. **Home region: US East (Ashburn)** or the closest to the office. It can't be
   changed later, and free servers only run in the home region.
4. Finish card and phone verification; wait for the "account ready" email.

### 2. Upgrade to Pay As You Go (so the server isn't taken back as idle)
1. ☰ → **Billing & Cost Management** → **Upgrade and Manage Payment** →
   **Upgrade to Pay As You Go**. Free resources stay free.
2. ☰ → **Billing & Cost Management** → **Budgets** → **Create Budget**:
   amount **$1**, alert at **100%** to your email.

### 3. Make an SSH key on your Mac
```
ssh-keygen -t ed25519 -f ~/.ssh/oracle_voe -C "voe-oracle"
cat ~/.ssh/oracle_voe.pub
```
Paste the printed line in step 4. Never share the file without `.pub`.

### 4. Create the free server
1. ☰ → **Compute** → **Instances** → **Create instance**. Name: `voe`.
2. **Image** → Change image → **Canonical Ubuntu 24.04** (aarch64).
3. **Shape** → Change shape → **Ampere** → **VM.Standard.A1.Flex**:
   **4 OCPUs / 24 GB** if allowed, otherwise **2 OCPUs / 12 GB**. It must say
   "Always Free-eligible".
4. **Networking:** create a new virtual cloud network and a new public subnet;
   **Assign a public IPv4 address** on.
5. **SSH keys:** Paste public keys → the `.pub` line from step 3.
6. **Boot volume:** custom size **100 GB**.
7. **Create**. When it's **Running**, copy the **Public IP address**.

"Out of capacity"? Try another **Availability domain**, or try later in the day.

Optional: reserve the IP so it never changes (guide §2.3). If you do, use the
reserved IP in step 6.

### 5. Open the web ports in Oracle's firewall
Instance page → **Subnet** → **Security Lists** → **Default Security List** →
**Add Ingress Rules**:
- Source `0.0.0.0/0`, TCP, port **80**
- Source `0.0.0.0/0`, TCP, port **443**
- Edit the existing port **22** rule: source = **your own IP + `/32`**
  (search "what is my ip").

### 6. Point orders.dipseacapital.com at the server
The domain and its DNS are at **IONOS**. Whoever bought the domain has the login.
1. ionos.com → **Domains & SSL** → **dipseacapital.com** → **DNS** →
   **Add record** → **A**.
2. Host name **`orders`**, points to **the server's public IP**, TTL 1 hour.
3. Don't touch any other records (they run the website and Google email).

### 7. Test the login
```
ssh -i ~/.ssh/oracle_voe ubuntu@<server IP>
```
`exit` to leave.

---

## Part 2: on the server

### 1. Setup script (5–10 minutes)
```
ssh -i ~/.ssh/oracle_voe ubuntu@<server IP>
curl -fsSL https://raw.githubusercontent.com/ajhawks/DipseaCapital/main/deploy/oracle/bootstrap.sh -o bootstrap.sh
bash bootstrap.sh
exit
```
Log back in with the same `ssh` command (so your user can run Docker).
If the GitHub repo was made private, the script stops and explains how to add a
read-only deploy key.

### 2. Settings
```
openssl rand -hex 32        # copy: the database password
nano /opt/voe/.env
```
Fill in `ACME_EMAIL` (your email), `POSTGRES_PASSWORD` (the generated value),
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Save: Ctrl+O, Enter, Ctrl+X.
No Google keys yet? Leave them empty; the site runs but sign-in says it isn't set up.

### 3. Models, then deploy
```
/opt/voe/app/deploy/oracle/fetch-model.sh
/opt/voe/app/deploy/oracle/deploy.sh
```
Downloads the speech model (142 MB) and the AI model (4.9 GB). The first
deploy takes 10–20 minutes. Then open **https://orders.dipseacapital.com**: padlock
and sign-in page. If not, wait a minute for the certificate.

### 4. Google redirect address
Google Cloud → Google Auth Platform → Clients → your client →
**Authorized redirect URIs** → add:
```
https://orders.dipseacapital.com/api/auth/google/callback
```

### 5. Make yourself admin and sign in
```
voe exec app npm run user --workspace=server -- add you@dipseacapital.com --admin
```
Sign in, scan the QR code with an authenticator app, **save the backup codes**
(shown once).

### 6. Measure the AI speed
```
/opt/voe/app/deploy/oracle/llm-latency.sh
```
Send the numbers back. If unusual wording takes close to 60 s, raise
`LLM_TIMEOUT_MS` or adjust.

---

## After it's live
- Update: `deploy.sh`. Go back: `rollback.sh`.
- Backups run nightly, kept 14 days, on the same server only (copying them
  off-server is a later decision; see the guide §9).
- Recommended: make the GitHub repository private (GitHub → Settings → Danger
  Zone → Change visibility). No secrets are in it, but the code is readable by anyone.
