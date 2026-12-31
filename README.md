<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/images/logo-dark.svg">
    <img alt="Jodmai" src=".github/images/logo-light.svg" height="64">
  </picture>
</p>

<p align="center">A mail app you run on your own server, for your own mail, in Thai as well as English.</p>

![Jodmai on a computer. Folders on the left, the inbox in the middle, and on the right a conversation about a New Year weekend at the lake, with three attached files.](.github/images/desk.webp)

Your mail stays on a server that is yours. You read and write it in a web browser, on a computer or
a phone. Mail comes and goes through Cloudflare, so your server does not have to take mail from the
internet itself.

**Jodmai is not released yet.** There is no version 1.0. Try it with a spare address before you
rely on it.

## What you can do with it

**See your mail two ways.** *Desk* puts folders, the list and the mail side by side. *Talk* shows
each person as a conversation, like a chat. Switch whenever you like: it is the same mail. Choose
light or dark too, or let it follow your device.

![The Talk layout in dark mode. A conversation with Ben and Maya as chat bubbles, and a line to write back.](.github/images/talk.webp)

**Find it again.** Type any part of a word. It works in Thai too, which needs no spaces.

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
  <img src=".github/images/phone-thai.webp" alt="A conversation in Thai on a phone in dark mode: a mail from Dad about his mango tree, and the reply." width="270">
  <br>
  <sub>Thai mail, in the dark picture: Dad writes about his mango tree, and gets an answer.</sub>
</p>

## What you need

- A domain whose DNS is at Cloudflare.
- A small server with Docker and Compose. The steps below also use git and openssl.
- A browser that supports passkeys. So far Jodmai has only been tried in Chromium.
- To write to anyone, Cloudflare's paid Workers plan. On the free plan your mail only reaches
  addresses you have verified with Cloudflare.

## Get started

Try it on your own computer first, with made-up mail. You need no domain for this.

1. Get the code:

   ```sh
   git clone https://github.com/LoneExile/jodmai.git
   cd jodmai
   ```

2. Make your settings, then start Jodmai:

   ```sh
   sh scripts/new-env.sh
   docker compose up -d --build --wait
   ```

   The first line puts new passwords into a file called `.env` and prints your setup code; keep the
   code for the next step. The second builds Jodmai and starts it. The first time it downloads a few
   hundred megabytes, so give it a few minutes.

3. Open <http://localhost:3000>, enter the setup code, give your name and make a passkey. When
   Jodmai asks about your mail domain, choose **Not now, go to my mail**.
4. Add the made-up mail, then reload the page:

   ```sh
   docker compose run --rm -v "$PWD/test/corpus/demo:/demo:ro" app sh -c 'jodmai address add arin@arin.example && jodmai import /demo'
   ```

To throw it all away again: `docker compose down --volumes && rm .env`. The image Docker built stays
until you remove it. If port 3000 is taken, [choose another](CONTRIBUTING.md#try-it-with-made-up-mail)
before you start Jodmai.

Ready for your own mail?

1. [Install it](CONTRIBUTING.md#install) on your server, [behind HTTPS](CONTRIBUTING.md#behind-a-proxy-or-tunnel).
   Choose your address before you make a passkey: the passkey only works at that address.
2. [Set mail up from the app](CONTRIBUTING.md#set-mail-up-from-the-app).
   **Turning on Cloudflare's Email Routing for a domain that already receives mail stops that mail
   where it goes now.** Start with a domain or subdomain that receives none.
3. [Bring your old mail](CONTRIBUTING.md#your-mail).
4. [Back it up](CONTRIBUTING.md#back-up-and-restore).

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
