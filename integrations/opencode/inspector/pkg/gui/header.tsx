/** @jsxImportSource solid-js */

import type { SessionKey, TaskEntry } from "../rpc.ts";
import type { KeyNode } from "./dom.ts";
import type { Accessor } from "solid-js";

import { Show, createEffect, createSignal, onCleanup, onMount } from "solid-js";

import {
  CARD_CSS,
  CARD_CLOSE_DELAY_MS,
  CARD_GAP,
  CARD_MARGIN,
  CARD_OPEN_DELAY_MS,
  CARD_WIDTH_MAX,
  CardBody,
  CardList,
  LIST_ROW_HEIGHT,
  MONO,
  cardShadow,
} from "./card.tsx";
import {
  closeOnViewportChange,
  isTransparent,
  surfaceColor,
  viewportHeight,
  viewportWidth,
} from "./dom.ts";
import { mentionsLabel, newestFirst } from "./keys.ts";

const HEADER_CARD_ID = "zinn-header-card";

const HEADER_CSS = `
[data-zinn-header-keys] {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 0 2px;
  font-family: ${MONO};
  font-size: 10.5px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  opacity: 0.62;
  transition: none;
}
[data-zinn-header-keys]:hover { opacity: 0.9; }
[data-zinn-header-keys]:focus-visible { outline: 1px solid currentColor; outline-offset: 1px; }
`;

/** One string, one expression, as in the strip: no `<!>` marker in raw CSS text. */
const STYLES = CARD_CSS + HEADER_CSS;

type OpenHeaderCard = {
  /** The rows actually shown, newest first. */
  entries: Array<SessionKey>;
  /** Older keys collapsed into a final "+N more" row. */
  hidden: number;
  /** True when more than one key was touched. */
  list: boolean;
  left: number;
  width: number;
  top: number;
  surface: string;
};

export function SessionHeader(props: {
  active: () => boolean;
  keys: () => ReadonlyArray<SessionKey>;
  tasks: () => ReadonlyMap<string, TaskEntry>;
  onOpenTask: (key: string) => void;
}) {
  const taskOf = (key: string) => props.tasks().get(key);

  const [card, setCard] = createSignal<OpenHeaderCard | undefined>();

  let headerEl: KeyNode | undefined;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let lastSignature = "";

  const closeCard = () => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
      openTimer = undefined;
    }
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    setCard(undefined);
  };

  const scheduleClose = () => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
    }

    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      closeCard();
    }, CARD_CLOSE_DELAY_MS);
  };

  const cancelClose = () => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };

  const scheduleCard = () => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
    }

    openTimer = setTimeout(() => {
      openTimer = undefined;
      const element = headerEl;
      if (element === undefined) {
        return;
      }

      const entries = newestFirst(props.keys());
      if (entries.length === 0) {
        return;
      }

      const rect = element.getBoundingClientRect();
      const cardWidth = Math.min(CARD_WIDTH_MAX, viewportWidth() - 2 * CARD_MARGIN);
      const maxLeft = viewportWidth() - cardWidth - CARD_MARGIN;
      const left = Math.max(CARD_MARGIN, Math.min(rect.left, maxLeft));
      const top = rect.bottom + CARD_GAP;
      const color = surfaceColor(element);
      const surface = isTransparent(color) ? "Canvas" : color;
      const room = viewportHeight() - rect.bottom - CARD_GAP - CARD_MARGIN;
      const capacity = Math.max(2, Math.floor(room / LIST_ROW_HEIGHT));
      const list = entries.length > 1;
      const shownCount = entries.length > capacity ? capacity - 1 : entries.length;
      const hidden = entries.length - shownCount;

      setCard({
        entries: entries.slice(0, shownCount),
        hidden,
        list,
        left,
        width: cardWidth,
        top,
        surface,
      });
    }, CARD_OPEN_DELAY_MS);
  };

  createEffect(() => {
    if (!props.active()) {
      closeCard();
      return;
    }

    const signature = props
      .keys()
      .map((entry) => entry.key)
      .join("\n");
    if (signature !== lastSignature) {
      lastSignature = signature;
      closeCard();
    }
  });

  onMount(() => {
    const stopClosing = closeOnViewportChange(closeCard);
    onCleanup(() => {
      stopClosing();
    });
  });

  onCleanup(() => {
    if (openTimer !== undefined) {
      clearTimeout(openTimer);
    }
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
    }
  });

  const cardStyle = (open: OpenHeaderCard) => ({
    top: `${open.top}px`,
    left: `${open.left}px`,
    width: `${open.width}px`,
    background: `color-mix(in srgb, ${open.surface} 96%, currentColor)`,
    "box-shadow": cardShadow(open.surface),
  });

  return (
    <Show when={props.active() ? mentionsLabel(props.keys()) : undefined}>
      {(mentions: Accessor<{ text: string; aria: string }>) => (
        <>
          <style>{STYLES}</style>

          <span
            data-zinn-header-keys=""
            tabIndex="0"
            ref={(element: unknown) => {
              headerEl = element as unknown as KeyNode;
            }}
            aria-label={mentions().aria}
            aria-describedby={card() === undefined ? undefined : HEADER_CARD_ID}
            onMouseEnter={() => {
              cancelClose();
              scheduleCard();
            }}
            onMouseLeave={scheduleClose}
            onFocus={() => {
              cancelClose();
              scheduleCard();
            }}
            onBlur={scheduleClose}
          >
            {mentions().text}
          </span>

          <Show when={card()}>
            {(open: Accessor<OpenHeaderCard>) => {
              const latest = () => open().entries[0]!;

              return (
                <div
                  id={HEADER_CARD_ID}
                  data-zinn-card=""
                  role="tooltip"
                  style={cardStyle(open())}
                  onMouseEnter={cancelClose}
                  onMouseLeave={scheduleClose}
                  onMouseDown={(event) => event.preventDefault()}
                >
                  <Show
                    when={open().list}
                    fallback={
                      <CardBody
                        cardKey={latest().key}
                        task={taskOf(latest().key)}
                        entry={latest()}
                        source={latest().source}
                        onOpenTask={() => {
                          closeCard();
                          props.onOpenTask(latest().key);
                        }}
                      />
                    }
                  >
                    <CardList
                      entries={open().entries}
                      hidden={open().hidden}
                      task={taskOf}
                      onOpenTask={(key) => {
                        closeCard();
                        props.onOpenTask(key);
                      }}
                    />
                  </Show>
                </div>
              );
            }}
          </Show>
        </>
      )}
    </Show>
  );
}
