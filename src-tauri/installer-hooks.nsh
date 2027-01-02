; Included by Tauri's installer script (tauri.conf.json, bundle.windows.nsis.installerHooks; §573).
; No LangString here: this runs before the languages are loaded, and the first one named becomes the main language.

; Tauri fills in the other file properties of the installer, but not the company.
VIAddVersionKey "CompanyName" "Marien de Gelder"
