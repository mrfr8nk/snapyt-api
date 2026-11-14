'use strict'

const axios = require('axios')
const cheerio = require('cheerio')

const SERVICE = {
  origin: 'https://www.snapyt.app',
  page: 'https://www.snapyt.app/id/',
  ajax: 'https://www.snapyt.app/wp-admin/admin-ajax.php'
}

const SETTINGS = {
  timeout: 45000,
  attempts: 3,
  retryDelay: 1000
}

const REQUEST_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
  Accept: 'text/html,application/json,application/xhtml+xml,application/xml;q=0.9,/;q=0.8',
  'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8'
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

function normalizeInputUrl(value) {
  let address = String(value || '').trim()

  if (address && !/^https?:\/\//i.test(address)) {
    address = `https://${address}`
  }

  return address
}

function readVideoId(value) {
  try {
    const parsed = new URL(normalizeInputUrl(value))
    const hostname = parsed.hostname.replace(/^(www.|m.)/, '').toLowerCase()

    if (hostname === 'youtu.be') {
      return parsed.pathname.split('/').filter(Boolean)[0] || null
    }

    const route = parsed.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/?#]+)/)
    if (route) return route[1]

    return parsed.searchParams.get('v')
  } catch {
    return null
  }
}

function validateVideoUrl(value) {
  try {
    const parsed = new URL(normalizeInputUrl(value))
    const hostname = parsed.hostname.toLowerCase()

    const allowedHost = [
      'youtube.com',
      'www.youtube.com',
      'm.youtube.com',
      'youtube-nocookie.com',
      'www.youtube-nocookie.com',
      'youtu.be',
      'www.youtu.be'
    ]

    return allowedHost.includes(hostname) && Boolean(readVideoId(value))
  } catch {
    return false
  }
}

function canonicalVideoUrl(value) {
  const id = readVideoId(value)
  return id ? `https://www.youtube.com/watch?v=${id}` : normalizeInputUrl(value)
}

function detectVideoType(value) {
  const url = String(value || '').toLowerCase()
  return /\/shorts\//i.test(url) ? 'shorts' : 'video'
}

function readDuration(value) {
  const match = String(value || '').match(/(\d{1,2}:)?(\d{1,2}):(\d{2})/)
  if (!match) {
    return { display: null, seconds: null }
  }

  const seconds = match[0]
    .split(':')
    .map(Number)
    .reduce((total, part) => total * 60 + part, 0)

  return { display: match[0], seconds }
}

function readResolution(value) {
  const match = String(value || '').match(/(\d{3,4})p/i)
  return match ? `${match[1]}p` : null
}

function readBitrate(value) {
  const match = String(value || '').match(/(\d{2,3})\s*kbps/i)
  return match ? Number(match[1]) : null
}

function readFileSize(value) {
  const match = String(value || '').match(/([\d.]+)\s*(KB|MB|GB)/i)
  if (!match) return null

  const amount = Number(match[1])
  const unit = match[2].toUpperCase()

  const multiplier = {
    KB: 1024,
    MB: 1024 ** 2,
    GB: 1024 ** 3
  }[unit]

  return Math.round(amount * multiplier)
}

function createFailure(input, stage, message, extra = {}) {
  return {
    ok: false,
    request: { input_url: input },
    result: { state: 'failed', stage, message },
    details: extra,
    source: { provider: 'SnapYT', website: SERVICE.origin }
  }
}

async function postAjax(payload) {
  let lastError

  for (let attempt = 1; attempt <= SETTINGS.attempts; attempt++) {
    try {
      const response = await axios.post(
        SERVICE.ajax,
        new URLSearchParams(payload).toString(),
        {
          timeout: SETTINGS.timeout,
          headers: {
            ...REQUEST_HEADERS,
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            Referer: SERVICE.page,
            Origin: SERVICE.origin,
            'X-Requested-With': 'XMLHttpRequest'
          },
          validateStatus: code => code >= 200 && code < 500
        }
      )

      return response
    } catch (error) {
      lastError = error
      if (attempt < SETTINGS.attempts) {
        await wait(SETTINGS.retryDelay * attempt)
      }
    }
  }

  throw new Error(`AJAX request gagal: ${lastError?.message || 'Unknown error'}`)
}

async function getPage(address, extraHeaders = {}) {
  let lastError

  for (let attempt = 1; attempt <= SETTINGS.attempts; attempt++) {
    try {
      const response = await axios.get(address, {
        timeout: SETTINGS.timeout,
        headers: {
          ...REQUEST_HEADERS,
          ...extraHeaders
        },
        maxRedirects: 5,
        validateStatus: code => code >= 200 && code < 300
      })

      return response.data
    } catch (error) {
      lastError = error

      const status = error.response?.status
      if ([403, 404, 410].includes(status)) {
        throw new Error(`HTTP ${status} saat mengakses halaman`)
      }

      if (attempt < SETTINGS.attempts) {
        await wait(1200 * attempt)
      }
    }
  }

  throw new Error(`GET request gagal: ${lastError?.message || 'Unknown error'}`)
}

async function obtainNonce() {
  const response = await postAjax({ action: 'vd_fresh_nonce' })
  const payload = response.data

  if (payload?.success && payload?.data?.nonce) {
    return payload.data.nonce
  }

  const homepage = await getPage(SERVICE.page)
  const match = homepage.match(/"nonce"\s*:\s*"([a-f0-9]+)"/)
  if (match) return match[1]

  throw new Error('Token keamanan tidak ditemukan')
}

async function resolvePreview(address, nonce) {
  let currentNonce = nonce

  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await postAjax({
      action: 'process_video_url',
      video_url: address,
      security: currentNonce || ''
    })

    const payload = response.data

    if (payload?.success && payload?.data?.redirect) {
      return payload.data.redirect
    }

    const invalidNonce = response.status === 403 || payload === -1 || payload === '-1'

    if (invalidNonce && attempt === 0) {
      currentNonce = await obtainNonce()
      continue
    }

    const message = typeof payload?.data === 'string'
      ? payload.data
      : payload?.data?.message || `Respons tidak valid (HTTP ${response.status})`

    throw new Error(message)
  }

  throw new Error('Gagal mendapatkan halaman preview')
}

function extractFormats($) {
  const entries = []

  $('#fmt-select optgroup').each((_, group) => {
    const groupName = ($(group).attr('label') || '')
      .replace(/^[^\w]*\s*/, '')
      .trim()

    $(group).find('option').each((_, option) => {
      const item = $(option)
      const label = (item.attr('data-label') || item.text()).replace(/\s+/g, ' ').trim()
      const text = item.text().replace(/\s+/g, ' ').trim()
      const streamUrl = item.attr('data-url') || null
      const fileSize = item.attr('data-size') || null
      const forcedUrl = item.attr('data-force') || null
      const mp3Value = item.attr('data-mp3')

      let tag = null
      try {
        if (streamUrl) {
          tag = new URL(streamUrl).searchParams.get('itag')
        }
      } catch {}

      entries.push({
        category: groupName || null,
        option_id: item.attr('value') || null,
        name: label || text || null,
        description: text || null,
        media_type: item.attr('data-kind') || null,
        file_extension: item.attr('data-ext') || null,
        quality: readResolution(label || text),
        audio_bitrate: mp3Value ? Number.parseInt(mp3Value, 10) : readBitrate(label || text),
        audio_mp3: Boolean(mp3Value) || /mp3/i.test(label || text),
        file_size: fileSize,
        file_size_bytes: item.attr('data-bytes') ? Number.parseInt(item.attr('data-bytes'), 10) : readFileSize(fileSize),
        is_recommended: item.attr('data-recommended') === '1',
        itag: tag,
        download_link: forcedUrl,
        stream_link: streamUrl
      })
    })
  })

  return entries
}

function summarizeFormats(entries) {
  const unique = key => [...new Set(entries.map(item => item[key]).filter(Boolean))]

  return {
    count: entries.length,
    categories: unique('category'),
    extensions: unique('file_extension'),
    qualities: unique('quality'),
    media: {
      combined: entries.some(item => item.media_type === 'video+audio'),
      video: entries.some(item => item.media_type === 'video-only'),
      audio: entries.some(item => item.media_type === 'audio-only')
    },
    audio_formats: {
      mp3: entries.some(item => item.audio_mp3),
      m4a: entries.some(item => item.file_extension === 'm4a'),
      webm: entries.some(item => item.file_extension === 'webm')
    },
    contains_mp4: entries.some(item => item.file_extension === 'mp4')
  }
}

function parsePreviewPage(markup, originalUrl) {
  const $ = cheerio.load(markup)

  const title = $('h1.title').first().text().trim() || null
  const chip = $('.chip').first().text().replace(/\s+/g, ' ').trim() || null

  const image = $('img#vd-image').first()
  const thumbnail = image.attr('src') || ($('#vd-thumb-dl').attr('data-srcs') || '').split('|')[0] || null
  const alternatives = ($('#vd-thumb-dl').attr('data-srcs') || '')
    .split('|')
    .map(value => value.trim())
    .filter(Boolean)

  let duration = { display: null, seconds: null }
  let size = null

  $('.meta').each((_, element) => {
    const content = $(element).text().replace(/\s+/g, ' ').trim()

    const durationMatch = content.match(/Duration:\s*([0-9:]+)/i)
    if (durationMatch && !duration.display) {
      duration = readDuration(durationMatch[1])
    }

    if (/^Size:/i.test(content) && !size) {
      size = content.replace(/^Size:\s*/i, '')
    }
  })

  const formats = extractFormats($)
  const id = readVideoId(originalUrl) || thumbnail?.match(/\/vi\/([^/]+)\//)?.[1] || null

  return {
    id,
    title,
    chip,
    status: $('#fmt-sub').first().text().trim() || null,
    error: $('#error-message').text().replace(/\s+/g, ' ').trim() || null,
    thumbnail,
    thumbnails: alternatives,
    duration,
    size,
    formats,
    summary: summarizeFormats(formats)
  }
}

async function getChannelDetails(address) {
  try {
    const endpoint = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(canonicalVideoUrl(address))

    const response = await getPage(endpoint, {
      Accept: 'application/json',
      Referer: 'https://www.youtube.com/'
    })

    const data = typeof response === 'string' ? JSON.parse(response) : response
    const channelLink = data.author_url || null
    const handle = channelLink?.match(/@([^/?#]+)/)?.[1] || null

    return {
      title: data.author_name || null,
      handle: handle ? `@${handle}` : null,
      link: channelLink,
      provider: data.provider_name || null
    }
  } catch {
    return {
      title: null,
      handle: null,
      link: null,
      provider: null,
      note: 'Informasi channel tidak tersedia'
    }
  }
}

async function collectVideoData(input, options = {}) {
  const startedAt = Date.now()
  const includeChannel = options.channel !== false
  const includeStreams = options.streams !== false

  if (!input || !String(input).trim()) {
    return createFailure(input, 'validation', 'URL belum diisi')
  }

  if (!validateVideoUrl(input)) {
    return createFailure(input, 'validation', 'URL YouTube tidak valid atau tidak didukung')
  }

  try {
    const normalized = canonicalVideoUrl(input)
    const nonce = await obtainNonce()
    const previewUrl = await resolvePreview(normalized, nonce)
    const markup = await getPage(previewUrl)
    const parsed = parsePreviewPage(markup, input)

    if (!includeStreams) {
      parsed.formats.forEach(item => {
        item.stream_link = null
      })
    }

    if (!parsed.formats.length && !parsed.title) {
      return createFailure(input, 'parsing', 'Data video tidak ditemukan', {
        preview_url: previewUrl,
        page_error: parsed.error,
        status: parsed.chip
      })
    }

    const channel = includeChannel
      ? await getChannelDetails(input)
      : { title: null, handle: null, link: null, note: 'Informasi channel dilewati' }

    const videoId = parsed.id

    return {
      status: true,
      result: { duration_ms: Date.now() - startedAt },
      request: {
        input_url: input,
        normalized_url: normalized
      },
      source: {
        provider: 'SnapYT',
        website: SERVICE.origin
      },
      media: {
        id: videoId,
        title: parsed.title,
        url: videoId ? `https://www.youtube.com/watch?v=${videoId}` : normalized,
        shorts_url: videoId ? `https://www.youtube.com/shorts/${videoId}` : null,
        type: detectVideoType(input),
        thumbnail: parsed.thumbnail,
        thumbnail_options: parsed.thumbnails,
        duration: parsed.duration.display,
        duration_seconds: parsed.duration.seconds,
        description: null,
        views: null,
        upload_date: null
      },
      channel,
      processing: {
        status_label: parsed.chip,
        status_description: parsed.status,
        page_error: parsed.error
      },
      downloads: {
        formats: parsed.formats,
        summary: parsed.summary,
        default_size: parsed.size
      },
      limitations: [
        'URL stream atau download dapat kedaluwarsa.',
        'Layanan sumber hanya menerima URL video YouTube.'
      ]
    }
  } catch (error) {
    return createFailure(input, 'request', error.message || 'Unknown error')
  }
}

async function apiHandler(req, res) {
  try {
    const input = (req.query?.url || req.body?.url || req.body?.video_url || '').toString().trim()

    if (!input) {
      return res.status(400).json({ ok: false, error: 'Missing url query param or body field.' })
    }

    const options = {
      channel: req.query?.channel !== 'false',
      streams: req.query?.streams !== 'false'
    }

    const result = await collectVideoData(input, options)

    if (!result.ok && result.result?.state === 'failed') {
      return res.status(400).json(result)
    }

    return res.status(200).json(result)
  } catch (error) {
    return res.status(500).json({ ok: false, error: error.message || 'Internal Server Error' })
  }
}

module.exports = {
  collectVideoData,
  normalizeInputUrl,
  readVideoId,
  validateVideoUrl,
  canonicalVideoUrl,
  detectVideoType,
  readDuration,
  readResolution,
  readBitrate,
  readFileSize,
  parsePreviewPage,
  extractFormats,
  summarizeFormats,
  getChannelDetails,
  apiHandler
}

if (require.main === module) {
  ;(async () => {
    try {
      const result = await collectVideoData('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
      console.log(JSON.stringify(result, null, 2))
    } catch (error) {
      console.error(error.message)
      process.exit(1)
    }
  })()
}
