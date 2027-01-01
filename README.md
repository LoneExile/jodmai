<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/images/logo-dark.svg">
    <img alt="Jodmai" src=".github/images/logo-light.svg" height="64">
  </picture>
</p>

<p align="center">A mail app you run on your own server, for your own mail.</p>

![Jodmai on a computer. Folders on the left, the inbox in the middle, and on the right a conversation about a New Year weekend at the lake, with three attached files.](.github/images/desk.webp)

Your mail stays on a server that is yours. You read and write it in a web browser, on a computer or
a phone. Mail comes and goes through Cloudflare, so your server does not have to take mail from the
internet itself.

**This is Jodmai 0.1.0, an early version.** Try it with a spare address before you rely on it.

## What you can do with it

**See your mail two ways.** *Desk* puts folders, the list and the mail side by side. *Talk* shows
each person as a conversation, like a chat. Switch whenever you like: it is the same mail. Choose
light or dark too, or let it follow your device.

![The Talk layout in dark mode. A conversation with Ben and Maya as chat bubbles, and a line to write back.](.github/images/talk.webp)

**Find it again.** Type any part of a word.

![A search for "book" finds three conversations. The open one has the letters marked inside the word "books" in its subject.](.github/images/search.webp)

And also:

- **Undo send.** After you press Send you have a few seconds to take it back.
- **Read without a network.** If you allow it on a device, your newest mail stays there.
- **Sign in with a passkey.** No password to remember.
- **Bring your mail, and take it out again.** Import `.eml` and mbox files. Take your mail out at
  any time, as mbox files that other mail programs read.
- **Less spam.** Jodmai learns on your server from what you mark as spam. At first it only marks
  mail that looks like spam; choose **File into Spam** in Settings to have it moved there. It never
  deletes or refuses a mail. It is new, so expect some to slip through.
- **Hear about what matters.** Notifications for people and sign-in codes, not for newsletters.
- **Care with strangers.** Pictures from elsewhere stay unloaded until you ask, and a mail that
  looks like a trick has its links switched off.

## How it works

The way of a mail, to you and from you:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/images/mail-travels-dark.svg">
    <img alt="Another person writes to you. Cloudflare takes the mail in and keeps it. Your server fetches it, and you read it over HTTPS. Your answer goes from you to your server, to Cloudflare, to the other person." src=".github/images/mail-travels-light.svg" width="420">
  </picture>
</p>

What Jodmai does with each mail it has fetched:

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/images/mail-arrives-dark.svg">
    <img alt="In order: the original is kept, to download or export. The sender is checked; if that fails, you see a warning and links are off. The mail joins its conversation. Spam is marked with the reason, never deleted. The mail is shown with outside pictures held back, so opening it does not tell the sender." src=".github/images/mail-arrives-light.svg" width="420">
  </picture>
</p>

## On your phone

<img src="packages/web/public/icons/jodmai-app.svg" alt="The Jodmai app icon: a folded letter J, white on blue." width="72" align="left">

The same app fits a phone's screen and can be added to the home screen. Installing it on a real
phone, and notifications there, have not been tried yet.

<br clear="left">

<p align="center">
  <img src=".github/images/phone.webp" alt="The inbox on a phone, with tabs for Inbox, Updates, Search, Write and More along the bottom." width="270">
  <img src=".github/images/phone-talk.webp" alt="A conversation on a phone in dark mode: Mum writes about the lemon tree and sends two photos, and the answer goes back." width="270">
</p>

## What you need

- A domain whose DNS is at Cloudflare.
- A small server with Docker and Compose 2.26.1 or newer.
- A browser that supports passkeys. So far Jodmai has only been tried in Chromium.
- To write to anyone, Cloudflare's paid Workers plan. On the free plan your mail only reaches
  addresses you have verified with Cloudflare.

## Get started

One way, to try it and to keep it. To try it, your own computer with Docker and Compose is enough.

1. Get the file:

   ```sh
   mkdir jodmai && cd jodmai
   curl -fsSLO https://github.com/LoneExile/jodmai/releases/download/v0.1.0/compose.yaml
   ```

2. For your own mail, open a way in (only trying? skip this). In the Cloudflare dashboard:
   **Networking** → **Tunnels** → **Create a tunnel**, and copy the command it shows (do not run
   it). On the tunnel's **Routes** tab: **Add route** → **Published application**, your subdomain
   and domain, service URL `http://app:3000`. You open no port. For your own certificate or proxy,
   see [Other ways in](CONTRIBUTING.md#other-ways-in) instead.
3. Make your settings, with your address (only trying? leave the address out):

   ```sh
   docker compose run --rm setup mail.example.com
   ```

   Paste the command from step 2 when it asks. It writes your passwords into a file called `.env`
   and shows your **setup code**.

4. Start Jodmai:

   ```sh
   docker compose up -d --wait
   ```

   The first time, steps 3 and 4 download a few hundred megabytes, so give them a few minutes.

   If it says the tunnel is unhealthy, `docker compose logs tunnel` says why;
   [Other ways in](CONTRIBUTING.md#other-ways-in) explains.

   Port 3000 taken (`address already in use`)? Add the line `JODMAI_PORT=3399` to `.env`, when only
   trying also change `APP_URL` there to `http://localhost:3399`, and run this step again.

5. Open your address (trying: <http://localhost:3000>), enter the setup code, give your name and
   make a passkey. The passkey only works at that address.
6. Set up mail; the app leads you. **Turning on Cloudflare's Email Routing for a domain that
   already receives mail stops that mail where it goes now.** Start with a domain or subdomain that
   receives none. Then [bring your old mail](CONTRIBUTING.md#your-mail), if you like.

   Only trying? Choose **Not now, go to my mail** instead, add made-up mail and reload the page:

   ```sh
   docker compose exec app sh -c 'jodmai address add arin@arin.example && jodmai import /app/demo'
   ```

   `docker compose down --volumes && rm .env` throws it away again; do that before you set up your
   own address. The downloaded images stay, and so does `backups/` if you made one: it holds mail
   and passwords, so delete it too.

7. Keep a copy: `docker compose run --rm backup` writes one into `backups/`. Keep it private, as it
   holds your mail and your passwords, and put a second copy on another machine.

**Update:** make a backup, get the new release's `compose.yaml` into the same folder (the `curl` of
step 1, with the new version), then `docker compose up -d --wait`.

**Go back** to a backup, by the name of its folder in `backups/`:

```sh
docker compose stop app && docker compose run --rm restore FOLDER && docker compose up -d --wait
```

If `restore` refuses a backup, it changes nothing, but Jodmai is still stopped: start it again with
`docker compose up -d --wait`.

When all is well, `docker compose run --rm restore --forget` removes what was replaced; it will not
restore again before that. To take the restore back instead, see
[Back up and restore](CONTRIBUTING.md#back-up-and-restore).

## What it does not do yet

- There is no 1.0 release.
- One server holds one person's mail.
- Other mail programs cannot connect to it. You use it in the browser.
- Cloudflare is the only way to send and receive so far. AWS SES is planned next.
- Setting mail up from the app has been tested against a stand-in for Cloudflare, not yet against a
  real account.
- It is not yet shown that mail written here reaches the inbox at the big mail providers, or how it
  holds up over weeks of daily use.

The full list is under [Known limits](CONTRIBUTING.md#known-limits).

## Where to ask

- A question or a problem: [open an issue](https://github.com/LoneExile/jodmai/issues).
- A security problem: [report it privately](https://github.com/LoneExile/jodmai/security/advisories/new),
  not in a public issue.

Everything technical is in [CONTRIBUTING.md](CONTRIBUTING.md):
[running Jodmai in detail](CONTRIBUTING.md#running-jodmai-in-detail) and
[working on the code](CONTRIBUTING.md#working-on-the-code).

## Licence

Copyright 2026 LoneExile. Licensed under the Apache License, Version 2.0: see [LICENSE](LICENSE) and
[NOTICE](NOTICE). A running server shows the licences of what it is built from at `/third-party.txt`.
