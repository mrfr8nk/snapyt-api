# SnapYT API for Vercel

A Vercel serverless API wrapping the SnapYT YouTube metadata and format extraction flow.

## Deploy

1. Import this repository into Vercel: https://github.com/mrfr8nk/snapyt-api
2. Keep the Root Directory as `.` and use the default Node.js settings.
3. Deploy. Vercel detects Node functions in the `api/` directory.

## Endpoint

The endpoint is `/api`. Supply a YouTube URL as a query parameter or JSON body.

### GET

```bash
curl --get 'https://YOUR-PROJECT.vercel.app/api' \
  --data-urlencode 'url=https://www.youtube.com/watch?v=dQw4w9WgXcQ'
```

### POST

```bash
curl -X POST 'https://YOUR-PROJECT.vercel.app/api' \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ"}'
```

Optional query parameters: `channel=false` skips channel lookup; `streams=false` omits stream links.

## Local checks

```bash
npm install
npm run check
npx vercel dev
```

This API depends on the public SnapYT website. Upstream changes, rate limits, or blocking may affect responses. Use returned download links only in compliance with applicable terms and copyright law.
