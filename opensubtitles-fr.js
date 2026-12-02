const API = "https://api.opensubtitles.com/api/v1"
const USER_AGENT = "HayaseOpenSubsFR v0.2.0"
const DEFAULT_MAX_DOWNLOADS = 3

const headers = (apiKey) => ({
  "Api-Key": apiKey,
  "User-Agent": USER_AGENT,
  "Content-Type": "application/json",
  "Accept": "application/json",
})

// L'API redirige (301) si les paramètres ne sont pas triés et en minuscules :
// on construit donc la query string dans le format attendu.
function toQueryString(params) {
  return Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== "")
    .sort()
    .map((k) => `${k}=${encodeURIComponent(String(params[k]).toLowerCase()).replace(/%20/g, "+")}`)
    .join("&")
}

async function call(fetchFn, path, apiKey, init = {}) {
  let res
  try {
    res = await fetchFn(`${API}${path}`, { ...init, headers: headers(apiKey) })
  } catch {
    throw new Error("Impossible de joindre OpenSubtitles : vérifie ta connexion internet.")
  }
  if (res.ok) return res.json()

  let message = ""
  try { message = (await res.json())?.message ?? "" } catch {}
  switch (res.status) {
    case 401:
    case 403:
      throw new Error("Clé API OpenSubtitles refusée : vérifie-la dans les réglages de l'extension.")
    case 406:
      throw new Error(`Quota de téléchargements OpenSubtitles atteint pour aujourd'hui.${message ? ` (${message})` : ""}`)
    case 429:
      throw new Error("Trop de requêtes vers OpenSubtitles : réessaie dans quelques secondes.")
    default:
      throw new Error(`OpenSubtitles : erreur inattendue (HTTP ${res.status}).`)
  }
}

const toInt = (v) => {
  const n = Number(v)
  return Number.isInteger(n) && n >= 0 ? n : null
}

const imdbNumber = (id) => {
  const n = parseInt(String(id ?? "").replace(/^tt/i, ""), 10)
  return Number.isFinite(n) && n > 0 ? n : null
}

// AniList découpe les séries par saison, mais ne donne pas de numéro de saison :
// on le devine depuis les titres ("Season 2", "2nd Season", "Saison 2", "S2").
function guessSeason(titles = []) {
  const patterns = [
    /\b(?:season|saison)\s*(\d{1,2})\b/i,
    /\b(\d{1,2})(?:st|nd|rd|th)\s+season\b/i,
    /\bS(\d{1,2})\b/,
  ]
  for (const title of titles) {
    for (const re of patterns) {
      const m = re.exec(title ?? "")
      if (m) return Number(m[1])
    }
  }
  return null
}

const normalize = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "")

// Le titre de série OpenSubtitles doit correspondre à un titre AniList
// (éventuellement suivi d'un suffixe de saison : "Frieren Season 2").
function matchesTitle(parentTitle, normTitles) {
  const p = normalize(parentTitle)
  return p.length > 0 && normTitles.some((t) => t === p || (t.startsWith(p) && p.length >= 6))
}

const mediaYear =(media) => toInt(media?.seasonYear) ?? toInt(media?.startDate?.year)

export default new class OpenSubtitlesFR {
  async test() {
    let res
    try {
      res = await fetch(`${API}/infos/formats`)
    } catch {
      throw new Error("Impossible de joindre OpenSubtitles : vérifie ta connexion internet.")
    }
    if (!res.ok) throw new Error(`OpenSubtitles injoignable (HTTP ${res.status}).`)
    return true
  }

  async single(query, options = {}) {
    const apiKey = String(options.apiKey ?? "").trim()
    if (!apiKey) throw new Error("Clé API OpenSubtitles manquante : renseigne-la dans les réglages de l'extension.")

    const fetchFn = query.fetch ?? fetch
    const episode = toInt(query.episode)
    if (episode === null) return []

    const absolute = toInt(query.absoluteEpisodeNumber)
    const season = guessSeason(query.titles)
    const year = mediaYear(query.media)
    const imdb = imdbNumber(query.imdbId)
    const tmdb = toInt(query.tmdbId)
    const titles = [...new Set((query.titles ?? []).filter(Boolean))]
    const normTitles = titles.map(normalize).filter(Boolean)

    const base = {
      ai_translated: "exclude",
      languages: "fr",
      order_by: "download_count",
      type: "episode",
    }
    const byId = imdb ? { parent_imdb_id: imdb } : tmdb ? { parent_tmdb_id: tmdb } : null

    // Recherches de la plus précise à la plus large ; on s'arrête à la première
    // qui donne des résultats pertinents. Les recherches ne consomment pas le quota.
    const attempts = []
    if (byId) {
      if (season) attempts.push({ ...byId, season_number: season, episode_number: episode })
      if (absolute !== null && absolute !== episode) attempts.push({ ...byId, episode_number: absolute })
      if (!season) attempts.push({ ...byId, episode_number: episode })
    }
    // Recherche texte : floue côté OpenSubtitles, donc résultats filtrés par titre de série.
    for (const title of titles.slice(0, 3)) {
      attempts.push({ query: title, episode_number: episode, season_number: season ?? undefined, byTitle: true })
    }

    let items = []
    for (const { byTitle, ...params } of attempts) {
      const { data = [] } = await call(fetchFn, `/subtitles?${toQueryString({ ...base, ...params })}`, apiKey)
      items = data
      if (byTitle) {
        items = items.filter((i) => matchesTitle(i.attributes?.feature_details?.parent_title, normTitles))
      }
      // Saison connue : jamais de sous-titre d'une autre saison.
      if (season) {
        items = items.filter((i) => {
          const s = i.attributes?.feature_details?.season_number
          return s === undefined || s === null || s === season
        })
      }
      if (items.length) break
    }
    if (!items.length) return []

    // Sans numéro de saison, un même numéro d'épisode existe dans plusieurs saisons :
    // on préfère la saison 1, puis l'année de diffusion de la saison AniList.
    if (!season) {
      const first = items.filter((i) => i.attributes?.feature_details?.season_number === 1)
      if (first.length) items = first
      if (year) {
        const sameYear = items.filter((i) => i.attributes?.feature_details?.year === year)
        if (sameYear.length) items = sameYear
      }
    }

    // Sources de confiance en premier, puis ordre de popularité renvoyé par l'API.
    items = items
      .map((item, index) => ({ item, index, trusted: item.attributes?.from_trusted ? 1 : 0 }))
      .sort((a, b) => b.trusted - a.trusted || a.index - b.index)
      .map(({ item }) => item)

    const fileIds = [...new Set(items.map((i) => i.attributes?.files?.[0]?.file_id).filter(Boolean))]
    const max = Math.min(Math.max(toInt(options.maxDownloads) || DEFAULT_MAX_DOWNLOADS, 1), 10)

    const results = []
    for (const fileId of fileIds.slice(0, max)) {
      let dl
      try {
        dl = await call(fetchFn, "/download", apiKey, { method: "POST", body: JSON.stringify({ file_id: fileId }) })
      } catch (e) {
        // Quota épuisé en cours de route : on rend ce qu'on a déjà, sinon on affiche l'erreur.
        if (results.length) break
        throw e
      }
      if (dl?.link) results.push({ url: dl.link, language: "FR" })
      if (dl?.remaining === 0) break
    }
    return results
  }
}()
