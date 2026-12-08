# Share-link preview Worker

Serves `/s/<token>` with Open Graph tags (title, year, cover) so chat apps show a
preview, then redirects to the app. Free Cloudflare Workers tier.

Deploy (once, then after changes): `cd worker && npx wrangler login && npx wrangler deploy`.
Put the printed `https://content-library-share.<account>.workers.dev` in
`SHARE_PREVIEW_URL` in `app/src/config.js`.
