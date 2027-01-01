# Running and working on Jodmai

The [README](README.md) says what Jodmai is. This file holds the details, in two parts:

- [Running Jodmai in detail](#running-jodmai-in-detail): install, settings, mail through Cloudflare,
  what the app does, backups, health checks and known limits.
- [Working on the code](#working-on-the-code): how it is put together, building, tests and commits.

## Running Jodmai in detail

You need Docker with Compose 2.26.1 or newer, and a browser that supports passkeys.

### Try it with made-up mail

In a clone of this repository:

```sh
docker compose run --build --rm setup
docker compose up -d --wait
```

`setup` writes `.env` beside `compose.yaml`, with new passwords, for <http://localhost:3000>, and
shows your setup code. Only you can read the file, and one that is there already is left as it is.

Open <http://localhost:3000>, enter the setup code, give your name and make a passkey. The app goes
on to mail setup; choose **Not now, go to my mail**. Then:

```sh
docker compose run --rm app sh -c 'jodmai address add arin@arin.example && jodmai import /app/demo'
```

Reload the page to see the mail. To throw it all away:
`docker compose down --volumes && rm .env`. The image stays until you remove it with
`docker image rm jodmai:local`, and so does `backups/` if you made a backup: it holds mail and
passwords.

If port 3000 is taken on your machine, give `setup` another: `setup localhost:3399`. Where `.env` is
there already, add `JODMAI_PORT=3399` and `APP_URL=http://localhost:3399` to it instead, and run
`docker compose up -d --wait` again. Then open that address.

### Install

1. On your server, get the code: `git clone https://github.com/LoneExile/jodmai.git && cd jodmai`.
   If you tried it with made-up mail on this machine, throw that away first, in the folder you
   tried it in: `docker compose down --volumes && rm .env`. Compose keeps the data under the
   folder's name, so another folder named `jodmai` would find the old database, which a new
   password does not open.
2. Decide now which address you will open. A passkey belongs to its host name: one made on
   `localhost` does not work at another address.
3. Choose your [way in](#other-ways-in). The one without further words is a Cloudflare Tunnel, and
   needs no open port: in the Cloudflare dashboard, **Networking** → **Tunnels** → **Create a
   tunnel**, and copy the command it shows (do not run it). On the tunnel's **Routes** tab: **Add
   route** → **Published application**, your subdomain and domain, service URL `http://app:3000`.
4. `docker compose run --build --rm setup mail.example.com`, with your address. Paste the command
   from step 3 when it asks. It writes `.env` and shows your setup code, which also stays in that
   file as `SETUP_CODE`.
5. `docker compose up -d --build --wait`
6. Open your address, enter the setup code, give your name and make a passkey. Then the app goes on
   to [set mail up](#set-mail-up-from-the-app). You can leave it at any step: Settings and the empty
   inbox say where to go on.

`docker compose up` stops with `run-setup-first` when there is no `.env`: make one with `setup`. It
stops with `Pool overlaps` when another Docker network on the machine already uses
`10.231.57.0/24`, the addresses of the two proxies.

An installation made before `setup` existed keeps its `.env` and its mail: there is nothing to edit.

### Other ways in

Jodmai listens on this machine only, on port 3000. Passkeys work on `localhost` or HTTPS alone.

- **Cloudflare Tunnel** (`setup mail.example.com`): a connector runs beside the app, and is healthy
  only while it is connected. Until then `docker compose up -d --wait` ends with
  `container …-tunnel-1 is unhealthy`, and `docker compose logs tunnel` says why:
  - `Failed to get tunnel`: Cloudflare refused the token. Copy the command from the dashboard again,
    put the token at its end after `TUNNEL_TOKEN=` in `.env`, and run `docker compose up -d --wait`.
  - `requires the ID or name of the tunnel`: `TUNNEL_TOKEN=` is empty, as after pressing Enter where
    `setup` asked. Paste the token there and start again.

  Cloudflare sees the web traffic; it receives your mail already.
- **A certificate of its own** (`setup mail.example.com --https`): Caddy runs beside the app and gets
  one for your address. It needs a public IPv4 address, ports 80 and 443 open, and an `A` record.
  Behind Cloudflare's orange cloud, or with an `AAAA` record, all visitors share one limit on wrong
  setup codes. Tried with a certificate Caddy signed itself, not yet with a public one.
- **Your own proxy or tunnel** (`setup mail.example.com --proxy`): point it at `127.0.0.1:3000`,
  then set `TRUSTED_PROXY` and `TRUSTED_PROXY_HEADER`. A proxy on the same machine does not arrive
  from `127.0.0.1` but from the gateway of a compose network: `.env.example` has the command that
  names it. That command needs the app running: start it first, then add the two lines and run
  `docker compose up -d --wait` again. Without them, everyone behind the proxy shares one limit on
  wrong setup codes.

### Settings

All of them go in `.env`, next to `compose.yaml`; `.env.example` explains each. After changing one:
`docker compose up -d --wait`.

| Setting | What it is | If unset |
|---|---|---|
| `APP_KEY` | 32 random bytes in base64. Encrypts stored secrets: keep it with your backups. | Required |
| `POSTGRES_PASSWORD` | The database password, letters and digits only. | Required |
| `APP_URL` | The address you open. Anything but `localhost` must be HTTPS, with no path. | `http://localhost:3000` |
| `JODMAI_PORT` | The port on this machine. | `3000` |
| `COMPOSE_PROFILES` | What of `compose.yaml` stands [in front](#other-ways-in): `tunnel` or `https`. | Nothing |
| `TUNNEL_TOKEN` | The token of your Cloudflare Tunnel, for `tunnel`. | The tunnel cannot start |
| `SETUP_CODE` | The code that claims a new server, 8 characters or more. `setup` writes one. | Printed in the log |
| `TRUSTED_PROXY`, `TRUSTED_PROXY_HEADER` | The addresses your proxy connects from, and the header it writes the client's address to. Both or neither. | No proxy trusted |
| `POKE_SECRET` | Lets the Worker say that mail has come, 16 characters or more. | Looks every half minute |
| `MAIL_BUCKET` | The bucket the mail Worker fills. | Mail is set up from the app |
| `MAIL_ENDPOINT` | The S3 address Cloudflare shows for your account. | |
| `MAIL_ACCESS_KEY_ID`, `MAIL_SECRET_ACCESS_KEY` | The token made for that bucket. | |
| `MAIL_SESSION_TOKEN` | Only for temporary credentials, which stop working on their own. | |
| `MAIL_REGION` | The region of the bucket. | `auto` |
| `MAIL_SEND_TOKEN`, `MAIL_ACCOUNT_ID` | A token with Email Sending: Edit, and your account id. | The app only receives |
| `SEND_DAILY_LIMIT` | The most recipients the server sends to in any 24 hours. | `200` |
| `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | [Single sign-on](#single-sign-on): all three, or none. | No single sign-on |
| `OIDC_REQUIRED_CLAIMS` | What the account must carry as well, as JSON. | Nothing more |

### Your mail

Tell Jodmai which addresses are yours, then import `.eml` files and mbox files:

```sh
docker compose exec app jodmai address add you@example.org
docker compose exec app jodmai address add old@example.com --external
docker compose run --rm -v /path/to/your/mail:/mail:ro app jodmai import /mail
```

`--external` is for an address whose mail you only import. Folders keep their names as labels, and a
folder called Sent holds mail you wrote. Importing is safe to repeat and to resume: nothing is taken
twice. At the end it says what became of every message it found. Files and folders whose names start
with a dot are left out.

Lists date a mail by when it arrived: its `Received` line, or the date on its mbox `From ` line. A
file with neither, often a saved copy of mail you wrote, is listed at the time of the import, not by
its `Date` line.

Take all of it out again at any time, as mbox files that other mail programs read:

```sh
docker compose exec app jodmai export /data/export
docker compose cp app:/data/export ./my-mail
docker compose exec app rm -r /data/export
```

There is one file for each folder and label, and a message with several is in each. Beside them,
`jodmai-state.jsonl` says of each message where it lies, its labels, its star, whether you have
read it, and what was made of its sender. Importing the whole directory again, with no `--label`
or `--sent`, puts all of that back; a message that is already there stays as it is. Keep the file
with the mbox files: without it the directory is read like any other program's. A message the file
says nothing readable of comes in unread and marked unverified, and the report says how many.
Drafts, with what was waiting to be sent or was refused among them, are in `jodmai-drafts.jsonl`,
which only Jodmai reads; importing brings them back as drafts, and sends nothing. What you said of
people (blocked, known, notifications), your settings, addresses, signatures and passkeys are not
in the export, and the export says so when it is done.

The container reads your mail as user 1000. Files that only another user may read are reported as
not readable (`EACCES`): copy the mail somewhere, run `chmod -R a+rX` on the copy and import that.

`docker compose exec app jodmai` lists the other commands: a one-time link if you lose your passkey,
signing out every device, and rebuilding what is read out of the stored mail.

### Set mail up from the app

With no `MAIL_*` variables set, the app sets mail up itself, for a domain on Cloudflare DNS. It is
made for accounts where real mail already runs.

**Turning on Email Routing for a domain that already receives mail stops that mail where it goes
now.** Start with a domain or subdomain that receives none.

- It shows what it will make and what stays untouched, and makes nothing before you say so.
- It never changes or removes an existing MX, SPF, DKIM or DMARC record, routing rule, catch-all,
  Worker or bucket. Where mail for the domain already goes elsewhere, it stops and says what you can
  do instead. A domain or subdomain that receives no mail yet is the easiest.
- Email Routing you switch on yourself in Cloudflare's dashboard: setup links the page, waits and
  checks. The token needs no right over zone settings.

1. Give the domain and your address.
2. Paste a one-time API token. It is used for this and not stored; delete it at Cloudflare after.
   It needs, on that zone alone, **Zone: Read**, **DNS: Read** and **Email Routing Rules: Edit**,
   and on your account alone **Workers R2 Storage: Edit** and **Workers Scripts: Edit**; to send,
   also on the account **Queues: Edit** and **Email Sending: Edit**, which Cloudflare cannot limit
   to one domain. A token that reaches further is turned down, as far as setup can tell: it can only
   try to read what the token must not.
3. **Receiving**: an R2 bucket, the Worker and a routing rule for your address. That is a finished
   setup. The bucket drops the copy of a mail 30 days after it was read, and the note of one sent
   after 90.
4. **Sending**, if you want it: Email Sending for the domain, two queues and a subscription to
   delivery reports. Where the domain has no DMARC record, Cloudflare adds one that tells others to
   refuse unsigned mail from it; setup shows what else its records say sends as the domain, and
   waits for your tick.
5. Paste the keys the app keeps: an R2 token with Object Read and Write on that bucket alone, and to
   send, an API token with Email Sending: Edit alone (it can send as any domain of your account).
   Wider keys are turned down, and so is a storage key that cannot write. They are stored encrypted
   with `APP_KEY`: keep `APP_KEY` with your backups.
6. The app checks DNS and the bucket, and tests mail out and back in. On the Workers Free plan
   Cloudflare sends only to verified addresses, so add your new address under Email Routing,
   Destination addresses; the mail with the link to confirm it arrives in the app.

**Undo setup** removes what setup made, known by the ids Cloudflare gave, and nothing else; it says
first what stays. A bucket holding mail stays, and so do the records of Email Routing, which only you
switch off. A setup left in the middle says what is made already and goes on from there. Changing
where mail goes takes a sign-in no older than ten minutes. Everything can also be done by hand, as
the next two sections say; where `MAIL_BUCKET` is set, `.env` decides.

### Receive mail through Cloudflare

This is the way by hand. Your domain's DNS has to be at Cloudflare. **Turning on Email Routing
points the domain's mail at Cloudflare: whatever handles it now stops getting it.** Try it on a
domain or subdomain you can spare.

Cloudflare hands each arriving mail to a small Worker, which puts it in a bucket of yours. Jodmai
fetches it from there, so nothing has to reach your server from outside and no mail is lost while it
is down.

1. In the dashboard, make an R2 bucket named `jodmai-mail`. Add two lifecycle rules that delete
   objects under `done/` after 30 days and under `outbox/` after 90. Nothing may ever delete from
   `inbound/`.
2. Make an R2 API token with Object Read & Write for that bucket alone.
3. Deploy the Worker from a clone of this repository (Node 26.13 or newer, and pnpm):

   ```sh
   pnpm install
   cd packages/worker
   pnpm exec wrangler login
   pnpm run deploy
   ```

4. Turn on Email Routing for your domain and, for each of your addresses, add a rule that sends it
   to the Worker `jodmai-door`.
5. Set `MAIL_BUCKET`, `MAIL_ENDPOINT` (the S3 address the dashboard shows for your account),
   `MAIL_ACCESS_KEY_ID` and `MAIL_SECRET_ACCESS_KEY` in `.env`, then `docker compose up -d --wait`.

Jodmai looks for mail every half minute. Two extras, both off until you set them up in
`packages/worker/wrangler.jsonc`:

- **At once instead of within half a minute.** Put one secret in `.env` as `POKE_SECRET` and in the
  Worker (`pnpm exec wrangler secret put POKE_SECRET`), and give the Worker your app's address. The
  app then has to be reachable from the internet at `/api/poke`; a login wall in front of it must
  let that path through.
- **A mail to you when your server is down.** If something has waited half an hour, the Worker
  writes to an address you have verified in Email Routing.

### Send mail through Cloudflare

Sending needs the mail bucket of the section above: each send is noted there before it goes, so that
nothing is sent twice, even after a restore. To write to anyone, your Cloudflare account needs the
Workers Paid plan; on the free one Cloudflare delivers only to addresses you have verified.

1. In the dashboard, under Email, turn on Email Sending for your domain and let it add its DNS
   records.
2. Make an API token with the permission **Email Sending: Edit** for your account.
3. Set `MAIL_SEND_TOKEN` and `MAIL_ACCOUNT_ID` in `.env`, then `docker compose up -d --wait`.
   `SEND_DAILY_LIMIT` caps how many recipients the server writes to in 24 hours.

Sending and receiving use two keys, and neither can do the other's work: the R2 key reaches the one
bucket, the sending token has the Email Sending permission and nothing else. Both stay in `.env` on
your server.

To be told what became of each mail (delivered, bounced), make a queue named `jodmai-events` in the
dashboard, subscribe it to your sending domain's Email Sending events, uncomment the `queues` line
in `packages/worker/wrangler.jsonc` and deploy the Worker again. Without it a mail counts as sent
once Cloudflare has accepted it.

### Writing and sending

**Write**, **Reply**, **Reply all** and **Forward** open a draft, which is saved as you type: in the
browser at once, and on the server when you pause. If another device changed it meanwhile, you are
asked which words stay.

Your addresses are under Settings, Addresses, and each one that sends can have its own signature
under Settings, Signature. It changes with the From line.

After **Send** you have a few seconds to undo. A mail that did not go says why, stays in Drafts and
can be tried again. When the answer was lost on the way, it says that it may or may not have gone:
ask the other side, then send it again or mark it as arrived. Jodmai never sends that one again by
itself.

### What it does with a mail

The original is stored before anything reads it, and every attached file can be downloaded. Pictures
from elsewhere are not loaded, so a sender cannot see you reading, until you press **Show images**
(or say so for a sender, or for all mail under Settings, Remote images; Spam and Bin still wait to
be asked). Then your server fetches them, so the sender does not learn where you are, though it can
tell that the mail was opened. A mail that looks like a trick
keeps its words but its links are switched off and listed, so you can see where they led. So does a
sender whose domain is made to be taken for yours or for one you write to.

A newsletter that says how to leave it has an **Unsubscribe** button: it asks the list, or writes
the mail the list wants for you to send, from the address the list wrote to, or shows its page.
Nothing happens until you press it.

A mail that would hold up the page, being very long or very elaborately built, is shown as its text,
and styles that would do the same are ignored.

Jodmai is light or dark as your device is, or as you say under Settings, **Appearance** (also
`Ctrl`/`Cmd` `K`, then "Theme"); each device keeps its own choice. In the dark, a mail that sets no
colour of its own is dark too, with a button to read it on white. One that sets any colour is shown
on white, as sent.

Mail from a sender you block is still taken in and kept, in Spam. You can undo it at once, or later
under Settings, Blocked senders.

### Spam

Cloudflare refuses the worst mail before Jodmai sees it. For the rest, Jodmai keeps a small score of
its own in your database; nothing about your mail leaves your server.

Under **Settings**, **Spam**, choose what it does: **Off**, **Mark only** (the default: the mail stays
in the inbox and says why it looks like spam) or **File into Spam**. Nothing is ever deleted or
refused. Mail from people you have written to, your own from your other addresses, and replies in
conversations you wrote in are never marked. Nor is mail from people you accepted, until you call a
mail of theirs spam. Imported mail is not scored.

A mail counts as spam at three points:

| Sign | Points |
|---|---|
| Words like those of mail you called spam (very like: 3) | 2 or 3 |
| The sender's check failed (only a mismatched sending server: 1) | 2 |
| The sender poses as somebody else | 2 |
| Cloudflare scored it 3 or more out of 5 | 2 |
| Its own server called it junk | 1 |

No single fault in its headers files a mail on its own, and Jodmai believes only what Cloudflare
itself wrote at the top of the mail.

**Spam** and **Not spam** teach it, and **Undo** takes the lesson back. Words count once 30 mails of
each kind are known; what you sent and kept, and an imported Spam folder, count towards that. In
**Mark only**, the setting shows how it has done over the last four weeks.

### Search

Type in **Search mail** (or press `/`). Every word must be found, anywhere in the mail and inside
other words, so Thai is found without spaces. `from:`, `to:`, `subject:`, `label:`,
`has:attachment`, `is:unread`, `before:2026-12-31` and `after:2026-12-01` narrow it; quotes keep
words together. Spam and Bin are left out, and you are told when they hold a match;
`in:spam`, `in:bin` or `in:anywhere` looks there.

### Keys

Press `?` for the list of keys, or `Ctrl+K` (`Cmd+K` on a Mac) to type what you want to do. While
a mail is being written, or a menu or window is open, the keys of the mail are off and only what
is open takes keys; so they are while a line in Talk holds words.

### Without a network

On each device you are asked once whether mail stays on it. Say yes, and the newest 200 messages
are kept in the browser, so the app opens and they can be read with no network, in the layout you
use. Attached files are not kept. You can write, and your drafts stay. What needs the server
(sending, replying, archiving, deleting and the rest) is greyed out until it answers again, and
nothing is queued to happen later. Browsers allow this only over HTTPS (or on `http://localhost`).

The kept mail goes when you sign out, when you say no under Settings, Devices, and when the app is
opened after 14 days without having reached the server.

### Devices

Settings, Devices lists what is signed in, and signs one or all of the others out. A device that is
offline keeps its copy of your mail until it next reaches the server. Then it removes the copy,
with whatever was written on it and never reached the server, and the list says "mail removed";
until then it says when the device was last seen. Drafts saved on the server stay, and mail already
on its way still goes. A sign-in that had run out by itself, after 30 days unused, is not
listed, and what was written on that device and not sent stays on it. None of this helps against somebody who takes the disk apart; the
device's own encryption does.

### Single sign-on

Jodmai can also sign you in through an OpenID Connect provider you run or trust. Register it there
as a confidential client with the redirect address `<APP_URL>/api/auth/oidc/callback`, and set
`OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` in `.env`. `OIDC_REQUIRED_CLAIMS` can ask
for more of the account, such as `{"groups": "mail"}`. Then, signed in with your passkey, link your
account under Settings, Devices.

Only a linked account gets in. A matching e-mail address counts for nothing, and no user is ever
created. Such a sign-in reads and writes your mail, but cannot add a passkey, link another account
or change where mail goes. It signs out only devices that used single sign-on themselves; for the
others it asks for your passkey first. Unlinking it, or removing the settings and restarting, signs out what it
let in; your passkey works as before. After you sign a device out, or use a recovery link, the
provider has to ask who you are again before it can let anything back in; it must say when it did
(`auth_time` in the ID token). The provider is asked only at sign-in: closing the account there
does not end what it signed in here. Under Settings, Devices, **Unlink** beside the account does. Taking the settings away, or
writing the issuer another way, signs those devices out at the next start, and what was written on
them and not sent is removed with the mail they kept.

### Notifications

Turn them on per device under Settings, Notifications. Browsers allow them only over HTTPS (or on
`http://localhost`), and a phone first wants Jodmai added to its home screen. The server sends them
through the browser maker's push service, so it must be able to reach the internet over HTTPS; what
it sends is encrypted for your device.

People, replies where you wrote, new senders and mail that cannot wait (sign-in codes, security
notices, deadlines) notify; newsletters and other automatic mail do not. Set any sender to always or
never from a conversation's menu. Each device can show sender and subject or only "New mail", and
shows a sign-in code only if you let it. The key pushes are signed with is kept in the database,
sealed with `APP_KEY`; with another `APP_KEY` every device has to turn them on again.

### Storage

Two volumes hold your mail: `db`, the database, and `data`, the original messages as they came.
The compose file keeps messages on a disk volume. Keeping them in S3 is not wired in or tried yet.

### Back up and restore

```sh
docker compose run --rm backup
```

writes a folder into `backups/`, named after the time: the database, the original messages,
`compose.yaml`, a copy of `.env` and their checksums. It holds your mail and your passwords: keep it
private, and keep a copy on another machine.

To go back to one, stop the app and name the folder:

```sh
docker compose stop app
docker compose run --rm restore 2026-12-31_120000
docker compose up -d --wait
```

A `restore` that refuses changes nothing, and says how to start Jodmai again.

`restore` first loads the backup beside what is there, and changes nothing if that fails. It refuses
a backup that is not whole or does not match its checksums, and one made with another `APP_KEY` than
the one in `.env`, because what Jodmai keeps sealed could not be read: copy the `APP_KEY` line of
`backups/NAME/env` to `.env`, or say `--other-key` to go on without it. It brings back the database,
the messages and `compose.yaml`; `.env` stays as it is.

What it replaced is kept until you remove it, once the app is healthy:

```sh
docker compose run --rm restore --forget
```

or go back to it: `docker compose stop app && docker compose run --rm restore --undo`. If a restore
is cut off half way, by a lost connection or a restart, the app does not start and says so:
`docker compose run --rm restore --resume` finishes it.

If you receive through Cloudflare, mail that arrived after the backup comes back by itself when the
app starts, from the copies the bucket keeps for 30 days. `docker compose exec app jodmai resync`
does the same at any time.

A mail that was waiting to be sent when the backup was taken, and went after it, is not sent again:
it shows as one that may or may not have gone. Mail you wrote and sent after the backup is not in
Sent after a restore, and one that was still a draft then is a draft again: look whether it went
before you send it.

### Update

```sh
docker compose run --rm backup && git pull && docker compose up -d --build --wait
```

The database is brought up to date when the app starts. An older version cannot open a newer
database, so to go back, check out the commit you had, `docker compose build`, and restore the backup
made before the update. If `/healthz` or the log says that the mail worker is older than the app
expects, deploy it again (`pnpm run deploy` in `packages/worker`).

### The image of a release

A release's `compose.yaml` names its image by digest. To check that this repository's CI built that
image from `main`, with the GitHub CLI signed in and the `sha256:` of the `image:` line:

```sh
gh attestation verify oci://ghcr.io/loneexile/jodmai@sha256:… --repo LoneExile/jodmai \
  --signer-workflow LoneExile/jodmai/.github/workflows/ci.yml \
  --source-ref refs/heads/main --deny-self-hosted-runners
```

### Health checks

`/healthz` answers 503 if Jodmai has not managed to fetch mail for ten minutes. It tells whoever can
reach it the version, how many messages wait to be read, how long a mail has been waiting to be sent
and, when mail is received, when it was last fetched. There is no daily test mail to yourself yet:
a monitor sees that the server runs and fetches, not that mail still reaches the bucket.

For a mail to you when the server is down, see the extras under
[Receive mail through Cloudflare](#receive-mail-through-cloudflare).

### Known limits

- Setting mail up from the app is tested against a stand-in for Cloudflare, not yet against a real
  account. Not tried either: that a subdomain can be added only where routing is on for its zone,
  and what R2 answers to a key limited to one bucket.
- One account.
- No mail-program access: other mail programs cannot connect to Jodmai; you use it in a browser.
- The spam filter is new, measured only on an old public set of English mail and on invented Thai
  mail. It missed about one English spam in four, and caught no Thai spam by its words alone with some
  150 mails taught: expect misses until it has learned much more.
- The spam filter takes the From line's word for people you have written to or accepted: a forged mail
  in their name is not marked, only warned about.
- Address suggestions come only from people you have written to or accepted. A picture goes as an
  attached file, not in the text.
- Notifications are sorted by fixed English and Thai word lists; what they miss stays unread in the
  list.
- Proven with real mail through Cloudflare, on its Free plan: small and 18 MB mail arriving byte
  for byte, attachments, Thai text and file names, replies staying in their thread, delivery
  reports (delivered, refused, still being tried), and a mail that was put off coming again and
  being recognised as the same one. Not proven: that mail written here reaches the inbox at the
  big mail providers, and everyday use over weeks. Installing on a phone, notifications there, and
  what Cloudflare does when it gives up on a mail have not been tried.
- Keeping messages in S3 is not wired in or tried yet (see [Storage](#storage)).
- Not tried yet: a tunnel made in the Cloudflare dashboard, a public certificate with `--https`,
  rootless Docker, hosts with SELinux, and Docker Desktop.
- A conversation holds 200 messages; later ones start a new one.
- A reply that names no earlier message is joined by its subject. After a large import of old mail
  such a reply can stay in a conversation of its own, and yours to somebody new may not join theirs.
- Where a mail you never received is cited, a stranger's mail can claim to be it. Replies then hang
  under that mail, which is marked as new.
- A link to a conversation can stop working after older mail is imported; open it from the list.
- Not every look-alike letter is recognised. The address always stands beside a name you do not know.
- A mail laid out wider than the screen has its widths loosened, and a wide table may then be
  drawn smaller. Very long words are broken where they do not fit. A very large mail is left as
  it is and can scroll sideways.
- A mail that asks too much of a browser is shown as its words, with a note and the original to
  download. A mail crafted for it can still freeze or crash the tab it is opened in. Only that
  conversation is affected: reload, and that mail is shown as its words. Nothing in it runs.
- Tried in Chromium only. A browser may refuse to keep the sign-in cookie on plain
  `http://localhost`; reach Jodmai over HTTPS with such a browser.
- A mailing list that puts a sender's address into the name is shown by the name before the `@`, "via"
  the list, when the list identifies itself and passes the sender check. Anyone can run such a list;
  its own address stands beside the name.
- A damaged stored message is reported; importing it again does not repair it. A server killed while
  storing can leave a `.tmp` file in the data folder, which is safe to delete.
- The container image is built on Alpine Linux, whose tools keep their own licences, GPL-2.0 among them.

### Security

Please report a security problem privately at
<https://github.com/LoneExile/jodmai/security/advisories/new>, not in a public issue.

## Working on the code

### Architecture in short

Compose runs two services: the app and PostgreSQL. The app is one Node server that serves the API
and the web page, and also fetches, indexes and sends mail. The original messages are files on the
`data` volume; the database holds what is read out of them, your settings and the search index
(trigrams, so Thai is found without spaces).

Mail comes in through a small Cloudflare Worker, `jodmai-door`, which puts each mail in an R2
bucket the app fetches from. It goes out through Cloudflare Email Sending. AWS SES is planned next.

| Package | What is in it |
|---|---|
| `packages/core` | Shared rules with no network or disk: reading mail, conversations, search, spam score, notifications. |
| `packages/providers` | Cloudflare: receiving, sending, setup and undo; the object store. |
| `packages/server` | The API, the database, the background jobs and the `jodmai` command. |
| `packages/web` | The React app, with its service worker for reading offline. |
| `packages/worker` | The Cloudflare Worker. |

### Build and run

Node 26.13 or newer and pnpm.

```sh
pnpm install
pnpm build
```

`docker compose up -d --build --wait` builds the image from your clone.

### Tests and checks

- `pnpm check`: lint, types and licences.
- `pnpm test`: it starts PostgreSQL in Docker, and the growth and load tests take a while.
- `pnpm e2e`: the browser tests (`pnpm exec playwright install chromium` once).
- `pnpm rules`: looks for what must not be published.

`pnpm loop` sends real mail round a domain you can spare: another address writes, Jodmai
fetches and answers on screen, and what was sent is compared with what arrived. Its settings
are environment variables, listed in `test/e2e/loop/settings.ts`; with `LOOP_STAND_IN=1` it
runs against a stand-in for the provider and needs none.

### Commits and pull requests

- Changes reach `main` only through a pull request.
- Every commit is signed.
- Seven checks must pass: `rules`, `check`, `test`, `e2e`, `upgrade`, and `image` on two
  processor types.
- `pnpm install` turns on the git hooks in `.githooks`, which need gitleaks 8.30 or newer. They
  refuse secrets, real e-mail addresses, hosts and home paths, and files where they do not belong.
  They cannot know real names, so look for those yourself.
- One hook also searches a private list of words, and refuses every commit until you say where it
  is. If you keep none: `git config jodmai.privatePatterns none`.
- Use only made-up people, mail and domains (`example.com`, `.example`) in code, tests and
  pictures. A link to a real dependency's host goes in `scripts/allowed-hosts.txt`.

## Licence

Copyright 2026 LoneExile. Licensed under the Apache License, Version 2.0: see [LICENSE](LICENSE) and
[NOTICE](NOTICE). A running server shows the licences of what it is built from at `/third-party.txt`.
