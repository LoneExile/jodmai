# Jodmai

A mail app you host yourself, for your own mail. Import the mail you have, receive new mail through
Cloudflare, and read both on a computer or a phone, in Thai as well as English. Sending, and AWS
SES, come next.

You need Docker with Compose, and a browser that supports passkeys.

## Try it with made-up mail

In a clone of this repository:

```sh
code=$(openssl rand -hex 6); printf 'APP_KEY=%s\nPOSTGRES_PASSWORD=%s\nSETUP_CODE=%s\n' "$(openssl rand -base64 32)" "$(openssl rand -hex 24)" "$code" > .env; echo "setup code: $code"
docker compose up -d --build --wait
```

Open <http://localhost:3000>, enter the setup code and make a passkey. Then:

```sh
docker compose run --rm -v "$PWD/test/corpus/demo:/demo:ro" app sh -c 'jodmai address add arin@arin.example && jodmai import /demo'
```

Reload the page. To throw it all away: `docker compose down --volumes && rm .env`.

If port 3000 is taken on your machine, add `JODMAI_PORT=3399` and `APP_URL=http://localhost:3399`
to `.env` before starting, and open that address.

## Install

1. Copy `.env.example` to `.env` and fill in `APP_KEY` and `POSTGRES_PASSWORD`; each line there says how.
2. `docker compose up -d --build --wait`
3. Open <http://localhost:3000>. The setup code is in `docker compose logs app`, unless you set
   `SETUP_CODE`. Enter it, give your name and make a passkey.

Jodmai listens on this machine only. To reach it from elsewhere, put your own HTTPS proxy or tunnel
in front and set `APP_URL` to the address you then open: passkeys work on `localhost` or HTTPS alone.
Behind a proxy, set `TRUSTED_PROXY` and `TRUSTED_PROXY_HEADER` too. A proxy on the same machine
does not arrive from `127.0.0.1` but from the compose network's gateway: `.env.example` has the
command that names it.

## Your mail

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

The container reads your mail as user 1000. Files that only another user may read are reported as
not readable (`EACCES`): copy the mail somewhere, run `chmod -R a+rX` on the copy and import that.

`docker compose exec app jodmai` lists the other commands: a one-time link if you lose your passkey,
signing out every device, and rebuilding what is read out of the stored mail.

## Receive mail through Cloudflare

Your domain's DNS has to be at Cloudflare. **Turning on Email Routing points the domain's mail at
Cloudflare: whatever handles it now stops getting it.** Try it on a domain or subdomain you can spare.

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

Jodmai looks for mail every half minute, and `/healthz` answers 503 if it has not managed to for
ten minutes. Two extras, both off until you set them up in `packages/worker/wrangler.jsonc`:

- **At once instead of within half a minute.** Put one secret in `.env` as `POKE_SECRET` and in the
  Worker (`pnpm exec wrangler secret put POKE_SECRET`), and give the Worker your app's address. The
  app then has to be reachable from the internet at `/api/poke`; a login wall in front of it must
  let that path through.
- **A mail to you when your server is down.** If something has waited half an hour, the Worker
  writes to an address you have verified in Email Routing.

## Notifications

Turn them on per device under Settings, Notifications. Browsers allow them only over HTTPS (or on
`http://localhost`), and a phone first wants Jodmai added to its home screen. The server sends them
through the browser maker's push service, so it must be able to reach the internet over HTTPS; what
it sends is encrypted for your device.

People, replies where you wrote, new senders and mail that cannot wait (sign-in codes, security
notices, deadlines) notify; newsletters and other automatic mail do not. Set any sender to always or
never from a conversation's menu. Each device can show sender and subject or only "New mail", and
shows a sign-in code only if you let it. The key pushes are signed with is kept in the database,
sealed with `APP_KEY`; with another `APP_KEY` every device has to turn them on again.

## Back up and restore

Both volumes hold your mail: the database, and the original messages. Keep `.env` with the two
files this writes:

```sh
docker compose exec -T db pg_dump -U jodmai jodmai > jodmai.sql
docker compose exec -T app tar -C /data -cf - . > jodmai-data.tar
```

To restore, with the same `.env` and empty volumes:

```sh
docker compose up -d --wait db
docker compose exec -T db psql -q -v ON_ERROR_STOP=1 -U jodmai jodmai < jodmai.sql
docker compose run --rm -T --no-deps app tar -C /data -xf - < jodmai-data.tar
docker compose up -d --wait
```

If you receive through Cloudflare, mail that arrived after the backup comes back by itself when the
app starts, from the copies the bucket keeps for 30 days. `docker compose exec app jodmai resync`
does the same at any time.

## Update

Back up first (above), then:

```sh
git pull
docker compose up -d --build --wait
```

The database is brought up to date when the app starts.

## What it does with a mail

The original is stored before anything reads it, and every attached file can be downloaded. Pictures
from elsewhere are not loaded, so a sender cannot see you reading. A mail that looks like a trick
keeps its words but its links are switched off and listed, so you can see where they led.

A mail that would hold up the page, being very long or very elaborately built, is shown as its text,
and styles that would do the same are ignored.

On a dark screen a mail that sets no colour of its own is dark too, with a button to read it on
white. One that sets any colour is shown on white, as sent.

## Known limits

- No sending yet. One account.
- Notifications are sorted by fixed English and Thai word lists; what they miss stays unread in the
  list. There is no offline reading yet.
- Receiving has been tested against a simulation of Cloudflare, not yet with real mail.
- The compose file keeps messages on a disk volume. Keeping them in S3 is not wired in or tried yet.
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
- `/healthz` tells whoever can reach it the version, how many messages wait to be read and, when
  mail is received, when it was last fetched.
- The container image is built on Alpine Linux, whose tools keep their own licences, GPL-2.0 among them.

## Security

Please report a security problem privately at
<https://github.com/LoneExile/jodmai/security/advisories/new>, not in a public issue.

## Development

Node 26.13 or newer and pnpm. `pnpm install`, then `pnpm check` for lint, types and licences,
`pnpm test` (it starts PostgreSQL in Docker, and the growth and load tests take a while), and
`pnpm e2e` for the browser tests (`pnpm exec playwright install chromium` once).

## Licence

Copyright 2026 LoneExile. Licensed under the Apache License, Version 2.0: see [LICENSE](LICENSE) and
[NOTICE](NOTICE). A running server shows the licences of what it is built from at `/third-party.txt`.
