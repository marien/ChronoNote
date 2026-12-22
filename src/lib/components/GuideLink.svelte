<script lang="ts">
  import { openExternalUrl } from "../tauriApi";
  import { WEBSITE_URL } from "../controller";
  import { t } from "../i18n";

  /** S1: a setting's description is one line; the rest is in the guide's Settings section. */
  const url = new URL("guide.html#settings", WEBSITE_URL).href;
</script>

{" "}<a
  href={url}
  target="_blank"
  rel="noopener"
  class="guide-link"
  onclick={(e) => {
    e.preventDefault();
    void openExternalUrl(url);
  }}>{$t("settings.moreInGuide")}</a>

<style>
  .guide-link {
    color: inherit;
    text-underline-offset: 2px;
    white-space: nowrap;
  }
  .guide-link:hover {
    color: var(--text);
  }
</style>
