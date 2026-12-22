<script lang="ts">
  import GuideLink from "../../GuideLink.svelte";
  import Segmented from "../../Segmented.svelte";
  import SettingRow from "../../SettingRow.svelte";
  import SettingToggle from "../../SettingToggle.svelte";
  import { PEEK_DEFAULTS, peekSettings, type PeekHeaderMode } from "../../../peek";
  import { t } from "../../../i18n";
  import { displayAccelerator } from "../../../peekDefaults";
</script>

<section class="s-group">
  <div class="s-note">{$t("peek.settings.hint")}<GuideLink /></div>
  <SettingToggle
    label={$t("peek.settings.fitSection.label")}
    checked={$peekSettings.lines === 0}
    onChange={(v) => peekSettings.update((s) => ({ ...s, lines: v ? 0 : PEEK_DEFAULTS.lines, useLinesHeight: true }))}
  />
  <SettingRow label={$t("peek.settings.opacity.label")}>
    <div class="s-slider">
      <input
        type="range"
        class="settings-range-slider"
        min="20"
        max="100"
        step="5"
        value={$peekSettings.opacity}
        aria-label={$t("peek.settings.opacity.label")}
        oninput={(e) => peekSettings.update((s) => ({ ...s, opacity: parseInt(e.currentTarget.value, 10) }))}
      />
      <span class="settings-slider-val">{$peekSettings.opacity}%</span>
    </div>
  </SettingRow>
  <SettingRow label={$t("peek.settings.opacityHover.label")}>
    <div class="s-slider">
      <input
        type="range"
        class="settings-range-slider"
        min="20"
        max="100"
        step="5"
        value={$peekSettings.opacityHover}
        aria-label={$t("peek.settings.opacityHover.label")}
        oninput={(e) => peekSettings.update((s) => ({ ...s, opacityHover: parseInt(e.currentTarget.value, 10) }))}
      />
      <span class="settings-slider-val">{$peekSettings.opacityHover}%</span>
    </div>
  </SettingRow>
  <SettingRow label={$t("peek.settings.fadeSeconds.label")}>
    <div class="s-slider">
      <input
        type="range"
        class="settings-range-slider"
        min="0"
        max="60"
        step="1"
        value={$peekSettings.fadeSeconds}
        aria-label={$t("peek.settings.fadeSeconds.label")}
        oninput={(e) => peekSettings.update((s) => ({ ...s, fadeSeconds: parseInt(e.currentTarget.value, 10) }))}
      />
      <span class="settings-slider-val">{$peekSettings.fadeSeconds === 0 ? $t("peek.settings.fadeSeconds.never") : $peekSettings.fadeSeconds + " s"}</span>
    </div>
  </SettingRow>
  <SettingToggle
    label={$t("peek.settings.alwaysOnTop.label")}
    checked={$peekSettings.alwaysOnTop}
    onChange={(v) => peekSettings.update((s) => ({ ...s, alwaysOnTop: v }))}
  />
  <SettingRow label={$t("peek.settings.header.label")}>
    <Segmented
      options={[
        { value: "always", label: $t("peek.settings.header.always") },
        { value: "hover", label: $t("peek.settings.header.hover") },
        { value: "never", label: $t("peek.settings.header.never") },
      ]}
      value={$peekSettings.header}
      onChange={(v) => peekSettings.update((s) => ({ ...s, header: v as PeekHeaderMode }))}
    />
  </SettingRow>
  <SettingRow label={$t("peek.settings.callShortcut.label")}>
    <input
      type="text"
      class="find-input s-input"
      value={displayAccelerator($peekSettings.callShortcut)}
      aria-label={$t("peek.settings.callShortcut.label")}
      onchange={(e) => peekSettings.update((s) => ({ ...s, callShortcut: e.currentTarget.value.trim() }))}
    />
  </SettingRow>
</section>
