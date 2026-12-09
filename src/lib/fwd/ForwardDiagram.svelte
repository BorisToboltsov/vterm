<script lang="ts">
  // The kind diagram of the rule editor (ADR 0088): two cards — this laptop and
  // the server — with the side that carries the rule's port lit ("the port
  // opens here") and a capsule flow between them running the way the tunnel
  // carries connections. The geography never flips: the laptop stays left, so
  // the kind is told by which side is lit and which way the capsules swim.
  // Illustration only — the hint line under it carries the same meaning in
  // words, so the whole diagram is aria-hidden for screen readers.
  import { t } from "../i18n";
  import Icon from "../ui/Icon.svelte";
  import { portText, remoteBindOf } from "../servers/forwards";
  import type { IconName } from "../ui/icons";
  import type { ForwardKind } from "../types";

  let {
    kind,
    listenPort,
    remoteBind,
    destHost,
    destPort,
    serverName = "",
  }: {
    kind: ForwardKind;
    /** The rule's port as the form holds it; half-typed reads as an em dash. */
    listenPort: number;
    remoteBind: string | null;
    destHost: string;
    destPort: number;
    /** The server's host, for the right card's title; empty falls back to "Server". */
    serverName?: string;
  } = $props();

  /** One card of the diagram: an icon, a title, the address it carries, a tag. */
  type Side = { icon: IconName; title: string; value: string; tag: string; hot: boolean };
  const side = (icon: IconName, title: string, value: string, tag: string, hot: boolean): Side => ({
    icon,
    title,
    value,
    tag,
    hot,
  });

  const dest = $derived(`${destHost.trim() || "—"}:${portText(destPort)}`);
  const server = $derived(serverName || t("fwd.diagramServer"));
  const here = $derived(t("fwd.diagramOpensHere"));

  const sides = $derived.by(() => {
    const laptop = t("fwd.diagramLaptop");
    switch (kind) {
      case "remote":
        return [
          side("laptop", laptop, dest, t("fwd.diagramDestLocal"), false),
          side("server", server, `${remoteBindOf({ kind, remoteBind })}:${portText(listenPort)}`, here, true),
        ];
      case "dynamic":
        return [
          side("laptop", laptop, `127.0.0.1:${portText(listenPort)}`, t("fwd.diagramSocksHere"), true),
          side("globe", t("fwd.diagramNetwork"), t("fwd.diagramAny"), t("fwd.diagramAppPicks"), false),
        ];
      default:
        return [
          side("laptop", laptop, `127.0.0.1:${portText(listenPort)}`, here, true),
          side("server", server, dest, t("fwd.diagramDestServer"), false),
        ];
    }
  });
</script>

<div
  class="mt-2 flex items-stretch gap-2"
  aria-hidden="true"
  data-testid="fwd-diagram"
  data-dir={kind === "remote" ? "back" : "fwd"}
>
  {#each sides as s, i}
    {#if i === 1}
      <div class="fwd-flow min-w-0 flex-1 self-center">
        <span class="absolute -top-3.5 left-1/2 -translate-x-1/2 text-caption uppercase tracking-wider text-muted"
          >SSH</span
        >
        <div class="fwd-tube" class:fwd-rev={kind === "remote"}><i></i><i></i><i></i></div>
        <span class="fwd-arrow" class:fwd-rev={kind === "remote"}></span>
      </div>
    {/if}
    <div
      class="fwd-card min-w-0 flex-1"
      class:fwd-hot={s.hot}
      data-testid="fwd-diagram-card"
      data-side={i === 0 ? "left" : "right"}
    >
      <div class="mb-1.5 flex items-center gap-1.5 whitespace-nowrap text-xs text-text">
        <Icon name={s.icon} size={13} class={s.hot ? "text-accent" : "text-muted"} />
        {s.title}
      </div>
      <span class="fwd-chip font-mono text-meta" class:fwd-hot={s.hot}>{s.value}</span>
      <div class="mt-1.5 text-caption leading-snug {s.hot ? 'text-accent' : 'text-muted'}">{s.tag}</div>
    </div>
  {/each}
</div>

<style>
  /* The cards: the listening one takes an accent border, the other stays neutral. */
  .fwd-card {
    border: 1px solid var(--color-edge);
    border-radius: 6px;
    background: var(--color-panel);
    padding: 0.5rem 0.55rem;
  }
  .fwd-card.fwd-hot {
    border-color: color-mix(in srgb, var(--color-accent) 55%, transparent);
  }
  .fwd-chip {
    position: relative;
    display: inline-block;
    border-radius: 4px;
    background: var(--color-edge);
    padding: 1px 6px;
    color: var(--color-text);
    white-space: nowrap;
  }
  .fwd-chip.fwd-hot {
    background: color-mix(in srgb, var(--color-accent) 13%, transparent);
    color: var(--color-accent);
  }
  /* The open port breathes: a ring scales out of the chip and fades. Cheap
     properties only (transform/opacity), so the data-motion guard can freeze it. */
  .fwd-chip.fwd-hot::after {
    content: "";
    position: absolute;
    inset: -2px;
    border-radius: 5px;
    border: 1px solid var(--color-accent);
    animation: fwd-ring 2.2s ease-out infinite;
  }
  @keyframes fwd-ring {
    0% {
      transform: scale(0.9);
      opacity: 0.7;
    }
    100% {
      transform: scale(1.45);
      opacity: 0;
    }
  }

  /* The flow: a sunken tube with capsules gliding through it, the direction
     the tunnel carries connections. The capsules sit out of flow inside an
     overflow-hidden tube, so the `left` animation re-lays out a capsule alone;
     the global data-motion="reduce" guard freezes the run. */
  .fwd-flow {
    position: relative;
    margin-top: 0.75rem;
  }
  .fwd-tube {
    position: relative;
    margin-right: 13px;
    height: 14px;
    border: 1px solid var(--color-edge);
    border-radius: 999px;
    background: color-mix(in srgb, var(--color-accent) 8%, transparent);
    overflow: hidden;
  }
  .fwd-tube i {
    position: absolute;
    top: 2px;
    left: -28px;
    width: 26px;
    height: 6px;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--color-accent), var(--color-accent-hover));
    animation: fwd-capsule 2.1s cubic-bezier(0.4, 0, 0.6, 1) infinite;
  }
  .fwd-tube i:nth-child(2) {
    animation-delay: -0.7s;
  }
  .fwd-tube i:nth-child(3) {
    animation-delay: -1.4s;
  }
  @keyframes fwd-capsule {
    from {
      left: -28px;
    }
    to {
      left: 100%;
    }
  }
  .fwd-rev i {
    animation-direction: reverse;
  }
  /* The arrow's clearance sits on its own side: forward runs the tube into the
     right arrow, reverse — into the left one, so the caps never slide under it. */
  .fwd-tube.fwd-rev {
    margin-left: 13px;
    margin-right: 0;
  }
  .fwd-arrow {
    position: absolute;
    right: 0;
    top: 50%;
    margin-top: -4px;
    width: 0;
    height: 0;
    border-left: 7px solid var(--color-accent);
    border-top: 4px solid transparent;
    border-bottom: 4px solid transparent;
  }
  .fwd-arrow.fwd-rev {
    right: auto;
    left: 0;
    border-left: none;
    border-right: 7px solid var(--color-accent);
    border-top: 4px solid transparent;
    border-bottom: 4px solid transparent;
  }
</style>
