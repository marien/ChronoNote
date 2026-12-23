<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import * as controller from "../../../controller";
  import {
    backendKind,
    colorMode,
    fontSize,
    isMobile,
    lineHeight,
    minutesName,
    readableLineLength,
    spellCheck,
    spellLanguages,
    wordWrap,
  } from "../../../controller";
  import * as api from "../../../tauriApi";
  import { computeEffectiveSpellLanguages, orderSpellLanguages } from "../../../editor/spellcheck";
  import GuideLink from "../../GuideLink.svelte";
  import Segmented from "../../Segmented.svelte";
  import SettingRow from "../../SettingRow.svelte";
  import SettingToggle from "../../SettingToggle.svelte";
  import { occurrenceHint, setOccurrenceHint } from "../../../occurrences";
  import { locale, t } from "../../../i18n";
  import type { ColorMode } from "../../../types";

  let availableSpellLangs = $state<string[]>([]);
  let windowsSpellLangs = $state<string[]>([]);

  async function loadSpellLanguages() {
    if ($backendKind === "web") return;
    try {
      const [avail, win] = await Promise.all([
        api.spellAvailableLanguages(),
        api.spellWindowsLanguages(),
      ]);
      availableSpellLangs = avail;
      windowsSpellLangs = win;
    } catch (e) {
      console.warn("Failed to load spell check languages", e);
    }
  }

  const effectiveLanguages = $derived(
    computeEffectiveSpellLanguages($spellLanguages, windowsSpellLangs, availableSpellLangs),
  );

  const orderedLanguages = $derived(
    orderSpellLanguages(availableSpellLangs, effectiveLanguages, windowsSpellLangs, $locale),
  );

  function toggleSpellLanguage(tag: string, currentlyChecked: boolean) {
    if (currentlyChecked) {
      if (effectiveLanguages.length <= 1) return;
      const next = effectiveLanguages.filter((t) => t.toLowerCase() !== tag.toLowerCase());
      void controller.setSpellLanguages(next);
    } else {
      const next = [...effectiveLanguages.filter((t) => t.toLowerCase() !== tag.toLowerCase()), tag];
      void controller.setSpellLanguages(next);
    }
  }

  onMount(() => {
    void loadSpellLanguages();
  });

  // §127 (finding K): `word_wrap` and `readable_line_length` used to be
  // two separate toggles, the second force-enabling (and disabling) the
  // first — a checked-and-greyed-out switch reads as confusing state. One
  // 3-way choice instead; no Rust/config change, it's still just the same
  // two booleans underneath (full = both off, wrap = word_wrap only,
  // reading = both on, since "reading column" only ever applies with wrap
  // on too).
  const editorWidthMode = $derived($readableLineLength ? "reading" : $wordWrap ? "wrap" : "full");
  async function setEditorWidth(mode: string) {
    if (mode === "reading") {
      await controller.setReadableLineLength(true);
    } else {
      if ($readableLineLength) await controller.setReadableLineLength(false);
      await controller.setWordWrap(mode === "wrap");
    }
  }

  let minutesNameTimer: ReturnType<typeof setTimeout> | null = null;
  let minutesNameFocused = false;
  let minutesNameDraft = $state($minutesName);

  $effect(() => {
    const storeValue = $minutesName;
    if (!minutesNameFocused && minutesNameTimer === null) {
      minutesNameDraft = storeValue;
    }
  });

  function clearMinutesNameTimer() {
    if (minutesNameTimer !== null) {
      clearTimeout(minutesNameTimer);
      minutesNameTimer = null;
    }
  }

  function onMinutesNameInput(e: Event) {
    minutesNameDraft = (e.currentTarget as HTMLInputElement).value;
    clearMinutesNameTimer();
    minutesNameTimer = setTimeout(() => {
      minutesNameTimer = null;
      void controller.setMinutesName(minutesNameDraft);
    }, 400);
  }

  function flushMinutesName() {
    const hadPending = minutesNameTimer !== null;
    clearMinutesNameTimer();
    const clamped = Array.from(minutesNameDraft.trim()).slice(0, 60).join("");
    minutesNameDraft = clamped;
    if (hadPending || clamped !== $minutesName) {
      void controller.setMinutesName(clamped);
    }
  }

  onDestroy(() => {
    if (minutesNameTimer !== null) {
      flushMinutesName();
    }
  });
</script>

<section class="s-group">
  <div class="settings-section-label">{$t("settings.editor.sectionLabel")}</div>
  <SettingRow label={$t("settings.editor.fontSize.label")}>
    <div class="s-slider">
      <input
        type="range"
        class="settings-range-slider"
        min="12"
        max="18"
        step="0.5"
        value={$fontSize}
        aria-label={$t("settings.editor.fontSize.ariaLabel")}
        oninput={(e) => controller.setFontSize(parseFloat(e.currentTarget.value))}
      />
      <span class="settings-slider-val">{$fontSize}px</span>
    </div>
  </SettingRow>
  <SettingRow label={$t("settings.editor.lineSpacing.label")}>
    <div class="s-slider">
      <input
        type="range"
        class="settings-range-slider"
        min="1.3"
        max="1.8"
        step="0.05"
        value={$lineHeight}
        aria-label={$t("settings.editor.lineSpacing.ariaLabel")}
        oninput={(e) => controller.setLineHeight(parseFloat(e.currentTarget.value))}
      />
      <span class="settings-slider-val">{$lineHeight.toFixed(2)}</span>
    </div>
  </SettingRow>
  <SettingRow label={$t("settings.editor.width.label")} stack>
    {#snippet description()}{$t("settings.editor.width.hint")}<GuideLink />{/snippet}
    <Segmented
      options={[
        { value: "full", label: $t("settings.editor.width.full") },
        { value: "wrap", label: $t("settings.editor.width.wrap") },
        { value: "reading", label: $t("settings.editor.width.readingColumn") },
      ]}
      value={editorWidthMode}
      onChange={setEditorWidth}
    />
  </SettingRow>
  <SettingToggle
    label={$t("settings.editor.spellCheck.label")}
    checked={$spellCheck}
    onChange={(v) => {
      void controller.setSpellCheck(v);
      if (v && availableSpellLangs.length === 0) void loadSpellLanguages();
    }}
  >
    {#snippet description()}{#if !$isMobile}{$backendKind === "web" ? $t("settings.editor.spellCheck.hintWeb") : $t("settings.editor.spellCheck.hint")}{/if}{/snippet}
  </SettingToggle>
  {#if $spellCheck && $backendKind !== "web"}
    <SettingRow label={$t("settings.editor.spellLanguages.label")} stack>
      <div class="spell-languages-box" role="group" aria-label={$t("settings.editor.spellLanguages.label")}>
        {#each orderedLanguages as lang (lang.tag)}
          <label
            class="spell-language-row"
            class:disabled={lang.checked && effectiveLanguages.length === 1}
          >
            <input
              type="checkbox"
              class="spell-language-checkbox"
              checked={lang.checked}
              disabled={lang.checked && effectiveLanguages.length === 1}
              onchange={() => toggleSpellLanguage(lang.tag, lang.checked)}
            />
            <span class="spell-language-name">{lang.name}</span>
            <span class="spell-language-tag">({lang.tag})</span>
          </label>
        {/each}
      </div>
      <div class="settings-hint">{$t("settings.editor.spellLanguages.hint")}</div>
      <!-- Windows only lists languages whose spelling dictionary is installed; it installs one when the language is added. -->
      <div class="settings-hint">{$t("settings.editor.spellLanguages.missing")}</div>
    </SettingRow>
  {/if}
  <SettingRow label={$t("settings.appearance.glyphs.label")}>
    {#snippet description()}{$t("settings.appearance.glyphs.hint")}{/snippet}
    <Segmented
      options={[
        { value: "color", label: $t("settings.appearance.glyphs.color") },
        { value: "grayscale", label: $t("settings.appearance.glyphs.grayscale") },
      ]}
      value={$colorMode}
      onChange={(v) => controller.setColorMode(v as ColorMode)}
    />
  </SettingRow>
  <SettingToggle
    label={$t("occurrence.settings.hint.label")}
    checked={$occurrenceHint}
    onChange={(v) => void setOccurrenceHint(v)}
  >
    {#snippet description()}{$t("occurrence.settings.hint.hint")}<GuideLink />{/snippet}
  </SettingToggle>
</section>
<section class="s-group">
  <div class="settings-section-label">{$t("settings.minutesName.sectionLabel")}</div>
  <SettingRow label={$t("settings.minutesName.label")}>
    {#snippet description()}
      {$t("settings.minutesName.hint")}
    {/snippet}
    <input
      type="text"
      class="find-input s-input minutes-name-input"
      aria-label={$t("settings.minutesName.label")}
      value={minutesNameDraft}
      onfocus={() => (minutesNameFocused = true)}
      oninput={onMinutesNameInput}
      onblur={() => {
        minutesNameFocused = false;
        flushMinutesName();
      }}
    />
  </SettingRow>
</section>

<style>
.spell-languages-box {
  width: 100%;
  background: var(--surface-canvas);
  border: 1px solid var(--edge-soft);
  border-radius: var(--radius-control);
  max-height: 180px;
  overflow-y: auto;
  padding: 4px 8px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
}

.spell-language-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 4px;
  border-bottom: 1px solid var(--edge-soft);
  font-size: var(--type-list);
  cursor: pointer;
  user-select: none;
}

.spell-language-row:last-child {
  border-bottom: none;
}

.spell-language-row.disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.spell-language-checkbox {
  cursor: pointer;
  accent-color: var(--accent);
}

.spell-language-checkbox:disabled {
  cursor: not-allowed;
}

.spell-language-name {
  color: var(--text);
  flex: 1;
}

.spell-language-tag {
  color: var(--muted);
  font-size: var(--type-caption);
  font-family: var(--font-mono);
}

.minutes-name-input {
  width: 220px;
  max-width: 100%;
  height: 32px;
  box-sizing: border-box;
  border-color: var(--edge-strong);
  font-family: var(--font-ui);
  font-size: var(--type-body);
  padding: 0 10px;
}

.minutes-name-input:focus,
.minutes-name-input:focus-visible {
  border-color: var(--accent);
}
</style>
