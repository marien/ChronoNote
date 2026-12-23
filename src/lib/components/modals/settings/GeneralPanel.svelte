<script lang="ts">
  import * as controller from "../../../controller";
  import {
    isMobile,
    languageMode,
    pureBlack,
    startupTabMode,
    statusBarVisible,
    tabLabelStyle,
    themeMode,
  } from "../../../controller";
  import Segmented from "../../Segmented.svelte";
  import SettingRow from "../../SettingRow.svelte";
  import GuideLink from "../../GuideLink.svelte";
  import SettingToggle from "../../SettingToggle.svelte";
  import { t, REVIEWED_LOCALES, type SupportedLocale } from "../../../i18n";
  import type { LanguageMode, StartupTabMode, ThemeMode } from "../../../types";
  import type { TabLabelStyle } from "../../../generated/tauri-types";

  const LANGUAGE_OPTIONS: { value: SupportedLocale; label: string }[] = [
    { value: "en", label: "English" },
    { value: "nl", label: "Nederlands" },
    { value: "de", label: "Deutsch" },
    { value: "fr", label: "Français" },
    { value: "pl", label: "Polski" },
    { value: "es", label: "Español" },
    { value: "it", label: "Italiano" },
  ];

  let prefersDark = false;
  if (typeof window !== "undefined") {
    prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  }
  const isDarkResolved = $derived($themeMode === "dark" || ($themeMode === "system" && prefersDark));
</script>

<section class="s-group">
  <SettingRow label={$t("settings.appearance.theme.label")}>
    <Segmented
      options={[
        { value: "light", label: $t("settings.appearance.theme.light") },
        { value: "dark", label: $t("settings.appearance.theme.dark") },
        { value: "system", label: $t("common.system") },
      ]}
      value={$themeMode}
      onChange={(v) => controller.setThemeMode(v as ThemeMode)}
    />
  </SettingRow>
  {#if isDarkResolved}
    <SettingToggle
      label={$t("settings.appearance.pureBlack.label")}
      checked={$pureBlack}
      onChange={(v) => controller.setPureBlack(v)}
    >
      {#snippet description()}{$t("settings.appearance.pureBlack.hint")}{/snippet}
    </SettingToggle>
  {/if}
  <SettingRow label={$t("settings.appearance.language.label")}>
    <div class="select-wrap">
      <select
        class="settings-select"
        aria-label={$t("settings.appearance.language.label")}
        value={$languageMode}
        onchange={(e) => controller.setLanguageMode(e.currentTarget.value as LanguageMode)}
      >
        <option value="system">{$t("common.system")}</option>
        {#each LANGUAGE_OPTIONS as opt (opt.value)}
          <option value={opt.value}>
            {REVIEWED_LOCALES.includes(opt.value)
              ? opt.label
              : `${opt.label} ${$t("settings.appearance.language.community")}`}
          </option>
        {/each}
      </select>
      <span class="select-chevron" aria-hidden="true">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <path d="M2.5 4.5L6 8L9.5 4.5" />
        </svg>
      </span>
    </div>
  </SettingRow>
  <SettingRow label={$t("settings.appearance.tabLabels.label")}>
    {#snippet description()}{#if !$isMobile}{$t("settings.appearance.tabLabels.hint")}{/if}{/snippet}
    <Segmented
      options={[
        { value: "iso", label: $t("settings.appearance.tabLabels.iso") },
        { value: "friendly", label: $t("settings.appearance.tabLabels.friendly") },
      ]}
      value={$tabLabelStyle}
      onChange={(v) => void controller.setTabLabelStyle(v as TabLabelStyle)}
    />
  </SettingRow>
  {#if !$isMobile}
    <SettingToggle
      label={$t("settings.appearance.statusBar.label")}
      checked={$statusBarVisible}
      onChange={(v) => void controller.setStatusBarVisible(v)}
    >
      {#snippet description()}{$t("settings.appearance.statusBar.hint")}{/snippet}
    </SettingToggle>
  {/if}
  <SettingRow label={$t("settings.startup.label")}>
    {#snippet description()}
      {$startupTabMode === "smart_last_active" ? $t("settings.startup.smartHint") : $t("settings.startup.todayHint")}<GuideLink />
    {/snippet}
    <Segmented
      options={[
        { value: "today", label: $t("settings.startup.today") },
        { value: "smart_last_active", label: $t("settings.startup.smart") },
      ]}
      value={$startupTabMode}
      onChange={(v) => controller.setStartupTabMode(v as StartupTabMode)}
    />
  </SettingRow>
</section>
