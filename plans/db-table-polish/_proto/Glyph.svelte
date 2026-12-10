<script lang="ts">
  // Temporary render page: an icon that is not in the registry yet, drawn as Icon.svelte draws one.
  import { REM_PX } from "#lib/appearance/uiscale.ts";

  let { markup, size = 16, strokeWidth = 1.8 }: { markup: string; size?: number; strokeWidth?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  style:width="{size / REM_PX}rem"
  style:height="{size / REM_PX}rem"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={strokeWidth}
  stroke-linecap="round"
  stroke-linejoin="round"
  class="inline-block shrink-0"
  aria-hidden="true"
>
  {@html markup}
</svg>
