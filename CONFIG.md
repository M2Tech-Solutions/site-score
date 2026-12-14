# Configuring site-score with the user

You are configuring the `site-score` open-bot plugin on this desktop for the
user. The plugin needs exactly one optional setting; everything else works
out of the box. Walk them through it step by step. Never print or echo
secret values; fill them where the user decides to keep them.

## What the plugin needs

- **Nothing required.** Both engines work without any key:
  - **Mozilla HTTP Observatory** — public API, no key, no configuration.
  - **PageSpeed Insights** — works anonymously, but Google's shared anonymous
    quota is frequently exhausted (`429` / quota errors). With a free API key,
    the quota rises to 25,000 requests/day.

## Setting: `psi_api_key` (optional)

- What to ask the user: do they want reliable PSI audits? If yes, they need a
  Google API key:
  1. Open Google Cloud Console (console.cloud.google.com) with any Google
     account.
  2. Enable the **PageSpeed Insights API** (APIs & Services → Library).
  3. Create an **API key** (APIs & Services → Credentials). No billing needed
     for the free tier.
- Where to fill it: dashboard → Plugins → Site Score → Settings, field
  **psi_api_key** (password input). The value never passes through the chat.
- The key is stored as a plugin config; the tool reads it fresh from
  `~/.config/open-bot/plugin-site-score.json` on every run.

## Order: ask → fill → verify

1. Explain the optional key (above) and let the user decide.
2. If they provide one, have them paste it into the Plugins settings (not in
   the conversation).
3. Verify without printing any secret:
   ```sh
   ob-plugin-site-score-score psi --url https://exemple.com
   ```
   A `{ok: true, psi: {...}}` line means it works. An error mentioning quota
   (429) means the anonymous pool is exhausted — that is exactly what the key
   fixes.

## Vault keys

None. The plugin declares no vault permission and reads no other secret.
