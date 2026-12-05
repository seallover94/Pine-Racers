# Hosting Pine Rush on Cloud Run for (almost) nothing

The game runs on Cloud Run, **scales to zero** when nobody is playing (so it
costs nothing then), and keeps accounts in **Firestore**, which has a free
tier far larger than this game needs. No extra packages and no keys: on
Cloud Run the server signs in to Firestore by itself.

## What it costs

| Part | Free each month | When you'd pay |
| --- | --- | --- |
| Cloud Run (request-based billing) | about **50 hours** of "someone is online" time (180,000 vCPU-seconds) and 2 million requests | after that, roughly **$0.09 per hour** that at least one player is connected |
| Firestore | 1 GB stored, 50,000 reads and 20,000 writes **a day** | only with thousands of daily players |
| Cloud Build | 2,500 build minutes (a deploy takes ~2-3) | never, at this size |
| Artifact Registry | 0.5 GB | only if old builds pile up: add the cleanup rule below |
| Network out | 1 GB (North America) | about $0.12/GB after: a first visit is ~3 MB of code plus the music and car models; returning players re-download almost nothing |

When nobody has the game open, Cloud Run shuts the server down and nothing is
billed. A game tab left open in the background lets go of the server after 3
minutes, so a forgotten tab doesn't keep it running. The first visitor after
a quiet spell waits 2-4 seconds while the server starts.

## One-time setup

Replace `PROJECT`, `REGION` (e.g. `us-central1`) and `SERVICE` with yours.
Everything can be done in the Google Cloud console instead, or in Cloud Shell.

1. **Create the Firestore database** (once): Console → Firestore → Create
   database → **Native mode**, database ID `(default)`, a location near your
   Cloud Run region. The free tier only applies to the `(default)` database.

2. **Let the service use it.** The Cloud Run service account needs the
   *Cloud Datastore User* role (the default compute account usually has
   Editor, which already covers it):

   ```
   gcloud projects add-iam-policy-binding PROJECT \
     --member=serviceAccount:$(gcloud run services describe SERVICE --region REGION --format='value(spec.template.spec.serviceAccountName)') \
     --role=roles/datastore.user
   ```

3. **Service settings** (these keep it cheap and keep the game working):

   ```
   gcloud run services update SERVICE --region REGION \
     --min-instances 0 --max-instances 1 \
     --cpu 1 --memory 512Mi --concurrency 250 --timeout 3600 \
     --cpu-throttling \
     --set-env-vars STORE=firestore,TRUST_PROXY=1
   ```

   | Setting | Value | Why |
   | --- | --- | --- |
   | Minimum instances | **0** | asleep (free) when nobody plays |
   | Maximum instances | **1** | rooms and races live in one server's memory; two would split players |
   | CPU only during requests (`--cpu-throttling`) | **on** | billed only while players are connected |
   | Concurrency | **250** | every player keeps one connection open |
   | Request timeout | **3600 s** | online races and chat use long-lived connections |
   | `STORE` | `firestore` | keep accounts in Firestore |
   | `TRUST_PROXY` | `1` | the security limits see each player's real address |

4. **Deploy from GitHub.** Cloud Run → the service → *Set up continuous
   deployment* → GitHub → `seallover94/Pine-Racers`, branch `^main$`, build
   type **"Go, Node.js, Python, Java, .NET Core, Ruby or PHP via Google
   Cloud's buildpacks"** (no Dockerfile needed). Node's version comes from
   `package.json` (22.13 or newer). Every push to `main` then deploys.

5. **Clean up old builds** so they stay inside the free 0.5 GB: Artifact
   Registry → the repository with the service's images → *Cleanup policies*
   → keep the 2 most recent versions, delete the rest.

6. **Set a budget alert** so a surprise can't happen: Billing → Budgets &
   alerts → create a budget of **$1** with email alerts at 50 % and 100 %.

The health check address is `/api/health` (answers `{"ok":true}`), if the
service has an HTTP startup or liveness probe.

## Moderator commands on Cloud Run

From Cloud Shell (already signed in to the project):

```
git clone https://github.com/seallover94/Pine-Racers.git && cd Pine-Racers
npm install
export STORE=firestore GOOGLE_CLOUD_PROJECT=PROJECT
npm run admin -- reports
npm run admin -- ban SomePlayer 7 abuse
```

Bans reach the running game within a minute.

## Things that would cost money

- Minimum instances above 0, or "CPU always allocated": billed around the clock.
- More than one instance: costs more and splits players between servers.
- Using a Firestore database other than `(default)`: no free tier.

## Notes

- Accounts from the old version on this site (the "Guest" players) aren't
  carried over; that version kept them differently.
- While a new version is deploying, the old server keeps running until its
  open races finish. Both save to Firestore, and signing in always loads the
  newest copy of an account.
