const API = "https://api.opensubtitles.com/api/v1"

const headers = (apiKey) => ({
  "Api-Key": apiKey,
  "User-Agent": "HayaseOpenSubsFR v0.1.0",
  "Content-Type": "application/json",
  "Accept": "application/json",
})

export default new class extends SubtitleSource {
  async test() {
    const res = await fetch(`${API}/infos/formats`)
    if (!res.ok) throw new Error(`OpenSubtitles injoignable (HTTP ${res.status})`)
    return true
  }

  async single(query, options) {
    const apiKey = options?.apiKey
    if (!apiKey) throw new Error("Clé API OpenSubtitles manquante : renseigne-la dans les réglages de l'extension.")

    const title = query.titles?.[0]
    if (!title) return []

    const params = new URLSearchParams({
      query: title,
      languages: "fr",
      type: "episode",
      episode_number: String(query.episode),
      order_by: "download_count",
    })
    if (query.imdbId) params.set("parent_imdb_id", String(query.imdbId).replace(/^tt/, ""))
    if (query.tmdbId) params.set("parent_tmdb_id", String(query.tmdbId))

    const res = await fetch(`${API}/subtitles?${params}`, { headers: headers(apiKey) })
    if (!res.ok) throw new Error(`OpenSubtitles : erreur HTTP ${res.status}`)
    const { data = [] } = await res.json()

    const results = []
    for (const item of data.slice(0, 3)) {
      const fileId = item.attributes?.files?.[0]?.file_id
      if (!fileId) continue

      const dl = await fetch(`${API}/download`, {
        method: "POST",
        headers: headers(apiKey),
        body: JSON.stringify({ file_id: fileId }),
      })
      if (!dl.ok) continue

      const { link } = await dl.json()
      if (link) results.push({ url: link, language: "FR" })
    }
    return results
  }
}
