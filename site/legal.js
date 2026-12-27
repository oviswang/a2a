/* The privacy policy and the terms stand in English and Chinese only. The link that leads here names the language somebody came in (#ar), and the mark leads back to it. Without that, "/" goes by the browser. */
const LANGUAGES = ['en', 'es', 'fr', 'pt', 'de', 'it', 'pl', 'tr', 'ru', 'ar', 'ur', 'hi', 'bn', 'ja', 'ko', 'id', 'ms', 'vi', 'th']
function lead() {
  const lang = location.hash.slice(1)
  if (lang === 'zh') document.querySelector('.word').href = '/?lang=zh-CN'
  else if (LANGUAGES.includes(lang)) document.querySelector('.word').href = `/${lang}/`
}
lead()
addEventListener('hashchange', lead)
